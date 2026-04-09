/**
 * Scallop Adapter Tests [Integration]
 *
 * Tests each ILendingProtocol method on the ScallopAdapter.
 * Requires mainnet RPC.
 *
 * Run: npx vitest run src/protocols/scallop/__tests__/adapter.test.ts
 */
import "dotenv/config";
import { describe, it, expect, beforeAll } from "vitest";
import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { ScallopAdapter } from "../adapter";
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

describe("ScallopAdapter", () => {
  let adapter: ScallopAdapter;

  beforeAll(async () => {
    const suiClient = new SuiClient({ url: SUI_FULLNODE_URL });
    adapter = new ScallopAdapter();
    await adapter.initialize(suiClient);
  }, 30_000);

  // ── Risk Params ─────────────────────────────────────────────────────────

  describe("getAssetRiskParams", () => {
    it("SUI — real on-chain LTV via direct contract query", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.SUI);
      expect(params.ltv).toBeGreaterThanOrEqual(0.7);
      expect(params.ltv).toBeLessThanOrEqual(0.9);
      expect(params.liquidationThreshold).toBeGreaterThanOrEqual(params.ltv);
      expect(params.maxMultiplier).toBeCloseTo(1 / (1 - params.ltv), 2);
    });

    it("LBTC — throws (not a Scallop collateral)", async () => {
      await expect(
        adapter.getAssetRiskParams(COIN_TYPES.LBTC),
      ).rejects.toThrow("not a supported collateral");
    });

    it("XBTC — exact on-chain values: LTV=75%, LT=80%, Bonus=2%", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.XBTC);
      expect(params.ltv).toBeCloseTo(0.75, 2);
      expect(params.liquidationThreshold).toBeCloseTo(0.80, 2);
      expect(params.liquidationBonus).toBeCloseTo(0.02, 2);
      expect(params.maxMultiplier).toBeCloseTo(4.00, 1);
      expect(params.liquidationThreshold).toBeGreaterThan(params.ltv);
    });

    it("USDC — valid risk params", async () => {
      const params = await adapter.getAssetRiskParams(COIN_TYPES.USDC);
      expect(params.ltv).toBeGreaterThan(0);
      expect(params.maxMultiplier).toBeGreaterThan(1);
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
      ).rejects.toThrow("coin type not found");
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
      expect(portfolio.protocol).toBe("scallop");
      expect(portfolio.address).toBe(TEST_ADDRESS);
      expect(portfolio.healthFactor).toBeGreaterThan(0);
      expect(portfolio.totalCollateralUsd).toBeGreaterThanOrEqual(0);
    });
  });

  // ── Coin Name Mapping ──────────────────────────────────────────────────

  describe("coin name mapping", () => {
    it("resolves SUI coin type to 'sui'", () => {
      expect(adapter.getCoinNameFromType(COIN_TYPES.SUI)).toBe("sui");
    });

    it("resolves USDC coin type to 'usdc'", () => {
      expect(adapter.getCoinNameFromType(COIN_TYPES.USDC)).toBe("usdc");
    });

    it("returns undefined for unknown coin type", () => {
      expect(adapter.getCoinNameFromType("0xdeadbeef::fake::FAKE")).toBeUndefined();
    });
  });
});
