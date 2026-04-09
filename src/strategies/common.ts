/**
 * DeFi Dash SDK - Common Strategy Utilities
 *
 * Shared computation and lookup functions used by leverage/deleverage strategies.
 */

import { MetaAg, getTokenPrice } from "@7kprotocol/sdk-ts";
import { ILendingProtocol } from "../types";
import { parseUnits, getDecimals } from "../utils";
import { InvalidParameterError } from "../utils/errors";

/**
 * Buffer multiplier for borrow interest that accrues immediately.
 * Applied to the flash loan repayment amount to ensure we borrow enough.
 */
export const BORROW_FEE_BUFFER = 1.005;

// ── Swap-quote helper ────────────────────────────────────────────────────────

export interface BestSwapQuote {
  quote: any;
  amountOut: bigint;
}

/**
 * Fetch swap quotes and return the best (highest amountOut).
 *
 * @throws if no valid quotes are returned
 */
export async function findBestSwapQuote(
  swapClient: MetaAg,
  amountIn: string,
  coinTypeIn: string,
  coinTypeOut: string,
  label?: string,
): Promise<BestSwapQuote> {
  let quotes: any[];
  try {
    quotes = await swapClient.quote({
      amountIn,
      coinTypeIn,
      coinTypeOut,
    });
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    throw new Error(
      `Swap quote failed${label ? ` for ${label}` : ""}: ${msg}`,
    );
  }

  if (quotes.length === 0) {
    throw new Error(
      `No swap quotes found${label ? ` for ${label}` : ""}`,
    );
  }

  // Filter out quotes with zero output (invalid routes)
  const validQuotes = quotes.filter(
    (q: any) => BigInt(q.amountOut) > 0n,
  );

  if (validQuotes.length === 0) {
    throw new Error(
      `All swap quotes returned zero output${label ? ` for ${label}` : ""}`,
    );
  }

  const best = [...validQuotes].sort(
    (a: any, b: any) => Number(b.amountOut) - Number(a.amountOut),
  )[0];

  return { quote: best, amountOut: BigInt(best.amountOut) };
}

// ── Leverage input resolver ─────────────────────────────────────────────────

export interface ResolveLeverageInput {
  coinType: string;
  depositAmount?: string;
  depositValueUsd?: number;
  multiplier: number;
}

export interface ResolvedLeverageInput {
  depositCoinType: string;
  depositAmount: bigint;
  multiplier: number;
  /** Current asset price (cached from resolution) */
  price: number;
  decimals: number;
}

/**
 * Validate and resolve leverage input parameters.
 *
 * Handles:
 * - depositAmount vs depositValueUsd mutual exclusion
 * - USD → token amount conversion
 * - Multiplier validation against protocol risk params
 * - parseUnits + positivity check
 */
export async function resolveLeverageInput(
  params: ResolveLeverageInput,
  protocol: ILendingProtocol,
): Promise<ResolvedLeverageInput> {
  const { coinType, multiplier } = params;

  // Validate exactly one of depositAmount or depositValueUsd
  const hasAmount = params.depositAmount != null;
  const hasValueUsd = params.depositValueUsd != null;
  if (!hasAmount && !hasValueUsd) {
    throw new InvalidParameterError(
      "Either depositAmount or depositValueUsd must be provided",
    );
  }
  if (hasAmount && hasValueUsd) {
    throw new InvalidParameterError(
      "Cannot provide both depositAmount and depositValueUsd. Choose one.",
    );
  }

  // Validate multiplier
  if (multiplier <= 1) {
    throw new InvalidParameterError(
      `Multiplier must be greater than 1 (got ${multiplier})`,
    );
  }

  const riskParams = await protocol.getAssetRiskParams(coinType);
  if (multiplier > riskParams.maxMultiplier) {
    throw new InvalidParameterError(
      `Multiplier ${multiplier}x exceeds protocol max ${riskParams.maxMultiplier.toFixed(2)}x (LTV ${(riskParams.ltv * 100).toFixed(0)}%)`,
    );
  }

  // Resolve deposit amount
  const decimals = getDecimals(coinType);
  const price = await getTokenPrice(coinType);
  let depositAmountStr: string;

  if (hasValueUsd) {
    if (params.depositValueUsd! <= 0) {
      throw new InvalidParameterError("depositValueUsd must be positive");
    }
    const amountInToken = params.depositValueUsd! / price;
    depositAmountStr = amountInToken.toFixed(decimals);
  } else {
    depositAmountStr = params.depositAmount!;
  }

  const depositAmount = parseUnits(depositAmountStr, decimals);
  if (depositAmount <= 0n) {
    throw new InvalidParameterError("depositAmount must be positive");
  }

  return {
    depositCoinType: coinType,
    depositAmount,
    multiplier,
    price,
    decimals,
  };
}
