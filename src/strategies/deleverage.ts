/**
 * DeFi Dash SDK - Deleverage Strategy Builder
 *
 * Builds deleverage transactions to close leveraged positions
 */

import { Transaction } from "@mysten/sui/transactions";
import { getTokenPrice } from "@7kprotocol/sdk-ts";
import {
  DeleverageBuildParams,
  DeleverageEstimate,
  USDC_COIN_TYPE,
} from "../types";
import { findBestSwapQuote } from "./common";

/**
 * Slippage tolerance for deleverage swaps (basis points).
 */
const DELEVERAGE_SLIPPAGE_BPS = 50; // 0.5%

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

  // Flash loan with 0.1% buffer: debt is now accurately calculated using
  // market borrow index (stored_amount * market_index / obligation_index).
  // Buffer only covers interest accruing in the seconds between TX build and execution.
  // Excess USDC after repay is transferred back to user by the protocol's repay().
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

  // Calculate optimal swap amount using quote rate + slippage buffer.
  // Quote gives us the actual rate (fullSwapOut / fullSwapIn).
  // Add slippage margin so the swap output still covers totalRepayment.
  // targetUsdcOut = totalRepayment / (1 - slippage) ≈ totalRepayment * (10000 + bps) / 10000
  const targetUsdcOut = (totalRepayment * (10000n + BigInt(DELEVERAGE_SLIPPAGE_BPS))) / 10000n;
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
 * All protocols (Suilend, Navi, Scallop) use the same generic flow.
 * Protocol-specific logic (unstake, oracle format, etc.) is handled
 * by each adapter's methods.
 *
 * Flow:
 * 1. Flash loan USDC (to repay debt)
 * 2. Refresh oracles
 * 3. Repay debt using flash loan
 * 4. Withdraw all collateral (adapter auto-unstakes if needed)
 * 5. Swap partial collateral → USDC
 * 6. Repay flash loan
 * 7. Transfer remaining to user
 */
export async function buildDeleverageTransaction(
  tx: Transaction,
  params: DeleverageBuildParams,
): Promise<void> {
  // Reset per-TX adapter state (e.g., Scallop unstaked obligation tracking)
  params.protocol.prepareForTransaction?.();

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

  // 1. Flash loan USDC first
  const [loanCoin, receipt] = flashLoanClient.borrowFlashLoan(
    tx,
    estimate.flashLoanUsdc,
    "usdc",
  );

  // 2. Refresh oracles after flash loan, before repay/withdraw
  // Each adapter handles protocol-specific oracle logic:
  //   - Scallop: xOracle 3-step (request → pyth set_price → confirm)
  //   - Suilend: Pyth updatePriceFeeds + refresh_reserve_price
  //   - Navi: stale-filtered Pyth + update_single_price_v2
  await protocol.refreshOracles(
    tx,
    [supplyCoinType, USDC_COIN_TYPE],
    userAddress,
  );

  // 3. Repay debt using flash loan
  // Scallop adapter auto-unstakes locked obligations before repay.
  await protocol.repay(tx, USDC_COIN_TYPE, loanCoin, userAddress);

  // 4. Withdraw ALL collateral
  // Scallop adapter auto-unstakes (with dedup) before withdraw.
  const withdrawAmount = supplyAmount;
  const withdrawnCoin = await protocol.withdraw(
    tx,
    supplyCoinType,
    withdrawAmount.toString(),
    userAddress,
  );

  // 5. Get swap quote and swap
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

  // 6. Repay flash loan
  // Sui SDK splitCoins/transferObjects require `any` casts for swap client return types
  const flashRepayCoins = tx.splitCoins(swappedUsdc as any, [
    estimate.totalRepayment,
  ]);
  flashLoanClient.repayFlashLoan(tx, flashRepayCoins, receipt, "usdc");

  // 7. Transfer remaining to user
  // Some protocols consume the repayment coin entirely, others return unused portion
  if (protocol.consumesRepaymentCoin) {
    // Protocol consumed loanCoin in repay(), don't transfer it
    tx.transferObjects([withdrawnCoin as any, swappedUsdc as any], userAddress);
  } else {
    // Protocol left remaining balance in loanCoin, transfer it
    tx.transferObjects(
      [withdrawnCoin as any, swappedUsdc as any, loanCoin as any],
      userAddress,
    );
  }
}
