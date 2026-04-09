/**
 * Scallop Protocol Address Management
 *
 * 모든 Object 주소는 하드코딩 상수로 관리한다 (외부 API 의존성 제거).
 * protocolPkg는 MVR(lending@scallop/core)로 자동 resolve (UpgradeCap 불필요).
 *
 * 주소 출처:
 *   API snapshot: https://sui.apis.scallop.io/addresses/67c44a103fe1b8c454eb9699
 *   MVR: lending@scallop/core (protocolPkg 자동 resolve)
 */

import type {
  ScallopCoreAddresses,
  ScallopBorrowIncentiveAddresses,
  ScallopVeScaAddresses,
  ScallopAddresses,
} from "./types";

// ── Oracle Types ─────────────────────────────────────────────────────────────

/** Scallop xOracle 관련 패키지/오브젝트 주소 */
export interface ScallopOracleAddresses {
  /** xOracle 패키지 ID — price_update_request, confirm 함수 */
  xOraclePackageId: string;
  /** xOracle shared object ID */
  xOracleId: string;
  /** Pyth rule 패키지 ID — set_price_as_primary */
  pythPackageId: string;
  /** Pyth state object ID */
  pythStateId: string;
  /** Pyth registry object ID */
  pythRegistryId: string;
  /** 코인별 Pyth feed object 매핑 (coinName → feedObjectId) */
  pythFeedObjects: Record<string, string>;
}

/** fetchScallopAddresses의 전체 반환 타입 */
export interface ScallopFullAddresses extends ScallopAddresses {
  oracle: ScallopOracleAddresses;
}

// ── UpgradeCap ───────────────────────────────────────────────────────────────

/** Scallop protocol 패키지의 UpgradeCap ID (영원히 고정) */
const SCALLOP_PROTOCOL_UPGRADE_CAP_ID =
  "0x38527d154618d1fd5a644b90717fe07cf0e9f26b46b63e9568e611a3f86d5c1a";

// ── Hardcoded Addresses ──────────────────────────────────────────────────────
// Source: GET https://sui.apis.scallop.io/addresses/67c44a103fe1b8c454eb9699
// Snapshot date: 2026-03-24
// Note: protocolPkg는 MVR(lending@scallop/core)로 자동 resolve

const HARDCODED_CORE: ScallopCoreAddresses = {
  version: "0x07871c4b3c847a0f674510d4978d5cf6f960452795e8ff6f189fd2088a3f6ac7",
  market: "0xa757975255146dc9686aa823b7838b507f315d704f428cbadad2f4ea061939d9",
  coinDecimalsRegistry: "0x200abe9bf19751cc566ae35aa58e2b7e4ff688fc1130f8d8909ea09bc137d668",
  xOracle: "0x93d5bf0936b71eb27255941e532fac33b5a5c7759e377b4923af0a1359ad494f",
  obligationAccessStore: "", // resolved dynamically if needed
};

const HARDCODED_BORROW_INCENTIVE: ScallopBorrowIncentiveAddresses = {
  pkg: "0x74922703605ba0548a55188098d6ebc8fdeb9fe16993986f1b7c9a49036c7c9c",
  config: "0xdf5d04b4691cc67e82fd4db8394d89ff44823a9de29716c924f74bb4f11cc1f7",
  incentivePools: "0x6547e143d406b5ccd5f46aae482497de279cc1a68c406f701df70a05f9212ab4",
  incentiveAccounts: "0xc4701fdbc1c92f9a636d334d66012b3027659e9fb8aff27279a82edfb6b77d02",
};

const HARDCODED_VESCA: ScallopVeScaAddresses = {
  config: "0x7cbcb0a342179577a117dfdff974cf1ab765d3b571067bf22ddf5f9e3a667922",
  treasury: "0xafa4b6231e49c15a22d641ce33fda761baaf650fa21899dfa2eb1716146e7306",
  table: "0xd3a4632b1080f7d96e1c2487d4dabf2c1196916937c505a69954ac9f393be8d0",
  subsTable: "0x064ae57829a1224b05d209da729ab77647ab70a21a82a933a5070639d15af490",
  subsWhitelist: "0xaa0a920bf20b43aa1a8c19cf39df457a835ce98b2820a0d1090420a7e5ff66fe",
};

const HARDCODED_ORACLE: ScallopOracleAddresses = {
  xOraclePackageId: "0xbf926dd6ecdd3bb5231659b739e20cf864dc12f13c5b4c8b939d00fa70350b3a",
  xOracleId: "0x93d5bf0936b71eb27255941e532fac33b5a5c7759e377b4923af0a1359ad494f",
  pythPackageId: "0x1cf913c825c202cbbb71c378edccb9c04723fa07a73b88677b2ef89c6e203a85",
  pythStateId: "0x1f9310238ee9298fb703c3419030b35b22bb1cc37113e3bb5007c99aec79e5b8",
  pythRegistryId: "0x352c9600e69ff6469f9fc7cd1d0cd5f88264caa5f8908102a223ce663fbb360c",
  pythFeedObjects: {
    usdc: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab",
    cetus: "0x24c0247fb22457a719efac7f670cdc79be321b521460bd6bd2ccfa9f80713b14",
    wapt: "0x7c5b7837c44a69b469325463ac0673ac1aa8435ff44ddb4191c9ae380463647f",
    wsol: "0x9d0d275efbd37d8a8855f6f2c761fa5983293dd8ce202ee5196626de8fcd4469",
    wbtc: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2",
    weth: "0x9193fd47f9a0ab99b6e365a464c8a9ae30e6150fc37ed2a89c1586631f6fc4ab",
    wusdc: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab",
    wusdt: "0x985e3db9f93f76ee8bace7c3dd5cc676a096accd5d9e09e9ae0fb6e492b14572",
    sui: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37",
    afsui: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37",
    hasui: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37",
    vsui: "0x801dbc2f0053d34734814b2d6df491ce7807a725fe9a01ad74a07e9c51396c37",
    sca: "0xf6de1d3279a269a597d813cbaca59aa906543ab9a8c64e84a4722f1a20863985",
    sbeth: "0x9193fd47f9a0ab99b6e365a464c8a9ae30e6150fc37ed2a89c1586631f6fc4ab",
    fdusd: "0x5f6583b2b0fe1ecf94aaffeaab8a838794693960cea48c0da282d5f4a24be027",
    deep: "0x8c7f3a322b94cc69db2a2ac575cbd94bf5766113324c3a3eceac91e3e88a51ed",
    sbusdt: "0x985e3db9f93f76ee8bace7c3dd5cc676a096accd5d9e09e9ae0fb6e492b14572",
    sbwbtc: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2",
    musd: "0x72fbf053d6009a40cff74d9708592bd7b86673a0e7b252077e1aa53390976584",
    ns: "0xc6352e1ea55d7b5acc3ed690cc3cdf8007978071d7bfd6a189445018cfb366e0",
    usdy: "0x773cb390165e227cbd5bd924edaeff7d33b1b78aac045c4903ed9be7e711741a",
    wal: "0xeb7e669f74d976c0b99b6ef9801e3a77716a95f1a15754e0f1399ce3fb60973d",
    haedal: "0xbc98681c15de1ca1b80a8e26500d43c77f7113368b024de1bf490afcb0387109",
    wwal: "0xeb7e669f74d976c0b99b6ef9801e3a77716a95f1a15754e0f1399ce3fb60973d",
    hawal: "0xeb7e669f74d976c0b99b6ef9801e3a77716a95f1a15754e0f1399ce3fb60973d",
    lofi: "0xb65b2888e74b2be973616740da410670ecd6d1d1f4b5456acc7b04ece9c95559",
    xbtc: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2",
    zwbtc: "0x9a62b4863bdeaabdc9500fce769cf7e72d5585eeb28a6d26e4cafadc13f76ab2",
    suiusde: "0x5dec622733a204ca27f5a90d8c2fad453cc6665186fd5dff13a83d0b6c9027ab",
  },
};

// ── UpgradeCap (pyth rule — MVR 미등록이므로 UpgradeCap resolve) ──────────────

/** Scallop pyth rule 패키지의 UpgradeCap ID */
const SCALLOP_PYTH_RULE_UPGRADE_CAP_ID =
  "0xb1f167889643ff766df31745b6e93b92462d8165b0a4f1b095499e15180370f7";

// ── Loader ───────────────────────────────────────────────────────────────────

import { SuiClient } from "@mysten/sui/client";
import { resolveLatestPackageId } from "../../shared/rpc-helpers";

/**
 * 하드코딩된 Scallop 주소를 반환한다.
 * 메인 패키지는 MVR(lending@scallop/core 등)로 자동 resolve.
 * pyth rule은 MVR 미등록이므로 UpgradeCap으로 resolve.
 */
export async function fetchScallopAddresses(
  suiClient: SuiClient,
): Promise<ScallopFullAddresses> {
  const pythPackageId = await resolveLatestPackageId(
    suiClient,
    SCALLOP_PYTH_RULE_UPGRADE_CAP_ID,
  );

  return {
    core: { ...HARDCODED_CORE },
    borrowIncentive: HARDCODED_BORROW_INCENTIVE,
    vesca: HARDCODED_VESCA,
    oracle: {
      ...HARDCODED_ORACLE,
      pythPackageId,
    },
  };
}
