/**
 * DeFi Dash SDK - Suilend Protocol Adapter
 *
 * Implements ILendingProtocol for Suilend
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";
import { SuilendDirectClient } from "./client";
import { getSuilendIds } from "./addresses";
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
import { normalizeCoinType, aprToApy } from "../../utils";
import { WAD, BASIS_POINTS } from "../../shared/constants";
import { getReserveByCoinType } from "./constants";
import { getTokenPrice } from "@7kprotocol/sdk-ts";

/**
 * Suilend lending protocol adapter
 */
export class SuilendAdapter implements ILendingProtocol {
  readonly name = "suilend";
  readonly consumesRepaymentCoin = false; // Suilend returns unused portion
  private client!: SuilendDirectClient;
  private initialized = false;

  /** Per-TX cache: avoids duplicate getObligationOwnerCaps RPC calls within a single TX build */
  private capsCache: Map<string, Array<{ id: string; obligationId: string }>> = new Map();

  async initialize(suiClient: SuiClient): Promise<void> {
    const ids = getSuilendIds();
    this.client = new SuilendDirectClient(ids, suiClient);
    await this.client.loadReserves();
    this.initialized = true;
  }

  prepareForTransaction(): void {
    this.capsCache.clear();
  }

  private ensureInitialized() {
    if (!this.initialized) {
      throw new Error(
        "SuilendAdapter not initialized. Call initialize() first.",
      );
    }
  }

  /**
   * Get obligation owner caps with per-TX caching.
   * First call per userAddress hits RPC; subsequent calls return cached result.
   */
  private async getCaps(userAddress: string): Promise<Array<{ id: string; obligationId: string }>> {
    const cached = this.capsCache.get(userAddress);
    if (cached) return cached;

    const caps = await this.client.getObligationOwnerCaps(userAddress);
    this.capsCache.set(userAddress, caps);
    return caps;
  }

  /**
   * Find raw reserve data by coinType from loaded reserves.
   * Returns the raw on-chain reserve JSON fields.
   */
  private findRawReserve(coinType: string): any | null {
    const normalized = normalizeCoinType(coinType);
    const reserveInfo = this.client.getReserves().find(
      (r) => r.coinType === normalized,
    );
    return reserveInfo ?? null;
  }

  async getPosition(userAddress: string): Promise<PositionInfo | null> {
    this.ensureInitialized();

    const caps = await this.getCaps(userAddress);

    if (caps.length === 0) return null;

    const obligation = await this.client.getObligation(caps[0].obligationId);

    if (!obligation) return null;

    const deposits = obligation.deposits || [];
    const borrows = obligation.borrows || [];

    if (deposits.length === 0 && borrows.length === 0) return null;

    // Build all supply positions (filter out zero-amount deposits left after full withdrawal)
    const supplies: AssetPosition[] = (await Promise.all(
      deposits.map(async (deposit: any) => {
        const coinType = normalizeCoinType(deposit.coinType.name);
        const reserve = getReserveByCoinType(coinType);
        const amount = BigInt(deposit.liquidityAmount);
        if (amount === 0n) return null;
        const price = await getTokenPrice(coinType);
        const decimals = reserve?.decimals || 9;
        const valueUsd = (Number(amount) / Math.pow(10, decimals)) * price;
        return {
          amount,
          symbol: reserve?.symbol || "???",
          coinType,
          decimals,
          valueUsd,
        };
      }),
    )).filter((s): s is AssetPosition => s !== null);

    // Build all borrow positions (filter out zero-amount borrows left after full repay)
    const allBorrows: AssetPosition[] = (await Promise.all(
      borrows.map(async (borrow: any) => {
        const coinType = normalizeCoinType(borrow.coinType.name);
        const reserve = getReserveByCoinType(coinType);
        const rawAmount = BigInt(borrow.borrowedAmount.value);
        const amount = rawAmount / WAD;
        if (amount === 0n) return null;
        const price = await getTokenPrice(coinType);
        const decimals = reserve?.decimals || 6;
        const valueUsd = (Number(amount) / Math.pow(10, decimals)) * price;
        return {
          amount,
          symbol: reserve?.symbol || "USDC",
          coinType,
          decimals,
          valueUsd,
        };
      }),
    )).filter((b): b is AssetPosition => b !== null);

    // Primary = largest by USD value
    const collateral = [...supplies].sort((a, b) => b.valueUsd - a.valueUsd)[0] ?? null;
    if (!collateral) return null;

    const debt = allBorrows.length > 0
      ? [...allBorrows].sort((a, b) => b.valueUsd - a.valueUsd)[0]
      : null;

    const totalSupplyUsd = supplies.reduce((s, p) => s + p.valueUsd, 0);
    const totalDebtUsd = allBorrows.reduce((s, p) => s + p.valueUsd, 0);

    return {
      collateral,
      debt: debt || {
        amount: 0n,
        symbol: "USDC",
        coinType: USDC_COIN_TYPE,
        decimals: 6,
        valueUsd: 0,
      },
      supplies,
      borrows: allBorrows,
      netValueUsd: totalSupplyUsd - totalDebtUsd,
    };
  }

  async deposit(
    tx: Transaction,
    coin: any,
    coinType: string,
    userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const caps = await this.getCaps(userAddress);

    let obligationOwnerCap: any;
    let isNew = false;

    if (caps.length > 0) {
      obligationOwnerCap = caps[0].id;
    } else {
      // Create new obligation
      obligationOwnerCap = this.client.createObligation(tx);
      isNew = true;
    }

    this.client.deposit(tx, coin, coinType, obligationOwnerCap);

    if (isNew) {
      tx.transferObjects([obligationOwnerCap], userAddress);
    }
  }

  async withdraw(
    tx: Transaction,
    coinType: string,
    amount: string,
    userAddress: string,
  ): Promise<any> {
    this.ensureInitialized();

    const caps = await this.getCaps(userAddress);

    if (caps.length === 0) {
      throw new Error("No obligation found for withdrawal");
    }

    // Suilend withdraw_ctokens expects cToken amount, not liquidity amount.
    // Read the exact deposited_ctoken_amount from obligation to avoid
    // liquidity↔cToken rounding dust (integer division truncation).
    const cap = caps[0];
    const obligation = await this.client.getObligation(cap.obligationId);
    const normalized = normalizeCoinType(coinType);
    const deposit = obligation?.deposits?.find(
      (d: any) => normalizeCoinType(d.coinType.name) === normalized,
    );
    const depositedCtoken = BigInt(deposit?.depositedCtokenAmount ?? "0");

    // Use exact cToken amount if withdrawing full position, otherwise convert
    const requestedLiquidity = BigInt(amount);
    const ctokenAmount = depositedCtoken > 0n
      && requestedLiquidity >= BigInt(deposit?.liquidityAmount ?? "0")
      ? depositedCtoken  // Full withdrawal: use exact cToken to avoid dust
      : this.client.liquidityToCtoken(coinType, requestedLiquidity);

    const result = this.client.withdraw(tx, coinType, ctokenAmount, cap.id);
    return result[0];
  }

  async borrow(
    tx: Transaction,
    coinType: string,
    amount: string,
    userAddress: string,
    skipOracle = false,
  ): Promise<any> {
    this.ensureInitialized();

    const caps = await this.getCaps(userAddress);

    if (caps.length === 0) {
      throw new Error("No obligation found for borrowing");
    }

    const cap = caps[0];
    const result = this.client.borrow(tx, coinType, BigInt(amount), cap.id);
    return result[0];
  }

  async repay(
    tx: Transaction,
    coinType: string,
    coin: any,
    userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const caps = await this.getCaps(userAddress);

    if (caps.length === 0) {
      throw new Error("No obligation found for repayment");
    }

    this.client.repay(tx, coinType, coin, caps[0].obligationId);
  }

  async refreshOracles(
    tx: Transaction,
    coinTypes: string[],
    userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const caps = await this.getCaps(userAddress);

    // Direct moveCall: Pyth + refresh_reserve_price per coinType
    // 기존 SDK의 refreshAll은 obligation의 기존 coinTypes + 요청된 coinTypes를 모두 갱신했지만,
    // 우리는 요청된 coinTypes만 갱신한다 (Navi 패턴과 동일).
    // 기존 포지션의 oracle도 필요하면 여기서 추가.
    const allCoinTypes = [...coinTypes];

    if (caps.length > 0) {
      const obligation = await this.client.getObligation(caps[0].obligationId);
      if (obligation) {
        for (const d of obligation.deposits) {
          const ct = normalizeCoinType(d.coinType.name);
          if (!allCoinTypes.some((c) => normalizeCoinType(c) === ct)) {
            allCoinTypes.push(ct);
          }
        }
        for (const b of obligation.borrows) {
          const ct = normalizeCoinType(b.coinType.name);
          if (!allCoinTypes.some((c) => normalizeCoinType(c) === ct)) {
            allCoinTypes.push(ct);
          }
        }
      }
    }

    await this.client.refreshOracles(tx, allCoinTypes);
  }

  async getAccountPortfolio(address: string): Promise<AccountPortfolio> {
    this.ensureInitialized();

    const caps = await this.getCaps(address);

    const emptyPortfolio: AccountPortfolio = {
      protocol: LendingProtocol.Suilend,
      address,
      healthFactor: Infinity,
      netValueUsd: 0,
      totalCollateralUsd: 0,
      totalDepositedUsd: 0,
      totalDebtUsd: 0,
      weightedBorrowsUsd: 0,
      borrowLimitUsd: 0,
      liquidationThresholdUsd: 0,
      positions: [],
      netApy: 0,
      totalAnnualNetEarningsUsd: 0,
    };

    if (caps.length === 0) {
      return emptyPortfolio;
    }

    // Simplified portfolio using getPosition data (SDK parsers removed)
    const obligation = await this.client.getObligation(caps[0].obligationId);
    if (!obligation) return emptyPortfolio;

    const deposits = obligation.deposits || [];
    const borrows = obligation.borrows || [];
    if (deposits.length === 0 && borrows.length === 0) return emptyPortfolio;

    const positions: Position[] = [];
    let totalCollateralUsd = 0;
    let totalDebtUsd = 0;

    for (const d of deposits) {
      const coinType = normalizeCoinType(d.coinType.name);
      const reserve = getReserveByCoinType(coinType);
      const decimals = reserve?.decimals || 9;
      const amount = Number(BigInt(d.liquidityAmount)) / Math.pow(10, decimals);
      const price = await getTokenPrice(coinType);
      const valueUsd = amount * price;
      totalCollateralUsd += valueUsd;

      positions.push({
        protocol: LendingProtocol.Suilend,
        coinType,
        symbol: reserve?.symbol || coinType.split("::").pop() || "???",
        side: "supply",
        amount,
        valueUsd,
        apy: 0, // Simplified — APY requires parseReserve which is SDK-dependent
      });
    }

    for (const b of borrows) {
      const coinType = normalizeCoinType(b.coinType.name);
      const reserve = getReserveByCoinType(coinType);
      const decimals = reserve?.decimals || 6;
      const amount = Number(BigInt(b.borrowedAmount.value) / WAD) / Math.pow(10, decimals);
      const price = await getTokenPrice(coinType);
      const valueUsd = amount * price;
      totalDebtUsd += valueUsd;

      positions.push({
        protocol: LendingProtocol.Suilend,
        coinType,
        symbol: reserve?.symbol || "USDC",
        side: "borrow",
        amount,
        valueUsd,
        apy: 0,
      });
    }

    const netValueUsd = totalCollateralUsd - totalDebtUsd;

    return {
      protocol: LendingProtocol.Suilend,
      address,
      healthFactor: totalDebtUsd > 0 ? totalCollateralUsd / totalDebtUsd : Infinity,
      netValueUsd,
      totalCollateralUsd,
      totalDepositedUsd: totalCollateralUsd,
      totalDebtUsd,
      weightedBorrowsUsd: totalDebtUsd,
      borrowLimitUsd: 0,
      liquidationThresholdUsd: 0,
      positions,
      netApy: 0,
      totalAnnualNetEarningsUsd: 0,
    };
  }

  /**
   * Get asset risk parameters for leverage calculations
   *
   * Suilend uses:
   * - openLtvPct: LTV for opening positions (0-100)
   * - closeLtvPct: LTV for liquidation threshold (0-100)
   * - liquidationBonusBps: Liquidation bonus in basis points
   */
  async getAssetRiskParams(coinType: string): Promise<AssetRiskParams> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);

    // Find reserve from raw on-chain data (loaded at init)
    const rawReserve = this.findRawReserve(normalized);

    if (!rawReserve) {
      throw new Error(`Suilend: reserve not found for ${normalized}`);
    }

    const config = rawReserve.config;
    if (!config) {
      throw new Error(`Suilend: reserve config missing for ${normalized}`);
    }

    // on-chain fields are snake_case: open_ltv_pct, close_ltv_pct, liquidation_bonus_bps
    const ltv = Number(config.open_ltv_pct ?? config.openLtvPct ?? 0) / 100;
    const liquidationThreshold = Number(config.close_ltv_pct ?? config.closeLtvPct ?? 0) / 100;
    const liquidationBonus = Number(config.liquidation_bonus_bps ?? config.liquidationBonusBps ?? 0) / BASIS_POINTS;
    // maxMultiplier = 1 / (1 - ltv), with safety margin
    const maxMultiplier = ltv > 0 ? 1 / (1 - ltv) : 1;

    return {
      ltv,
      liquidationThreshold,
      liquidationBonus,
      maxMultiplier,
    };
  }

  /**
   * Get current supply/borrow APY for an asset.
   *
   * Ported from tmp/suilend/sdk/sdk/src/utils/simulate.ts:
   *   - calculateUtilizationPercent
   *   - calculateBorrowAprPercent (piecewise linear interpolation)
   *   - calculateDepositAprPercent (= utilization × borrowApr × (1 - spreadFee))
   *   - APR → APY: (1 + apr/365)^365 - 1
   */
  async getAssetApy(coinType: string): Promise<AssetApy> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);
    const rawReserve = this.findRawReserve(normalized);

    if (!rawReserve) {
      throw new Error(`Suilend: reserve not found for ${normalized}`);
    }

    const config = rawReserve.config;
    const mintDecimals = rawReserve.mintDecimals;

    // 1. Utilization = borrowedAmount / (borrowedAmount + availableAmount)
    const availableAmount = Number(rawReserve.availableAmount) / 10 ** mintDecimals;
    const borrowedAmount = Number(rawReserve.borrowedAmount) / Number(WAD) / 10 ** mintDecimals;
    const totalDeposited = borrowedAmount + availableAmount;
    const utilization = totalDeposited > 0 ? borrowedAmount / totalDeposited : 0;
    const utilizationPercent = utilization * 100;

    // 2. Borrow APR: piecewise linear interpolation from interest rate curve
    const interestRateUtils: number[] = (config.interest_rate_utils ?? []).map(Number);
    const interestRateAprs: number[] = (config.interest_rate_aprs ?? []).map(
      (v: any) => Number(v) / 100,
    );
    const borrowAprPercent = linearlyInterpolate(
      interestRateUtils,
      interestRateAprs,
      utilizationPercent,
    );

    // 3. Supply APR = utilization × borrowApr × (1 - spreadFeeBps/10000)
    const spreadFeeBps = Number(config.spread_fee_bps ?? 0);
    const supplyAprPercent =
      (utilizationPercent / 100) *
      (borrowAprPercent / 100) *
      (1 - spreadFeeBps / BASIS_POINTS) *
      100;

    // 4. APR → APY: (1 + apr/365)^365 - 1
    const supplyApy = aprToApy(supplyAprPercent / 100);
    const borrowApy = aprToApy(borrowAprPercent / 100);

    // TODO: Reward APY requires parsing depositsPoolRewardManager/borrowsPoolRewardManager
    // which is complex. For now return 0 for reward APY.
    return {
      supplyApy,
      rewardApy: 0,
      totalSupplyApy: supplyApy,
      borrowApy,
      borrowRewardApy: 0,
    };
  }
}

// ── Helper Functions ────────────────────────────────────────────────────────

/**
 * Piecewise linear interpolation (ported from Suilend SDK utils/index.ts)
 *
 * @param xValues - Utilization % breakpoints (e.g. [0, 50, 80, 100])
 * @param yValues - APR % at each breakpoint
 * @param x       - Current utilization %
 */
function linearlyInterpolate(
  xValues: number[],
  yValues: number[],
  x: number,
): number {
  if (xValues.length === 0 || yValues.length === 0) return 0;
  if (xValues.length !== yValues.length) return 0;

  for (let i = 1; i < xValues.length; i++) {
    const leftX = xValues[i - 1];
    const rightX = xValues[i];
    const leftY = yValues[i - 1];
    const rightY = yValues[i];

    if (x >= leftX && x <= rightX) {
      if (rightX === leftX) return leftY;
      const weight = (x - leftX) / (rightX - leftX);
      return leftY + weight * (rightY - leftY);
    }
  }
  // Extrapolate: return last value
  return yValues[yValues.length - 1];
}

