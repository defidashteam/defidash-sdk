/**
 * Navi Adapter Tests [Integration]
 *
 * Tests each ILendingProtocol method on the NaviAdapter.
 * Requires mainnet RPC.
 *
 * Run: npx vitest run src/protocols/navi/__tests__/adapter.test.ts
 */
import "dotenv/config";
import { describe, it, expect, beforeAll } from "vitest";
import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { NaviAdapter } from "../adapter";
import { COIN_TYPES } from "../../../types";
import type { PositionInfo } from "../../../types";

const SUI_FULLNODE_URL =
  process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet");
const TEST_ADDRESS =
  "0xc3ef809e0fbd3f40b1f8205690532be2c42e04f49e08fdb44fe12abe741daee7";

function assertValidPosition(position: PositionInfo) {
  expect(Array.isArray(position.supplies)).toBe(true);
  expect(Array.isArray(position.borrows)).toBe(true);
  expect(position.supplies.length).toBeGreaterThan(0);

  for (const s of position.supplies) {
    expect(s.symbol).toBeTruthy();
    expect(s.coinType).toContain("::");
    expect(s.amount).toBeGreaterThanOrEqual(0n);
  }

  const totalSupplyUsd = position.supplies.reduce((s, p) => s + p.valueUsd, 0);
  const totalDebtUsd = position.borrows.reduce((s, p) => s + p.valueUsd, 0);
  expect(position.netValueUsd).toBeCloseTo(totalSupplyUsd - totalDebtUsd, 2);
}

describe("NaviAdapter", () => {
  let adapter: NaviAdapter;

  beforeAll(async () => {
    const suiClient = new SuiClient({ url: SUI_FULLNODE_URL });
    adapter = new NaviAdapter();
    await adapter.initialize(suiClient);
  }, 30_000);

  // ── Risk Params ─────────────────────────────────────────────────────────

  describe("getAssetRiskParams", () => {
    it("SUI — valid on-chain LTV range", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.SUI);
      expect(params.ltv).toBeGreaterThanOrEqual(0.5);
      expect(params.ltv).toBeLessThanOrEqual(0.85);
      expect(params.liquidationThreshold).toBeGreaterThan(params.ltv);
      expect(params.maxMultiplier).toBeCloseTo(1 / (1 - params.ltv), 2);
    });

    it("LBTC — LTV ~55%, LT ~60%", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.LBTC);
      expect(params.ltv).toBeCloseTo(0.55, 1);
      expect(params.liquidationThreshold).toBeCloseTo(0.60, 1);
    });

    it("XBTC — exact on-chain values: LTV=67%, LT=70%, Penalty=15%", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.XBTC);
      expect(params.ltv).toBeCloseTo(0.67, 2);
      expect(params.liquidationThreshold).toBeCloseTo(0.70, 2);
      expect(params.liquidationBonus).toBeCloseTo(0.15, 2);
      expect(params.maxMultiplier).toBeCloseTo(3.03, 1);
      expect(params.liquidationThreshold).toBeGreaterThan(params.ltv);
    });

    it("USDC — valid risk params", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.USDC);
      expect(params.ltv).toBeGreaterThan(0);
      expect(params.maxMultiplier).toBeGreaterThan(1);
    });

    it("unknown coin — throws", async () => {
      await expect(
        adapter.getAssetRiskParams("0xdeadbeef::fake::FAKE"),
      ).rejects.toThrow("pool not found");
    });
  });

  // ── APY ──────────────────────────────────────────────────────────────────

  describe("getAssetApy", () => {
    it("SUI — returns valid APY", async () => {
      const apy = await adapter.getAssetApy(COIN_TYPES.SUI);
      expect(apy.supplyApy).toBeGreaterThanOrEqual(0);
      expect(apy.borrowApy).toBeGreaterThanOrEqual(0);
      expect(apy.totalSupplyApy).toBeCloseTo(apy.supplyApy + apy.rewardApy, 10);
    });

    it("USDC — returns valid APY", async () => {
      const apy = await adapter.getAssetApy(COIN_TYPES.USDC);
      expect(apy.supplyApy).toBeGreaterThanOrEqual(0);
      expect(apy.borrowApy).toBeGreaterThanOrEqual(0);
    });

    it("unknown coin — throws", async () => {
      await expect(
        adapter.getAssetApy("0xdeadbeef::fake::FAKE"),
      ).rejects.toThrow("pool not found");
    });
  });

  // ── Position ────────────────────────────────────────────────────────────

  describe("getPosition", () => {
    it("returns null for address with no position", async () => {
      const pos = await adapter.getPosition(
        "0x0000000000000000000000000000000000000000000000000000000000000001",
      );
      expect(pos).toBeNull();
    });

    it("returns valid position for test address (if exists)", async () => {
      const pos = await adapter.getPosition(TEST_ADDRESS);
      if (pos) assertValidPosition(pos);
    });
  });

  // ── Portfolio ───────────────────────────────────────────────────────────

  describe("getAccountPortfolio", () => {
    it("returns portfolio for test address", async () => {
      const portfolio = await adapter.getAccountPortfolio(TEST_ADDRESS);
      expect(portfolio.protocol).toBe("navi");
      expect(portfolio.address).toBe(TEST_ADDRESS);
      expect(portfolio.healthFactor).toBeGreaterThan(0);
      expect(portfolio.totalCollateralUsd).toBeGreaterThanOrEqual(0);
    });
  });
});
