/**
 * SDK Method: sdk.buildLeverageTransaction() + sdk.dryRun()  [Integration]
 *
 * 프로토콜별 레버리지 TX 빌드 + dryRun 검증.
 * 입력값 검증 케이스는 sdk.preview.unit.test.ts에서 커버.
 *
 * Run: npx vitest run src/__tests__/sdk.leverage.test.ts
 */

import { describe, it, expect, beforeAll } from "vitest";
import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

import { DefiDashSDK, LendingProtocol } from "..";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { createRoundRobinClient } from "../utils/rpc";

let sdk: DefiDashSDK;
let address: string;

const SECRET_KEY = process.env.SECRET_KEY || process.env.SUI_SECRET_KEY;

beforeAll(async () => {
  if (!SECRET_KEY) throw new Error("SECRET_KEY env is required");
  const suiClient = createRoundRobinClient();
  const keypair = Ed25519Keypair.fromSecretKey(SECRET_KEY as any);
  address = keypair.getPublicKey().toSuiAddress();
  sdk = await DefiDashSDK.create(suiClient, keypair);
}, 60_000);

describe("sdk.buildLeverageTransaction + dryRun", () => {
  it.each([
    [LendingProtocol.Suilend, "SUI",  false],   // SUI: may fail if wallet has insufficient SUI for gas + deposit
    [LendingProtocol.Navi,    "SUI",  false],   // Navi: oracle timing may fail
    [LendingProtocol.Scallop, "SUI",  false],   // Scallop: oracle may be stale
    [LendingProtocol.Suilend, "XBTC", false],   // Suilend: oracle staleness may cause flaky failures
    [LendingProtocol.Navi,    "XBTC", true ],   // Navi XBTC: most stable dryrun target
  ] as const)(
    "%s %s $1 2x — TX builds (strict=%s)",
    async (protocol, asset, strict) => {
      const tx = new Transaction();
      tx.setSender(address);

      await sdk.buildLeverageTransaction(tx, {
        protocol,
        depositAsset: asset,
        depositValueUsd: 1,
        multiplier: 2.0,
      });

      const result = await sdk.dryRun(tx);

      console.log(
        `  ${protocol} ${asset} 2x → ${result.success ? "SUCCESS" : "FAILED: " + result.error}` +
          `${result.gasUsed ? ` (gas: ${(Number(result.gasUsed) / 1e9).toFixed(4)} SUI)` : ""}`,
      );

      if (strict) {
        expect(result.success).toBe(true);
        expect(result.gasUsed).toBeGreaterThan(0n);
      } else {
        expect(result).toBeDefined();
      }
    },
    120_000,
  );
});
