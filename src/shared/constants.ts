/**
 * 프로토콜 공통 상수
 *
 * 왜 여기에 모았나?
 * -----------------------------------------------------------------
 * Suilend, Navi, Scallop 모두 Pyth oracle과 Sui 시스템 오브젝트를
 * 사용한다. 각 프로토콜 SDK가 제각각 하드코딩하던 값들을 한 곳에
 * 모아서 중복 제거하고, SDK 의존성 제거 후에도 일관되게 참조한다.
 *
 * WAD란?
 * -----------------------------------------------------------------
 * DeFi에서 부동소수점 대신 쓰는 고정소수점 스케일 팩터.
 * Move/Solidity에는 float이 없어서 정수를 10^18로 곱해 소수를 표현.
 * 예: 1.5 → 1_500_000_000_000_000_000
 *
 * 이름은 MakerDAO(DAI)에서 유래.
 * Suilend의 decimal.move: `const WAD: u256 = 1000000000000000000`
 * 참조: docs/presentation/appendix.md - Section F
 */

// ── Sui System Objects ──────────────────────────────────────────────
// Sui 프레임워크가 제네시스에 생성하는 싱글톤 오브젝트.
// 모든 Sui 프로그램에서 동일한 ID로 접근.

/** Clock shared object — 트랜잭션 시간을 읽기 위한 오브젝트 */
export const CLOCK_OBJECT_ID =
  "0x0000000000000000000000000000000000000000000000000000000000000006";

/** SUI System State — 스테이킹, 밸리데이터 관리 (Suilend SUI deposit/borrow 시 필요) */
export const SUI_SYSTEM_STATE_ID =
  "0x0000000000000000000000000000000000000000000000000000000000000005";

// ── Pyth Network (On Sui) ───────────────────────────────────────────
// Pyth는 off-chain 가격 데이터를 Wormhole VAA로 Sui에 전달한다.
// 3개 프로토콜 모두 Pyth를 oracle 소스로 사용.
//
// State IDs는 Pyth가 Sui mainnet에 배포할 때 생성된 것으로,
// 프로토콜 업그레이드와 무관하게 고정.

/** Pyth oracle state object ID (mainnet) */
export const PYTH_STATE_ID =
  "0x1f9310238ee9298fb703c3419030b35b22bb1cc37113e3bb5007c99aec79e5b8";

/** Wormhole bridge state object ID (mainnet) — Pyth VAA 검증에 필요 */
export const WORMHOLE_STATE_ID =
  "0xaeab97f96cf9877fee2883315d459552b2b921edc16d7ceac6eab944dd88919c";

/** Pyth Hermes REST API — 가격 업데이트 데이터(VAA)를 가져오는 엔드포인트 */
export const PYTH_HERMES_ENDPOINT = "https://hermes.pyth.network";

// ── Fixed-Point Arithmetic ──────────────────────────────────────────

/** WAD = 10^18 — Suilend, MakerDAO, Compound 등이 사용하는 고정소수점 스케일 팩터 */
export const WAD = 10n ** 18n;

/** RAY = 10^27 — Navi(Aave 계열)가 사용하는 고정소수점 스케일 팩터. LTV/rate/index 저장에 사용 */
export const RAY = 1e27;

/** FP32 = 2^32 — Scallop의 FixedPoint32 포맷. collateral_factor, liquidation_factor 등에 사용 */
export const FP32 = 2 ** 32;

/** YEAR_SECONDS = 365일 기준 초 단위. Scallop APR 계산 시 사용 */
export const YEAR_SECONDS = 365 * 24 * 3600;

/** BASIS_POINTS = 10000 — 1% = 100 bps. liquidation_bonus_bps, spread_fee_bps 변환에 사용 */
export const BASIS_POINTS = 10000;

/** NAVI_DEFAULT_INDEX = 1 RAY (string). 이자 누적 index 초기값 (index 없을 때 fallback) */
export const NAVI_DEFAULT_INDEX = "1000000000000000000000000000";

