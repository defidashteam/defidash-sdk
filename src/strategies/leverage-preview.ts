/**
 * DeFi Dash SDK - Leverage Preview
 *
 * Pure-calculation module for previewing a leveraged position without executing.
 */

import {
  LeveragePreview,
  PreviewLeverageDeps,
  PreviewLeverageParams,
  COIN_TYPES,
} from "../types";
import { ScallopFlashLoanClient } from "../protocols/scallop/flash-loan";
import { calculateLiquidationMetrics } from "../utils/calculations";
import { resolveLeverageInput } from "./common";

// ── Main function ────────────────────────────────────────────────────────────

/**
 * Calculate a full leverage-position preview.
 *
 * Includes risk params, APY breakdown, flash-loan fee (on-chain),
 * and swap slippage from a live 7k quote.
 */
export async function previewLeverage(
  params: PreviewLeverageParams,
  deps: PreviewLeverageDeps,
): Promise<LeveragePreview> {
  const { coinType, multiplier } = params;
  const { protocol, swapClient, suiClient } = deps;

  // ── Validate + resolve input ──────────────────────────────────────────────
  const resolved = await resolveLeverageInput(
    {
      coinType,
      depositAmount: params.depositAmount,
      depositValueUsd: params.depositValueUsd,
      multiplier,
    },
    protocol,
  );

  const { price, decimals } = resolved;
  const riskParams = await protocol.getAssetRiskParams(coinType);
  const depositAmountHuman = Number(resolved.depositAmount) / Math.pow(10, decimals);
  const initialEquityUsd = depositAmountHuman * price;

  // ── Flash loan calculation ─────────────────────────────────────────────────
  const flashLoanUsd = initialEquityUsd * (multiplier - 1);
  const flashLoanUsdc = BigInt(Math.ceil(flashLoanUsd * 1e6));

  const flashLoanFeeRate = await ScallopFlashLoanClient.fetchFlashLoanFeeRate(
    suiClient,
    COIN_TYPES.USDC,
  );
  const flashLoanFeeUsd = (Number(flashLoanUsdc) / 1e6) * flashLoanFeeRate;

  const totalPositionUsd = initialEquityUsd * multiplier;
  const debtUsd = flashLoanUsd + flashLoanFeeUsd;
  const ltvPercent = (debtUsd / totalPositionUsd) * 100;

  // ── Liquidation ────────────────────────────────────────────────────────────
  const totalCollateralAmount = depositAmountHuman * multiplier;
  const { liquidationPrice, priceDropBuffer } = calculateLiquidationMetrics(
    debtUsd,
    totalCollateralAmount,
    riskParams.liquidationThreshold,
    price,
  );

  // ── APY & Earnings ─────────────────────────────────────────────────────────
  const depositApy = await protocol.getAssetApy(coinType);

  const usdcCoinType = COIN_TYPES.USDC;
  const borrowApyData = await protocol.getAssetApy(usdcCoinType);

  const annualSupplyEarnings = totalPositionUsd * depositApy.totalSupplyApy;
  const annualBorrowCost = debtUsd * borrowApyData.borrowApy;
  const annualNetEarningsUsd = annualSupplyEarnings - annualBorrowCost;
  const netApy =
    initialEquityUsd > 0 ? annualNetEarningsUsd / initialEquityUsd : 0;

  // ── Swap slippage (7k quote) ───────────────────────────────────────────────
  let swapSlippagePct = 1.0;
  let effectiveMultiplier = multiplier;

  const swapQuotes = await swapClient.quote({
    amountIn: flashLoanUsdc.toString(),
    coinTypeIn: COIN_TYPES.USDC,
    coinTypeOut: coinType,
  });

  if (swapQuotes.length > 0) {
    const bestQuote = [...swapQuotes].sort(
      (a: any, b: any) => Number(b.amountOut) - Number(a.amountOut),
    )[0];

    const actualAmountOut =
      Number(bestQuote.amountOut) / Math.pow(10, decimals);
    const theoreticalAmountOut = Number(flashLoanUsdc) / 1e6 / price;

    if (theoreticalAmountOut > 0) {
      const slippageRatio =
        (theoreticalAmountOut - actualAmountOut) / theoreticalAmountOut;
      swapSlippagePct = Math.max(0, slippageRatio * 100);
    }

    const actualTotalToken = depositAmountHuman + actualAmountOut;
    effectiveMultiplier =
      actualAmountOut > 0 ? actualTotalToken / depositAmountHuman : multiplier;
  }

  return {
    initialEquityUsd,
    flashLoanUsdc,
    flashLoanFeeUsd,
    totalPositionUsd,
    debtUsd,
    effectiveMultiplier,
    maxMultiplier: riskParams.maxMultiplier,
    assetLtv: riskParams.ltv,
    ltvPercent,
    liquidationThreshold: riskParams.liquidationThreshold,
    liquidationPrice,
    priceDropBuffer,
    supplyApyBreakdown: {
      base: depositApy.supplyApy,
      reward: depositApy.rewardApy,
      total: depositApy.totalSupplyApy,
    },
    borrowApyBreakdown: {
      gross: borrowApyData.borrowApy + borrowApyData.borrowRewardApy,
      rebate: borrowApyData.borrowRewardApy,
      net: borrowApyData.borrowApy,
    },
    netApy,
    annualNetEarningsUsd,
    swapSlippagePct,
  };
}
