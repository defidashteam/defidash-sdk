/**
 * Suilend Direct moveCall Client
 *
 * @suilend/sdk를 대체하여 직접 moveCall을 구성한다.
 *
 * Move Contract 호출 체인:
 *   이 클라이언트 → lending_market 모듈
 *     deposit: deposit_liquidity_and_mint_ctokens + deposit_ctokens_into_obligation
 *     borrow:  borrow_request + fulfill_liquidity_request
 *     withdraw: withdraw_ctokens + redeem + fulfill_liquidity_request
 *     repay:   repay
 *
 * SUI 특수 처리:
 *   deposit 후 rebalance_staker
 *   borrow/withdraw 시 unstake_sui_from_staker
 *
 * 참조:
 *   node_modules/@suilend/sdk/client.js — 원본 SDK moveCall 조립 로직
 *   tmp/suilend/contract/contracts/suilend/sources/lending_market.move — Move 시그니처
 */

import { Transaction } from "@mysten/sui/transactions";
import {
  SuiPriceServiceConnection,
  SuiPythClient,
} from "@pythnetwork/pyth-sui-js";
import { SuiClient } from "@mysten/sui/client";
import {
  SUI_CLOCK_OBJECT_ID,
  SUI_SYSTEM_STATE_OBJECT_ID,
} from "@mysten/sui/utils";
import { normalizeCoinType } from "../../utils";
import {
  getOwnedObjectsByType,
  getObjectFields,
} from "../../shared/rpc-helpers";
import type { SuilendCoreIds } from "./addresses";
import { PYTH_STATE_ID, WORMHOLE_STATE_ID, WAD } from "../../shared/constants";

/** MVR (Move Registry) name for Suilend core package */
const SUILEND_MVR = "@suilend/core";

function isSui(coinType: string): boolean {
  return normalizeCoinType(coinType).endsWith("::sui::SUI");
}

// ── Reserve Index ────────────────────────────────────────────────────────────

interface ReserveInfo {
  arrayIndex: bigint;
  coinType: string;
  priceIdentifier: string; // Pyth price feed hex
  pythPriceInfoObjectId: string; // on-chain PriceInfoObject ID (for refresh_reserve_price)
  /** Raw on-chain config (openLtvPct, closeLtvPct, liquidationBonusBps 등) */
  config: any;
  /** Raw on-chain reserve fields for APY calculation */
  mintDecimals: number;
  availableAmount: string; // u64
  borrowedAmount: string; // Decimal (WAD-scaled)
  unclaimedSpreadFees: string; // Decimal (WAD-scaled)
  ctokenSupply: string; // u64
}

// ── Client ───────────────────────────────────────────────────────────────────

export class SuilendDirectClient {
  private ids: SuilendCoreIds;
  private suiClient: SuiClient;
  private reserves: ReserveInfo[] = [];

  constructor(ids: SuilendCoreIds, suiClient: SuiClient) {
    this.ids = ids;
    this.suiClient = suiClient;
  }

  /**
   * LendingMarket에서 reserves 배열을 fetch하여 coinType → arrayIndex 매핑 구축.
   * init 시 1번 호출.
   */
  async loadReserves(): Promise<void> {
    const obj = await this.suiClient.getObject({
      id: this.ids.lendingMarketId,
      options: { showContent: true },
    });
    const fields = (obj.data?.content as any)?.fields;
    const reservesArr = fields?.reserves ?? [];

    // Step 1: Parse reserve data
    const parsedReserves = reservesArr.map((r: any, index: number) => {
      const rFields = r?.fields;
      const coinType = normalizeCoinType(
        rFields?.coin_type?.fields?.name ?? "",
      );
      // priceIdentifier: reserve.price_identifier.fields.bytes (reserve 최상위 필드)
      const priceIdBytes = rFields?.price_identifier?.fields?.bytes;
      let priceIdentifier = "";
      if (priceIdBytes && Array.isArray(priceIdBytes)) {
        priceIdentifier =
          "0x" +
          priceIdBytes
            .map((b: number) => b.toString(16).padStart(2, "0"))
            .join("");
      } else if (typeof priceIdBytes === "string") {
        priceIdentifier = priceIdBytes.startsWith("0x")
          ? priceIdBytes
          : `0x${priceIdBytes}`;
      }

      // config: reserve.config.element.fields (openLtvPct, closeLtvPct, etc.)
      const configFields =
        rFields?.config?.fields?.element?.fields ??
        rFields?.config?.fields ??
        {};

      // Raw reserve fields for APY calculation
      const mintDecimals = Number(rFields?.mint_decimals ?? 9);
      const availableAmount = rFields?.available_amount ?? "0";
      const borrowedAmountValue =
        rFields?.borrowed_amount?.fields?.value ?? "0";
      const unclaimedSpreadFeesValue =
        rFields?.unclaimed_spread_fees?.fields?.value ?? "0";
      const ctokenSupply = rFields?.ctoken_supply ?? "0";

      return {
        arrayIndex: BigInt(index),
        coinType,
        priceIdentifier,
        pythPriceInfoObjectId: "", // Step 2에서 채움
        config: configFields,
        mintDecimals,
        availableAmount: String(availableAmount),
        borrowedAmount: String(borrowedAmountValue),
        unclaimedSpreadFees: String(unclaimedSpreadFeesValue),
        ctokenSupply: String(ctokenSupply),
      };
    });

    // Step 2: Pyth PriceInfoObject ID 조회 (batch)
    // refresh_reserve_price에 필요한 on-chain PriceInfoObject 주소를 캐시.
    const pythClient = new SuiPythClient(
      this.suiClient as any,
      PYTH_STATE_ID,
      WORMHOLE_STATE_ID,
    );

    await Promise.all(
      parsedReserves.map(async (reserve: ReserveInfo) => {
        if (!reserve.priceIdentifier) return;
        try {
          const objectId = await pythClient.getPriceFeedObjectId(
            reserve.priceIdentifier,
          );
          if (objectId) {
            reserve.pythPriceInfoObjectId = objectId;
          }
        } catch {
          // 개별 feed 실패는 무시 — refreshOracles에서 스킵됨
        }
      }),
    );

    this.reserves = parsedReserves;
  }

  private findReserveArrayIndex(coinType: string): bigint {
    const normalized = normalizeCoinType(coinType);
    const reserve = this.reserves.find((r) => r.coinType === normalized);
    if (!reserve) {
      throw new Error(`Suilend: reserve not found for ${coinType}`);
    }
    return reserve.arrayIndex;
  }

  private findReserve(coinType: string): ReserveInfo {
    const normalized = normalizeCoinType(coinType);
    const reserve = this.reserves.find((r) => r.coinType === normalized);
    if (!reserve) {
      throw new Error(`Suilend: reserve not found for ${coinType}`);
    }
    return reserve;
  }

  // ── Create Obligation ──────────────────────────────────────────────────

  createObligation(tx: Transaction): any {
    return tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::create_obligation`,
      typeArguments: [this.ids.lendingMarketType],
      arguments: [tx.object(this.ids.lendingMarketId)],
    });
  }

  // ── Deposit ────────────────────────────────────────────────────────────
  // 2-step: mint cTokens → deposit cTokens into obligation
  // SUI: + rebalance_staker

  deposit(
    tx: Transaction,
    coin: any,
    coinType: string,
    obligationOwnerCap: any,
  ): void {
    const idx = this.findReserveArrayIndex(coinType);
    const mt = this.ids.lendingMarketType;
    const mk = this.ids.lendingMarketId;
    // Step 1: deposit_liquidity_and_mint_ctokens
    const [ctokens] = tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::deposit_liquidity_and_mint_ctokens`,
      typeArguments: [mt, coinType],
      arguments: [
        tx.object(mk),
        tx.pure.u64(idx),
        tx.object(SUI_CLOCK_OBJECT_ID),
        typeof coin === "string" ? tx.object(coin) : coin,
      ],
    });

    // Step 2: deposit_ctokens_into_obligation
    tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::deposit_ctokens_into_obligation`,
      typeArguments: [mt, coinType],
      arguments: [
        tx.object(mk),
        tx.pure.u64(idx),
        typeof obligationOwnerCap === "string"
          ? tx.object(obligationOwnerCap)
          : obligationOwnerCap,
        tx.object(SUI_CLOCK_OBJECT_ID),
        ctokens,
      ],
    });

    // SUI: rebalance staker
    if (isSui(coinType)) {
      tx.moveCall({
        target: `${SUILEND_MVR}::lending_market::rebalance_staker`,
        typeArguments: [mt],
        arguments: [
          tx.object(mk),
          tx.pure.u64(idx),
          tx.object(SUI_SYSTEM_STATE_OBJECT_ID),
        ],
      });
    }
  }

  // ── Borrow ─────────────────────────────────────────────────────────────
  // 2-step: borrow_request → (SUI: unstake) → fulfill_liquidity_request

  borrow(
    tx: Transaction,
    coinType: string,
    amount: bigint,
    obligationOwnerCap: any,
  ): any {
    const idx = this.findReserveArrayIndex(coinType);
    const mt = this.ids.lendingMarketType;
    const mk = this.ids.lendingMarketId;
    const [liquidityRequest] = tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::borrow_request`,
      typeArguments: [mt, coinType],
      arguments: [
        tx.object(mk),
        tx.pure.u64(idx),
        typeof obligationOwnerCap === "string"
          ? tx.object(obligationOwnerCap)
          : obligationOwnerCap,
        tx.object(SUI_CLOCK_OBJECT_ID),
        tx.pure.u64(amount),
      ],
    });

    if (isSui(coinType)) {
      tx.moveCall({
        target: `${SUILEND_MVR}::lending_market::unstake_sui_from_staker`,
        typeArguments: [mt],
        arguments: [
          tx.object(mk),
          tx.pure.u64(idx),
          liquidityRequest,
          tx.object(SUI_SYSTEM_STATE_OBJECT_ID),
        ],
      });
    }

    return tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::fulfill_liquidity_request`,
      typeArguments: [mt, coinType],
      arguments: [tx.object(mk), tx.pure.u64(idx), liquidityRequest],
    });
  }

  // ── Repay ──────────────────────────────────────────────────────────────

  repay(
    tx: Transaction,
    coinType: string,
    coin: any,
    obligationId: string,
  ): void {
    const idx = this.findReserveArrayIndex(coinType);
    tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::repay`,
      typeArguments: [this.ids.lendingMarketType, coinType],
      arguments: [
        tx.object(this.ids.lendingMarketId),
        tx.pure.u64(idx),
        tx.pure.id(obligationId),
        tx.object(SUI_CLOCK_OBJECT_ID),
        typeof coin === "string" ? tx.object(coin) : coin,
      ],
    });
  }

  // ── Withdraw ───────────────────────────────────────────────────────────
  // withdraw_ctokens → option::none → redeem + fulfill

  withdraw(
    tx: Transaction,
    coinType: string,
    amount: bigint,
    obligationOwnerCap: any,
  ): any {
    const idx = this.findReserveArrayIndex(coinType);
    const mt = this.ids.lendingMarketType;
    const mk = this.ids.lendingMarketId;
    const pkg = this.ids.packageId;

    // withdraw_ctokens
    const [ctokens] = tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::withdraw_ctokens`,
      typeArguments: [mt, coinType],
      arguments: [
        tx.object(mk),
        tx.pure.u64(idx),
        typeof obligationOwnerCap === "string"
          ? tx.object(obligationOwnerCap)
          : obligationOwnerCap,
        tx.object(SUI_CLOCK_OBJECT_ID),
        tx.pure.u64(amount),
      ],
    });

    // RateLimiterExemption = option::none
    const [exemption] = tx.moveCall({
      target: "0x1::option::none",
      typeArguments: [
        `${pkg}::lending_market::RateLimiterExemption<${mt}, ${coinType}>`,
      ],
      arguments: [],
    });

    // redeem_ctokens_and_withdraw_liquidity_request
    const [liquidityRequest] = tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::redeem_ctokens_and_withdraw_liquidity_request`,
      typeArguments: [mt, coinType],
      arguments: [
        tx.object(mk),
        tx.pure.u64(idx),
        tx.object(SUI_CLOCK_OBJECT_ID),
        ctokens,
        exemption,
      ],
    });

    // SUI: unstake
    if (isSui(coinType)) {
      tx.moveCall({
        target: `${SUILEND_MVR}::lending_market::unstake_sui_from_staker`,
        typeArguments: [mt],
        arguments: [
          tx.object(mk),
          tx.pure.u64(idx),
          liquidityRequest,
          tx.object(SUI_SYSTEM_STATE_OBJECT_ID),
        ],
      });
    }

    // fulfill
    return tx.moveCall({
      target: `${SUILEND_MVR}::lending_market::fulfill_liquidity_request`,
      typeArguments: [mt, coinType],
      arguments: [tx.object(mk), tx.pure.u64(idx), liquidityRequest],
    });
  }

  // ── Refresh Oracles ────────────────────────────────────────────────────
  // Pyth stale 체크 → updatePriceFeeds → refresh_reserve_price per reserve

  async refreshOracles(tx: Transaction, coinTypes: string[]): Promise<void> {
    // Collect reserves that have both priceIdentifier and PriceInfoObject ID
    const reservesToRefresh: ReserveInfo[] = [];
    for (const ct of coinTypes) {
      try {
        const reserve = this.findReserve(ct);
        if (reserve.priceIdentifier && reserve.pythPriceInfoObjectId) {
          reservesToRefresh.push(reserve);
        }
      } catch {
        // unknown coinType — skip
      }
    }

    if (reservesToRefresh.length === 0) return;

    const allPriceIds = reservesToRefresh.map((r) => r.priceIdentifier);

    try {
      const pythConnection = new SuiPriceServiceConnection(
        "https://hermes.pyth.network",
        { timeout: 10000 },
      );

      // Stale 체크: 30초 이상 된 feed만 Pyth VAA 업데이트
      // 이미 fresh한 feed를 다시 updatePriceFeeds하면 Pyth hot potato가
      // 중복 생성되어 dynamic_field::add abort 발생 가능.
      // Navi SDK의 getStalePythFeedIds()와 동일한 패턴.
      const staleFeedIds = await this.getStalePythFeedIds(
        pythConnection,
        allPriceIds,
      );

      if (staleFeedIds.length > 0) {
        const pythClient = new SuiPythClient(
          this.suiClient as any,
          PYTH_STATE_ID,
          WORMHOLE_STATE_ID,
        );

        const updateData =
          await pythConnection.getPriceFeedsUpdateData(staleFeedIds);
        await pythClient.updatePriceFeeds(tx as any, updateData, staleFeedIds);
      }

      // refresh_reserve_price per reserve (stale 여부와 무관하게 전체 호출)
      // Suilend 컨트랙트의 PRICE_STALENESS_THRESHOLD_S = 0이므로
      // 같은 PTB 내에서 반드시 refresh_reserve_price를 호출해야 borrow가 성공.
      // Pyth updatePriceFeeds가 PriceInfoObject를 갱신한 뒤,
      // refresh_reserve_price가 그 값을 Reserve에 반영한다.
      for (const reserve of reservesToRefresh) {
        tx.moveCall({
          target: `${SUILEND_MVR}::lending_market::refresh_reserve_price`,
          typeArguments: [this.ids.lendingMarketType],
          arguments: [
            tx.object(this.ids.lendingMarketId),
            tx.pure.u64(reserve.arrayIndex),
            tx.object(SUI_CLOCK_OBJECT_ID),
            // PriceInfoObject는 on-chain에 이미 존재하는 shared object.
            // Pyth updatePriceFeeds가 이 객체의 가격을 갱신하고,
            // refresh_reserve_price가 읽어서 Reserve에 반영.
            tx.object(reserve.pythPriceInfoObjectId),
          ],
        });
      }
    } catch (e) {
      throw new Error(
        `Suilend oracle refresh failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Pyth feed 중 30초 이상 된 (stale) feed ID만 반환.
   * Navi SDK의 getPythStalePriceFeedId()와 동일한 로직.
   */
  private async getStalePythFeedIds(
    connection: SuiPriceServiceConnection,
    priceIds: string[],
  ): Promise<string[]> {
    try {
      const stale: string[] = [];
      const feeds = await connection.getLatestPriceFeeds(priceIds);
      if (!feeds) return priceIds;

      const now = Math.floor(Date.now() / 1000);
      for (const feed of feeds) {
        const price = feed.getPriceUnchecked();
        if (price.publishTime > now) continue;
        if (now - price.publishTime > 30) {
          stale.push(feed.id);
        }
      }
      return stale;
    } catch {
      // 실패 시 전체 반환 (안전하게 모두 업데이트)
      return priceIds;
    }
  }

  // ── Query: ObligationOwnerCaps ─────────────────────────────────────────

  async getObligationOwnerCaps(
    userAddress: string,
  ): Promise<Array<{ id: string; obligationId: string }>> {
    const capType = `${this.ids.packageId}::lending_market::ObligationOwnerCap<${this.ids.lendingMarketType}>`;
    const caps = await getOwnedObjectsByType(
      this.suiClient,
      userAddress,
      capType,
    );

    return caps.map((capObj) => {
      const fields = (capObj.content as any)?.fields;
      return {
        id: capObj.objectId!,
        obligationId: fields?.obligation_id ?? "",
      };
    });
  }

  // ── Query: Obligation ──────────────────────────────────────────────────

  async getObligation(obligationId: string): Promise<any> {
    const fields = await getObjectFields(this.suiClient, obligationId);
    if (!fields) return null;

    // deposits: vector<Deposit> — inline array, not dynamic fields
    // Convert cToken amount → actual liquidity amount using reserve's ctoken_ratio
    // ctoken_ratio = total_supply / ctoken_supply
    // liquidity = ctokenAmount * ctoken_ratio
    const deposits = (fields.deposits ?? []).map((d: any) => {
      const coinType = normalizeCoinType(d?.fields?.coin_type?.fields?.name ?? "");
      const ctokenAmount = BigInt(d?.fields?.deposited_ctoken_amount ?? "0");

      // Find matching reserve for cToken → liquidity conversion
      const reserve = this.reserves.find((r) => r.coinType === coinType);
      let liquidityAmount = ctokenAmount;

      if (reserve && BigInt(reserve.ctokenSupply) > 0n) {
        // total_supply = available_amount + borrowed_amount(WAD) - unclaimed_spread_fees(WAD)
        // All WAD-scaled values need to be divided by WAD (10^18)
        const available = BigInt(reserve.availableAmount);
        const borrowed = BigInt(reserve.borrowedAmount) / WAD;
        const spreadFees = BigInt(reserve.unclaimedSpreadFees) / WAD;
        const totalSupply = available + borrowed - spreadFees;
        const ctokenSupply = BigInt(reserve.ctokenSupply);

        // liquidity = ctokenAmount * totalSupply / ctokenSupply
        liquidityAmount = (ctokenAmount * totalSupply) / ctokenSupply;
      }

      return {
        coinType: { name: d?.fields?.coin_type?.fields?.name ?? "" },
        depositedCtokenAmount: d?.fields?.deposited_ctoken_amount ?? "0",
        liquidityAmount: liquidityAmount.toString(),
      };
    });

    // borrows: vector<Borrow>
    const borrows = (fields.borrows ?? []).map((b: any) => ({
      coinType: { name: b?.fields?.coin_type?.fields?.name ?? "" },
      borrowedAmount: {
        value: b?.fields?.borrowed_amount?.fields?.value ?? "0",
      },
    }));

    return { deposits, borrows };
  }

  // ── Conversions ────────────────────────────────────────────────────────

  /**
   * Convert liquidity amount → cToken amount.
   * Inverse of the cToken → liquidity conversion in getObligation().
   * ctokenAmount = liquidityAmount * ctokenSupply / totalSupply
   */
  liquidityToCtoken(coinType: string, liquidityAmount: bigint): bigint {
    const reserve = this.findReserve(coinType);
    const ctokenSupply = BigInt(reserve.ctokenSupply);
    if (ctokenSupply === 0n) return liquidityAmount;

    const available = BigInt(reserve.availableAmount);
    const borrowed = BigInt(reserve.borrowedAmount) / WAD;
    const spreadFees = BigInt(reserve.unclaimedSpreadFees) / WAD;
    const totalSupply = available + borrowed - spreadFees;
    if (totalSupply === 0n) return liquidityAmount;

    return (liquidityAmount * ctokenSupply) / totalSupply;
  }

  // ── Accessors ──────────────────────────────────────────────────────────

  getReserves(): ReserveInfo[] {
    return this.reserves;
  }
}
