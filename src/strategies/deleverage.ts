/**
 * DeFi Dash SDK - Deleverage Strategy Builder
 *
 * Builds deleverage transactions to close leveraged positions
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";
import { SUI_CLOCK_OBJECT_ID } from "@mysten/sui/utils";
import { MetaAg, getTokenPrice } from "@7kprotocol/sdk-ts";
import { ILendingProtocol, IScallopProtocol, USDC_COIN_TYPE, PositionInfo } from "../types";
import { ScallopFlashLoanClient } from "../protocols/scallop/flash-loan";
import { findBestSwapQuote } from "./common";

/**
 * Slippage tolerance for deleverage swaps (basis points).
 * Higher than leverage because deleverage swaps small collateral → USDC
 * where price impact and rounding are more significant.
 */
const DELEVERAGE_SLIPPAGE_BPS = 500; // 5%

export interface DeleverageBuildParams {
  protocol: ILendingProtocol;
  flashLoanClient: ScallopFlashLoanClient;
  swapClient: MetaAg;
  suiClient: SuiClient;
  userAddress: string;
  position: PositionInfo;
}

export interface DeleverageEstimate {
  flashLoanUsdc: bigint;
  flashLoanFee: bigint;
  totalRepayment: bigint;
  swapAmount: bigint;
  keepCollateral: bigint;
  estimatedUsdcProfit: bigint;
  totalProfitUsd: number;
}

/**
 * Type guard for Scallop protocol adapter
 */
function isScallopProtocol(protocol: ILendingProtocol): protocol is IScallopProtocol {
  return protocol.name === "scallop";
}

/**
 * Build Scallop-specific deleverage transaction using direct moveCall
 * (matches success script pattern exactly)
 */
async function buildScallopDeleverageTransaction(
  tx: Transaction,
  params: DeleverageBuildParams,
  flashLoanClient: ScallopFlashLoanClient,
  estimate: DeleverageEstimate,
): Promise<void> {
  const { protocol, swapClient, userAddress, position } = params;

  if (!isScallopProtocol(protocol)) {
    throw new Error("Expected Scallop protocol adapter");
  }

  const supplyCoinType = position.collateral.coinType;
  const borrowCoinType = USDC_COIN_TYPE;
  const withdrawAmount = position.collateral.amount;

  // Get Scallop addresses
  const scallopAddresses = protocol.getAddresses();
  const coreAddresses = scallopAddresses.core;
  const borrowIncentiveAddresses = scallopAddresses.borrowIncentive;
  const veScaAddresses = scallopAddresses.vesca;

  // Get obligation info
  const obligations = await protocol.getObligations(userAddress);
  if (obligations.length === 0) {
    throw new Error("No obligation found for Scallop deleverage");
  }

  const obligationId = obligations[0].id;
  const obligationKeyId = obligations[0].keyId;
  const isLocked = obligations[0].locked;

  // Shared clock reference — reused across all moveCalls
  const clockRef = tx.sharedObjectRef({
    objectId: SUI_CLOCK_OBJECT_ID,
    mutable: false,
    initialSharedVersion: "1",
  });

  // Step 0: Unstake if locked
  if (isLocked) {
    tx.moveCall({
      target: `${borrowIncentiveAddresses.pkg}::user::unstake_v2`,
      arguments: [
        tx.object(borrowIncentiveAddresses.config),
        tx.object(borrowIncentiveAddresses.incentivePools),
        tx.object(borrowIncentiveAddresses.incentiveAccounts),
        tx.object(obligationKeyId),
        tx.object(obligationId),
        tx.object(veScaAddresses.subsTable),
        tx.object(veScaAddresses.subsWhitelist),
        clockRef,
      ],
    });
  }

  // Step 1: Flash loan USDC
  // Note: Scallop deleverage does NOT need explicit oracle refresh here.
  // Scallop's withdraw_collateral passes xOracle as argument and reads price inline.
  // Adding refreshOracles here causes Pyth tx.splitCoins(tx.gas) to conflict with
  // flash loan coin operations, resulting in InsufficientCoinBalance.
  const [loanCoin, receipt] = flashLoanClient.borrowFlashLoan(
    tx,
    estimate.flashLoanUsdc,
    "usdc",
  );

  // Step 4: Repay debt (direct moveCall)
  tx.moveCall({
    target: `lending@scallop/core::repay::repay`,
    typeArguments: [borrowCoinType],
    arguments: [
      tx.object(coreAddresses.version),
      tx.object(obligationId),
      tx.object(coreAddresses.market),
      loanCoin,
      clockRef,
    ],
  });

  // Step 5: Withdraw collateral (direct moveCall)
  const [withdrawnCoin] = tx.moveCall({
    target: `lending@scallop/core::withdraw_collateral::withdraw_collateral`,
    typeArguments: [supplyCoinType],
    arguments: [
      tx.object(coreAddresses.version),
      tx.object(obligationId),
      tx.object(obligationKeyId),
      tx.object(coreAddresses.market),
      tx.object(coreAddresses.coinDecimalsRegistry),
      tx.pure.u64(withdrawAmount),
      tx.object(coreAddresses.xOracle),
      clockRef,
    ],
  });

  // Step 6: Get swap quote and swap
  const { quote: bestQuote } = await findBestSwapQuote(
    swapClient,
    estimate.swapAmount.toString(),
    supplyCoinType,
    USDC_COIN_TYPE,
    `${position.collateral.symbol} \u2192 USDC`,
  );

  // Split coin for swap
  const [coinToSwap] = tx.splitCoins(withdrawnCoin, [estimate.swapAmount]);

  const swappedUsdc = await swapClient.swap(
    {
      quote: bestQuote,
      signer: userAddress,
      coinIn: coinToSwap,
      tx: tx,
    },
    DELEVERAGE_SLIPPAGE_BPS,
  );

  // Step 7: Repay flash loan
  // Sui SDK splitCoins/transferObjects require `any` casts for swap client return types
  const flashRepayCoins = tx.splitCoins(swappedUsdc as any, [estimate.totalRepayment]);
  flashLoanClient.repayFlashLoan(tx, flashRepayCoins, receipt, "usdc");

  // Step 8: Transfer remaining to user
  tx.transferObjects([withdrawnCoin as any, swappedUsdc as any], userAddress);
}

/**
 * Calculate deleverage estimates
 */
export async function calculateDeleverageEstimate(
  params: DeleverageBuildParams,
): Promise<DeleverageEstimate> {
  const { swapClient, position } = params;

  const borrowAmount = position.debt.amount;
  const supplyAmount = position.collateral.amount;
  const supplyCoinType = position.collateral.coinType;
  const supplyDecimals = position.collateral.decimals;

  // Flash loan with 1% buffer to cover interest accrual between position query and TX execution.
  // Navi uses RAY-scaled borrow indices that increase per second; 0.1% was insufficient.
  const flashLoanUsdc = (borrowAmount * 1001n) / 1000n;
  // Flash loan fee is currently 0 on-chain (verified 2026-04).
  // calculateFee() uses a hardcoded 0.05% rate — use 0n to match actual on-chain state.
  const flashLoanFee = 0n;
  const totalRepayment = flashLoanUsdc + flashLoanFee;

  // Get swap rate - use full collateral amount
  const withdrawAmount = supplyAmount; // Withdraw ALL collateral
  const { quote: fullQuote, amountOut: fullSwapOut } = await findBestSwapQuote(
    swapClient,
    withdrawAmount.toString(),
    supplyCoinType,
    USDC_COIN_TYPE,
    `${position.collateral.symbol} → USDC (estimate)`,
  );

  const fullSwapIn = BigInt(fullQuote.amountIn);

  if (fullSwapOut === 0n) {
    throw new Error(
      `Swap quote returned zero output for ${position.collateral.symbol} → USDC. Cannot calculate deleverage estimate.`,
    );
  }

  // Calculate optimal swap amount.
  // Buffer must exceed DELEVERAGE_SLIPPAGE_BPS to guarantee enough USDC after slippage.
  const targetUsdcOut = (totalRepayment * 110n) / 100n;
  const requiredSwapIn = (targetUsdcOut * fullSwapIn) / fullSwapOut;
  const actualSwapIn =
    requiredSwapIn > withdrawAmount ? withdrawAmount : requiredSwapIn;

  const keepCollateral = withdrawAmount - actualSwapIn;
  const estimatedUsdcProfit =
    fullSwapOut > totalRepayment
      ? (actualSwapIn * fullSwapOut) / fullSwapIn - totalRepayment
      : 0n;

  const supplyPrice = await getTokenPrice(supplyCoinType);
  const totalProfitUsd =
    (Number(keepCollateral) / Math.pow(10, supplyDecimals)) * supplyPrice +
    Number(estimatedUsdcProfit) / 1e6;

  return {
    flashLoanUsdc,
    flashLoanFee,
    totalRepayment,
    swapAmount: actualSwapIn,
    keepCollateral,
    estimatedUsdcProfit,
    totalProfitUsd,
  };
}

/**
 * Build deleverage transaction
 *
 * Flow:
 * 0. (Scallop only) Unstake obligation if locked
 * 1. Flash loan USDC (to repay debt)
 * 2. Refresh oracles
 * 3. Repay debt using flash loan
 * 4. Withdraw all collateral
 * 5. Swap partial collateral → USDC
 * 6. Repay flash loan
 * 7. Transfer remaining to user
 */
export async function buildDeleverageTransaction(
  tx: Transaction,
  params: DeleverageBuildParams,
): Promise<void> {
  const {
    protocol,
    flashLoanClient,
    swapClient,
    suiClient,
    userAddress,
    position,
  } = params;

  const supplyCoinType = position.collateral.coinType;
  const supplyAmount = position.collateral.amount;

  // Calculate estimates
  const estimate = await calculateDeleverageEstimate(params);

  // Scallop uses direct moveCall (like success script), other protocols use adapter
  if (isScallopProtocol(protocol)) {
    await buildScallopDeleverageTransaction(
      tx,
      params,
      flashLoanClient,
      estimate,
    );
    return;
  }

  // Generic implementation for other protocols (Suilend, Navi)
  // 1. Flash loan USDC first
  const [loanCoin, receipt] = flashLoanClient.borrowFlashLoan(
    tx,
    estimate.flashLoanUsdc,
    "usdc",
  );

  // 2. Refresh oracles after flash loan, before repay/withdraw
  // Navi deleverage: skipPyth=true — 7k swap 내부에서 Pyth updatePriceFeeds를 호출하므로
  // oracle refresh에서 Pyth를 호출하면 hot potato 충돌 발생.
  // update_single_price_v2만 호출하면 on-chain PriceInfoObject의
  // 기존 데이터(keeper 봇이 수초마다 갱신)를 읽어서 Navi oracle에 반영.
  // 성공 TX 참조: 39pxrewCR6fsGb2Zv9ejPJzfJbGMhfTNYdx2Hz8DZTU1
  // Navi SDK와 동일: stale feed만 Pyth 갱신 (대부분 0개 → Pyth 호출 없음).
  // 7k swap과 Pyth hot potato 충돌은 stale filtering으로 자연 회피.
  await protocol.refreshOracles(
    tx,
    [supplyCoinType, USDC_COIN_TYPE],
    userAddress,
  );

  // 3. Repay debt using flash loan
  await protocol.repay(tx, USDC_COIN_TYPE, loanCoin, userAddress);

  // 4. Withdraw ALL collateral
  const withdrawAmount = supplyAmount;
  const withdrawnCoin = await protocol.withdraw(
    tx,
    supplyCoinType,
    withdrawAmount.toString(),
    userAddress,
  );

  // 5. Get swap quote and swap
  const { quote: bestQuote2 } = await findBestSwapQuote(
    swapClient,
    estimate.swapAmount.toString(),
    supplyCoinType,
    USDC_COIN_TYPE,
    `${position.collateral.symbol} \u2192 USDC`,
  );

  // Split coin for swap
  const [coinToSwap] = tx.splitCoins(withdrawnCoin, [estimate.swapAmount]);

  const swappedUsdc = await swapClient.swap(
    {
      quote: bestQuote2,
      signer: userAddress,
      coinIn: coinToSwap,
      tx: tx,
    },
    DELEVERAGE_SLIPPAGE_BPS,
  );

  // 6. Repay flash loan
  // Sui SDK splitCoins/transferObjects require `any` casts for swap client return types
  const flashRepayCoins = tx.splitCoins(swappedUsdc as any, [estimate.totalRepayment]);
  flashLoanClient.repayFlashLoan(tx, flashRepayCoins, receipt, "usdc");

  // 7. Transfer remaining to user
  // Some protocols consume the repayment coin entirely, others return unused portion
  if (protocol.consumesRepaymentCoin) {
    // Protocol consumed loanCoin in repay(), don't transfer it
    tx.transferObjects([withdrawnCoin as any, swappedUsdc as any], userAddress);
  } else {
    // Protocol left remaining balance in loanCoin, transfer it
    tx.transferObjects([withdrawnCoin as any, swappedUsdc as any, loanCoin as any], userAddress);
  }
}
