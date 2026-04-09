/**
 * DeFi Dash SDK - Common Strategy Utilities
 *
 * Shared computation and lookup functions used by leverage/deleverage strategies.
 */

import { MetaAg } from "@7kprotocol/sdk-ts";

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
