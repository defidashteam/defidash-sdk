/**
 * Scallop Direct moveCall Client
 *
 * Scallop SDK에서 아직 의존하고 있던 부분을 직접 구현:
 * - Oracle refresh (updateAssetPricesQuick 대체)
 * - Obligation 조회 (ScallopQuery 대체)
 *
 * deposit/borrow/repay/withdraw와 flash loan은 이미 adapter와
 * ScallopFlashLoanClient에서 direct moveCall로 구현되어 있음.
 *
 * xOracle 3-step 패턴 (per coin):
 *   1. x_oracle::price_update_request<CoinType> → request object 생성
 *   2. pyth::rule::set_price_as_primary<CoinType> → Pyth 가격으로 request 업데이트
 *   3. x_oracle::confirm_price_update_request<CoinType> → request 확정
 *
 * 참조:
 *   tmp/scallop/sdk/src/builders/oracles/index.ts — oracle 업데이트 로직
 *   tmp/scallop/sdk/src/builders/oracles/pyth.ts — Pyth 통합
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiPriceServiceConnection, SuiPythClient } from "@pythnetwork/pyth-sui-js";
import { SuiClient } from "@mysten/sui/client";
import { SUI_CLOCK_OBJECT_ID } from "@mysten/sui/utils";
import type { ScallopOracleAddresses } from "./addresses";
import { PYTH_STATE_ID, WORMHOLE_STATE_ID, FP32, YEAR_SECONDS } from "../../shared/constants";
import { aprToApy } from "../../utils";
import { getOwnedObjectsByType, getObjectFields } from "../../shared/rpc-helpers";
import { COIN_NAME_TO_TYPE_MAP } from "./types";

// ── Scallop Client ───────────────────────────────────────────────────────────

export class ScallopClient {
  private oracleAddresses: ScallopOracleAddresses;
  private suiClient: SuiClient;

  constructor(
    oracleAddresses: ScallopOracleAddresses,
    suiClient: SuiClient,
  ) {
    this.oracleAddresses = oracleAddresses;
    this.suiClient = suiClient;
  }

  // ── Oracle Refresh ───────────────────────────────────────────────────────
  //
  // Scallop oracle은 xOracle 래퍼 패턴을 사용한다:
  //   - Pyth에서 가격을 가져온 뒤
  //   - xOracle의 request/confirm lifecycle을 통해 프로토콜에 반영
  //
  // 이 방식은 Navi(단일 moveCall)보다 복잡하지만,
  // Scallop이 여러 oracle 소스(Pyth, Supra 등)를 지원하기 위한 구조.

  async refreshOracles(
    tx: Transaction,
    coinNames: string[],
  ): Promise<void> {
    const oa = this.oracleAddresses;

    // Step 1: Pyth VAA 업데이트 (stale feed만)
    // coinNames에 해당하는 Pyth feed를 가져와서 업데이트
    const pythFeedIds: string[] = [];
    const coinFeedMap: Map<string, string> = new Map(); // coinName → feedObjectId

    for (const coinName of coinNames) {
      const feedObj = oa.pythFeedObjects[coinName];
      if (feedObj) {
        coinFeedMap.set(coinName, feedObj);
        // feedObjectId에서 Pyth price identifier를 가져와야 함
        // 하지만 Pyth SDK의 updatePriceFeeds는 price identifier가 아닌
        // feedObjectId 기반으로 동작하므로 별도 처리
      }
    }

    // Pyth 가격 업데이트는 SuiPythClient를 통해
    // Scallop SDK도 동일한 @pythnetwork/pyth-sui-js를 사용
    try {
      const pythConnection = new SuiPriceServiceConnection(
        "https://hermes.pyth.network",
        { timeout: 10000 },
      );

      // feedObject에서 price identifier를 읽어야 함
      const priceIds: string[] = [];
      for (const [coinName, feedObjId] of coinFeedMap) {
        try {
          const fields = await getObjectFields(this.suiClient, feedObjId);
          // PriceInfoObject의 price_identifier 필드
          const priceId = fields?.price_info?.fields?.price_feed?.fields?.price_identifier?.fields?.bytes;
          if (priceId) {
            // bytes를 hex string으로 변환
            const hexId = typeof priceId === 'string' ? priceId :
              Array.isArray(priceId) ? Buffer.from(priceId).toString('hex') : priceId;
            priceIds.push(`0x${hexId.replace(/^0x/, '')}`);
          }
        } catch {
          // 개별 feed 실패는 무시
        }
      }

      if (priceIds.length > 0) {
        const pythClient = new SuiPythClient(
          this.suiClient as any,
          PYTH_STATE_ID,
          WORMHOLE_STATE_ID,
        );
        const updateData = await pythConnection.getPriceFeedsUpdateData(priceIds);
        await pythClient.updatePriceFeeds(tx as any, updateData, priceIds);
      }
    } catch {
      // Pyth 실패해도 xOracle 업데이트는 시도
    }

    // Step 2: xOracle 3-step per coin
    const clockRef = tx.sharedObjectRef({
      objectId: SUI_CLOCK_OBJECT_ID,
      mutable: false,
      initialSharedVersion: "1",
    });

    for (const coinName of coinNames) {
      const coinType = COIN_NAME_TO_TYPE_MAP[coinName.toLowerCase()];
      if (!coinType) continue;

      const feedObjId = coinFeedMap.get(coinName);
      if (!feedObjId) continue;

      // 2a. price_update_request
      const [request] = tx.moveCall({
        target: `xoracle@scallop/core::x_oracle::price_update_request`,
        typeArguments: [coinType],
        arguments: [tx.object(oa.xOracleId)],
      });

      // 2b. set_price_as_primary (Pyth rule)
      tx.moveCall({
        target: `${oa.pythPackageId}::rule::set_price_as_primary`,
        typeArguments: [coinType],
        arguments: [
          request,
          tx.object(oa.pythStateId),
          tx.object(feedObjId),
          tx.object(oa.pythRegistryId),
          clockRef,
        ],
      });

      // 2c. confirm_price_update_request
      tx.moveCall({
        target: `xoracle@scallop/core::x_oracle::confirm_price_update_request`,
        typeArguments: [coinType],
        arguments: [
          tx.object(oa.xOracleId),
          request,
          clockRef,
        ],
      });
    }
  }

  // ── Obligation Query ─────────────────────────────────────────────────────

  /**
   * 유저의 Scallop obligation 목록 조회
   * ScallopQuery.getObligations() 대체
   */
  async getObligations(
    userAddress: string,
  ): Promise<Array<{ id: string; keyId: string; locked: boolean }>> {
    // ObligationKey 타입은 원본 패키지 ID에 묶여있음 (업그레이드해도 변하지 않음)
    // protocolPkg는 최신 패키지 → 타입 필터에 쓸 수 없음
    const ORIGINAL_PKG = "0xefe8b36d5b2e43728cc323298626b83177803521d195cfb11e15b910e892fddf";
    const keyType = `${ORIGINAL_PKG}::obligation::ObligationKey`;
    const keys = await getOwnedObjectsByType(
      this.suiClient,
      userAddress,
      keyType,
    );

    const result: Array<{ id: string; keyId: string; locked: boolean }> = [];

    for (const keyObj of keys) {
      const keyId = keyObj.objectId!;
      const keyFields = (keyObj.content as any)?.fields;
      const obligationId = keyFields?.ownership?.fields?.of;

      if (!obligationId) continue;

      // locked 상태 확인: obligation object에서 lock_key 필드 확인
      const oblFields = await getObjectFields(this.suiClient, obligationId);
      const isLocked = !!oblFields?.lock_key;

      result.push({
        id: obligationId,
        keyId,
        locked: isLocked,
      });
    }

    return result;
  }

  /**
   * Obligation 상세 조회 (collaterals, debts)
   * ScallopQuery.queryObligation() 대체
   */
  async queryObligation(
    obligationId: string,
    marketId?: string,
  ): Promise<{
    collaterals: Array<{ coinType: string; amount: bigint }>;
    debts: Array<{ coinType: string; amount: bigint }>;
  }> {
    const fields = await getObjectFields(this.suiClient, obligationId);
    if (!fields) {
      return { collaterals: [], debts: [] };
    }

    const collaterals: Array<{ coinType: string; amount: bigint }> = [];
    const debts: Array<{ coinType: string; amount: bigint }> = [];

    // Scallop obligation은 WitTable 구조:
    //   collaterals.fields.table.fields.id.id → dynamic field parent
    //   keys.fields.contents → VecSet<TypeName>
    //
    // Dynamic field의 value:
    //   collateral → { amount: u64 }
    //   debt → { amount: u64, borrow_index: u64 } (Debt struct)

    // Market borrow index 조회 (debt accrual 계산용)
    // actual_debt = stored_amount * market_borrow_index / obligation_borrow_index
    // See: obligation_debts::accrue_interest() in Move contract
    let marketBorrowIndices: Map<string, bigint> | null = null;
    if (marketId) {
      marketBorrowIndices = await this.getMarketBorrowIndices(marketId);
    }

    const collTableId = fields.collaterals?.fields?.table?.fields?.id?.id;
    if (collTableId) {
      const dynFields = await this.suiClient.getDynamicFields({
        parentId: collTableId,
      });
      for (const df of dynFields.data) {
        try {
          const fieldObj = await this.suiClient.getDynamicFieldObject({
            parentId: collTableId,
            name: df.name,
          });
          const fFields = (fieldObj.data?.content as any)?.fields;
          const coinType = fFields?.name?.fields?.name ?? "";
          const amount = BigInt(fFields?.value?.fields?.amount ?? 0);
          if (amount > 0n) {
            collaterals.push({ coinType: `0x${coinType}`, amount });
          }
        } catch {
          // ignore
        }
      }
    }

    const debtTableId = fields.debts?.fields?.table?.fields?.id?.id;
    if (debtTableId) {
      const dynFields = await this.suiClient.getDynamicFields({
        parentId: debtTableId,
      });
      for (const df of dynFields.data) {
        try {
          const fieldObj = await this.suiClient.getDynamicFieldObject({
            parentId: debtTableId,
            name: df.name,
          });
          const fFields = (fieldObj.data?.content as any)?.fields;
          const coinType = fFields?.name?.fields?.name ?? "";
          const storedAmount = BigInt(fFields?.value?.fields?.amount ?? 0);
          const storedBorrowIndex = BigInt(fFields?.value?.fields?.borrow_index ?? 0);

          // Accrue interest: actual_debt = stored * market_index / obligation_index
          let amount = storedAmount;
          if (marketBorrowIndices && storedBorrowIndex > 0n) {
            const marketIndex = marketBorrowIndices.get(coinType);
            if (marketIndex && marketIndex > storedBorrowIndex) {
              amount = (storedAmount * marketIndex) / storedBorrowIndex;
            }
          }

          if (amount > 0n) {
            debts.push({ coinType: `0x${coinType}`, amount });
          }
        } catch {
          // ignore
        }
      }
    }

    return { collaterals, debts };
  }

  /**
   * Market의 borrow_dynamics에서 각 coin type별 current borrow_index 조회.
   * Returns Map<typeName (without 0x prefix), borrow_index>.
   */
  private async getMarketBorrowIndices(
    marketId: string,
  ): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>();
    try {
      const marketFields = await getObjectFields(this.suiClient, marketId);
      if (!marketFields) return result;

      const bdTableId =
        marketFields.borrow_dynamics?.fields?.table?.fields?.id?.id;
      if (!bdTableId) return result;

      const dynFields = await this.suiClient.getDynamicFields({
        parentId: bdTableId,
      });
      for (const df of dynFields.data) {
        try {
          const fieldObj = await this.suiClient.getDynamicFieldObject({
            parentId: bdTableId,
            name: df.name,
          });
          const fFields = (fieldObj.data?.content as any)?.fields;
          const typeName = fFields?.name?.fields?.name ?? "";
          const borrowIndex = BigInt(fFields?.value?.fields?.borrow_index ?? 0);
          if (typeName && borrowIndex > 0n) {
            result.set(typeName, borrowIndex);
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // fallback: return empty map, caller uses stored amount as-is
    }
    return result;
  }

  // ── Market APY Query ──────────────────────────────────────────────────────
  //
  // Market object의 dynamic field를 읽어 interest rate model 파라미터 + balance sheet를
  // 가져온 뒤, 직접 APY를 계산한다.
  //
  // 계산 공식 (source: tmp/scallop/contract/contracts/protocol/sources/market/interest_model.move):
  //   1. utilization = debt / (debt + cash - revenue)
  //   2. borrow rate = piecewise linear interpolation (3 segments)
  //   3. supply APR = borrow APR × utilization × (1 - revenue_factor)
  //   4. APY = (1 + APR/365)^365 - 1

  /**
   * Market의 특정 코인의 현재 APY를 on-chain에서 계산한다.
   *
   * 데이터 소스:
   *   - borrow_dynamics: 현재 interest_rate (이미 on-chain에서 계산된 값), interest_rate_scale
   *   - interest_models: revenue_factor (supply APR 계산에 필요)
   *   - vault.balance_sheets: cash, debt, revenue (utilization 계산)
   *
   * 계산 공식 (source: tmp/scallop/sdk/src/utils/query.ts):
   *   borrowApr = (borrowRate / 2^32) * YEAR_SECONDS / borrowRateScale
   *   supplyApr = borrowApr * utilization * (1 - revenueFactor)
   *   APY = (1 + APR/365)^365 - 1
   */
  async queryAssetApy(
    marketId: string,
    coinName: string,
  ): Promise<{ supplyApy: number; borrowApy: number }> {
    const coinType = COIN_NAME_TO_TYPE_MAP[coinName];
    if (!coinType) return { supplyApy: 0, borrowApy: 0 };

    const typeName = coinType.startsWith("0x") ? coinType.slice(2) : coinType;

    // 1. Market object 읽기
    const marketFields = await getObjectFields(this.suiClient, marketId);
    if (!marketFields) return { supplyApy: 0, borrowApy: 0 };

    // 2. Balance sheet 읽기: vault.balance_sheets (WitTable)
    const bsTableId =
      marketFields.vault?.fields?.balance_sheets?.fields?.table?.fields?.id?.id;
    const balanceSheet = bsTableId
      ? await this.readDynamicField(bsTableId, typeName)
      : null;

    if (!balanceSheet) return { supplyApy: 0, borrowApy: 0 };

    const cash = Number(balanceSheet.cash ?? 0);
    const debt = Number(balanceSheet.debt ?? 0);
    const revenue = Number(balanceSheet.revenue ?? 0);
    const totalSupply = debt + cash - revenue;
    if (totalSupply <= 0) return { supplyApy: 0, borrowApy: 0 };
    const utilization = debt / totalSupply;

    // 3. Borrow dynamics 읽기: 현재 borrow rate + scale
    const bdTableId =
      marketFields.borrow_dynamics?.fields?.table?.fields?.id?.id;
    const borrowDynamic = bdTableId
      ? await this.readDynamicField(bdTableId, typeName)
      : null;

    if (!borrowDynamic) return { supplyApy: 0, borrowApy: 0 };

    // interest_rate는 FixedPoint32 (per-second), interest_rate_scale은 plain u64
    const borrowRatePerSec =
      Number(borrowDynamic.interest_rate?.fields?.value ?? 0) / FP32;
    const rateScale = Number(borrowDynamic.interest_rate_scale ?? 1);

    // 4. Interest model에서 revenue_factor 읽기
    const imTableId =
      marketFields.interest_models?.fields?.table?.fields?.id?.id;
    const interestModel = imTableId
      ? await this.readDynamicField(imTableId, typeName)
      : null;

    const revenueFactor = interestModel
      ? Number(interestModel.revenue_factor?.fields?.value ?? 0) / FP32
      : 0;

    // 5. APR 계산
    const borrowApr = (borrowRatePerSec * YEAR_SECONDS) / rateScale;
    const supplyApr = borrowApr * utilization * (1 - revenueFactor);

    return {
      supplyApy: aprToApy(supplyApr),
      borrowApy: aprToApy(borrowApr),
    };
  }

  /** Dynamic field 읽기 헬퍼 — TypeName(string) key로 값 조회 */
  private async readDynamicField(
    tableId: string,
    typeName: string,
  ): Promise<any | null> {
    try {
      const result = await this.suiClient.getDynamicFieldObject({
        parentId: tableId,
        name: { type: "0x1::type_name::TypeName", value: { name: typeName } },
      });
      return (result.data?.content as any)?.fields?.value?.fields ?? null;
    } catch {
      return null;
    }
  }
}
