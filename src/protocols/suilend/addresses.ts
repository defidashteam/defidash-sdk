/**
 * Suilend Protocol Address Management
 *
 * Suilend은 모든 상태를 LendingMarket 하나에 넣었으므로 주소 관리가 단순.
 * - LENDING_MARKET_ID, LENDING_MARKET_TYPE — 고정값 (하드코딩)
 * - PACKAGE_ID — 원본 패키지 (타입 arg에 사용, 고정)
 * - publishedAt — MVR(@suilend/core)로 자동 resolve (UpgradeCap 불필요)
 */

// ── Fixed Constants (하드코딩 — 절대 변하지 않음) ──────────────────────────

/** Suilend mainnet LendingMarket shared object ID */
const LENDING_MARKET_ID =
  "0x84030d26d85eaa7035084a057f2f11f701b7e2e4eda87551becbc7c97505ece1";

/** Suilend mainnet LendingMarket type argument (MAIN_POOL) */
const LENDING_MARKET_TYPE =
  "0xf95b06141ed4a174f239417323bde3f209b972f5930d8521ea38a52aff3a6ddf::suilend::MAIN_POOL";

/** Suilend 원본 패키지 ID — 타입 arg에 사용 (업그레이드해도 변하지 않음) */
const PACKAGE_ID =
  "0xf95b06141ed4a174f239417323bde3f209b972f5930d8521ea38a52aff3a6ddf";

// ── Core IDs ────────────────────────────────────────────────────────────────

export interface SuilendCoreIds {
  /** 원본 패키지 ID — 타입 arg에 사용 */
  packageId: string;
  lendingMarketId: string;
  lendingMarketType: string;
}

/**
 * Suilend core IDs (static — no UpgradeCap resolution needed)
 * moveCall target의 패키지 resolve는 MVR(@suilend/core)가 담당.
 */
export function getSuilendIds(): SuilendCoreIds {
  return {
    packageId: PACKAGE_ID,
    lendingMarketId: LENDING_MARKET_ID,
    lendingMarketType: LENDING_MARKET_TYPE,
  };
}
