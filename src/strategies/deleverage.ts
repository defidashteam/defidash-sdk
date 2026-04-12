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
import { cetusSwap, cetusPreviewSwap } from "../protocols/cetus/client";

/**
 * Buffer over `totalRepayment` when sizing the collateral → USDC swap.
 *
 * With direct Cetus CLMM swap, there is no aggregator settle/slippage
 * layer — the output is just pool-level fee + price impact. A small
 * buffer still covers price impact between estimate time and execution.
 * Excess USDC after flash loan repay is returned to the user.
 */
const DELEVERAGE_TARGET_BUFFER_BPS = 500; // 5%

/**
 * Calculate deleverage estimates
 */
export async function calculateDeleverageEstimate(
  params: DeleverageBuildParams,
): Promise<DeleverageEstimate> {
  const { suiClient, userAddress, position } = params;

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
  const flashLoanFee = 0n;
  const totalRepayment = flashLoanUsdc + flashLoanFee;

  // Get swap rate via Cetus CLMM preview (direct pool, no aggregator).
  const withdrawAmount = supplyAmount; // Withdraw ALL collateral
  const fullSwapOut = await cetusPreviewSwap(suiClient, {
    coinTypeIn: supplyCoinType,
    coinTypeOut: USDC_COIN_TYPE,
    amountIn: withdrawAmount,
    senderForSimulation: userAddress,
  });

  if (fullSwapOut === 0n) {
    throw new Error(
      `Cetus preview returned zero output for ${position.collateral.symbol} → USDC. Pool may lack liquidity.`,
    );
  }

  // Calculate optimal swap amount using preview rate + small headroom.
  const targetUsdcOut =
    (totalRepayment * (10000n + BigInt(DELEVERAGE_TARGET_BUFFER_BPS))) / 10000n;
  const requiredSwapIn = (targetUsdcOut * withdrawAmount) / fullSwapOut;
  const actualSwapIn =
    requiredSwapIn > withdrawAmount ? withdrawAmount : requiredSwapIn;

  const keepCollateral = withdrawAmount - actualSwapIn;
  const estimatedUsdcProfit =
    fullSwapOut > totalRepayment
      ? (actualSwapIn * fullSwapOut) / withdrawAmount - totalRepayment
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

  const { protocol, flashLoanClient, userAddress, position } = params;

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

  // 5. Split collateral and swap via Cetus CLMM direct (no 7k aggregator).
  //    cetusSwap returns { coinOut, coinInRemainder } — both are already
  //    valid Coin<T> handles we can chain into follow-up moveCalls.
  const [coinToSwap] = tx.splitCoins(withdrawnCoin, [estimate.swapAmount]);

  const { coinOut: swappedUsdc, coinInRemainder: leftoverCollateral } =
    cetusSwap(tx, {
      coinTypeIn: supplyCoinType,
      coinTypeOut: USDC_COIN_TYPE,
      coinIn: coinToSwap as any,
      amountIn: estimate.swapAmount,
    });

  // 6. Repay flash loan
  const flashRepayCoins = tx.splitCoins(swappedUsdc as any, [
    estimate.totalRepayment,
  ]);
  flashLoanClient.repayFlashLoan(tx, flashRepayCoins, receipt, "usdc");

  // 7. Transfer remaining to user
  //    - withdrawnCoin: unswapped portion of collateral (keepCollateral)
  //    - leftoverCollateral: residual from cetusSwap (should be zero for
  //      by_amount_in=true, but may be dust in rare cases)
  //    - swappedUsdc: USDC minus flash repay
  //    - loanCoin: only if protocol returned remaining balance
  const residuals: any[] = [
    withdrawnCoin as any,
    leftoverCollateral as any,
    swappedUsdc as any,
  ];
  if (!protocol.consumesRepaymentCoin) {
    residuals.push(loanCoin as any);
  }
  tx.transferObjects(residuals, userAddress);
}
