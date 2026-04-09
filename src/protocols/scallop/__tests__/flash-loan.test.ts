/**
 * ScallopFlashLoanClient — on-chain fee query test
 *
 * Queries the actual flash loan fee rates from Scallop's on-chain FLASHLOAN_FEES_TABLE.
 * Verifies that getFlashLoanFee() reads on-chain state correctly.
 *
 * Run: npx vitest run src/protocols/scallop/__tests__/flash-loan.test.ts
 */

import { describe, it, expect, beforeAll } from "vitest";
import { ScallopFlashLoanClient } from "../flash-loan";
import { createRoundRobinClient } from "../../../utils/rpc";
import { COIN_TYPES } from "../../../types";
import { SuiClient } from "@mysten/sui/client";

let suiClient: SuiClient;
let client: ScallopFlashLoanClient;

beforeAll(() => {
  suiClient = createRoundRobinClient();
  client = new ScallopFlashLoanClient({ suiClient });
});

describe("ScallopFlashLoanClient — on-chain fee rates", () => {
  const testCoins = [
    { name: "USDC", coinType: COIN_TYPES.USDC },
    { name: "SUI", coinType: COIN_TYPES.SUI },
    { name: "wUSDT", coinType: COIN_TYPES.wUSDT },
  ];

  it.each(testCoins)(
    "fetchFlashLoanFeeRate($name) — query on-chain fee",
    async ({ name, coinType }) => {
      const feeRate = await ScallopFlashLoanClient.fetchFlashLoanFeeRate(
        suiClient,
        coinType,
      );

      console.log(`  ${name}: fee rate = ${feeRate} (${feeRate * 100}%)`);

      expect(feeRate).toBeGreaterThanOrEqual(0);
      expect(feeRate).toBeLessThan(1);
    },
    60_000,
  );

  it("getFlashLoanFee('usdc') — on-chain query", async () => {
    const amount = 1_000_000n; // 1 USDC
    const fee = await client.getFlashLoanFee(amount, "usdc");

    console.log(`  getFlashLoanFee(1 USDC) = ${fee}`);

    expect(fee).toBeGreaterThanOrEqual(0n);
  }, 60_000);

  it("getFlashLoanFee matches fetchFlashLoanFeeRate", async () => {
    const amount = 1_000_000n; // 1 USDC

    const rate = await ScallopFlashLoanClient.fetchFlashLoanFeeRate(
      suiClient,
      COIN_TYPES.USDC,
    );
    const expectedFee =
      rate === 0 ? 0n : BigInt(Math.ceil(Number(amount) * rate));
    const actualFee = await client.getFlashLoanFee(amount, "usdc");

    console.log(
      `  On-chain rate: ${rate} → expected fee: ${expectedFee}, actual: ${actualFee}`,
    );

    expect(actualFee).toBe(expectedFee);
  }, 60_000);
});
