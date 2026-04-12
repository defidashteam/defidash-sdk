/**
 * Cetus CLMM Direct Swap — stable object IDs + pool map.
 *
 * Package IDs are NOT hardcoded — they are resolved at runtime via the MVR
 * plugin registered in src/sdk.ts. Use MVR names from client.ts instead.
 *
 * The only things hardcoded here are shared objects (GlobalConfig, Clock)
 * and the collateral → USDC pool ID map, which MVR cannot resolve.
 *
 * References:
 *   tmp/cetus/sdk/packages/clmm/src/config/mainnet.ts
 *   https://api-sui.cetus.zone/v2/sui/stats_pools (pool liquidity data)
 */

import { normalizeCoinType } from "../../utils";

/** Cetus CLMM GlobalConfig shared object (stable, from cetus-sdk-v2 mainnet.ts) */
export const CETUS_CLMM_GLOBAL_CONFIG =
  "0xdaa46292632c3c4d8f31f23ea0f9b36a28ff3677e9684980e4438403a67a3d8f";

/** Canonical USDC on Sui mainnet (Circle native USDC) */
export const USDC_COIN_TYPE =
  "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";

export interface CetusPoolInfo {
  /** Pool shared object ID */
  poolId: string;
  /** Canonical coinTypeA of the pool (what Cetus stores as "A") */
  coinTypeA: string;
  /** Canonical coinTypeB of the pool */
  coinTypeB: string;
  /** Human-readable label for logs / errors */
  label: string;
}

/**
 * Pre-resolved collateral → USDC pools (selected by highest liquidity on 2026-04-11).
 *
 * Keys are normalized non-USDC coin types. Each entry describes a pool whose
 * pair is (coinType, USDC) in either direction — `a2b` must be derived at
 * call site based on which side the input is on.
 *
 * To refresh:
 *   curl 'https://api-sui.cetus.zone/v2/sui/stats_pools?coin_type=<COIN>&limit=30'
 *   filter by coin_b_address/coin_a_address == USDC, sort by object.liquidity desc
 */
const POOLS: CetusPoolInfo[] = [
  {
    poolId:
      "0xb8d7d9e66a60c239e7a60110efcf8de6c705580ed924d0dde141f4a0e2c90105",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI",
    label: "USDC/SUI",
  },
  {
    poolId:
      "0xb8a67c149fd1bc7f9aca1541c61e51ba13bdded64c273c278e50850ae3bff073",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT",
    label: "USDC/USDT",
  },
  {
    poolId:
      "0x3775d3268f0184b84a5bcaa5669ff3a1f40781bcb9cf3f1c6efe85670189f31a",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0x876a4b7bce8aeaef60464c11f4026903e9afacab79b9b142686158aa86560b50::xbtc::XBTC",
    label: "USDC/XBTC",
  },
  {
    poolId:
      "0xa72776082624b0f5da55e385107fc0176114bfea5b281b880acae505a9bd1f1a",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0xaafb102dd0902f5055cadecd687fb5b71ca82ef0e0285d90afde828ec58ca96b::btc::BTC",
    label: "USDC/BTC",
  },
  {
    poolId:
      "0xd31cce437a9454afe6c57990ce5fe0e775e456f4b7f79a83cbbe4c51281ccc2f",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0x3e8e9423d80e1774a7ca128fccd8bf5f1f7753be658c5e645929037f7c819040::lbtc::LBTC",
    label: "USDC/LBTC",
  },
  {
    poolId:
      "0x4f665396e49a6a9f233580eed6dfdeff9b5e1054094f27dbb2bd568bdc4e75d5",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL",
    label: "USDC/WAL",
  },
  {
    poolId:
      "0xa2f4e24dc234cf024bae1bd5b1275ab5bdc7c28dd1ec84dd98c2d012bbd315f0",
    coinTypeA:
      "0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP",
    coinTypeB: USDC_COIN_TYPE,
    label: "DEEP/USDC",
  },
  {
    poolId:
      "0xea2e0020f3a6f0e2ac39264c8a1bf25f98c38ecdf2dc5880470400ba7cd0a236",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX",
    label: "USDC/NAVX",
  },
  {
    poolId:
      "0x3b13ac70030d587624e407bbe791160b459c48f1049e04269eb8ee731f5442b4",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS",
    label: "USDC/CETUS",
  },
  {
    poolId:
      "0x7d44018fbc32f456b6d0122206041a2cc159bdde32911b4be94a4e5840890764",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI",
    label: "USDC/haSUI",
  },
  {
    poolId:
      "0x94bba65b79df597d954ff8357f3180d95371d3049c4b953c5d3f7b79c4c5b6c5",
    coinTypeA: USDC_COIN_TYPE,
    coinTypeB:
      "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI",
    label: "USDC/stSUI",
  },
];

/**
 * Find a Cetus pool that swaps `coinType` ↔ USDC.
 * Returns the pool info and which side `coinType` sits on.
 *
 * @throws if no pool is mapped for the given coin type
 */
export function findUsdcPool(coinType: string): {
  pool: CetusPoolInfo;
  /** true if `coinType` == pool.coinTypeA (a→b means swap coinType → USDC) */
  coinIsA: boolean;
} {
  const normalized = normalizeCoinType(coinType);
  const normalizedUsdc = normalizeCoinType(USDC_COIN_TYPE);

  for (const pool of POOLS) {
    const a = normalizeCoinType(pool.coinTypeA);
    const b = normalizeCoinType(pool.coinTypeB);
    if (a === normalized && b === normalizedUsdc) {
      return { pool, coinIsA: true };
    }
    if (b === normalized && a === normalizedUsdc) {
      return { pool, coinIsA: false };
    }
  }

  throw new Error(
    `No Cetus USDC pool mapped for coin type ${coinType}. ` +
      `Add an entry in src/protocols/cetus/addresses.ts.`,
  );
}
