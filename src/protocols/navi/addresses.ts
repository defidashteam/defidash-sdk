/**
 * Navi Protocol Address Management
 *
 * 모든 Object 주소는 하드코딩 상수로 관리한다 (외부 API 의존성 제거).
 * 패키지 ID는 MVR(@navi-protocol/lending)로 자동 resolve (UpgradeCap 불필요).
 *
 * Move Contract 관계:
 *   incentive_v3 모듈이 진입점이며, 내부적으로 lending 모듈을 호출한다.
 *   lending 모듈의 함수들은 public(friend)이라 외부에서 직접 호출 불가.
 *   따라서 모든 moveCall target은 incentive_v3를 경유한다.
 *
 * 주소 출처:
 *   API snapshot: https://open-api.naviprotocol.io/api/navi/config?env=prod
 *   API snapshot: https://open-api.naviprotocol.io/api/navi/pools?env=prod
 *   UpgradeCap: on-chain resolve (패키지 ID만)
 *
 * 새 에셋 추가 시: NAVI_POOLS 배열과 NAVI_ORACLE_FEEDS 배열에 항목 추가.
 */

import { NAVI_DEFAULT_INDEX } from "../../shared/constants";

// ── Types ────────────────────────────────────────────────────────────────────

/** Oracle price feed (자산별 Pyth/Supra 가격 피드 정보) */
export interface NaviOraclePriceFeed {
  oracleId: number;
  feedId: string;
  assetId: number;
  pythPriceFeedId: string;
  pythPriceInfoObject: string;
  coinType: string;
  priceDecimal: number;
  supraPairId: number;
}

/** Oracle config (Pyth + Supra + Switchboard 통합 oracle 설정) */
export interface NaviOracleConfig {
  packageId: string;
  priceOracle: string;
  oracleConfig: string;
  pythStateId: string;
  wormholeStateId: string;
  supraOracleHolder: string;
  /** Switchboard aggregator — update_single_price_v2에서 추가된 인자 */
  switchboardAggregator: string;
  feeds: NaviOraclePriceFeed[];
}

/** Navi 프로토콜 전체 설정 */
export interface NaviConfig {
  /** Storage shared object — 모든 풀의 상태를 관리 */
  storage: string;
  /** IncentiveV2 shared object — v2 리워드 정산 */
  incentiveV2: string;
  /** IncentiveV3 shared object (Incentive) — v3 리워드 + moveCall 진입점 */
  incentiveV3: string;
  /** PriceOracle shared object — borrow/withdraw 시 health factor 체크에 사용 */
  priceOracle: string;
  /** 프로토콜 버전 (1 or 2): v2는 SuiSystemState(0x5) 인자 추가 */
  version: number;
  /** UI getter 패키지 — devInspect로 유저 상태 조회에 사용 */
  uiGetter: string;
  /** Oracle 설정 */
  oracle: NaviOracleConfig;
}

/** Pool 정보 (자산별) */
export interface NaviPool {
  /** 자산 ID (0=SUI, 1=USDC, ...) — moveCall에서 u8 인자로 사용 */
  id: number;
  /** 풀의 코인 타입 (type argument에 사용) */
  suiCoinType: string;
  coinType: string;
  /** 풀 컨트랙트 주소 */
  contract: {
    pool: string;
    reserveId: string;
    rewardFundId?: string;
  };
  /** LTV, liquidation 정보 */
  ltv: string;
  liquidationFactor: {
    bonus: string;
    ratio: string;
    threshold: string;
  };
  /** APY 정보 — on-chain에서 계산 필요, 기본값 "0" */
  supplyIncentiveApyInfo: {
    vaultApr: string;
    boostedApr: string;
    apy: string;
    voloApy: string;
    stakingYieldApy: string;
    rewardCoin: string[];
  };
  borrowIncentiveApyInfo: {
    vaultApr: string;
    boostedApr: string;
    apy: string;
    voloApy: string;
    stakingYieldApy: string;
    rewardCoin: string[];
  };
  /** 토큰 메타데이터 */
  token: {
    coinType: string;
    decimals: number;
    symbol: string;
    price: number;
  };
  /** Interest index (RAY 스케일, 10^27) — balance 계산에 사용 */
  currentSupplyIndex: string;
  currentBorrowIndex: string;
  /** Oracle 가격 정보 */
  oracle: {
    decimal: number;
    value: string;
    price: string;
    oracleId: number;
    valid: boolean;
  };
  /** deprecated 상태 */
  isDeprecated: boolean;
  deprecatedAt?: number;
  status: string;
}

// ── Hardcoded Oracle Feeds ───────────────────────────────────────────────────
// Source: GET https://open-api.naviprotocol.io/api/navi/config?env=prod → data.oracle.feeds
// Snapshot date: 2026-03-24

const NAVI_ORACLE_FEEDS: NaviOraclePriceFeed[] = [
  { oracleId: 0, assetId: 0, coinType: "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI", feedId: "0x2cab9b151ca1721624b09b421cc57d0bb26a1feb5da1f821492204b098ec35c9", pythPriceFeedId: "0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744", pythPriceInfoObject: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37", priceDecimal: 9, supraPairId: 90 },
  { oracleId: 1, assetId: 1, coinType: "0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN", feedId: "0x70a79226dda5c080378b639d1bb540ddea64761629aa4ad7355d79266d55af61", pythPriceFeedId: "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", pythPriceInfoObject: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab", priceDecimal: 6, supraPairId: 47 },
  { oracleId: 2, assetId: 2, coinType: "0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN", feedId: "0xf72d8933873bb4e5bfa1edbfa9ff6443ec5fac25c1d99ba2ef37f50a125826f3", pythPriceFeedId: "0x2b89b9dc8fdf9f34709a5b106b472f0f39bb6ca9ce04b0fd7f2e971688e2e53b", pythPriceInfoObject: "0x985e3db9f93f76ee8bace7c3dd5cc676a096accd5d9e09e9ae0fb6e492b14572", priceDecimal: 6, supraPairId: 48 },
  { oracleId: 3, assetId: 3, coinType: "0xaf8cd5edc19c4512f4259f0bee101a40d41ebed738ade5874359610ef8eeced5::coin::COIN", feedId: "0x44d92366eba1f1652ec81f34585406726bef267565a2db1664ffd5ef18e21693", pythPriceFeedId: "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", pythPriceInfoObject: "0x9193fd47f9a0ab99b6e365a464c8a9ae30e6150fc37ed2a89c1586631f6fc4ab", priceDecimal: 8, supraPairId: 1 },
  { oracleId: 4, assetId: 4, coinType: "0x6864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS", feedId: "0x5ac98fc1e6723af2a6d9a68a5d771654a6043f9c4d2b836b2d5fb4832a3be4f2", pythPriceFeedId: "0xe5b274b2611143df055d6e7cd8d93fe1961716bcd4dca1cad87a83bc1e78c1ef", pythPriceInfoObject: "0x24c0247fb22457a719efac7f670cdc79be321b521460bd6bd2ccfa9f80713b14", priceDecimal: 9, supraPairId: 93 },
  { oracleId: 5, assetId: 5, coinType: "0x549e8b69270defbfafd4f94e17ec44cdbdd99820b33bda2278dea3b9a32d3f55::cert::CERT", feedId: "0x086bb5540047b3c77ae5e2f9b811c7ef085517a73510f776753c8ee83d19e62c", pythPriceFeedId: "0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744", pythPriceInfoObject: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37", priceDecimal: 9, supraPairId: 90 },
  { oracleId: 6, assetId: 6, coinType: "0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI", feedId: "0xac934a2a2d406085e7f73b460221fe1b11935864605ba58cdbb8e21c15f12acd", pythPriceFeedId: "0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744", pythPriceInfoObject: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37", priceDecimal: 9, supraPairId: 90 },
  { oracleId: 7, assetId: 7, coinType: "0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX", feedId: "0x4324c797d2f19eff517c24adec8b92aa2d282e44f3a5cafb36d6c4b30d7f2dca", pythPriceFeedId: "0x88250f854c019ef4f88a5c073d52a18bb1c6ac437033f5932cd017d24917ab46", pythPriceInfoObject: "0x5b117a6a2de70796bffe36495bad576b788a34c33ca0648bd57852ead3f41e32", priceDecimal: 9, supraPairId: 408 },
  { oracleId: 8, assetId: 8, coinType: "0x027792d9fed7f9844eb4839566001bb6f6cb4804f66aa2da6fe1ee242d896881::coin::COIN", feedId: "0x1bf4727242a61d892feef6616d3e40a3bd24b64b5deb884054e86cb9360556c4", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 0 },
  { oracleId: 9, assetId: 9, coinType: "0x2053d08c1e2bd02791056171aab0fd12bd7cd7efad2ab8f6b9c8902f14df2ff2::ausd::AUSD", feedId: "0x9a0656e1e10a0cdf3f03dce9db9ad931f51dc6eac2e52ebfbf535dfbcf8100ef", pythPriceFeedId: "0xd9912df360b5b7f21a122f15bdd5e27f62ce5e72bd316c291f7c86620e07fb2a", pythPriceInfoObject: "0x94ef89923e7beccd4a52043a9451a87c614684b847426fb5fd76faa8cb1e907f", priceDecimal: 6, supraPairId: 99999 },
  { oracleId: 10, assetId: 10, coinType: "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC", feedId: "0xe120611435395f144b4bcc4466a00b6b26d7a27318f96e148648852a9dd6b31c", pythPriceFeedId: "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", pythPriceInfoObject: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab", priceDecimal: 6, supraPairId: 47 },
  { oracleId: 11, assetId: 11, coinType: "0xd0e89b2af5e4910726fbcd8b8dd37bb79b29e5f83f7491bca830e94f7f226d29::eth::ETH", feedId: "0x9a6ffc707270286e98e8d0f654ce38f69efbc302ac98e2deb11fbad2211600f0", pythPriceFeedId: "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", pythPriceInfoObject: "0x9193fd47f9a0ab99b6e365a464c8a9ae30e6150fc37ed2a89c1586631f6fc4ab", priceDecimal: 8, supraPairId: 1 },
  { oracleId: 12, assetId: 12, coinType: "0x960b531667636f39e85867775f52f6b1f220a058c4de786905bdf761e06a56bb::usdy::USDY", feedId: "0x11ddf2ac1868d493e2487deeb2a0c2791bb7ca69632c8c5fefe85e09390be093", pythPriceFeedId: "0xe393449f6aff8a4b6d3e1165a7c9ebec103685f3b41e60db4277b5b6d10e7326", pythPriceInfoObject: "0x62e15c2fd1437a4d0e111dbd8a193f244878ba25cc7caa9120d0ee41ac151ea5", priceDecimal: 6, supraPairId: 185 },
  { oracleId: 13, assetId: 13, coinType: "0x5145494a5f5100e645e4b0aa950fa6b68f614e8c59e17bc5ded3495123a79178::ns::NS", feedId: "0xc771ec0ca245857f30195ce05197a7b3ab41c58c1e8abe0661919d90675ad63d", pythPriceFeedId: "0xbb5ff26e47a3a6cc7ec2fce1db996c2a145300edc5acaabe43bf9ff7c5dd5d32", pythPriceInfoObject: "0xc6352e1ea55d7b5acc3ed690cc3cdf8007978071d7bfd6a189445018cfb366e0", priceDecimal: 6, supraPairId: 99999 },
  { oracleId: 14, assetId: 14, coinType: "0x5f496ed5d9d045c5b788dc1bb85f54100f2ede11e46f6a232c29daada4c5bdb6::coin::COIN", feedId: "0xdf9b254a7a64742e1edf8c48bd2a1f182b52f020de2ab070ae0e3f9228d05280", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 0 },
  { oracleId: 15, assetId: 15, coinType: "0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP", feedId: "0x4558092b08ad1b33b0eb536f91a4655693c2390ac568f06de6f6fad827888600", pythPriceFeedId: "0x29bdd5248234e33bd93d3b81100b5fa32eaa5997843847e2c2cb16d7c6d9f7ff", pythPriceInfoObject: "0x8c7f3a322b94cc69db2a2ac575cbd94bf5766113324c3a3eceac91e3e88a51ed", priceDecimal: 6, supraPairId: 491 },
  { oracleId: 16, assetId: 16, coinType: "0xf16e6b723f242ec745dfd7634ad072c42d5c1d9ac9d62a39c381303eaa57693a::fdusd::FDUSD", feedId: "0x843b39829166bd97d61843b8967405f13d443e066ce2f4fa0685f187974d34bd", pythPriceFeedId: "0xccdc1a08923e2e4f4b1e6ea89de6acbc5fe1948e9706f5604b8cb50bc1ed3979", pythPriceInfoObject: "0x5f6583b2b0fe1ecf94aaffeaab8a838794693960cea48c0da282d5f4a24be027", priceDecimal: 6, supraPairId: 474 },
  { oracleId: 17, assetId: 17, coinType: "0xe1b45a0e641b9955a20aa0ad1c1f4ad86aad8afb07296d4085e349a50e90bdca::blue::BLUE", feedId: "0xd8286c11df7e49496ee75622ae4132c56385c30b4bedb392e36c0699a52a1d52", pythPriceFeedId: "0x04cfeb7b143eb9c48e9b074125c1a3447b85f59c31164dc20c1beaa6f21f2b6b", pythPriceInfoObject: "0x5515a34fc610bba6b601575ed1d2535b2f9df1f339fd0d435fef487c1ee3df9c", priceDecimal: 9, supraPairId: 99999 },
  { oracleId: 18, assetId: 18, coinType: "0xce7ff77a83ea0cb6fd39bd8748e2ec89a3f41e8efdc3f4eb123e0ca37b184db2::buck::BUCK", feedId: "0x93c1b815f64ef7c4311d74ff7c0ca1e47739c3ac31fdee0068c30887633ba2fb", pythPriceFeedId: "0xfdf28a46570252b25fd31cb257973f865afc5ca2f320439e45d95e0394bc7382", pythPriceInfoObject: "0x3ef821a54dbdfe3f211b2ff7261dea0f0330c72fd292422ce586e21f43809a56", priceDecimal: 9, supraPairId: 161 },
  { oracleId: 19, assetId: 19, coinType: "0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT", feedId: "0xdeba21105ff41300f8829aaeba45fdec25d1533a64d504ef0348ff005da3fbe5", pythPriceFeedId: "0x2b89b9dc8fdf9f34709a5b106b472f0f39bb6ca9ce04b0fd7f2e971688e2e53b", pythPriceInfoObject: "0x985e3db9f93f76ee8bace7c3dd5cc676a096accd5d9e09e9ae0fb6e492b14572", priceDecimal: 6, supraPairId: 48 },
  { oracleId: 20, assetId: 20, coinType: "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI", feedId: "0xd7a8c920db9f8b5c3c300307d88fca53684fd15b760977dbf8f0adc6e55783bd", pythPriceFeedId: "0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744", pythPriceInfoObject: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37", priceDecimal: 9, supraPairId: 90 },
  { oracleId: 21, assetId: 21, coinType: "0xaafb102dd0902f5055cadecd687fb5b71ca82ef0e0285d90afde828ec58ca96b::btc::BTC", feedId: "0x4e4666c82c476f0b51b27c5ed8c77ab960aa5e4c3a48796e179d721b471e3b7e", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 0 },
  { oracleId: 22, assetId: 22, coinType: "0xb7844e289a8410e50fb3ca48d69eb9cf29e27d223ef90353fe1bd8e27ff8f3f8::coin::COIN", feedId: "0x2611dff736233a6855e28ae95f8e5f62a6bf80653ddb118bf012fd783d530fa1", pythPriceFeedId: "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", pythPriceInfoObject: "0x9d0d275efbd37d8a8855f6f2c761fa5983293dd8ce202ee5196626de8fcd4469", priceDecimal: 8, supraPairId: 10 },
  { oracleId: 23, assetId: 23, coinType: "0x3e8e9423d80e1774a7ca128fccd8bf5f1f7753be658c5e645929037f7c819040::lbtc::LBTC", feedId: "0x8ee4d9d61d0bfa342cdb3ee8b7f047c91f0b586e0ff66fd6e8fc761e235e5409", pythPriceFeedId: "0x8f257aab6e7698bb92b15511915e593d6f8eae914452f781874754b03d0c612b", pythPriceInfoObject: "0xeba15840ddf425dacb5ff0990334fc03d034487f4ad416280859b96bf2af89f8", priceDecimal: 8, supraPairId: 99999 },
  { oracleId: 24, assetId: 24, coinType: "0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL", feedId: "0x924bf9f715d857605f9f4146537fffc0414809c85845ce9d695f3645a22a5426", pythPriceFeedId: "0xeba0732395fae9dec4bae12e52760b35fc1c5671e2da8b449c9af4efe5d54341", pythPriceInfoObject: "0xeb7e669f74d976c0b99b6ef9801e3a77716a95f1a15754e0f1399ce3fb60973d", priceDecimal: 9, supraPairId: 99999 },
  { oracleId: 25, assetId: 25, coinType: "0x3a304c7feba2d819ea57c3542d68439ca2c386ba02159c740f7b406e592c62ea::haedal::HAEDAL", feedId: "0xe8a90eed4e6de66e114e6d00802852a9529054a33de0e8460ec37109f0d09d5e", pythPriceFeedId: "0xe67d98cc1fbd94f569d5ba6c3c3c759eb3ffc5d2b28e64538a53ae13efad8fd1", pythPriceInfoObject: "0xbc98681c15de1ca1b80a8e26500d43c77f7113368b024de1bf490afcb0387109", priceDecimal: 9, supraPairId: 99999 },
  { oracleId: 26, assetId: 26, coinType: "0x876a4b7bce8aeaef60464c11f4026903e9afacab79b9b142686158aa86560b50::xbtc::XBTC", feedId: "0xbe3a049bbbdc596cc6109fcff0bc2c968e7533bcc675e5718f7ecdf3c5dae506", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 0 },
  { oracleId: 27, assetId: 27, coinType: "0x7262fb2f7a3a14c888c438a3cd9b912469a58cf60f367352c46584262e8299aa::ika::IKA", feedId: "0xebe4e84fd1b1e28622274640c1bce7f4d79f43e95c6f54bec3880781b88a0d92", pythPriceFeedId: "0x2b529621fa6e2c8429f623ba705572aa64175d7768365ef829df6a12c9f365f4", pythPriceInfoObject: "0x06c6b9e6eb87da329189e713b7fb319cc7990cf5abf192862a443f939eedc43b", priceDecimal: 9, supraPairId: 99999 },
  { oracleId: 28, assetId: 28, coinType: "0x8f2b5eb696ed88b71fea398d330bccfa52f6e2a5a8e1ac6180fcb25c6de42ebc::coin::COIN", feedId: "0xc7f87ba22d24e8ce5764f05f775c10f87fc04e2a411c6ad7922fc936e8f7b8e3", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 99999 },
  { oracleId: 29, assetId: 29, coinType: "0xd1a91b46bd6d966b62686263609074ad16cfdffc63c31a4775870a2d54d20c6b::mbtc::MBTC", feedId: "0x1d7e07f8fcc6a51d55d69f425cdc84c23807aeac6516dc5d909fe537d7c6eeb1", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 99999 },
  { oracleId: 30, assetId: 30, coinType: "0xa03ab7eee2c8e97111977b77374eaf6324ba617e7027382228350db08469189e::ybtc::YBTC", feedId: "0x9efc82d7786261800fa78fa347e1b39bf3d3808e4a3e192fb3677fa78a324928", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 99999 },
  { oracleId: 31, assetId: 31, coinType: "0x9d297676e7a4b771ab023291377b2adfaa4938fb9080b8d12430e4b108b836a9::xaum::XAUM", feedId: "0x5fc8ae7618a0c1551d0e5f5879d144ae5862a070f6a87c6c21c18dae3cb0645b", pythPriceFeedId: "0xd7db067954e28f51a96fd50c6d51775094025ced2d60af61ec9803e553471c88", pythPriceInfoObject: "0x2731a8e3e9bc69b2d6af6f4c032fcd4856c77e2c21f839134d1ebcc3a16e4b1b", priceDecimal: 9, supraPairId: 99999 },
  { oracleId: 32, assetId: 32, coinType: "0x0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC", feedId: "0xc0dddc22b53142a0b283682d9025e22c8beedf20dcac4023229d5219e8d35a43", pythPriceFeedId: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", pythPriceInfoObject: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2", priceDecimal: 8, supraPairId: 99999 },
  { oracleId: 33, assetId: 33, coinType: "0x41d587e5336f1c86cad50d38a7136db99333bb9bda91cea4ba69115defeb1402::sui_usde::SUI_USDE", feedId: "0x70b92bcacfbd260b7564871a0a75c2cc4317fcc95aeeb041714d26e168d887be", pythPriceFeedId: "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", pythPriceInfoObject: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab", priceDecimal: 6, supraPairId: 99999 },
  { oracleId: 34, assetId: 34, coinType: "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI", feedId: "0xfe7130d93f535676c57684091256d3351f78050ae071d865d415b1c9664faaa4", pythPriceFeedId: "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", pythPriceInfoObject: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab", priceDecimal: 6, supraPairId: 99999 },
];

// ── Hardcoded Config ─────────────────────────────────────────────────────────
// Source: GET https://open-api.naviprotocol.io/api/navi/config?env=prod → data
// Snapshot date: 2026-03-24
// Note: package ID는 UpgradeCap으로 동적 resolve (아래 fetchNaviConfig 참조)

/** Navi 프로토콜 설정 (shared object ID는 불변) */
const NAVI_CONFIG_TEMPLATE: NaviConfig = {
  storage: "0xbb4e2f4b6205c2e2a2db47aeb4f830796ec7c005f88537ee775986639bc442fe",
  incentiveV2: "0xf87a8acb8b81d14307894d12595541a73f19933f88e1326d5be349c7a6f7559c",
  incentiveV3: "0x62982dad27fb10bb314b3384d5de8d2ac2d72ab2dbeae5d801dbdb9efa816c80",
  priceOracle: "0x1568865ed9a0b5ec414220e8f79b3d04c77acc82358f6e5ae4635687392ffbef",
  version: 2,
  uiGetter: "0xa1357e2e9c28f90e76b085abb81f7ce3e59b699100687bbc3910c7e9f27bb7c8",
  oracle: {
    packageId: "0x203728f46eb10d19f8f8081db849c86aa8f2a19341b7fd84d7a0e74f053f6242",
    priceOracle: "0x1568865ed9a0b5ec414220e8f79b3d04c77acc82358f6e5ae4635687392ffbef",
    oracleConfig: "0x1afe1cb83634f581606cc73c4487ddd8cc39a944b951283af23f7d69d5589478",
    pythStateId: "0x1f9310238ee9298fb703c3419030b35b22bb1cc37113e3bb5007c99aec79e5b8",
    wormholeStateId: "0xaeab97f96cf9877fee2883315d459552b2b921edc16d7ceac6eab944dd88919c",
    supraOracleHolder: "0xaa0315f0748c1f24ddb2b45f7939cff40f7a8104af5ccbc4a1d32f870c0b4105",
    switchboardAggregator: "0x1fa7566f40f93cdbafd5a029a231e06664219444debb59beec2fe3f19ca08b7e",
    feeds: NAVI_ORACLE_FEEDS,
  },
};

// ── Hardcoded Pools ──────────────────────────────────────────────────────────
// Source: GET https://open-api.naviprotocol.io/api/navi/pools?env=prod → data[]
// Snapshot date: 2026-03-24
// Static fields only (id, coinType, contract, ltv, liquidationFactor, token metadata).
// Dynamic fields (APY, price, currentSupplyIndex/borrowIndex) use defaults.

/** APY/가격은 동적 데이터이므로 기본값 사용. balance 계산은 devInspect로 수행. */
const DEFAULT_APY_INFO = { vaultApr: "0", boostedApr: "0", apy: "0", voloApy: "0", stakingYieldApy: "0", rewardCoin: [] as string[] };
const DEFAULT_ORACLE = { decimal: 0, value: "0", price: "0", oracleId: 0, valid: true };

function pool(
  id: number, suiCoinType: string, poolAddr: string, reserveId: string,
  ltv: string, liqThreshold: string, liqBonus: string,
  decimals: number, symbol: string,
  opts?: { rewardFundId?: string },
): NaviPool {
  return {
    id,
    suiCoinType: `0x${suiCoinType}`,
    coinType: suiCoinType,
    contract: { pool: poolAddr, reserveId, rewardFundId: opts?.rewardFundId },
    ltv,
    liquidationFactor: { bonus: liqBonus, ratio: "0.35", threshold: liqThreshold },
    supplyIncentiveApyInfo: { ...DEFAULT_APY_INFO },
    borrowIncentiveApyInfo: { ...DEFAULT_APY_INFO },
    token: { coinType: `0x${suiCoinType}`, decimals, symbol, price: 0 },
    currentSupplyIndex: NAVI_DEFAULT_INDEX,
    currentBorrowIndex: NAVI_DEFAULT_INDEX,
    oracle: { ...DEFAULT_ORACLE, decimal: decimals, oracleId: id },
    isDeprecated: false,
    status: "active",
  };
}

const NAVI_POOLS: NaviPool[] = [
  pool(0, "0000000000000000000000000000000000000000000000000000000000000002::sui::SUI", "0x96df0fce3c471489f4debaaa762cf960b3d97820bd1f3f025ff8190730e958c5", "0xab644b5fd11aa11e930d1c7bc903ef609a9feaf9ffe1b23532ad8441854fbfaf", "0.75", "0.8", "0.1", 9, "SUI"),
  pool(1, "5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN", "0xa02a98f9c88db51c6f5efaaf2261c81f34dd56d86073387e0ef1805ca22e39c8", "0xeb3903f7748ace73429bd52a70fff278aac1725d3b58afa781f25ce3450ac203", "0.8", "0.85", "0.08", 6, "wUSDC"),
  pool(2, "c060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN", "0x0e060c3b5b8de00fb50511b7a45188c8e34b6995c01f69d98ea5a466fe10d103", "0xb8c5eab02a0202f638958cc79a69a2d30055565caad1684b3c8bbca3bddcb322", "0.8", "0.85", "0.08", 6, "wUSDT"),
  pool(3, "af8cd5edc19c4512f4259f0bee101a40d41ebed738ade5874359610ef8eeced5::coin::COIN", "0x71b9f6e822c48ce827bceadce82201d6a7559f7b0350ed1daa1dc2ba3ac41b56", "0xafecf4b57899d377cc8c9de75854c68925d9f512d0c47150ca52a0d3a442b735", "0.75", "0.8", "0.1", 8, "WETH"),
  pool(4, "06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS", "0x3c376f857ec4247b8ee456c1db19e9c74e0154d4876915e54221b5052d5b1e2e", "0x66a807c06212537fe46aa6719a00e4fa1e85a932d0b53ce7c4b1041983645133", "0.5", "0.55", "0.1", 9, "CETUS"),
  pool(5, "549e8b69270defbfafd4f94e17ec44cdbdd99820b33bda2278dea3b9a32d3f55::cert::CERT", "0x9790c2c272e15b6bf9b341eb531ef16bcc8ed2b20dfda25d060bf47f5dd88d01", "0xd4fd7e094af9819b06ea3136c13a6ae8da184016b78cf19773ac26d2095793e2", "0.75", "0.8", "0.1", 9, "vSUI", { rewardFundId: "0x7093cf7549d5e5b35bfde2177223d1050f71655c7f676a5e610ee70eb4d93b5c" }),
  pool(6, "bde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI", "0x6fd9cb6ebd76bc80340a9443d72ea0ae282ee20e2fd7544f6ffcd2c070d9557a", "0x0c9f7a6ca561dc566bd75744bcc71a6af1dc3caf7bd32c099cd640bb5f3bb0e3", "0.7", "0.75", "0.1", 9, "haSUI"),
  pool(7, "a99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX", "0xc0e02e7a245e855dd365422faf76f87d9f5b2148a26d48dda6e8253c3fe9fa60", "0x2e13b2f1f714c0c5fa72264f147ef7632b48ec2501f810c07df3ccb59d6fdc81", "0.45", "0.65", "0.05", 9, "NAVX", { rewardFundId: "0x1a3f9fcfdfac10e92c99220203f7c4bb502558692f0be0f2cb5f788b4e12a6b5" }),
  pool(8, "027792d9fed7f9844eb4839566001bb6f6cb4804f66aa2da6fe1ee242d896881::coin::COIN", "0xd162cbe40f8829ce71c9b3d3bf3a83859689a79fa220b23d70dc0300b777ae6e", "0x8b4d81f004e4e9faf4540951a896b6d96e42598a270e6375f598b99742db767e", "0.4", "0.45", "0.1", 8, "WBTC"),
  pool(9, "2053d08c1e2bd02791056171aab0fd12bd7cd7efad2ab8f6b9c8902f14df2ff2::ausd::AUSD", "0xc9208c1e75f990b2c814fa3a45f1bf0e85bb78404cfdb2ae6bb97de58bb30932", "0x918889c6a9d9b93108531d4d59a4ebb9cc4d41689798ffc1d4aed6e1ae816ec0", "0.8", "0.85", "0.1", 6, "AUSD"),
  pool(10, "dba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC", "0xa3582097b4c57630046c0c49a88bfc6b202a3ec0a9db5597c31765f7563755a8", "0x4c8a2c72a22ae8da803a8519798d312c86e74a9e0d6ec0eec2bfcf7e4b3fef5e", "0.8", "0.85", "0.08", 6, "USDC"),
  pool(11, "d0e89b2af5e4910726fbcd8b8dd37bb79b29e5f83f7491bca830e94f7f226d29::eth::ETH", "0x78ba01c21d8301be15690d3c30dc9f111871e38cfb0b2dd4b70cc6052fba41bb", "0x376faea6dfbffab9ea808474cb751d91222b6d664f38c0f1d23de442a8edb1ce", "0.7", "0.75", "0.15", 8, "suiETH", { rewardFundId: "0xfb0de07cd39509ecb312464daa9442fac0eb4487d7a9b984cdfc39c1fb7d2791" }),
  pool(12, "960b531667636f39e85867775f52f6b1f220a058c4de786905bdf761e06a56bb::usdy::USDY", "0x4b6253a9f8cf7f5d31e6d04aed4046b9e325a1681d34e0eff11a8441525d4563", "0xddeb55afe4860995d755fddb0b1dfb8f8011ca08edb66e43c867a21bd6e0551a", "0.7", "0.75", "0.08", 6, "USDY"),
  pool(13, "5145494a5f5100e645e4b0aa950fa6b68f614e8c59e17bc5ded3495123a79178::ns::NS", "0x2fcc6245f72795fad50f17c20583f8c6e81426ab69d7d3590420571364d080d4", "0x03f405f4d5ed2688b8b7ab4cfbf3e0a8572622a737d615db829342131f3586f2", "0.47", "0.5", "0.1", 6, "NS", { rewardFundId: "0xc6b14b4eda9015ca69ec5f6a9688faa4f760259ce285dafe902ebe6700f5838f" }),
  pool(14, "5f496ed5d9d045c5b788dc1bb85f54100f2ede11e46f6a232c29daada4c5bdb6::coin::COIN", "0xd96dcd6982c45e580c83ff1d96c2b4455a874c284b637daf67c0787f25bc32dd", "0x9634f9f7f8ea7236e2ad5bfbecdce9673c811a34cf8c3741edfbcaf5d9409100", "0.5", "0.6", "0.1", 8, "stBTC"),
  pool(15, "deeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP", "0x08373c5efffd07f88eace1c76abe4777489d9ec044fd4cd567f982d9c169e946", "0x0b30fe8f42a4fda168c38d734e42a36a77b3d4dd6669069b1cbe53a0c3905ba8", "0.47", "0.5", "0.1", 6, "DEEP", { rewardFundId: "0xc889d78b634f954979e80e622a2ae0fece824c0f6d9590044378a2563035f32f" }),
  pool(16, "f16e6b723f242ec745dfd7634ad072c42d5c1d9ac9d62a39c381303eaa57693a::fdusd::FDUSD", "0x38d8ac76efc14035bbc8c8b38803f5bd012a0f117d9a0bad2103f8b2c6675b66", "0xf1737d6c6c1fffdf145c440a9fc676de0e6d0ffbacaab5fa002d30653f235a8e", "0.7", "0.75", "0.1", 6, "FDUSD", { rewardFundId: "0x958dd7ad70755b10f96693bcd591d7a2cb9830a6c523baf43b3b5897664aa788" }),
  pool(17, "e1b45a0e641b9955a20aa0ad1c1f4ad86aad8afb07296d4085e349a50e90bdca::blue::BLUE", "0xe2cfd1807f5b44b44d7cabff5376099e76c5f0e4b35a01bdc4b0ef465a23e32c", "0xcc993cdfc8fcf421115bb4b2c2247abbfecff35bcab777bb368b4b829d39b073", "0.4", "0.45", "0.1", 9, "BLUE"),
  pool(18, "ce7ff77a83ea0cb6fd39bd8748e2ec89a3f41e8efdc3f4eb123e0ca37b184db2::buck::BUCK", "0x98953e1c8af4af0cd8f59a52f9df6e60c9790b8143f556751f10949b40c76c50", "0xe1182350b6756e664f824aa1448f5fc741ddc868168dbe09ed3a6e79b7bf249c", "0.7", "0.75", "0.1", 9, "BUCK"),
  pool(19, "375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT", "0xa3e0471746e5d35043801bce247d3b3784cc74329d39f7ed665446ddcf22a9e2", "0x2abb6f2b007fef1e59133b027f53eca568f3af79e310e6f16d4b37bc09664a50", "0.8", "0.85", "0.08", 6, "suiUSDT"),
  pool(20, "d1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI", "0x0bccd5189d311002f4e10dc98270a3362fb3f7f9d48164cf40828f6c09f351e2", "0x9a91a751ff83ef1eb940066a60900d479cbd39c6eaccdd203632c97dedd10ce9", "0.7", "0.75", "0.1", 9, "stSUI", { rewardFundId: "0x65a952a1f239c48d8c6fc80de1d3bb248ce6905d1c3897c2ef52948fc7df3616" }),
  pool(21, "aafb102dd0902f5055cadecd687fb5b71ca82ef0e0285d90afde828ec58ca96b::btc::BTC", "0x348f4049063e6c4c860064d67a170a7b3de033db9d67545d98fa5da3999966bc", "0xb6a8441d447dd5b7cd45ef874728a700cd05366c331f9cc1e37a4665f0929c2b", "0.55", "0.65", "0.15", 8, "wBTC"),
  pool(22, "b7844e289a8410e50fb3ca48d69eb9cf29e27d223ef90353fe1bd8e27ff8f3f8::coin::COIN", "0xac5f6d750063244cc5abceef712b7ea1aa377f73762099b31c0051a842c13b10", "0x2e2f8b1c34b23b1db894e08a87adda35b387a289fe644ca479fc4f7ec9065c8e", "0.6", "0.65", "0.1", 8, "SOL"),
  pool(23, "3e8e9423d80e1774a7ca128fccd8bf5f1f7753be658c5e645929037f7c819040::lbtc::LBTC", "0x377b8322c0d349b44b5873d418192eefe871b9372bb3a86f288cafe97317de04", "0x1acee7192fe5dd422ee6e0376417f80a709172d67cec1bf0e660666eee6eb627", "0.55", "0.6", "0.15", 8, "LBTC"),
  pool(24, "356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL", "0xef76883525f5c2ff90cd97732940dbbdba0b391e29de839b10588cee8e4fe167", "0xe6824edab84affecc78646e87fe85ca8fd4374335680e9daee2c981f13dce202", "0.6", "0.65", "0.1", 9, "WAL", { rewardFundId: "0xe65f2d9ea46cd8d44a08ec9b7728173a3b9383c7346c496eb88543574db1db51" }),
  pool(25, "3a304c7feba2d819ea57c3542d68439ca2c386ba02159c740f7b406e592c62ea::haedal::HAEDAL", "0x930f5cf61dcb66d699ba57b2eb72da6fd04c64a53073cc40f751ef12c77aaa6a", "0x09c7b740981a2aa81b407e83d052a46cf1830c7470f80d053e6a49715eb29876", "0.5", "0.55", "0.1", 9, "HAEDAL", { rewardFundId: "0xa1d5ba382609b8cb209f3be8003f73b16fd58b17b5af007c01206eaaa27ad0df" }),
  pool(26, "876a4b7bce8aeaef60464c11f4026903e9afacab79b9b142686158aa86560b50::xbtc::XBTC", "0xd9c9a1d8a2f82d752d4f2504c1097636bbe7f0f335a89be85f65fb32dc6b1866", "0x9a1a0533b157361a5cc42ed64fdee6970ab66eb4731afa6dde8e7fe27a36d24d", "0.67", "0.7", "0.15", 8, "xBTC"),
  pool(27, "7262fb2f7a3a14c888c438a3cd9b912469a58cf60f367352c46584262e8299aa::ika::IKA", "0x3566577feaba2f24b9e0b315a10f1afe04e7d275c2da6f28caeba095d00dee8d", "0x96e0827599a28f7eadeaa5165a67c4a5414d21f55070c61b5b66583b2a845d6d", "0", "0.35", "0.1", 9, "IKA", { rewardFundId: "0xd378384c3a93869cac01098b045dc5d9bdbe254cb0562644db473daf2090f3df" }),
  pool(28, "8f2b5eb696ed88b71fea398d330bccfa52f6e2a5a8e1ac6180fcb25c6de42ebc::coin::COIN", "0x35017707dfbacfc79e9cbd9d36bd7df02be9fc7fe8ad5765b20517a6971616d2", "0xe10cb3da49d69a525d1dc5e6c203f09050cbecf2e36af6d7da10f954fc8cf0d5", "0.62", "0.77", "0.1", 8, "enzoBTC"),
  pool(29, "d1a91b46bd6d966b62686263609074ad16cfdffc63c31a4775870a2d54d20c6b::mbtc::MBTC", "0x1cea8c1275b3ec9d61faaf2d5bde53c0a5c8a7f939a68f7cf5ad4b9ed38b8e78", "0x17665e447178ba70dd291a6b24812c0c718dc008d4bc135b1f745c6b19197156", "0.55", "0.65", "0.1", 8, "MBTC"),
  pool(30, "a03ab7eee2c8e97111977b77374eaf6324ba617e7027382228350db08469189e::ybtc::YBTC", "0xadc7f434a042018d41d08c9e9efc851a6fcaeb779273755d47a5029f056206ef", "0x052727f47790aff100bdd3e53aa5dbfd1c55ab632713021e7ad4722dc91d8474", "0.4", "0.45", "0.1", 8, "YBTC.B"),
  pool(31, "9d297676e7a4b771ab023291377b2adfaa4938fb9080b8d12430e4b108b836a9::xaum::XAUM", "0x33b2924f2b7e12112a134ad69d9f2b3565c316b0a756e328abe9914c8deca034", "0x520aaee2b1b1172ef23e66cdca01dc35acd44a2e2ee293843ea4a4511f3f7110", "0.5", "0.6", "0.1", 9, "XAUm"),
  pool(32, "0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC", "0x88fb36f9ab1ac2a47a974c53daf5ef37862e063f4875bf54e5853e2ca1e9ddad", "0x06f162a30cdb712d7a68889792a0281eb67ac3d046233e42411b0a334523d178", "0.55", "0.65", "0.15", 8, "WBTC"),
  pool(33, "41d587e5336f1c86cad50d38a7136db99333bb9bda91cea4ba69115defeb1402::sui_usde::SUI_USDE", "0x86d663fdba9690cb4edf0b29140c31bad8c98d43b3eac70050c237c0d1434334", "0x75a99a1fb2f7ca1af1126b0915dec1741e5b037cc18244ed1941984e1781fe61", "0.75", "0.8", "0.1", 6, "suiUSDe"),
  pool(34, "44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI", "0xb0da1bf1702e919a3d5182939944435ccfd1b1facd92acb273007c3f09f42201", "0x2f28299408b14c50ad70304fbd86ba15d7b3947377cc9ad1521e37d4d51fa4a6", "0.3", "0.35", "0.1", 6, "USDSUI"),
];

// ── UpgradeCap IDs (oracle, uiGetter — MVR 미등록이므로 UpgradeCap resolve) ──

/** Navi oracle 패키지의 UpgradeCap ID */
const NAVI_ORACLE_UPGRADE_CAP_ID =
  "0x436d774dedebb6300c35ef99307a315e4c313fe79cdec326678a5c5ef574f0e0";

/** Navi uiGetter 패키지의 UpgradeCap ID */
const NAVI_UI_GETTER_UPGRADE_CAP_ID =
  "0x2929ef215d5e4184fff5d58e1645732ac2e854881195222706e1f7619d80f7ab";

// ── Loader ───────────────────────────────────────────────────────────────────

import { SuiClient } from "@mysten/sui/client";
import { resolveLatestPackageId } from "../../shared/rpc-helpers";

/**
 * 하드코딩된 Navi config + pools를 반환한다.
 * 메인 패키지는 MVR(@navi-protocol/lending)로 자동 resolve.
 * oracle, uiGetter는 MVR 미등록이므로 UpgradeCap으로 resolve.
 */
export async function fetchNaviConfig(suiClient: SuiClient): Promise<{
  config: NaviConfig;
  pools: NaviPool[];
  priceFeeds: NaviOraclePriceFeed[];
}> {
  const [oraclePackageId, uiGetterPackageId] = await Promise.all([
    resolveLatestPackageId(suiClient, NAVI_ORACLE_UPGRADE_CAP_ID),
    resolveLatestPackageId(suiClient, NAVI_UI_GETTER_UPGRADE_CAP_ID),
  ]);

  const config: NaviConfig = {
    ...NAVI_CONFIG_TEMPLATE,
    uiGetter: uiGetterPackageId,
    oracle: {
      ...NAVI_CONFIG_TEMPLATE.oracle,
      packageId: oraclePackageId,
    },
  };

  return {
    config,
    pools: NAVI_POOLS,
    priceFeeds: NAVI_ORACLE_FEEDS,
  };
}
