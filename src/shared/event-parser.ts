/**
 * TX Event Parser — leverage/deleverage TX의 이벤트에서 실제 amount 추출
 *
 * Move contract가 emit하는 event로 실제 deposit/borrow 양을 검증.
 * getPosition() 결과의 cross-validation에 사용.
 */

import { SuiClient } from "@mysten/sui/client";

export interface LeverageEventData {
  /** Actual deposit amount from event (native units) */
  depositAmount?: bigint;
  /** Actual borrow amount from event (native units) */
  borrowAmount?: bigint;
  /** Deposit coin type from event */
  depositCoinType?: string;
  /** Borrow coin type from event */
  borrowCoinType?: string;
  /** All raw events for debugging */
  rawEvents: any[];
}

/**
 * Parse leverage/deleverage TX events to extract actual on-chain amounts.
 *
 * Supports:
 * - Suilend: MintEvent (liquidity_amount), BorrowEvent (liquidity_amount)
 * - Navi: DepositEvent (amount), BorrowEvent (amount)
 * - Scallop: CollateralDepositEvent (deposit_amount), BorrowEventV3 (amount)
 */
export async function parseLeverageEvents(
  suiClient: SuiClient,
  txDigest: string,
): Promise<LeverageEventData> {
  const tx = await suiClient.getTransactionBlock({
    digest: txDigest,
    options: { showEvents: true },
  });

  const events = tx.events ?? [];
  const result: LeverageEventData = { rawEvents: events };

  for (const event of events) {
    const type = event.type ?? "";
    const json = event.parsedJson as any;
    if (!json) continue;

    // ── Suilend ──
    // MintEvent: deposit liquidity → ctoken
    if (type.includes("::lending_market::MintEvent")) {
      result.depositAmount = BigInt(json.liquidity_amount ?? "0");
      result.depositCoinType = json.coin_type?.name
        ? `0x${json.coin_type.name}`
        : undefined;
    }
    // BorrowEvent: borrow from obligation
    if (type.includes("::lending_market::BorrowEvent")) {
      result.borrowAmount = BigInt(json.liquidity_amount ?? "0");
      result.borrowCoinType = json.coin_type?.name
        ? `0x${json.coin_type.name}`
        : undefined;
    }

    // ── Navi ──
    // DepositEvent: deposit to pool
    if (type.includes("::lending::DepositEvent")) {
      result.depositAmount = BigInt(json.amount ?? "0");
    }
    // BorrowEvent: borrow from pool
    if (type.includes("::lending::BorrowEvent")) {
      result.borrowAmount = BigInt(json.amount ?? "0");
    }

    // ── Scallop ──
    // CollateralDepositEvent
    if (type.includes("::deposit_collateral::CollateralDepositEvent")) {
      result.depositAmount = BigInt(json.deposit_amount ?? "0");
      result.depositCoinType = json.deposit_asset?.name
        ? `0x${json.deposit_asset.name}`
        : undefined;
    }
    // BorrowEventV3
    if (type.includes("::borrow::BorrowEventV3")) {
      result.borrowAmount = BigInt(json.amount ?? "0");
      result.borrowCoinType = json.asset?.name
        ? `0x${json.asset.name}`
        : undefined;
    }
  }

  return result;
}
