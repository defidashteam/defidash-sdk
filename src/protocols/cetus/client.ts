/**
 * Cetus Direct moveCall Swap Client
 *
 * Bypasses 7k aggregator. Calls `@cetuspackages/integrate::router::swap`
 * directly against a single Cetus CLMM pool.
 *
 * Why not 7k:
 *   - 7k's settle::settle claws back positive slippage and enforces
 *     `amount_out_min` — dust swaps (<$10) drift 10–15% below quote
 *     and abort. Direct pool swap has no settle layer, just sqrt price
 *     limit + pool-level fees.
 *   - No Pyth hot-potato conflict with oracle refresh in the same PTB
 *     (Cetus CLMM does not call updatePriceFeeds internally).
 *
 * Package resolution:
 *   `@cetuspackages/integrate` is resolved by the global MVR plugin
 *   registered in src/sdk.ts. No hardcoded package IDs.
 *
 * Move signature (from tmp/cetus/sdk/packages/clmm/src/utils/swapUtils.ts):
 *
 *   public fun swap<CoinA, CoinB>(
 *       config: &GlobalConfig,
 *       pool: &mut Pool<CoinA, CoinB>,
 *       coin_a: Coin<CoinA>,
 *       coin_b: Coin<CoinB>,
 *       a2b: bool,
 *       by_amount_in: bool,
 *       amount: u64,
 *       sqrt_price_limit: u128,
 *       use_coin_value: bool,   // always false
 *       clock: &Clock,
 *   ): (Coin<CoinA>, Coin<CoinB>)
 */

import {
  Transaction,
  TransactionObjectArgument,
} from "@mysten/sui/transactions";
import { normalizeCoinType } from "../../utils";
import { CLOCK_OBJECT_ID } from "../../shared/constants";
import {
  CETUS_CLMM_GLOBAL_CONFIG,
  findUsdcPool,
  USDC_COIN_TYPE,
} from "./addresses";

/** MVR (Move Registry) name for Cetus integrate package */
const CETUS_INTEGRATE_MVR = "@cetuspackages/integrate";

/**
 * sqrt price limits for CLMM swaps.
 * - a2b (token A → B): price drops, use MIN limit
 * - b2a (token B → A): price rises, use MAX limit
 *
 * Source: tmp/cetus/sdk/packages/common-sdk (MIN_SQRT_PRICE / MAX_SQRT_PRICE)
 * and tmp/cetus/sdk/packages/clmm/src/utils/swapUtils.ts#getDefaultSqrtPriceLimit.
 */
const MIN_SQRT_PRICE = "4295048016";
const MAX_SQRT_PRICE = "79226673515401279992447579055";

export interface CetusSwapResult {
  /** The output coin (the "to" side). Use as an input in follow-up moveCalls. */
  coinOut: TransactionObjectArgument;
  /** Leftover input coin (may be zero after full-input swap). Transfer or merge. */
  coinInRemainder: TransactionObjectArgument;
}

export interface CetusSwapParams {
  /** Coin type being swapped in (e.g., collateral) */
  coinTypeIn: string;
  /** Coin type being swapped out (e.g., USDC) */
  coinTypeOut: string;
  /** Input coin (Coin<CoinTypeIn>) — already split to the desired amount */
  coinIn: TransactionObjectArgument;
  /**
   * Amount in raw base units. Must match `coin::value(coinIn)` for a
   * full-input swap; serves only as `amount` arg to `router::swap`.
   */
  amountIn: bigint;
}

/**
 * Direct Cetus CLMM swap via `integrate::router::swap`.
 *
 * Appends a single moveCall to `tx` and returns the output coin so the
 * caller can chain it (e.g., into flash loan repayment).
 *
 * The pool is auto-selected from the pre-resolved map in `addresses.ts`.
 * If no pool is mapped for the (coinIn, coinOut) pair, this throws at
 * build time (before tx.build) with a clear message.
 */
export function cetusSwap(
  tx: Transaction,
  params: CetusSwapParams,
): CetusSwapResult {
  const { coinTypeIn, coinTypeOut, coinIn, amountIn } = params;

  const normalizedIn = normalizeCoinType(coinTypeIn);
  const normalizedOut = normalizeCoinType(coinTypeOut);
  const normalizedUsdc = normalizeCoinType(USDC_COIN_TYPE);

  // Current map only covers USDC pairs. Reject other directions explicitly.
  if (normalizedIn !== normalizedUsdc && normalizedOut !== normalizedUsdc) {
    throw new Error(
      `cetusSwap currently requires USDC on one side (got ${coinTypeIn} → ${coinTypeOut})`,
    );
  }

  // Find pool and determine swap direction.
  const nonUsdcCoin =
    normalizedIn === normalizedUsdc ? coinTypeOut : coinTypeIn;
  const { pool, coinIsA } = findUsdcPool(nonUsdcCoin);

  // a2b = true means we swap pool.coinTypeA → pool.coinTypeB.
  // If our input coin type matches pool.coinTypeA, then a2b=true.
  const inputIsA = normalizeCoinType(coinTypeIn) === normalizeCoinType(pool.coinTypeA);
  const a2b = inputIsA;

  // The non-input side must be a zero-balance coin of that type.
  const zeroCoinType = a2b ? pool.coinTypeB : pool.coinTypeA;
  const [zeroBalance] = tx.moveCall({
    target: "0x2::balance::zero",
    typeArguments: [zeroCoinType],
  });
  const [zeroCoinB] = tx.moveCall({
    target: "0x2::coin::from_balance",
    typeArguments: [zeroCoinType],
    arguments: [zeroBalance],
  });

  const coinA = a2b ? coinIn : (zeroCoinB as TransactionObjectArgument);
  const coinBArg = a2b ? (zeroCoinB as TransactionObjectArgument) : coinIn;

  const sqrtPriceLimit = a2b ? MIN_SQRT_PRICE : MAX_SQRT_PRICE;

  const [outCoinA, outCoinB] = tx.moveCall({
    target: `${CETUS_INTEGRATE_MVR}::router::swap`,
    typeArguments: [pool.coinTypeA, pool.coinTypeB],
    arguments: [
      tx.object(CETUS_CLMM_GLOBAL_CONFIG),
      tx.object(pool.poolId),
      coinA,
      coinBArg,
      tx.pure.bool(a2b),
      tx.pure.bool(true), // by_amount_in (always true for our use case)
      tx.pure.u64(amountIn),
      tx.pure.u128(sqrtPriceLimit),
      tx.pure.bool(false), // use_coin_value
      tx.object(CLOCK_OBJECT_ID),
    ],
  });

  // When a2b: coinA is the residual input side, coinB is the output.
  // When b2a: coinB is the residual input side, coinA is the output.
  return a2b
    ? { coinOut: outCoinB as TransactionObjectArgument, coinInRemainder: outCoinA as TransactionObjectArgument }
    : { coinOut: outCoinA as TransactionObjectArgument, coinInRemainder: outCoinB as TransactionObjectArgument };
}

/**
 * Preview the output of a Cetus swap via devInspect (off-chain simulation).
 *
 * Uses `@cetuspackages/integrate::fetcher_script::calculate_swap_result`,
 * which emits a `CalculatedSwapResultEvent` with amount_in / amount_out / fee_amount.
 *
 * Returns estimated `amount_out` in raw base units of the output coin.
 */
export async function cetusPreviewSwap(
  suiClient: import("@mysten/sui/client").SuiClient,
  params: {
    coinTypeIn: string;
    coinTypeOut: string;
    amountIn: bigint;
    senderForSimulation: string;
  },
): Promise<bigint> {
  const { coinTypeIn, coinTypeOut, amountIn, senderForSimulation } = params;

  const normalizedIn = normalizeCoinType(coinTypeIn);
  const normalizedUsdc = normalizeCoinType(USDC_COIN_TYPE);
  const nonUsdcCoin = normalizedIn === normalizedUsdc ? coinTypeOut : coinTypeIn;
  const { pool } = findUsdcPool(nonUsdcCoin);

  const inputIsA =
    normalizeCoinType(coinTypeIn) === normalizeCoinType(pool.coinTypeA);
  const a2b = inputIsA;

  const tx = new Transaction();
  tx.setSender(senderForSimulation);

  tx.moveCall({
    target: `${CETUS_INTEGRATE_MVR}::fetcher_script::calculate_swap_result`,
    typeArguments: [pool.coinTypeA, pool.coinTypeB],
    arguments: [
      tx.object(pool.poolId),
      tx.pure.bool(a2b),
      tx.pure.bool(true), // by_amount_in
      tx.pure.u64(amountIn),
    ],
  });

  const result = await suiClient.devInspectTransactionBlock({
    transactionBlock: tx,
    sender: senderForSimulation,
  });

  if (result.error) {
    throw new Error(
      `Cetus preview swap devInspect failed for ${pool.label}: ${result.error}`,
    );
  }

  const event = (result.events ?? []).find((e) =>
    e.type.endsWith("::CalculatedSwapResultEvent"),
  );
  if (!event) {
    throw new Error(
      `Cetus preview: no CalculatedSwapResultEvent emitted for ${pool.label}`,
    );
  }
  const data: any = (event.parsedJson as any)?.data;
  const amountOutStr = data?.amount_out;
  if (amountOutStr == null) {
    throw new Error(
      `Cetus preview: event missing amount_out for ${pool.label}`,
    );
  }
  return BigInt(amountOutStr);
}
