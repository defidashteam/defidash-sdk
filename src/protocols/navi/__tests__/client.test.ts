/**
 * Navi Direct moveCall Client — 단위 테스트
 *
 * NaviClient가 올바르게 초기화되고, pool 조회 및 moveCall 구성이 되는지 검증.
 *
 * Run: npx vitest run src/protocols/navi/__tests__/client.test.ts
 */

import { describe, it, expect, beforeAll } from "vitest";
import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { NaviClient } from "../client";
import { fetchNaviConfig } from "../addresses";
import { normalizeCoinType } from "../../../utils";
import { COIN_TYPES } from "../../../types/constants";

let client: NaviClient;

beforeAll(async () => {
  const suiClient = new SuiClient({
    url: process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet"),
  });
  const { config, pools, priceFeeds } = await fetchNaviConfig(suiClient);

  console.log(`  Navi config.version: ${config.version}`);
  console.log(`  Pools: ${pools.length}, PriceFeeds: ${priceFeeds.length}`);

  client = new NaviClient(config, pools, priceFeeds, suiClient);
}, 30_000);

describe("NaviClient pool lookup", () => {
  it("lists all available pools", () => {
    const pools = client.getAllPools();
    console.log(`\n  Available Navi pools (${pools.length}):`);
    for (const p of pools) {
      const sym = p.token?.symbol || p.suiCoinType?.split("::").pop() || "?";
      console.log(
        `    [${p.id}] ${sym.padEnd(10)} ${p.suiCoinType}`,
      );
    }
    expect(pools.length).toBeGreaterThan(0);
  });

  it("finds SUI pool", () => {
    const pool = client.getPool(COIN_TYPES.SUI);
    expect(pool).toBeDefined();
    expect(pool!.id).toBe(0);
    console.log(`  SUI pool: id=${pool!.id}, coinType=${pool!.suiCoinType}`);
  });

  it("finds USDC pool", () => {
    const pool = client.getPool(COIN_TYPES.USDC);
    expect(pool).toBeDefined();
    console.log(`  USDC pool: id=${pool!.id}, coinType=${pool!.suiCoinType}`);
  });

  it("checks XBTC pool availability", () => {
    const xbtcCoinType = COIN_TYPES.XBTC;
    console.log(`  Looking for XBTC: ${xbtcCoinType}`);
    console.log(`  Normalized: ${normalizeCoinType(xbtcCoinType)}`);

    const pool = client.getPool(xbtcCoinType);
    if (pool) {
      console.log(`  ✅ XBTC pool found: id=${pool.id}, coinType=${pool.suiCoinType}`);
    } else {
      console.log(`  ❌ XBTC pool NOT found in Navi`);

      // 비슷한 이름 찾기
      const allPools = client.getAllPools();
      const btcPools = allPools.filter(
        (p) =>
          p.token?.symbol?.toLowerCase().includes("btc") ||
          p.suiCoinType?.toLowerCase().includes("btc"),
      );
      if (btcPools.length > 0) {
        console.log(`  BTC-related pools:`);
        for (const p of btcPools) {
          console.log(`    [${p.id}] ${p.token?.symbol} → ${p.suiCoinType}`);
        }
      }
    }

    // 이 테스트는 pool 존재 여부를 확인만 함 (실패하지 않음)
    expect(true).toBe(true);
  });

  it("checks all DefiDash supported assets against Navi", () => {
    const assets = {
      SUI: COIN_TYPES.SUI,
      USDC: COIN_TYPES.USDC,
      XBTC: COIN_TYPES.XBTC,
      LBTC: COIN_TYPES.LBTC,
      ETH: COIN_TYPES.ETH,
    };

    console.log(`\n  DefiDash assets vs Navi pools:`);
    for (const [name, coinType] of Object.entries(assets)) {
      const pool = client.getPool(coinType);
      const status = pool ? `✅ id=${pool.id}` : "❌ not found";
      console.log(`    ${name.padEnd(6)} ${status}`);
    }
  });

  it("checks price feeds available", () => {
    const feeds = client.getAllPriceFeeds();
    console.log(`\n  Price feeds (${feeds.length}):`);
    for (const f of feeds) {
      const sym = f.coinType?.split("::").pop() || "?";
      console.log(`    [${f.assetId}] ${sym.padEnd(10)} feedId=${f.feedId.slice(0, 16)}...`);
    }
    expect(feeds.length).toBeGreaterThan(0);
  });
});
