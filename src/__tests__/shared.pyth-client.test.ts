/**
 * Phase 0 공통 인프라 검증 테스트
 *
 * 검증 항목:
 * 1. PythOracleClient가 정상 초기화되는지
 * 2. 공통 상수가 올바른 값인지
 * 3. RPC 헬퍼가 mainnet에서 동작하는지
 *
 * Run: npx vitest run src/__tests__/shared.pyth-client.test.ts
 */

import { describe, it, expect, beforeAll } from "vitest";
import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { PythOracleClient } from "../shared/pyth-client";
import {
  CLOCK_OBJECT_ID,
  SUI_SYSTEM_STATE_ID,
  PYTH_STATE_ID,
  WORMHOLE_STATE_ID,
  WAD,
} from "../shared/constants";
import { getObjectFields, resolveLatestPackageId } from "../shared/rpc-helpers";

let suiClient: SuiClient;

beforeAll(() => {
  suiClient = new SuiClient({
    url: process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet"),
  });
});

describe("shared/constants", () => {
  it("WAD = 10^18", () => {
    expect(WAD).toBe(1_000_000_000_000_000_000n);
  });

  it("Sui system object IDs are correct format", () => {
    expect(CLOCK_OBJECT_ID).toMatch(/^0x0{63}6$/);
    expect(SUI_SYSTEM_STATE_ID).toMatch(/^0x0{63}5$/);
  });

  it("Pyth state IDs are non-empty hex strings", () => {
    expect(PYTH_STATE_ID).toMatch(/^0x[a-f0-9]{64}$/);
    expect(WORMHOLE_STATE_ID).toMatch(/^0x[a-f0-9]{64}$/);
  });
});

describe("shared/pyth-client", () => {
  it("PythOracleClient initializes without error", () => {
    const pyth = new PythOracleClient(suiClient);
    expect(pyth).toBeDefined();
  });

  it("PythOracleClient accepts custom options", () => {
    const pyth = new PythOracleClient(suiClient, {
      hermesEndpoint: "https://hermes.pyth.network",
    });
    expect(pyth).toBeDefined();
  });
});

describe("shared/rpc-helpers", () => {
  it("getObjectFields — Clock object returns expected fields", async () => {
    const fields = await getObjectFields(suiClient, CLOCK_OBJECT_ID);
    // Clock object has id and timestamp_ms fields
    expect(fields).not.toBeNull();
    expect(fields).toHaveProperty("id");
    expect(fields).toHaveProperty("timestamp_ms");
  }, 30_000);

  it("resolveLatestPackageId — Suilend upgrade cap returns valid package ID", async () => {
    // Suilend upgrade cap ID (from @suilend/sdk)
    const SUILEND_UPGRADE_CAP =
      "0x3d4ef1859c3ee9fc72858f588b56a09da5466e64f8cc4e90a7b3b909fba8a7ae";

    const packageId = await resolveLatestPackageId(
      suiClient,
      SUILEND_UPGRADE_CAP,
    );
    expect(packageId).toMatch(/^0x[a-f0-9]+$/);
    console.log(`  Suilend latest publishedAt: ${packageId}`);
  }, 30_000);
  // 0x3d4353f3bd3565329655e6b77bc2abfd31e558b86662ebd078ae453d416bc10f
  // Suilend latest publishedAt: 0x3d4353f3bd3565329655e6b77bc2abfd31e558b86662ebd078ae453d416bc10f
  // 0x3d4353f3bd3565329655e6b77bc2abfd31e558b86662ebd078ae453d416bc10f
  // https://www.moveregistry.com/package/@suilend/core?tab=versions

  it("getObjectFields — returns null for non-existent object", async () => {
    const fields = await getObjectFields(
      suiClient,
      "0x0000000000000000000000000000000000000000000000000000000000000099",
    );
    expect(fields).toBeNull();
  }, 30_000);
});
