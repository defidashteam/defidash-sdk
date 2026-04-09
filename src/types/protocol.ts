/**
 * Protocol interface and related types
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";
import { PositionInfo, AccountPortfolio } from "./position";

/**
 * Market reserve information
 */
export interface MarketReserve {
  coinType: string;
  id: string;
  decimals: number;
  symbol: string;
}

/**
 * Asset risk parameters for leverage calculations
 *
 * Used to determine maximum multiplier and liquidation thresholds.
 *
 * @example
 * ```typescript
 * const riskParams = await protocol.getAssetRiskParams(coinType);
 * // LTV 65% → maxMultiplier = 1 / (1 - 0.65) = 2.857
 * const maxMultiplier = 1 / (1 - riskParams.ltv);
 * ```
 */
export interface AssetRiskParams {
  /** Loan-to-Value ratio (0-1). e.g., 0.65 = 65% */
  ltv: number;
  /** Liquidation threshold (0-1). Position liquidated when LTV exceeds this */
  liquidationThreshold: number;
  /** Liquidation bonus/penalty (0-1). e.g., 0.05 = 5% bonus for liquidators */
  liquidationBonus: number;
  /** Maximum multiplier based on LTV: 1 / (1 - ltv) */
  maxMultiplier: number;
}

/**
 * Asset APY information
 */
export interface AssetApy {
  /** Base supply APR (0-1). e.g., 0.05 = 5% */
  supplyApy: number;
  /** Reward supply APR (0-1). e.g., 0.02 = 2%, from reward token incentives */
  rewardApy: number;
  /** Total supply APR (base + reward) */
  totalSupplyApy: number;
  /** NET borrow cost (gross APR − borrow incentive rebates, 0-1). What borrowers actually pay. */
  borrowApy: number;
  /** Borrow incentive rebate APR (0-1). Reduces gross borrow cost. e.g., 0.02 = 2% */
  borrowRewardApy: number;
}

/**
 * Flash loan client interface
 *
 * Abstracts flash loan operations so strategy code doesn't depend
 * on a concrete implementation (e.g., ScallopFlashLoanClient).
 */
export interface IFlashLoanClient {
  /** Borrow a flash loan. Returns [loanCoin, receipt] */
  borrowFlashLoan(
    tx: Transaction,
    amount: number | bigint,
    coinName: string,
  ): [any, any];

  /** Repay a flash loan using the receipt (hot potato) */
  repayFlashLoan(
    tx: Transaction,
    coin: any,
    receipt: any,
    coinName: string,
  ): void;

  /** Get flash loan fee by querying on-chain state. */
  getFlashLoanFee(amount: bigint, coinName: string): Promise<bigint>;
}

/**
 * Common interface for all lending protocol adapters
 */
export interface ILendingProtocol {
  /** Protocol name identifier */
  readonly name: string;

  /**
   * Whether the protocol's repay function consumes the entire coin
   * - true: repay() consumes the coin entirely (e.g., Navi)
   * - false: repay() returns unused portion in the coin (e.g., Suilend)
   */
  readonly consumesRepaymentCoin: boolean;

  /**
   * Initialize the protocol client
   * Must be called before using other methods
   */
  initialize(suiClient: SuiClient): Promise<void>;

  /**
   * Get current lending position for a user
   * @param userAddress - Sui address of the user
   * @returns Position info or null if no position exists
   */
  getPosition(userAddress: string): Promise<PositionInfo | null>;

  /**
   * Deposit collateral into the lending protocol
   * @param tx - Transaction to add deposit command to
   * @param coin - Coin object to deposit
   * @param coinType - Full coin type string
   * @param userAddress - User's address (for obligation lookup)
   */
  deposit(
    tx: Transaction,
    coin: any,
    coinType: string,
    userAddress: string,
  ): Promise<void>;

  /**
   * Withdraw collateral from the lending protocol
   * @param tx - Transaction to add withdraw command to
   * @param coinType - Full coin type string
   * @param amount - Amount to withdraw (raw units as string)
   * @param userAddress - User's address
   * @returns Withdrawn coin object
   */
  withdraw(
    tx: Transaction,
    coinType: string,
    amount: string,
    userAddress: string,
  ): Promise<any>;

  /**
   * Borrow from the lending protocol
   * @param tx - Transaction to add borrow command to
   * @param coinType - Full coin type string (e.g., USDC)
   * @param amount - Amount to borrow (raw units as string)
   * @param userAddress - User's address
   * @param skipOracle - Skip oracle refresh (if already done)
   * @returns Borrowed coin object
   */
  borrow(
    tx: Transaction,
    coinType: string,
    amount: string,
    userAddress: string,
    skipOracle?: boolean,
  ): Promise<any>;

  /**
   * Repay debt to the lending protocol
   * @param tx - Transaction to add repay command to
   * @param coinType - Full coin type string
   * @param coin - Coin object to use for repayment
   * @param userAddress - User's address
   */
  repay(
    tx: Transaction,
    coinType: string,
    coin: any,
    userAddress: string,
  ): Promise<void>;

  /**
   * Refresh oracle prices (protocol-specific)
   * Must be called before deposit/borrow operations
   * @param tx - Transaction to add refresh commands to
   * @param coinTypes - Coin types to refresh oracles for
   * @param userAddress - User's address (for obligation lookup)
   * @param options - Optional: { skipPyth: true } to skip Pyth VAA update (avoids hot potato conflict)
   */
  refreshOracles(
    tx: Transaction,
    coinTypes: string[],
    userAddress: string,
    options?: { skipPyth?: boolean },
  ): Promise<void>;

  /**
   * Fetch aggregated account portfolio
   * @param address - User address
   */
  getAccountPortfolio(address: string): Promise<AccountPortfolio>;

  /**
   * Prepare adapter for a new transaction.
   * Called at the start of each strategy build to reset per-TX state.
   * (e.g., Scallop clears unstaked obligation tracking)
   */
  prepareForTransaction?(): void;

  /**
   * Get asset risk parameters for leverage calculations
   *
   * Returns LTV, liquidation threshold, and calculated max multiplier
   * for a given asset on this protocol.
   *
   * @param coinType - Full coin type string (normalized)
   * @returns Asset risk parameters including LTV and max multiplier
   *
   * @example
   * ```typescript
   * const params = await protocol.getAssetRiskParams(COIN_TYPES.SUI);
   * console.log(`LTV: ${params.ltv * 100}%`);
   * console.log(`Max Multiplier: ${params.maxMultiplier.toFixed(2)}x`);
   * ```
   */
  getAssetRiskParams(coinType: string): Promise<AssetRiskParams>;

  /**
   * Get current APY for an asset
   *
   * Returns supply and borrow APY including rewards (if applicable).
   *
   * @param coinType - Full coin type string (normalized)
   * @returns Asset APY information
   */
  getAssetApy(coinType: string): Promise<AssetApy>;
}

/**
 * Extended protocol interface for Scallop-specific operations.
 *
 * Used in deleverage flows that require direct moveCall access
 * to Scallop's on-chain modules (obligation management, staking).
 */
export interface IScallopProtocol extends ILendingProtocol {
  /** Get Scallop on-chain addresses (core, borrowIncentive, vesca) */
  getAddresses(): {
    core: {
      version: string;
      market: string;
      coinDecimalsRegistry: string;
      xOracle: string;
    };
    borrowIncentive: {
      pkg: string;
      config: string;
      incentivePools: string;
      incentiveAccounts: string;
    };
    vesca: {
      subsTable: string;
      subsWhitelist: string;
    };
  };

  /** Get user's Scallop obligations */
  getObligations(userAddress: string): Promise<
    Array<{
      id: string;
      keyId: string;
      locked: boolean;
    }>
  >;

  /** Clear pending state (e.g., unstaked obligations) */
  clearPendingState(): void;

  /** Unstake an obligation in a transaction */
  unstakeObligation(tx: Transaction, obligationId: string, obligationKeyId: string): void;
}
