/**
 * DeFi Dash SDK - Navi Protocol Adapter (Direct moveCall)
 *
 * @naviprotocol/lending SDK를 사용하지 않고 직접 moveCall을 구성한다.
 * NaviClient가 transaction-building을 담당하고,
 * query 함수들은 Navi API + devInspect로 직접 구현한다.
 *
 * Move Contract 호출 체인:
 *   NaviClient → incentive_v3 모듈 (진입점) → lending 모듈 (핵심 로직)
 *
 * 참조:
 *   src/protocols/navi/client.ts — direct moveCall 클라이언트
 *   src/protocols/navi/addresses.ts — 타입 정의 + API fetcher
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";
import {
  ILendingProtocol,
  PositionInfo,
  AssetPosition,
  AssetRiskParams,
  AssetApy,
  USDC_COIN_TYPE,
  AccountPortfolio,
  LendingProtocol,
  Position,
} from "../../types";
import { normalizeCoinType } from "../../utils";
import { RAY } from "../../shared/constants";
import { getReserveByCoinType } from "../suilend/constants";
import { getTokenPrice } from "@7kprotocol/sdk-ts";
import { NaviClient } from "./client";
import { fetchNaviConfig, type NaviPool } from "./addresses";

// ── Constants ────────────────────────────────────────────────────────────────

// Navi stores balances with 9 decimal precision internally
const NAVI_BALANCE_DECIMALS = 9;

// ── Adapter ──────────────────────────────────────────────────────────────────

export class NaviAdapter implements ILendingProtocol {
  readonly name = "navi";
  readonly consumesRepaymentCoin = true;
  private client!: NaviClient;
  private initialized = false;

  async initialize(suiClient: SuiClient): Promise<void> {
    const { config, pools, priceFeeds } = await fetchNaviConfig(suiClient);
    this.client = new NaviClient(config, pools, priceFeeds, suiClient);
    this.initialized = true;
  }

  private ensureInitialized() {
    if (!this.initialized) {
      throw new Error("NaviAdapter not initialized. Call initialize() first.");
    }
  }

  private getPool(coinType: string): NaviPool | undefined {
    return this.client.getPool(coinType);
  }

  // ── Transaction Methods (NaviClient에 위임) ──────────────────────────────

  async deposit(
    tx: Transaction,
    coin: any,
    coinType: string,
    _userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const pool = this.getPool(coinType);
    if (!pool) throw new Error(`Pool not found for ${coinType}`);

    // coin의 value를 amount로 사용 — Navi entry_deposit은 amount 인자 필요
    // SDK에서는 coin::value()로 가져왔지만, leverage에서는 이미 정확한 금액의 coin을 전달하므로
    // coin::value를 moveCall로 읽어서 전달
    const [coinValue] = tx.moveCall({
      target: "0x2::coin::value",
      arguments: [typeof coin === "string" ? tx.object(coin) : coin],
      typeArguments: [pool.suiCoinType],
    });

    this.client.deposit(tx, coin, coinType, coinValue as any);
  }

  async withdraw(
    tx: Transaction,
    coinType: string,
    amount: string,
    _userAddress: string,
  ): Promise<any> {
    this.ensureInitialized();
    return this.client.withdraw(tx, coinType, BigInt(amount));
  }

  async borrow(
    tx: Transaction,
    coinType: string,
    amount: string,
    _userAddress: string,
    _skipOracle = false,
  ): Promise<any> {
    this.ensureInitialized();
    return this.client.borrow(tx, coinType, BigInt(amount));
  }

  async repay(
    tx: Transaction,
    coinType: string,
    coin: any,
    _userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const pool = this.getPool(coinType);
    if (!pool) throw new Error(`Pool not found for ${coinType}`);

    // coin의 전체 value를 repay amount로 전달
    const coinValue = tx.moveCall({
      target: "0x2::coin::value",
      arguments: [typeof coin === "string" ? tx.object(coin) : coin],
      typeArguments: [pool.suiCoinType],
    });

    this.client.repay(tx, coin, coinType, coinValue as any);
  }

  async refreshOracles(
    tx: Transaction,
    coinTypes: string[],
    _userAddress: string,
    options?: { skipPyth?: boolean },
  ): Promise<void> {
    this.ensureInitialized();

    // Move 컨트랙트 확인 결과:
    //   user_health_factor() → get_user_assets(storage, user)로 유저 포지션 asset만 순회
    //   → 각 asset의 calculate_value() → get_token_price(oracle_id) 호출
    //   → is_valid 체크 (timestamp <= update_interval)
    // 따라서 전체 35개 feed가 아닌, 유저 포지션 관련 asset만 갱신하면 충분.
    //
    // skipPyth=true (deleverage):
    //   7k swap 내부에서 Pyth updatePriceFeeds를 호출하므로,
    //   oracle refresh에서도 Pyth를 호출하면 같은 PTB에서 hot potato 충돌.
    //   skipPyth=true면 update_single_price_v2만 호출하고,
    //   PriceInfoObject는 on-chain 기존 데이터(keeper/봇이 수초마다 갱신)를 사용.
    //
    // skipPyth=false (기본값, leverage):
    //   Pyth VAA를 직접 갱신하여 PriceInfoObject를 fresh하게 만든 뒤
    //   update_single_price_v2가 읽도록 한다.
    const feeds = coinTypes
      .map((ct) => this.client.getPriceFeed(ct))
      .filter((f): f is NonNullable<typeof f> => f != null);

    if (feeds.length === 0) return;
    await this.client.refreshOracles(tx, feeds, options);
  }

  /**
   * Pyth PriceInfoObject만 갱신하는 pre-flight TX 빌드.
   * Deleverage 2-TX 패턴에서 첫 번째 TX로 사용.
   */
  async buildPythPreflightTx(
    tx: Transaction,
    coinTypes?: string[],
  ): Promise<void> {
    this.ensureInitialized();
    await this.client.buildPythPreflightTx(tx, coinTypes);
  }

  // ── Query Methods (직접 구현) ──────────────────────────────────────────

  async getPosition(userAddress: string): Promise<PositionInfo | null> {
    this.ensureInitialized();

    const lendingState = await this.fetchLendingState(userAddress);
    if (lendingState.length === 0) return null;

    const activePositions = lendingState.filter(
      (p) => BigInt(p.supplyBalance) > 0 || BigInt(p.borrowBalance) > 0,
    );
    if (activePositions.length === 0) return null;

    const supplies: AssetPosition[] = [];
    const allBorrows: AssetPosition[] = [];

    for (const pos of activePositions) {
      const poolCoinType = normalizeCoinType(pos.pool.coinType);
      const reserve = getReserveByCoinType(poolCoinType);
      const decimals = reserve?.decimals || 9;
      const symbol = reserve?.symbol || poolCoinType.split("::").pop() || "???";

      if (BigInt(pos.supplyBalance) > 0) {
        // Convert Navi's 10^9 normalized supplyBalance → actual coin base units.
        // Floor (truncate) so callers never over-request in withdraw_v2,
        // which would fail with InsufficientCoinBalance.
        const rawAmount = BigInt(pos.supplyBalance);
        const divisor = BigInt(10 ** (NAVI_BALANCE_DECIMALS - decimals));
        const amount = rawAmount / divisor;
        const price = await getTokenPrice(poolCoinType);
        supplies.push({
          amount,
          symbol,
          coinType: poolCoinType,
          decimals,
          valueUsd: (Number(amount) / Math.pow(10, decimals)) * price,
        });
      }

      if (BigInt(pos.borrowBalance) > 0) {
        const rawAmount = BigInt(pos.borrowBalance);
        // 올림(ceil) 변환: 내림하면 실제 debt보다 적게 계산되어
        // deleverage 시 repay가 불완전 → withdraw에서 user_is_unhealthy abort 1600
        const divisor = BigInt(10 ** (NAVI_BALANCE_DECIMALS - decimals));
        const amount = (rawAmount + divisor - 1n) / divisor;
        const price = await getTokenPrice(poolCoinType);
        allBorrows.push({
          amount,
          symbol,
          coinType: poolCoinType,
          decimals,
          valueUsd: (Number(amount) / Math.pow(10, decimals)) * price,
        });
      }
    }

    const collateral =
      [...supplies].sort((a, b) => b.valueUsd - a.valueUsd)[0] ?? null;
    if (!collateral) return null;

    const debt =
      allBorrows.length > 0
        ? [...allBorrows].sort((a, b) => b.valueUsd - a.valueUsd)[0]
        : null;

    const totalSupplyUsd = supplies.reduce((s, p) => s + p.valueUsd, 0);
    const totalDebtUsd = allBorrows.reduce((s, p) => s + p.valueUsd, 0);

    return {
      collateral,
      debt: debt || {
        amount: 0n,
        symbol: "USDC",
        coinType: normalizeCoinType(USDC_COIN_TYPE),
        decimals: 6,
        valueUsd: 0,
      },
      supplies,
      borrows: allBorrows,
      netValueUsd: totalSupplyUsd - totalDebtUsd,
    };
  }

  async getAccountPortfolio(address: string): Promise<AccountPortfolio> {
    this.ensureInitialized();

    const [lendingState, healthFactor] = await Promise.all([
      this.fetchLendingState(address),
      this.fetchHealthFactor(address),
    ]);

    const positions: Position[] = [];
    let totalCollateralUsd = 0;
    let totalDebtUsd = 0;
    let borrowLimitUsd = 0;
    let liquidationThresholdUsd = 0;

    for (const state of lendingState) {
      const coinType = normalizeCoinType(state.pool?.coinType ?? "");
      const reserve = getReserveByCoinType(coinType);
      const symbol = reserve?.symbol || "UNKNOWN";
      const poolCoinType = normalizeCoinType(
        state.pool?.suiCoinType ?? coinType,
      );
      const price = await getTokenPrice(poolCoinType);

      const supplyRaw = BigInt(state.supplyBalance ?? 0);
      const borrowRaw = BigInt(state.borrowBalance ?? 0);

      const getApy = (raw: any) => parseFloat(raw ?? "0") / 100;

      if (supplyRaw > 0) {
        const amount = Number(supplyRaw) / Math.pow(10, NAVI_BALANCE_DECIMALS);
        const valueUsd = amount * price;
        totalCollateralUsd += valueUsd;

        const liqThreshold = parseFloat(
          state.pool?.liquidationFactor?.threshold ?? "0.8",
        );
        const ltv = liqThreshold - 0.05;

        borrowLimitUsd += valueUsd * ltv;
        liquidationThresholdUsd += valueUsd * liqThreshold;

        positions.push({
          protocol: LendingProtocol.Navi,
          symbol,
          coinType,
          side: "supply",
          amount,
          valueUsd,
          apy: getApy(state.pool?.supplyIncentiveApyInfo?.apy),
        });
      }

      if (borrowRaw > 0) {
        const amount = Number(borrowRaw) / Math.pow(10, NAVI_BALANCE_DECIMALS);
        const valueUsd = amount * price;
        totalDebtUsd += valueUsd;

        positions.push({
          protocol: LendingProtocol.Navi,
          symbol,
          coinType,
          side: "borrow",
          amount,
          valueUsd,
          apy: getApy(state.pool?.borrowIncentiveApyInfo?.apy),
        });
      }
    }

    const netValueUsd = totalCollateralUsd - totalDebtUsd;
    let weightedSupplyApy = 0;
    let weightedBorrowApy = 0;

    for (const pos of positions) {
      if (pos.side === "supply" && totalCollateralUsd > 0) {
        weightedSupplyApy += (pos.valueUsd / totalCollateralUsd) * pos.apy;
      } else if (pos.side === "borrow" && totalDebtUsd > 0) {
        weightedBorrowApy += (pos.valueUsd / totalDebtUsd) * pos.apy;
      }
    }

    const supplyEarnings = totalCollateralUsd * weightedSupplyApy;
    const borrowCosts = totalDebtUsd * weightedBorrowApy;
    const netApy =
      netValueUsd > 0 ? (supplyEarnings - borrowCosts) / netValueUsd : 0;

    return {
      protocol: LendingProtocol.Navi,
      address,
      healthFactor,
      netValueUsd,
      totalCollateralUsd,
      totalDepositedUsd: totalCollateralUsd,
      totalDebtUsd,
      weightedBorrowsUsd: totalDebtUsd,
      borrowLimitUsd,
      liquidationThresholdUsd,
      positions,
      netApy,
      totalAnnualNetEarningsUsd: supplyEarnings - borrowCosts,
    };
  }

  async getAssetRiskParams(coinType: string): Promise<AssetRiskParams> {
    this.ensureInitialized();

    const pool = this.getPool(coinType);
    if (!pool) {
      throw new Error(
        `Navi: pool not found for ${normalizeCoinType(coinType)}`,
      );
    }

    const reserves = await this.client.getReserveData();
    const reserve = reserves.find((r) => r.id === pool.id);
    if (!reserve) {
      throw new Error(
        `Navi: reserve not found for asset id ${pool.id} (${normalizeCoinType(coinType)})`,
      );
    }

    const ltv = Number(reserve.ltv) / RAY;
    const liquidationThreshold = Number(reserve.liquidationThreshold) / RAY;
    const liquidationBonus = Number(reserve.liquidationBonus) / RAY;

    if (ltv <= 0 || ltv >= 1) {
      throw new Error(
        `Navi: invalid ltv ${ltv} for ${normalizeCoinType(coinType)}`,
      );
    }

    const maxMultiplier = 1 / (1 - ltv);
    return { ltv, liquidationThreshold, liquidationBonus, maxMultiplier };
  }

  /**
   * On-chain reserve 데이터에서 APY를 계산한다.
   * devInspect로 {uiGetter}::getter::get_reserve_data를 호출.
   * rate는 RAY format (10^27)으로 이미 연간 rate이다.
   *
   * Note: reward APY(incentive)는 on-chain에서 조회 불가 — 0으로 반환.
   */
  async getAssetApy(coinType: string): Promise<AssetApy> {
    this.ensureInitialized();

    const pool = this.getPool(coinType);
    if (!pool) {
      throw new Error(
        `Navi: pool not found for ${normalizeCoinType(coinType)}`,
      );
    }

    const reserves = await this.client.getReserveData();
    const reserve = reserves.find((r) => r.id === pool.id);

    if (!reserve) {
      throw new Error(
        `Navi: reserve not found for asset id ${pool.id} (${normalizeCoinType(coinType)})`,
      );
    }

    // RAY (10^27) → decimal. rate는 이미 연간 rate.
    const supplyApy = Number(reserve.currentSupplyRate) / RAY;
    const borrowApy = Number(reserve.currentBorrowRate) / RAY;

    return {
      supplyApy,
      rewardApy: 0, // incentive reward는 on-chain getter에 미포함
      totalSupplyApy: supplyApy,
      borrowApy,
      borrowRewardApy: 0,
    };
  }

  // ── Private: devInspect query helpers ──────────────────────────────────

  /** NaviClient.getLendingState에 위임 */
  private async fetchLendingState(address: string) {
    return this.client.getLendingState(address);
  }

  /** NaviClient.getHealthFactor에 위임 */
  private async fetchHealthFactor(address: string): Promise<number> {
    return this.client.getHealthFactor(address);
  }
}
