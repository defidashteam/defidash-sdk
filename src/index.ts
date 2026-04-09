// Main SDK
export { DefiDashSDK } from "./sdk";

// Enums & Constants
export {
  LendingProtocol,
  USDC_COIN_TYPE,
  SUI_COIN_TYPE,
  COIN_TYPES,
} from "./types";

// Types — Strategy
export type {
  StrategyResult,
  LeveragePreview,
  FindBestRouteParams,
  LeverageRoute,
  LeverageRouteResult,
} from "./types";

// Types — Position & Portfolio
export type {
  AssetPosition,
  PositionInfo,
  Position,
  AccountPortfolio,
  MarketAsset,
} from "./types";

// Types — Config
export type {
  SDKOptions,
  BrowserLeverageParams,
  BrowserDeleverageParams,
} from "./types";

// Utilities (frontend-facing only)
export { formatUnits, parseUnits } from "./utils/format";
export { normalizeCoinType } from "./utils/coin";
export {
  DefiDashError,
  SDKNotInitializedError,
  InvalidParameterError,
  InvalidCoinTypeError,
} from "./utils/errors";
