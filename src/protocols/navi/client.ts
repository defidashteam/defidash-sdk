/**
 * Navi Direct moveCall Client
 *
 * @naviprotocol/lending SDK를 대체하여 직접 moveCall을 구성한다.
 * ScallopFlashLoanClient 패턴을 따름.
 *
 * Move Contract 호출 체인:
 *   이 클라이언트 → incentive_v3 모듈 (진입점, 리워드 정산)
 *                    → lending 모듈 (핵심 로직, public(friend))
 *                      → calculator 모듈 (health factor, oracle 가격 참조)
 *
 * 왜 incentive_v3가 진입점인가:
 *   lending 모듈의 함수들은 public(friend)이라 외부에서 직접 호출 불가.
 *   incentive_v3가 리워드 정산을 먼저 하고 lending을 내부 호출하는 wrapper.
 *
 * entry vs public 함수:
 *   entry 함수 (entry_deposit, entry_repay) — 결과를 sender에게 transfer (독립 TX용)
 *   public 함수 (borrow, withdraw) — Balance<T> 반환 (PTB에서 후속 사용 가능)
 *   DefiDash는 PTB 안에서 결과를 이어 써야 하므로 public 함수를 사용한다.
 *
 * Balance → Coin 변환:
 *   borrow/withdraw는 Balance<T>를 반환한다.
 *   PTB 내에서 다른 moveCall에 사용하려면 0x2::coin::from_balance로 Coin<T>으로 변환해야 한다.
 *
 * 참조:
 *   tmp/navi/contract/lending_core/sources/incentive_v3.move — Move 함수 시그니처
 *   tmp/navi/sdk/packages/lending/src/pool.ts — 원본 SDK moveCall 조립 코드
 *   docs/navi-direct-movecall-guide.md — 상세 가이드
 */

import { Transaction } from "@mysten/sui/transactions";
import { bcs } from "@mysten/sui/bcs";
import { SuiPriceServiceConnection, SuiPythClient } from "@pythnetwork/pyth-sui-js";
import { SuiClient } from "@mysten/sui/client";
import BigNumber from "bignumber.js";
import type { NaviConfig, NaviPool, NaviOraclePriceFeed } from "./addresses";
import { normalizeCoinType } from "../../utils";
import { CLOCK_OBJECT_ID, SUI_SYSTEM_STATE_ID, NAVI_DEFAULT_INDEX } from "../../shared/constants";

/** MVR (Move Registry) name for Navi lending package */
const NAVI_MVR = "@navi-protocol/lending";

// ── BCS & Math ───────────────────────────────────────────────────────────────

/** BCS struct for devInspect: get_user_state 반환 타입 */
const UserStateInfo = bcs.struct("UserStateInfo", {
  asset_id: bcs.u8(),
  borrow_balance: bcs.u256(),
  supply_balance: bcs.u256(),
});

/**
 * BCS struct for devInspect: get_reserve_data 반환 타입
 * Source: tmp/navi/contract/lending_ui/sources/getter.move
 * 모든 rate/index 필드는 RAY format (10^27)
 */
const ReserveDataInfo = bcs.struct("ReserveDataInfo", {
  id: bcs.u8(),
  oracle_id: bcs.u8(),
  coin_type: bcs.string(),
  supply_cap_ceiling: bcs.u256(),
  borrow_cap_ceiling: bcs.u256(),
  current_supply_rate: bcs.u256(),   // 연간 supply rate (RAY)
  current_borrow_rate: bcs.u256(),   // 연간 borrow rate (RAY)
  current_supply_index: bcs.u256(),
  current_borrow_index: bcs.u256(),
  total_supply: bcs.u256(),
  total_borrow: bcs.u256(),
  last_update_timestamp: bcs.u64(),
  ltv: bcs.u256(),
  treasury_factor: bcs.u256(),
  treasury_balance: bcs.u256(),
  base_rate: bcs.u256(),
  multiplier: bcs.u256(),
  jump_rate_multiplier: bcs.u256(),
  reserve_factor: bcs.u256(),
  optimal_utilization: bcs.u256(),
  liquidation_ratio: bcs.u256(),
  liquidation_bonus: bcs.u256(),
  liquidation_threshold: bcs.u256(),
});

/** getReserveData 반환 타입 (파싱 후) */
export interface NaviReserveData {
  id: number;
  oracleId: number;
  coinType: string;
  currentSupplyRate: bigint;
  currentBorrowRate: bigint;
  currentSupplyIndex: bigint;
  currentBorrowIndex: bigint;
  totalSupply: bigint;
  totalBorrow: bigint;
  ltv: bigint;                  // RAY(10^27) 스케일
  liquidationBonus: bigint;     // RAY(10^27) 스케일
  liquidationThreshold: bigint; // RAY(10^27) 스케일
}

const RAY_DECIMALS = 27;

/** raw balance × interest index (RAY) → 실제 잔액 */
function rayMathMulIndex(amount: string | number, index: string | number): BigNumber {
  if (!Number(amount) || !Number(index)) return new BigNumber(0);
  const ray = new BigNumber(1).shiftedBy(RAY_DECIMALS);
  const halfRay = ray.multipliedBy(0.5);
  return new BigNumber(amount)
    .multipliedBy(new BigNumber(index))
    .plus(halfRay)
    .dividedBy(ray)
    .integerValue(BigNumber.ROUND_DOWN);
}

/** on-chain health factor (RAY) → 실수 */
function processContractHealthFactor(hf: number): number {
  const healthFactor = (hf || 0) / Math.pow(10, RAY_DECIMALS);
  return healthFactor > 1e5 ? Infinity : healthFactor;
}

/** devInspect 결과에서 BCS 파싱 */
function parseDevInspectResult<T>(
  data: any,
  parseTypes: any[],
): T {
  if (data.results?.[0]?.returnValues?.length > 0) {
    return data.results[0].returnValues.map((item: any, index: number) => {
      const parseType = parseTypes[index] || parseTypes[0];
      return parseType.parse(Uint8Array.from(item[0]));
    }) as T;
  }
  return [] as any;
}

/** snake_case → camelCase */
function camelize(obj: any): any {
  if (Array.isArray(obj)) return obj.map(camelize);
  if (obj && typeof obj === "object") {
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [
        k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
        camelize(v),
      ]),
    );
  }
  return obj;
}

/** Navi lending state (유저별 자산 포지션) */
export interface NaviLendingState {
  assetId: number;
  supplyBalance: string;
  borrowBalance: string;
  pool: NaviPool;
}


// ── Navi Client ──────────────────────────────────────────────────────────────

export class NaviClient {
  private config: NaviConfig;
  private pools: NaviPool[];
  private priceFeeds: NaviOraclePriceFeed[];
  private suiClient: SuiClient;

  constructor(
    config: NaviConfig,
    pools: NaviPool[],
    priceFeeds: NaviOraclePriceFeed[],
    suiClient: SuiClient,
  ) {
    this.config = config;
    this.pools = pools;
    this.priceFeeds = priceFeeds;
    this.suiClient = suiClient;
  }

  // ── Pool Lookup ──────────────────────────────────────────────────────────

  getPool(coinType: string): NaviPool | undefined {
    const normalized = normalizeCoinType(coinType);
    // 1차: coinType 전체 주소 매칭
    const exact = this.pools.find((p) => {
      const poolCoinType = normalizeCoinType(p.coinType ?? p.suiCoinType ?? "");
      return poolCoinType === normalized;
    });
    if (exact) return exact;

    // 2차: 심볼(::MODULE::NAME) 매칭 — Navi pool의 패키지 주소가 SDK와 다를 수 있음
    const symbol = normalized.split("::").slice(1).join("::");
    if (!symbol) return undefined;
    return this.pools.find((p) => {
      const poolCoinType = normalizeCoinType(p.coinType ?? p.suiCoinType ?? "");
      return poolCoinType.split("::").slice(1).join("::") === symbol;
    });
  }

  getPriceFeed(coinType: string): NaviOraclePriceFeed | undefined {
    const normalized = normalizeCoinType(coinType);
    // 1차: coinType 전체 주소 매칭
    const exact = this.priceFeeds.find(
      (f) => normalizeCoinType(f.coinType) === normalized,
    );
    if (exact) return exact;

    // 2차: 심볼(::MODULE::NAME) 매칭 — Navi feed의 패키지 주소가 다를 수 있음
    // 예: XBTC는 Navi pool이 0x876a... 패키지를 쓰지만 SDK는 0x2170... 패키지를 참조
    const symbol = normalized.split("::").slice(1).join("::");
    if (!symbol) return undefined;
    return this.priceFeeds.find((f) => {
      const feedSymbol = normalizeCoinType(f.coinType).split("::").slice(1).join("::");
      return feedSymbol === symbol;
    });
  }

  getAllPriceFeeds(): NaviOraclePriceFeed[] {
    return this.priceFeeds;
  }

  getAllPools(): NaviPool[] {
    return this.pools;
  }

  getConfig(): NaviConfig {
    return this.config;
  }

  // ── Deposit ──────────────────────────────────────────────────────────────
  //
  // Move target: {package}::incentive_v3::entry_deposit<CoinType>
  //
  // Contract 내부 동작:
  //   1. incentive_v2::update_reward_all()  → 기존 v2 리워드 정산
  //   2. update_reward_state_by_asset()     → v3 리워드 정산
  //   3. lending::deposit_coin()            → 실제 풀에 코인 예치
  //
  // Leverage에서: flash loan → swap으로 받은 담보를 Navi 풀에 예치 (borrow를 위한 전제조건)

  deposit(
    tx: Transaction,
    coin: any,
    coinType: string,
    amount: any,
  ): void {
    const pool = this.requirePool(coinType);
    const c = this.config;

    // amount가 TransactionResult(coin::value의 결과)일 수 있으므로
    // 숫자/bigint이면 tx.pure.u64로, 아니면 그대로 전달
    const amountArg =
      typeof amount === "number" || typeof amount === "bigint"
        ? tx.pure.u64(amount)
        : amount;

    tx.moveCall({
      target: `${NAVI_MVR}::incentive_v3::entry_deposit`,
      arguments: [
        tx.object(CLOCK_OBJECT_ID),
        tx.object(c.storage),
        tx.object(pool.contract.pool),
        tx.pure.u8(pool.id),
        typeof coin === "string" ? tx.object(coin) : coin,
        amountArg,
        tx.object(c.incentiveV2),
        tx.object(c.incentiveV3),
      ],
      typeArguments: [pool.suiCoinType],
    });

    // SUI 풀: v2에서는 deposit 후 staking balance 재조정 필요
    if (c.version === 2 && pool.id === 0) {
      tx.moveCall({
        target: `${NAVI_MVR}::pool::refresh_stake`,
        arguments: [tx.object(pool.contract.pool), tx.object(SUI_SYSTEM_STATE_ID)],
      });
    }
  }

  // ── Borrow ───────────────────────────────────────────────────────────────
  //
  // Move target (v1): {package}::incentive_v3::borrow<CoinType>
  // Move target (v2): {package}::incentive_v3::borrow_v2<CoinType>
  //
  // Contract 내부 동작:
  //   1. update_reward_all()                → 리워드 정산
  //   2. get_borrow_fee_v2()                → 대출 수수료 계산 (amount + fee)
  //   3. lending::borrow_coin()             → 실제 대출 (health factor 체크 → oracle 필요)
  //   4. deposit_borrow_fee()               → 수수료 차감
  //   5. Balance<CoinType> 반환             → Coin 변환 필요
  //
  // 중요: borrow는 PriceOracle을 인자로 받는다 (deposit은 안 받음).
  //        lending 내부에서 health factor를 체크하기 때문.
  //        그래서 refreshOracles가 borrow 전에 실행되어야 한다.
  //
  // Leverage에서: 담보 예치 후 USDC를 borrow → flash loan 상환

  borrow(tx: Transaction, coinType: string, amount: number | bigint): any {
    const pool = this.requirePool(coinType);
    const c = this.config;

    let borrowBalance: any;

    if (c.version === 2) {
      // v2: SuiSystemState(0x5) 추가 — SUI 풀 staking/unstaking 지원
      const [ret] = tx.moveCall({
        target: `${NAVI_MVR}::incentive_v3::borrow_v2`,
        arguments: [
          tx.object(CLOCK_OBJECT_ID),
          tx.object(c.priceOracle),
          tx.object(c.storage),
          tx.object(pool.contract.pool),
          tx.pure.u8(pool.id),
          tx.pure.u64(amount),
          tx.object(c.incentiveV2),
          tx.object(c.incentiveV3),
          tx.object(SUI_SYSTEM_STATE_ID),
        ],
        typeArguments: [pool.suiCoinType],
      });
      borrowBalance = ret;
    } else {
      // v1: non-SUI 자산만 지원
      const [ret] = tx.moveCall({
        target: `${NAVI_MVR}::incentive_v3::borrow`,
        arguments: [
          tx.object(CLOCK_OBJECT_ID),
          tx.object(c.priceOracle),
          tx.object(c.storage),
          tx.object(pool.contract.pool),
          tx.pure.u8(pool.id),
          tx.pure.u64(amount),
          tx.object(c.incentiveV2),
          tx.object(c.incentiveV3),
        ],
        typeArguments: [pool.suiCoinType],
      });
      borrowBalance = ret;
    }

    // Balance<T> → Coin<T> 변환
    // borrow는 Balance를 반환하는데, PTB 내에서 다른 moveCall(예: flash loan repay)에
    // 사용하려면 Coin으로 변환해야 한다.
    const coin = tx.moveCall({
      target: "0x2::coin::from_balance",
      arguments: [tx.object(borrowBalance)],
      typeArguments: [pool.suiCoinType],
    });

    return coin;
  }

  // ── Repay ────────────────────────────────────────────────────────────────
  //
  // Move target: {package}::incentive_v3::entry_repay<CoinType>
  //
  // Contract 내부 동작:
  //   1. update_reward_all()                → 리워드 정산
  //   2. lending::repay_coin()              → 실제 상환
  //   3. 남은 Balance > 0이면 sender에게 반환, 아니면 destroy_zero
  //
  // 중요: consumesRepaymentCoin = true — Navi의 entry_repay는 코인을 전부 소비한다.
  //
  // Deleverage에서: 담보 withdraw → swap → USDC로 borrow 상환

  repay(
    tx: Transaction,
    coin: any,
    coinType: string,
    amount: any,
  ): void {
    const pool = this.requirePool(coinType);
    const c = this.config;

    const amountArg =
      typeof amount === "number" || typeof amount === "bigint"
        ? tx.pure.u64(amount)
        : amount;

    tx.moveCall({
      target: `${NAVI_MVR}::incentive_v3::entry_repay`,
      arguments: [
        tx.object(CLOCK_OBJECT_ID),
        tx.object(c.priceOracle),
        tx.object(c.storage),
        tx.object(pool.contract.pool),
        tx.pure.u8(pool.id),
        typeof coin === "string" ? tx.object(coin) : coin,
        amountArg,
        tx.object(c.incentiveV2),
        tx.object(c.incentiveV3),
      ],
      typeArguments: [pool.suiCoinType],
    });
  }

  // ── Withdraw ─────────────────────────────────────────────────────────────
  //
  // Move target (v1): {package}::incentive_v3::withdraw<CoinType>
  // Move target (v2): {package}::incentive_v3::withdraw_v2<CoinType>
  //
  // Contract 내부 동작:
  //   1. update_reward_all()                → 리워드 정산
  //   2. lending::withdraw_coin()           → 실제 인출 (health factor 체크)
  //   3. Balance<CoinType> 반환
  //
  // borrow와 마찬가지로 PriceOracle 인자 필요 — health factor 체크.
  //
  // Deleverage에서: 담보(SUI) withdraw → USDC로 swap → flash loan 상환

  withdraw(tx: Transaction, coinType: string, amount: number | bigint): any {
    const pool = this.requirePool(coinType);
    const c = this.config;

    let withdrawBalance: any;

    if (c.version === 2) {
      const [ret] = tx.moveCall({
        target: `${NAVI_MVR}::incentive_v3::withdraw_v2`,
        arguments: [
          tx.object(CLOCK_OBJECT_ID),
          tx.object(c.priceOracle),
          tx.object(c.storage),
          tx.object(pool.contract.pool),
          tx.pure.u8(pool.id),
          tx.pure.u64(amount),
          tx.object(c.incentiveV2),
          tx.object(c.incentiveV3),
          tx.object(SUI_SYSTEM_STATE_ID),
        ],
        typeArguments: [pool.suiCoinType],
      });
      withdrawBalance = ret;
    } else {
      const [ret] = tx.moveCall({
        target: `${NAVI_MVR}::incentive_v3::withdraw`,
        arguments: [
          tx.object(CLOCK_OBJECT_ID),
          tx.object(c.priceOracle),
          tx.object(c.storage),
          tx.object(pool.contract.pool),
          tx.pure.u8(pool.id),
          tx.pure.u64(amount),
          tx.object(c.incentiveV2),
          tx.object(c.incentiveV3),
        ],
        typeArguments: [pool.suiCoinType],
      });
      withdrawBalance = ret;
    }

    // Balance<T> → Coin<T> 변환
    const coin = tx.moveCall({
      target: "0x2::coin::from_balance",
      arguments: [withdrawBalance],
      typeArguments: [pool.suiCoinType],
    });

    return coin;
  }

  // ── Oracle Refresh ───────────────────────────────────────────────────────
  //
  // 2단계 프로세스:
  //   1. Pyth VAA 업데이트 — SuiPythClient.updatePriceFeeds()
  //      → Hermes API에서 최신 가격 VAA를 가져와 PTB에 Pyth moveCall 추가
  //      → PriceInfoObject의 가격/timestamp가 갱신됨
  //
  //   2. Navi oracle 업데이트 — oracle_pro::update_single_price
  //      → 각 price feed마다 Pyth PriceInfoObject를 읽어 Navi PriceOracle에 반영
  //
  // 왜 필요한가:
  //   borrow()와 withdraw() 내부에서 calculator::calculate_value가 호출되며,
  //   이 함수가 PriceOracle에서 가격을 읽어 health factor를 계산한다.
  //   oracle 가격이 stale이면 abort 1502.
  //
  // Navi의 특수성:
  //   calculator::calculate_value는 모든 풀의 oracle을 참조한다.
  //   조작 중인 자산만 갱신하면 안 되고, 전체 풀의 price feed를 갱신해야 한다.

  async refreshOracles(
    tx: Transaction,
    feeds: NaviOraclePriceFeed[],
    options?: { skipPyth?: boolean },
  ): Promise<void> {
    const c = this.config;

    // Step 1: Pyth VAA 업데이트
    //
    // skipPyth=true일 때 스킵:
    //   deleverage에서 7k swap도 Pyth updatePriceFeeds를 호출하므로,
    //   같은 PTB에서 oracle refresh의 Pyth와 겹치면 hot potato 충돌 발생.
    //   skipPyth=true면 Pyth 단계를 건너뛰고, on-chain PriceInfoObject의
    //   기존 데이터(다른 유저/봇이 최근 갱신)를 사용한다.
    //
    // skipPyth=false (기본값):
    //   전체 feed를 무조건 Pyth에 넣으면, 이미 fresh한 feed에 대해
    //   Pyth hot potato가 중복 생성될 수 있다 (dynamic_field::add abort).
    //   Navi SDK도 getPythStalePriceFeedId()로 30초 이상 된 것만 필터한다.
    if (!options?.skipPyth) {
      const pythPriceFeedIds = feeds
        .filter((f) => !!f.pythPriceFeedId)
        .map((f) => f.pythPriceFeedId);

      if (pythPriceFeedIds.length > 0) {
        try {
          const pythConnection = new SuiPriceServiceConnection(
            "https://hermes.pyth.network",
            { timeout: 10000 },
          );

          // Navi SDK와 동일하게 stale feed만 Pyth 업데이트한다.
          // Pyth keeper 봇이 수초마다 PriceInfoObject를 갱신하므로,
          // 대부분의 feed는 이미 fresh(30초 이내)하다.
          // 전체 35개를 무조건 업데이트하면 35개 VAA 파싱 명령이 추가되어
          // gas 예산을 초과한다.
          const staleFeedIds = await this.getStalePythFeedIds(
            pythConnection,
            pythPriceFeedIds,
          );

          if (staleFeedIds.length > 0) {
            const pythClient = new SuiPythClient(
              this.suiClient as any,
              c.oracle.pythStateId,
              c.oracle.wormholeStateId,
            );
            const updateData =
              await pythConnection.getPriceFeedsUpdateData(staleFeedIds);
            await pythClient.updatePriceFeeds(tx as any, updateData, staleFeedIds);
          }
        } catch (_e) {
          // Pyth 업데이트 실패해도 oracle_pro::update_single_price는 시도
        }
      }
    }

    // Step 2: Navi oracle 업데이트 (각 feed마다 moveCall)
    // v1(update_single_price)은 on-chain에서 abort 0으로 deprecated.
    // v2(update_single_price_v2)에 switchboardAggregator 인자가 추가됨.
    for (const feed of feeds) {
      tx.moveCall({
        target: `${c.oracle.packageId}::oracle_pro::update_single_price_v2`,
        arguments: [
          tx.object(CLOCK_OBJECT_ID),
          tx.object(c.oracle.oracleConfig),
          tx.object(c.oracle.priceOracle),
          tx.object(c.oracle.supraOracleHolder),
          tx.object(feed.pythPriceInfoObject),
          tx.object(c.oracle.switchboardAggregator),
          tx.pure.address(feed.feedId),
        ],
      });
    }
  }

  /**
   * Pre-flight TX용: Pyth PriceInfoObject만 갱신하는 명령을 tx에 추가.
   * 별도 TX로 실행하면 on-chain PriceInfoObject가 fresh해지므로,
   * 이후 main TX에서 skipPyth=true로 update_single_price_v2만 호출 가능.
   *
   * Deleverage 2-TX 패턴:
   *   TX0: buildPythPreflightTx → execute (PriceInfoObject 갱신)
   *   TX1: refreshOracles(skipPyth=true) → deleverage (hot potato 충돌 없음)
   */
  async buildPythPreflightTx(
    tx: Transaction,
    coinTypes?: string[],
  ): Promise<void> {
    const c = this.config;

    // Only refresh feeds for the assets touched by this transaction.
    // Refreshing ALL registered feeds used to trigger
    //   "Price feed 0x... not found, please create it first"
    // when the global feed list contained assets whose pythPriceInfoObject
    // no longer existed on-chain (e.g., legacy wUSDT).
    let selectedFeeds = this.priceFeeds.filter((f) => !!f.pythPriceFeedId);
    if (coinTypes && coinTypes.length > 0) {
      const feeds: NaviOraclePriceFeed[] = [];
      const seen = new Set<string>();
      for (const ct of coinTypes) {
        const f = this.getPriceFeed(ct);
        if (f && f.pythPriceFeedId && !seen.has(f.pythPriceFeedId)) {
          feeds.push(f);
          seen.add(f.pythPriceFeedId);
        }
      }
      selectedFeeds = feeds;
    }

    const pythPriceFeedIds = selectedFeeds.map((f) => f.pythPriceFeedId);
    if (pythPriceFeedIds.length === 0) return;

    const pythConnection = new SuiPriceServiceConnection(
      "https://hermes.pyth.network",
      { timeout: 10000 },
    );
    const pythClient = new SuiPythClient(
      this.suiClient as any,
      c.oracle.pythStateId,
      c.oracle.wormholeStateId,
    );
    const updateData =
      await pythConnection.getPriceFeedsUpdateData(pythPriceFeedIds);
    await pythClient.updatePriceFeeds(tx as any, updateData, pythPriceFeedIds);
  }

  /**
   * Pyth feed 중 30초 이상 된 (stale) feed ID만 반환
   * Navi SDK의 getPythStalePriceFeedId()와 동일한 로직.
   */
  private async getStalePythFeedIds(
    connection: SuiPriceServiceConnection,
    priceIds: string[],
  ): Promise<string[]> {
    try {
      const stale: string[] = [];
      const feeds = await connection.getLatestPriceFeeds(priceIds);
      if (!feeds) return stale;

      const now = Math.floor(Date.now() / 1000);
      for (const feed of feeds) {
        const price = feed.getPriceUnchecked();
        if (price.publishTime > now) continue; // invalid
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

  // ── Query (devInspect) ────────────────────────────────────────────────────
  //
  // Navi SDK의 getLendingState/getHealthFactor를 직접 구현.
  // on-chain getter를 devInspect(dry-run)로 호출하여 유저 상태를 읽는다.
  //
  // Move contract:
  //   {uiGetter}::getter_unchecked::get_user_state(storage, address)
  //   → vector<UserStateInfo> { asset_id, supply_balance, borrow_balance }

  async getLendingState(userAddress: string): Promise<NaviLendingState[]> {
    const c = this.config;

    // Fetch latest on-chain reserve indices (supply/borrow index) via devInspect.
    // Pool의 하드코딩 index(default 1 RAY)는 실제보다 낮아서
    // borrow balance가 과소 계산됨 → deleverage 시 debt를 다 못 갚는 버그.
    const reserveData = await this.getReserveData();
    const indexMap = new Map<number, { supplyIndex: string; borrowIndex: string }>();
    for (const r of reserveData) {
      indexMap.set(r.id, {
        supplyIndex: r.currentSupplyIndex.toString(),
        borrowIndex: r.currentBorrowIndex.toString(),
      });
    }

    const tx = new Transaction();
    tx.moveCall({
      target: `${c.uiGetter}::getter_unchecked::get_user_state`,
      arguments: [tx.object(c.storage), tx.pure.address(userAddress)],
    });

    const result = await this.suiClient.devInspectTransactionBlock({
      transactionBlock: tx,
      sender: userAddress,
    });

    const parsed = parseDevInspectResult<
      { asset_id: number; borrow_balance: string; supply_balance: string }[][]
    >(result, [bcs.vector(UserStateInfo)]);

    if (!parsed || parsed.length === 0 || !parsed[0]) return [];

    const states = camelize(
      parsed[0].filter(
        (item: any) =>
          String(item.supply_balance) !== "0" ||
          String(item.borrow_balance) !== "0",
      ),
    ) as { assetId: number; supplyBalance: string; borrowBalance: string }[];

    return states
      .map((state) => {
        const pool = this.pools.find((p) => p.id === state.assetId);
        if (!pool) return null;

        const indices = indexMap.get(state.assetId);
        const supplyIndex = indices?.supplyIndex ?? NAVI_DEFAULT_INDEX;
        const borrowIndex = indices?.borrowIndex ?? NAVI_DEFAULT_INDEX;

        const supplyBalance = rayMathMulIndex(
          state.supplyBalance,
          supplyIndex,
        ).toString();
        const borrowBalance = rayMathMulIndex(
          state.borrowBalance,
          borrowIndex,
        ).toString();

        return { ...state, supplyBalance, borrowBalance, pool };
      })
      .filter((s): s is NaviLendingState => s != null);
  }

  async getHealthFactor(userAddress: string): Promise<number> {
    const c = this.config;
    try {
      const tx = new Transaction();
      tx.moveCall({
        target: `${c.uiGetter}::getter_unchecked::get_health_factor`,
        arguments: [
          tx.object(c.storage),
          tx.object(c.priceOracle),
          tx.pure.address(userAddress),
        ],
      });

      const result = await this.suiClient.devInspectTransactionBlock({
        transactionBlock: tx,
        sender: userAddress,
      });

      const parsed = parseDevInspectResult<number[]>(result, [bcs.u256()]);
      if (parsed && parsed.length > 0) {
        return processContractHealthFactor(Number(parsed[0]) || 0);
      }
    } catch {
      // fallback
    }
    return Infinity;
  }

  /**
   * On-chain reserve 데이터 조회 (devInspect).
   * supply_rate, borrow_rate, supply_index, borrow_index 등을 반환한다.
   *
   * Move target: {uiGetter}::getter::get_reserve_data(storage)
   */
  async getReserveData(): Promise<NaviReserveData[]> {
    const c = this.config;
    const tx = new Transaction();
    tx.moveCall({
      target: `${c.uiGetter}::getter::get_reserve_data`,
      arguments: [tx.object(c.storage)],
    });

    const dummySender =
      "0x0000000000000000000000000000000000000000000000000000000000000000";
    const result = await this.suiClient.devInspectTransactionBlock({
      transactionBlock: tx,
      sender: dummySender,
    });

    const parsed = parseDevInspectResult<any[][]>(result, [
      bcs.vector(ReserveDataInfo),
    ]);

    if (!parsed || parsed.length === 0 || !parsed[0]) return [];

    return parsed[0].map((r: any) => ({
      id: Number(r.id),
      oracleId: Number(r.oracle_id),
      coinType: r.coin_type,
      currentSupplyRate: BigInt(r.current_supply_rate),
      currentBorrowRate: BigInt(r.current_borrow_rate),
      currentSupplyIndex: BigInt(r.current_supply_index),
      currentBorrowIndex: BigInt(r.current_borrow_index),
      totalSupply: BigInt(r.total_supply),
      totalBorrow: BigInt(r.total_borrow),
      ltv: BigInt(r.ltv),
      liquidationBonus: BigInt(r.liquidation_bonus),
      liquidationThreshold: BigInt(r.liquidation_threshold),
    }));
  }

  // ── Private ──────────────────────────────────────────────────────────────

  private requirePool(coinType: string): NaviPool {
    const pool = this.getPool(coinType);
    if (!pool) {
      throw new Error(`Navi: pool not found for ${normalizeCoinType(coinType)}`);
    }
    return pool;
  }
}
