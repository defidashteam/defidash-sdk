/**
 * findBestLeverageRoute Tests [Unit]
 *
 * Tests the route selection logic with mocked protocol adapters.
 * No RPC calls needed.
 *
 * Run: npx vitest run src/strategies/__tests__/leverage-route.test.ts
 */
import { describe, it, expect, vi } from "vitest";
import { findBestLeverageRoute } from "../leverage-route";
import type { FindBestRouteDeps } from "../leverage-route";
import type { ILendingProtocol, LeveragePreview } from "../../types";
import { LendingProtocol, LEVERAGE_MULTIPLIER_BUFFER } from "../../types";

function createMockProtocol(
  name: string,
  riskParams: { ltv: number; maxMultiplier: number },
): ILendingProtocol {
  return {
    name,
    consumesRepaymentCoin: false,
    initialize: vi.fn(),
    getPosition: vi.fn(),
    deposit: vi.fn(),
    withdraw: vi.fn(),
    borrow: vi.fn(),
    repay: vi.fn(),
    refreshOracles: vi.fn(),
    getAccountPortfolio: vi.fn(),
    getAssetRiskParams: vi.fn().mockResolvedValue({
      ltv: riskParams.ltv,
      liquidationThreshold: riskParams.ltv + 0.05,
      liquidationBonus: 0.05,
      maxMultiplier: riskParams.maxMultiplier,
    }),
    getAssetApy: vi.fn().mockResolvedValue({
      supplyApy: 0.03,
      rewardApy: 0.01,
      totalSupplyApy: 0.04,
      borrowApy: 0.05,
      borrowRewardApy: 0,
    }),
  } as any;
}

function createMockPreview(
  netApy: number,
  multiplier: number,
): LeveragePreview {
  return {
    protocol: "suilend",
    depositAsset: "SUI",
    depositCoinType: "0x2::sui::SUI",
    depositValueUsd: 100,
    depositAmount: "100",
    multiplier,
    effectiveMultiplier: multiplier,
    flashLoanAmountUsd: 100 * (multiplier - 1),
    flashLoanFeeUsd: 1,
    flashLoanFeeRate: 0.0009,
    totalPositionUsd: 100 * multiplier,
    totalDebtUsd: 100 * (multiplier - 1),
    initialEquityUsd: 100,
    supplyApy: { base: 0.03, reward: 0.01, total: 0.04 },
    borrowApy: { gross: 0.05, rebate: 0, net: 0.05 },
    netApy,
    expectedAnnualYieldUsd: netApy * 100,
    liquidationPrice: 0.5,
    priceDropBuffer: 0.5,
    swapSlippage: 0.005,
    estimatedSwapOutput: "99.5",
    gasBudget: "50000000",
  } as any;
}

function makeDeps(
  protocols: Map<LendingProtocol, ILendingProtocol>,
  previewFn: FindBestRouteDeps["previewFn"],
): FindBestRouteDeps {
  return {
    protocols,
    previewFn,
    resolveCoinType: () => "0x2::sui::SUI",
  };
}

describe("findBestLeverageRoute", () => {
  it("selects protocol with highest maxMultiplier for bestMaxMultiplier", async () => {
    const suilend = createMockProtocol("suilend", { ltv: 0.75, maxMultiplier: 4.0 });
    const navi = createMockProtocol("navi", { ltv: 0.65, maxMultiplier: 2.86 });
    const scallop = createMockProtocol("scallop", { ltv: 0.60, maxMultiplier: 2.5 });

    const protocols = new Map<LendingProtocol, ILendingProtocol>([
      [LendingProtocol.Suilend, suilend],
      [LendingProtocol.Navi, navi],
      [LendingProtocol.Scallop, scallop],
    ]);

    const result = await findBestLeverageRoute(
      { depositAsset: "SUI", depositValueUsd: 100 },
      makeDeps(protocols, async (_p: LendingProtocol, params: any) =>
        createMockPreview(0.08, params.multiplier),
      ),
    );

    expect(result.bestMaxMultiplier.protocol).toBe(LendingProtocol.Suilend);
  });

  it("selects protocol with highest netApy for bestApy", async () => {
    const suilend = createMockProtocol("suilend", { ltv: 0.65, maxMultiplier: 2.86 });
    const navi = createMockProtocol("navi", { ltv: 0.65, maxMultiplier: 2.86 });

    const protocols = new Map<LendingProtocol, ILendingProtocol>([
      [LendingProtocol.Suilend, suilend],
      [LendingProtocol.Navi, navi],
    ]);

    const result = await findBestLeverageRoute(
      { depositAsset: "SUI", depositValueUsd: 100 },
      makeDeps(protocols, async (protocol: LendingProtocol, params: any) => {
        const netApy = protocol === LendingProtocol.Navi ? 0.12 : 0.08;
        return createMockPreview(netApy, params.multiplier);
      }),
    );

    expect(result.bestApy.protocol).toBe(LendingProtocol.Navi);
  });

  it("calculates safeMultiplier correctly", async () => {
    const suilend = createMockProtocol("suilend", { ltv: 0.75, maxMultiplier: 4.0 });
    const scallop = createMockProtocol("scallop", { ltv: 0.60, maxMultiplier: 2.5 });

    const protocols = new Map<LendingProtocol, ILendingProtocol>([
      [LendingProtocol.Suilend, suilend],
      [LendingProtocol.Scallop, scallop],
    ]);

    const result = await findBestLeverageRoute(
      { depositAsset: "SUI", depositValueUsd: 100 },
      makeDeps(protocols, async (_p: LendingProtocol, params: any) =>
        createMockPreview(0.08, params.multiplier),
      ),
    );

    // safeMultiplier = max(1.1, min(maxMultipliers) - buffer)
    const expected = Math.max(1.1, 2.5 - LEVERAGE_MULTIPLIER_BUFFER);
    expect(result.safeMultiplier).toBeCloseTo(expected, 1);
  });

  it("handles single protocol failure gracefully", async () => {
    const suilend = createMockProtocol("suilend", { ltv: 0.75, maxMultiplier: 4.0 });
    const navi = createMockProtocol("navi", { ltv: 0.65, maxMultiplier: 2.86 });
    // Make navi's risk params throw
    (navi.getAssetRiskParams as any).mockRejectedValue(new Error("Navi down"));

    const protocols = new Map<LendingProtocol, ILendingProtocol>([
      [LendingProtocol.Suilend, suilend],
      [LendingProtocol.Navi, navi],
    ]);

    const result = await findBestLeverageRoute(
      { depositAsset: "SUI", depositValueUsd: 100 },
      makeDeps(protocols, async (_p: LendingProtocol, params: any) =>
        createMockPreview(0.08, params.multiplier),
      ),
    );

    // Should still return a result with Suilend
    expect(result.bestMaxMultiplier.protocol).toBe(LendingProtocol.Suilend);
    expect(result.failedProtocols.length).toBeGreaterThan(0);
  });
});
