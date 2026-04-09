/**
 * DeFi Dash SDK - Scallop Protocol Adapter
 *
 * Implements ILendingProtocol for Scallop
 *
 * IMPORTANT: This adapter uses direct moveCall on the provided Transaction
 * to ensure PTB compatibility with flash loans and swaps.
 *
 * BORROW INCENTIVE HANDLING:
 * - Scallop obligations can be "staked" for borrow incentive rewards (SCA, etc.)
 * - Staked obligations are "locked" and cannot perform borrow/withdraw operations
 * - This adapter automatically unstakes/restakes obligations when needed
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";
import { SUI_CLOCK_OBJECT_ID } from "@mysten/sui/utils";
import { ScallopClient } from "./client";
import { fetchScallopAddresses } from "./addresses";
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
import { FP32 } from "../../shared/constants";
import { getReserveByCoinType } from "../suilend/constants";
import { getTokenPrice } from "@7kprotocol/sdk-ts";
import {
  COIN_TYPE_MAP,
  type ScallopCoreAddresses,
  type ScallopBorrowIncentiveAddresses,
  type ScallopVeScaAddresses,
} from "./types";

/**
 * Scallop lending protocol adapter
 *
 * Addresses are fetched dynamically from Scallop SDK at initialization,
 * so they stay up-to-date when Scallop upgrades their contracts.
 */
export class ScallopAdapter implements ILendingProtocol {
  readonly name = "scallop";

  /**
   * Scallop's repay takes what it needs and leaves remaining balance in the coin.
   * The original coin object remains valid with any unused portion.
   * This is important for deleverage flow where we pass flash loan coin to repay.
   */
  readonly consumesRepaymentCoin = false;

  private client!: ScallopClient;
  private suiClient!: SuiClient;
  private initialized = false;

  // Dynamic addresses from API + UpgradeCap resolve
  private coreAddresses!: ScallopCoreAddresses;
  private borrowIncentiveAddresses!: ScallopBorrowIncentiveAddresses;
  private veScaAddresses!: ScallopVeScaAddresses;

  private coinTypeToNameMap: Record<string, string> = {};
  private coinNameToTypeMap: Record<string, string> = {};

  /**
   * Pending obligation state for first-time leverage flow.
   *
   * When a user has no existing obligation, deposit() creates one but can't
   * finalize it (return hot potato) until AFTER borrow() is called. This state
   * tracks the pending obligation between deposit() and borrow() calls within
   * the same PTB.
   *
   * IMPORTANT: This state must be cleared after use to prevent corruption.
   */
  private pendingObligation: any = null;
  private pendingObligationKey: any = null;
  private pendingHotPotato: any = null;
  private pendingUserAddress: string | null = null;

  /**
   * Track obligations that have been unstaked in the current PTB.
   * Prevents duplicate unstake calls within the same transaction.
   */
  private unstakedObligationsInPTB: Set<string> = new Set();

  async initialize(suiClient: SuiClient): Promise<void> {
    this.suiClient = suiClient;

    // MVR handles main package resolve; pyth rule resolved via UpgradeCap
    const addresses = await fetchScallopAddresses(suiClient);
    this.coreAddresses = addresses.core;
    this.borrowIncentiveAddresses = addresses.borrowIncentive;
    this.veScaAddresses = addresses.vesca;

    // Initialize ScallopClient for oracle + query
    this.client = new ScallopClient(addresses.oracle, suiClient);

    // Build coin mappings
    for (const [coinType, coinName] of Object.entries(COIN_TYPE_MAP)) {
      const normalized = normalizeCoinType(coinType);
      this.coinTypeToNameMap[normalized] = coinName;
      this.coinNameToTypeMap[coinName] = normalized;
    }

    this.initialized = true;
  }


  /**
   * Get current addresses (for external use/debugging)
   */
  getAddresses(): {
    core: ScallopCoreAddresses;
    borrowIncentive: ScallopBorrowIncentiveAddresses;
    vesca: ScallopVeScaAddresses;
  } {
    this.ensureInitialized();
    return {
      core: this.coreAddresses,
      borrowIncentive: this.borrowIncentiveAddresses,
      vesca: this.veScaAddresses,
    };
  }

  private ensureInitialized() {
    if (!this.initialized) {
      throw new Error(
        "ScallopAdapter not initialized. Call initialize() first.",
      );
    }
  }

  private getCoinName(coinType: string): string {
    const normalized = normalizeCoinType(coinType);
    const name = this.coinTypeToNameMap[normalized];
    if (!name) {
      throw new Error(`Unknown coin type for Scallop: ${coinType}`);
    }
    return name;
  }

  private getCoinType(coinName: string): string {
    const coinType = this.coinNameToTypeMap[coinName.toLowerCase()];
    if (!coinType) {
      throw new Error(`Unknown coin name for Scallop: ${coinName}`);
    }
    return coinType;
  }

  // ============================================================================
  // Query Methods (unchanged - use Scallop SDK)
  // ============================================================================

  async getPosition(userAddress: string): Promise<PositionInfo | null> {
    this.ensureInitialized();

    const obligations = await this.client.getObligations(userAddress);
    if (obligations.length === 0) return null;

    // Find first obligation with active collaterals or debts
    let collaterals: any[] = [];
    let debtItems: any[] = [];

    for (const obl of obligations) {
      const details = await this.client.queryObligation(obl.id, this.coreAddresses.market);
      if (details && (details.collaterals.length > 0 || details.debts.length > 0)) {
        collaterals = details.collaterals;
        debtItems = details.debts;
        break;
      }
    }

    if (collaterals.length === 0 && debtItems.length === 0) return null;

    // Build all supply positions
    const supplies: AssetPosition[] = await Promise.all(
      collaterals.map(async (col: any) => {
        const rawCoinType = col.coinType || col.type?.name || "";
        const coinType = normalizeCoinType(rawCoinType);
        const reserve = getReserveByCoinType(coinType);
        const decimals = reserve?.decimals || 9;
        const amount = BigInt(col.amount || col.depositAmount || 0);
        const price = await getTokenPrice(coinType);
        return {
          amount,
          symbol: reserve?.symbol || this.getCoinName(coinType).toUpperCase(),
          coinType,
          decimals,
          valueUsd: (Number(amount) / Math.pow(10, decimals)) * price,
        };
      }),
    );

    // Build all borrow positions
    const allBorrows: AssetPosition[] = await Promise.all(
      debtItems.map(async (d: any) => {
        const rawCoinType = d.coinType || d.type?.name || "";
        const coinType = normalizeCoinType(rawCoinType);
        const reserve = getReserveByCoinType(coinType);
        const decimals = reserve?.decimals || 6;
        const amount = BigInt(d.amount || d.borrowAmount || 0);
        const price = await getTokenPrice(coinType);
        return {
          amount,
          symbol: reserve?.symbol || "USDC",
          coinType,
          decimals,
          valueUsd: (Number(amount) / Math.pow(10, decimals)) * price,
        };
      }),
    );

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

  // ============================================================================
  // Transaction Methods (DIRECT moveCall - no separate context)
  // ============================================================================

  /**
   * Open a new obligation
   */
  private openObligation(tx: Transaction): [any, any, any] {
    const result = tx.moveCall({
      target: `lending@scallop/core::open_obligation::open_obligation`,
      arguments: [tx.object(this.coreAddresses.version)],
    });
    return [result[0], result[1], result[2]];
  }

  /**
   * Return obligation (consume hot potato)
   */
  private returnObligation(
    tx: Transaction,
    obligation: any,
    hotPotato: any,
  ): void {
    tx.moveCall({
      target: `lending@scallop/core::open_obligation::return_obligation`,
      arguments: [tx.object(this.coreAddresses.version), obligation, hotPotato],
    });
  }

  /**
   * Add collateral to obligation
   */
  private addCollateral(
    tx: Transaction,
    obligation: any,
    coin: any,
    coinType: string,
  ): void {
    tx.moveCall({
      target: `lending@scallop/core::deposit_collateral::deposit_collateral`,
      typeArguments: [coinType],
      arguments: [
        tx.object(this.coreAddresses.version),
        obligation,
        tx.object(this.coreAddresses.market),
        coin,
      ],
    });
  }

  /**
   * Borrow from obligation
   */
  private borrowFromObligation(
    tx: Transaction,
    obligation: any,
    obligationKey: any,
    amount: bigint,
    coinType: string,
  ): any {
    const clockRef = tx.sharedObjectRef({
      objectId: SUI_CLOCK_OBJECT_ID,
      mutable: false,
      initialSharedVersion: "1",
    });

    const result = tx.moveCall({
      target: `lending@scallop/core::borrow::borrow`,
      typeArguments: [coinType],
      arguments: [
        tx.object(this.coreAddresses.version),
        obligation,
        obligationKey,
        tx.object(this.coreAddresses.market),
        tx.object(this.coreAddresses.coinDecimalsRegistry),
        tx.pure.u64(amount),
        tx.object(this.coreAddresses.xOracle),
        clockRef,
      ],
    });

    return result[0];
  }

  /**
   * Repay debt
   */
  private repayDebt(
    tx: Transaction,
    obligation: any,
    coin: any,
    coinType: string,
  ): void {
    const clockRef = tx.sharedObjectRef({
      objectId: SUI_CLOCK_OBJECT_ID,
      mutable: false,
      initialSharedVersion: "1",
    });

    tx.moveCall({
      target: `lending@scallop/core::repay::repay`,
      typeArguments: [coinType],
      arguments: [
        tx.object(this.coreAddresses.version),
        obligation,
        tx.object(this.coreAddresses.market),
        coin,
        clockRef,
      ],
    });
  }

  // ============================================================================
  // Borrow Incentive Methods (for handling locked obligations)
  // ============================================================================

  /**
   * Unstake obligation from borrow incentive (unlocks it for borrow/withdraw)
   *
   * This must be called before borrow or withdraw on a locked obligation.
   * Error 770 (0x302) indicates the obligation is locked.
   *
   * This method tracks unstaked obligations to prevent duplicate unstake calls
   * within the same PTB.
   */
  unstakeObligation(
    tx: Transaction,
    obligationId: string,
    obligationKeyId: string,
  ): void {
    // Skip if already unstaked in this PTB
    if (this.unstakedObligationsInPTB.has(obligationId)) {
      return;
    }

    const clockRef = tx.sharedObjectRef({
      objectId: SUI_CLOCK_OBJECT_ID,
      mutable: false,
      initialSharedVersion: "1",
    });

    tx.moveCall({
      target: `borrow-incentive@scallop/core::user::unstake_v2`,
      arguments: [
        tx.object(this.borrowIncentiveAddresses.config),
        tx.object(this.borrowIncentiveAddresses.incentivePools),
        tx.object(this.borrowIncentiveAddresses.incentiveAccounts),
        tx.object(obligationKeyId),
        tx.object(obligationId),
        tx.object(this.veScaAddresses.subsTable),
        tx.object(this.veScaAddresses.subsWhitelist),
        clockRef,
      ],
    });

    // Mark as unstaked in this PTB
    this.unstakedObligationsInPTB.add(obligationId);
  }

  /**
   * Stake obligation to borrow incentive (locks it for rewards)
   *
   * This can be called after borrow/withdraw to re-enable rewards.
   */
  stakeObligation(
    tx: Transaction,
    obligationId: string,
    obligationKeyId: string,
  ): void {
    const clockRef = tx.sharedObjectRef({
      objectId: SUI_CLOCK_OBJECT_ID,
      mutable: false,
      initialSharedVersion: "1",
    });

    tx.moveCall({
      target: `borrow-incentive@scallop/core::user::stake`,
      arguments: [
        tx.object(this.borrowIncentiveAddresses.config),
        tx.object(this.borrowIncentiveAddresses.incentivePools),
        tx.object(this.borrowIncentiveAddresses.incentiveAccounts),
        tx.object(obligationKeyId),
        tx.object(obligationId),
        tx.object(this.coreAddresses.obligationAccessStore),
        clockRef,
      ],
    });
  }

  /**
   * Check if an obligation is locked (staked in borrow incentive)
   */
  async isObligationLocked(obligationId: string): Promise<boolean> {
    this.ensureInitialized();
    const response = await this.suiClient.getObject({
      id: obligationId,
      options: { showContent: true },
    });

    if (response.data?.content?.dataType === "moveObject") {
      const fields = response.data.content.fields as any;
      return Boolean(fields.lock_key);
    }
    return false;
  }

  /**
   * Clear pending obligation state
   *
   * Call this if a transaction fails after deposit() but before borrow()
   * to reset the adapter state.
   *
   * Also clears the unstaked obligations tracking for the next PTB.
   */
  prepareForTransaction(): void {
    this.pendingObligation = null;
    this.pendingObligationKey = null;
    this.pendingHotPotato = null;
    this.pendingUserAddress = null;
    this.unstakedObligationsInPTB.clear();
  }

  clearPendingState(): void {
    this.prepareForTransaction();
  }

  /**
   * Check if there's a pending obligation (for debugging)
   */
  hasPendingObligation(): boolean {
    return this.pendingObligation !== null;
  }

  // ============================================================================
  // ILendingProtocol Implementation
  // ============================================================================

  async deposit(
    tx: Transaction,
    coin: any,
    coinType: string,
    userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);
    const obligations = await this.client.getObligations(userAddress);

    if (obligations.length > 0) {
      // Use existing obligation
      const obligationId = obligations[0].id;
      this.addCollateral(tx, tx.object(obligationId), coin, normalized);
    } else {
      // Create new obligation - DO NOT return it yet!
      // We need to keep the obligation/key references valid for the borrow call
      // that happens later in the same transaction (leverage flow)
      const [obligation, obligationKey, hotPotato] = this.openObligation(tx);
      this.addCollateral(tx, obligation, coin, normalized);

      // Store references for borrow in same transaction
      // Note: We delay returnObligation until AFTER borrow is called
      this.pendingObligation = obligation;
      this.pendingObligationKey = obligationKey;
      this.pendingHotPotato = hotPotato;
      this.pendingUserAddress = userAddress;
    }
  }

  /**
   * Withdraw collateral from obligation
   *
   * Automatically unstakes locked obligations (staked in borrow incentive).
   * Does NOT restake after - call stakeObligation manually if needed.
   *
   * @param tx - Transaction to add calls to
   * @param coinType - Type of coin to withdraw
   * @param amount - Amount to withdraw (raw units)
   * @param userAddress - User's address
   */
  async withdraw(
    tx: Transaction,
    coinType: string,
    amount: string,
    userAddress: string,
  ): Promise<any> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);
    const obligations = await this.client.getObligations(userAddress);

    if (obligations.length === 0) {
      throw new Error("No obligation found for withdrawal");
    }

    const obligation = obligations[0];
    const obligationId = obligation.id;
    const obligationKeyId = obligation.keyId;
    const isLocked = obligation.locked;

    // Auto-unstake if obligation is locked (staked in borrow incentive)
    if (isLocked) {
      this.unstakeObligation(tx, obligationId, obligationKeyId);
    }

    const clockRef = tx.sharedObjectRef({
      objectId: SUI_CLOCK_OBJECT_ID,
      mutable: false,
      initialSharedVersion: "1",
    });

    const result = tx.moveCall({
      target: `lending@scallop/core::withdraw_collateral::withdraw_collateral`,
      typeArguments: [normalized],
      arguments: [
        tx.object(this.coreAddresses.version),
        tx.object(obligationId),
        tx.object(obligationKeyId),
        tx.object(this.coreAddresses.market),
        tx.object(this.coreAddresses.coinDecimalsRegistry),
        tx.pure.u64(BigInt(amount)),
        tx.object(this.coreAddresses.xOracle),
        clockRef,
      ],
    });

    return result[0];
  }

  /**
   * Borrow from obligation
   *
   * Automatically unstakes locked obligations (staked in borrow incentive).
   * Does NOT restake after - call stakeObligation manually if needed.
   *
   * @param tx - Transaction to add calls to
   * @param coinType - Type of coin to borrow
   * @param amount - Amount to borrow (raw units)
   * @param userAddress - User's address
   * @param _skipOracle - Unused (kept for interface compatibility)
   */
  async borrow(
    tx: Transaction,
    coinType: string,
    amount: string,
    userAddress: string,
    _skipOracle?: boolean,
  ): Promise<any> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);
    const obligations = await this.client.getObligations(userAddress);

    // Check if we have a pending obligation from deposit in same transaction
    if (
      obligations.length === 0 &&
      this.pendingObligation &&
      this.pendingObligationKey &&
      this.pendingHotPotato
    ) {
      // Use pending obligation created earlier in this transaction
      // New obligations are never locked, so no need to unstake
      const result = this.borrowFromObligation(
        tx,
        this.pendingObligation,
        this.pendingObligationKey,
        BigInt(amount),
        normalized,
      );

      // NOW finalize the obligation (after borrow, not after deposit!)
      this.returnObligation(tx, this.pendingObligation, this.pendingHotPotato);
      tx.transferObjects([this.pendingObligationKey], this.pendingUserAddress!);

      // Clear pending state after use
      this.pendingObligation = null;
      this.pendingObligationKey = null;
      this.pendingHotPotato = null;
      this.pendingUserAddress = null;

      return result;
    }

    if (obligations.length === 0) {
      throw new Error("No obligation found for borrowing");
    }

    const obligation = obligations[0];
    const obligationId = obligation.id;
    const obligationKeyId = obligation.keyId;
    const isLocked = obligation.locked;

    // Auto-unstake if obligation is locked (staked in borrow incentive)
    if (isLocked) {
      this.unstakeObligation(tx, obligationId, obligationKeyId);
    }

    return this.borrowFromObligation(
      tx,
      tx.object(obligationId),
      tx.object(obligationKeyId),
      BigInt(amount),
      normalized,
    );
  }

  /**
   * Repay debt to obligation
   *
   * IMPORTANT: Repay operations also require the obligation to be unlocked!
   * This method automatically unstakes locked obligations before repaying.
   *
   * @param tx - Transaction to add calls to
   * @param coinType - Type of coin to repay
   * @param coin - Coin object to repay with
   * @param userAddress - User's address
   */
  async repay(
    tx: Transaction,
    coinType: string,
    coin: any,
    userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);
    const obligations = await this.client.getObligations(userAddress);

    if (obligations.length === 0) {
      throw new Error("No obligation found for repayment");
    }

    const obligation = obligations[0];
    const obligationId = obligation.id;
    const obligationKeyId = obligation.keyId;
    const isLocked = obligation.locked;

    // Auto-unstake if obligation is locked (required for repay operations)
    if (isLocked) {
      this.unstakeObligation(tx, obligationId, obligationKeyId);
    }

    this.repayDebt(tx, tx.object(obligationId), coin, normalized);
  }

  async refreshOracles(
    tx: Transaction,
    coinTypes: string[],
    _userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    // Convert coinTypes to Scallop coin names
    const coinNames = coinTypes
      .map((ct) => {
        const normalized = normalizeCoinType(ct);
        return this.coinTypeToNameMap[normalized];
      })
      .filter(Boolean);

    if (coinNames.length === 0) return;

    // Direct moveCall로 xOracle 3-step 업데이트 (ScallopClient에 위임)
    await this.client.refreshOracles(tx, coinNames);
  }

  /**
   * Get all obligations for a user with their locked status
   *
   * @param userAddress - User's address
   * @returns Array of obligation info with locked status
   */
  async getObligations(userAddress: string): Promise<
    Array<{
      id: string;
      keyId: string;
      locked: boolean;
    }>
  > {
    this.ensureInitialized();
    const obligations = await this.client.getObligations(userAddress);

    // 활성 포지션이 있는 obligation을 먼저 반환
    // deleverage strategy가 obligations[0]을 사용하므로 순서가 중요
    const sorted: typeof obligations = [];
    const empty: typeof obligations = [];

    for (const obl of obligations) {
      const details = await this.client.queryObligation(obl.id);
      if (details.collaterals.length > 0 || details.debts.length > 0) {
        sorted.push(obl);
      } else {
        empty.push(obl);
      }
    }

    return [...sorted, ...empty].map((o) => ({
      id: o.id,
      keyId: o.keyId,
      locked: o.locked ?? false,
    }));
  }

  /**
   * Get detailed obligation data including collaterals and debts
   *
   * @param obligationId - Obligation ID to query
   * @returns Detailed obligation data or null if not found
   */
  async getObligationDetails(obligationId: string): Promise<{
    collaterals: Array<{
      coinType: string;
      amount: string;
    }>;
    debts: Array<{
      coinType: string;
      amount: string;
    }>;
    locked: boolean;
  } | null> {
    this.ensureInitialized();

    const [obligationData, isLocked] = await Promise.all([
      this.client.queryObligation(obligationId),
      this.isObligationLocked(obligationId),
    ]);

    if (!obligationData) return null;

    const oblData = obligationData as any;
    const collaterals = (oblData.collaterals || []).map((col: any) => ({
      coinType: normalizeCoinType(col.coinType || col.type?.name || ""),
      amount: String(col.amount || col.depositAmount || 0),
    }));

    const debts = (oblData.debts || []).map((d: any) => ({
      coinType: normalizeCoinType(d.coinType || d.type?.name || ""),
      amount: String(d.amount || d.borrowAmount || 0),
    }));

    return {
      collaterals,
      debts,
      locked: isLocked,
    };
  }

  async getAccountPortfolio(address: string): Promise<AccountPortfolio> {
    this.ensureInitialized();

    const emptyPortfolio: AccountPortfolio = {
      protocol: LendingProtocol.Scallop,
      address,
      healthFactor: Infinity,
      netValueUsd: 0,
      totalCollateralUsd: 0,
      totalDebtUsd: 0,
      positions: [],
    };

    const obligations = await this.client.getObligations(address);
    if (obligations.length === 0) return emptyPortfolio;

    const obligation = await this.client.queryObligation(obligations[0].id);
    if (!obligation) return emptyPortfolio;

    const positions: Position[] = [];
    let totalCollateralUsd = 0;
    let totalDebtUsd = 0;

    const oblData = obligation as any;
    const collaterals = oblData.collaterals || [];
    const debts = oblData.debts || [];

    for (const col of collaterals) {
      const coinType = normalizeCoinType(col.coinType || col.type?.name || "");
      const reserve = getReserveByCoinType(coinType);
      const decimals = reserve?.decimals || 9;
      const amount =
        Number(col.amount || col.depositAmount || 0) / Math.pow(10, decimals);
      const price = await getTokenPrice(coinType);
      const valueUsd = amount * price;

      totalCollateralUsd += valueUsd;
      positions.push({
        protocol: LendingProtocol.Scallop,
        coinType,
        symbol: reserve?.symbol || "UNKNOWN",
        side: "supply",
        amount,
        valueUsd,
        apy: 0,
      });
    }

    for (const d of debts) {
      const coinType = normalizeCoinType(d.coinType || d.type?.name || "");
      const reserve = getReserveByCoinType(coinType);
      const decimals = reserve?.decimals || 6;
      const amount =
        Number(d.amount || d.borrowAmount || 0) / Math.pow(10, decimals);
      const price = await getTokenPrice(coinType);
      const valueUsd = amount * price;

      totalDebtUsd += valueUsd;
      positions.push({
        protocol: LendingProtocol.Scallop,
        coinType,
        symbol: reserve?.symbol || "USDC",
        side: "borrow",
        amount,
        valueUsd,
        apy: 0,
      });
    }

    return {
      protocol: LendingProtocol.Scallop,
      address,
      healthFactor:
        totalDebtUsd > 0 ? totalCollateralUsd / totalDebtUsd : Infinity,
      netValueUsd: totalCollateralUsd - totalDebtUsd,
      totalCollateralUsd,
      totalDebtUsd,
      positions,
    };
  }

  // ============================================================================
  // Helper Methods for External Use
  // ============================================================================

  /**
   * Get Scallop coin name from full coin type
   *
   * @param coinType - Full coin type (e.g., "0x2::sui::SUI")
   * @returns Scallop coin name (e.g., "sui") or undefined if not found
   */
  getCoinNameFromType(coinType: string): string | undefined {
    const normalized = normalizeCoinType(coinType);
    return this.coinTypeToNameMap[normalized];
  }

  /**
   * Get full coin type from Scallop coin name
   *
   * @param coinName - Scallop coin name (e.g., "sui")
   * @returns Full coin type or undefined if not found
   */
  getCoinTypeFromName(coinName: string): string | undefined {
    return this.coinNameToTypeMap[coinName.toLowerCase()];
  }

  /**
   * Get all supported coin types with their Scallop names
   *
   * @returns Map of coin type to Scallop name
   */
  getSupportedCoins(): Record<string, string> {
    return { ...this.coinTypeToNameMap };
  }

  /**
   * Get the underlying Scallop SDK instance
   *
   * Useful for advanced operations not covered by this adapter.
   *
   * @returns Scallop SDK instance
   */
  /** @deprecated Scallop SDK removed — use ScallopClient methods directly */
  getScallopSDK(): any {
    throw new Error("Scallop SDK removed. Use adapter methods directly.");
  }

  /** @deprecated Scallop SDK removed — use ScallopClient methods directly */
  getScallopQuery(): any {
    throw new Error("Scallop SDK removed. Use adapter methods directly.");
  }

  /**
   * Find the first obligation with active positions
   *
   * @param userAddress - User's address
   * @returns Obligation with collaterals/debts or null
   */
  async findActiveObligation(userAddress: string): Promise<{
    id: string;
    keyId: string;
    locked: boolean;
    collaterals: Array<{ coinType: string; amount: string }>;
    debts: Array<{ coinType: string; amount: string }>;
  } | null> {
    this.ensureInitialized();

    const obligations = await this.getObligations(userAddress);
    if (obligations.length === 0) return null;

    for (const obl of obligations) {
      const details = await this.getObligationDetails(obl.id);
      if (
        details &&
        (details.collaterals.length > 0 || details.debts.length > 0)
      ) {
        return {
          id: obl.id,
          keyId: obl.keyId,
          locked: obl.locked,
          collaterals: details.collaterals,
          debts: details.debts,
        };
      }
    }

    return null;
  }

  /**
   * Restake obligation after borrow/withdraw operations (optional)
   *
   * Call this at the end of a PTB if you want to continue earning
   * borrow incentive rewards after operations that required unstaking.
   *
   * @param tx - Transaction to add stake call to
   * @param userAddress - User's address
   *
   * @example
   * ```typescript
   * // At the end of a deleverage PTB
   * await scallop.restakeObligationIfNeeded(tx, userAddress);
   * ```
   */
  async restakeObligationIfNeeded(
    tx: Transaction,
    userAddress: string,
  ): Promise<void> {
    this.ensureInitialized();

    const obligations = await this.client.getObligations(userAddress);
    if (obligations.length === 0) return;

    const obligation = obligations[0];

    // Only restake if it was previously locked (and we unstaked it)
    // We can't know for sure if we unstaked it in this PTB, so we
    // check if it has any positions that would benefit from staking
    const details = await this.getObligationDetails(obligation.id);
    if (details && details.debts.length > 0) {
      // Has debts = can earn borrow incentives
      this.stakeObligation(tx, obligation.id, obligation.keyId);
    }
  }

  /**
   * Get the SuiClient instance (for external use)
   */
  getSuiClient(): SuiClient {
    this.ensureInitialized();
    return this.suiClient;
  }

  /**
   * Get asset risk parameters for leverage calculations
   *
   * Queries on-chain risk_models table directly from the Scallop Market object,
   * bypassing the SDK's buggy queryMarket() (isLayerZeroAsset crash).
   *
   * On-chain layout:
   *   Market → risk_models (Table) → [TypeName key] → RiskModel
   *   RiskModel fields are FixedPoint32 (u64 / 2^32 → 0-1 decimal)
   */
  async getAssetRiskParams(coinType: string): Promise<AssetRiskParams> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);

    // Step 1: Get risk_models table ID from Market object
    const marketObj = await this.suiClient.getObject({
      id: this.coreAddresses.market,
      options: { showContent: true },
    });
    const marketFields = (marketObj.data?.content as any)?.fields;
    const riskModelTableId =
      marketFields?.risk_models?.fields?.table?.fields?.id?.id;
    if (!riskModelTableId) {
      throw new Error(`Scallop: failed to read risk_models table from market object`);
    }

    // Step 2: Query risk model for the coin type
    // Dynamic field key: coin type without "0x" prefix
    const coinTypeKey = normalized.startsWith("0x")
      ? normalized.slice(2)
      : normalized;

    const resp = await this.suiClient.getDynamicFieldObject({
      parentId: riskModelTableId,
      name: {
        type: "0x1::type_name::TypeName",
        value: { name: coinTypeKey },
      },
    });

    const rm = (resp.data?.content as any)?.fields?.value?.fields;
    if (!rm) {
      throw new Error(`Scallop: risk model not found for ${normalized} (not a supported collateral)`);
    }

    // Step 3: Parse FixedPoint32 values (u64 / 2^32)
    const ltv = Number(rm.collateral_factor?.fields?.value) / FP32;
    const liquidationThreshold =
      Number(rm.liquidation_factor?.fields?.value) / FP32;
    const liquidationBonus =
      Number(rm.liquidation_discount?.fields?.value) / FP32;

    if (isNaN(ltv) || ltv <= 0 || ltv >= 1) {
      throw new Error(`Scallop: invalid ltv ${ltv} for ${normalized}`);
    }

    const maxMultiplier = 1 / (1 - ltv);

    return {
      ltv,
      liquidationThreshold,
      liquidationBonus,
      maxMultiplier,
    };
  }

  /**
   * On-chain APY 계산.
   * Market object의 interest_models + balance_sheets를 읽어서
   * piecewise linear interpolation으로 borrow/supply APY를 계산한다.
   *
   * Note: reward APY(incentive)는 on-chain에서 조회 불가 — 0으로 반환.
   */
  async getAssetApy(coinType: string): Promise<AssetApy> {
    this.ensureInitialized();

    const normalized = normalizeCoinType(coinType);
    const coinName = this.coinTypeToNameMap[normalized];

    if (!coinName) {
      throw new Error(`Scallop: coin type not found in mapping: ${normalized}`);
    }

    const { supplyApy, borrowApy } = await this.client.queryAssetApy(
      this.coreAddresses.market,
      coinName,
    );

    return {
      supplyApy,
      rewardApy: 0,
      totalSupplyApy: supplyApy,
      borrowApy,
      borrowRewardApy: 0,
    };
  }
}

