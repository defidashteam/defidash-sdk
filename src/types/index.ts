/**
 * DeFi Dash SDK - Type Definitions
 *
 * Central export for all types, interfaces, enums, and constants
 */

// Enums and common types
export { LendingProtocol, type PositionSide } from "./common";

// Position and portfolio types
export type {
  AssetPosition,
  PositionInfo,
  Position,
  AccountPortfolio,
  MarketAsset,
} from "./position";

// Strategy types
export type {
  StrategyResult,
  LeveragePreview,
  FindBestRouteParams,
  LeverageRoute,
  LeverageRouteResult,
  LeverageBuildParams,
  DeleverageBuildParams,
  DeleverageEstimate,
  PreviewLeverageDeps,
  PreviewLeverageParams,
} from "./strategy";

// Configuration types
export type {
  SDKOptions,
  BrowserLeverageParams,
  BrowserDeleverageParams,
} from "./config";

// Constants
export {
  USDC_COIN_TYPE,
  SUI_COIN_TYPE,
  DEFAULT_7K_PARTNER,
  COIN_TYPES,
  COIN_DECIMALS,
  UNSUPPORTED_COIN_TYPES,
  SUPPORTED_COIN_TYPES,
  SUPPORTED_FLASH_LOAN_ASSETS,
  LEVERAGE_MULTIPLIER_BUFFER,
} from "./constants";
export type { FlashLoanAsset } from "./constants";

// Protocol interface and types
export type {
  IFlashLoanClient,
  ILendingProtocol,
  IScallopProtocol,
  MarketReserve,
  AssetRiskParams,
  AssetApy,
} from "./protocol";
