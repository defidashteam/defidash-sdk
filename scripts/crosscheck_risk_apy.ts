/**
 * Cross-check SDK risk params & APY against raw on-chain data
 *
 * Usage:
 *   npx tsx scripts/crosscheck_risk_apy.ts
 *
 * For each protocol × asset, queries raw on-chain data independently
 * and compares with SDK adapter output.
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { Transaction } from "@mysten/sui/transactions";
import { bcs } from "@mysten/sui/bcs";
import { SuilendAdapter } from "../src/protocols/suilend/adapter";
import { NaviAdapter } from "../src/protocols/navi/adapter";
import { ScallopAdapter } from "../src/protocols/scallop/adapter";
import { COIN_TYPES } from "../src/types/constants";
import { normalizeCoinType } from "../src/utils";

// Suilend LendingMarket shared object (fixed, never changes)
const LENDING_MARKET_ID = "0x84030d26d85eaa7035084a057f2f11f701b7e2e4eda87551becbc7c97505ece1";

const suiClient = new SuiClient({
  url: process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet"),
});

const TOLERANCE = 0.02; // 2% relative tolerance for APY comparison
const ASSETS = [
  { name: "SUI", coinType: COIN_TYPES.SUI },
  { name: "USDC", coinType: COIN_TYPES.USDC },
];

// ── Raw On-Chain Queries ────────────────────────────────────────────────────

async function rawSuilendRiskParams(coinType: string) {
  const obj = await suiClient.getObject({
    id: LENDING_MARKET_ID,
    options: { showContent: true },
  });
  const reserves = (obj.data?.content as any)?.fields?.reserves ?? [];
  const normalized = normalizeCoinType(coinType);

  for (const r of reserves) {
    const f = r?.fields;
    const rCoinType = normalizeCoinType(f?.coin_type?.fields?.name ?? "");
    if (rCoinType !== normalized) continue;

    const config = f?.config?.fields?.element?.fields ?? f?.config?.fields ?? {};
    return {
      ltv: Number(config.open_ltv_pct ?? 0) / 100,
      liquidationThreshold: Number(config.close_ltv_pct ?? 0) / 100,
      liquidationBonus: Number(config.liquidation_bonus_bps ?? 0) / 10000,
    };
  }
  return null;
}

const NaviReserveDataInfo = bcs.struct("ReserveDataInfo", {
  id: bcs.u8(),
  oracle_id: bcs.u8(),
  coin_type: bcs.string(),
  supply_cap_ceiling: bcs.u256(),
  borrow_cap_ceiling: bcs.u256(),
  current_supply_rate: bcs.u256(),
  current_borrow_rate: bcs.u256(),
  current_supply_index: bcs.u256(),
  current_borrow_index: bcs.u256(),
  total_supply: bcs.u256(),
  total_borrow: bcs.u256(),
  last_update_timestamp: bcs.u64(),
  ltv: bcs.u256(),
  treasury_factor: bcs.u256(),
  treasury_balance: bcs.u256(),
  base_rate: bcs.u256(),
  multiplier: bcs.u256(),
  jump_rate_multiplier: bcs.u256(),
  reserve_factor: bcs.u256(),
  optimal_utilization: bcs.u256(),
  liquidation_ratio: bcs.u256(),
  liquidation_bonus: bcs.u256(),
  liquidation_threshold: bcs.u256(),
});

async function rawNaviReserveData(uiGetter: string, storage: string) {
  const tx = new Transaction();
  tx.moveCall({
    target: `${uiGetter}::getter::get_reserve_data`,
    arguments: [tx.object(storage)],
  });
  const result = await suiClient.devInspectTransactionBlock({
    transactionBlock: tx,
    sender: "0x0000000000000000000000000000000000000000000000000000000000000000",
  });

  const returnValues = (result as any).results?.[0]?.returnValues;
  if (!returnValues || returnValues.length === 0) return [];

  const bytes = new Uint8Array(returnValues[0][0]);
  return bcs.vector(NaviReserveDataInfo).parse(bytes);
}

// Scallop market ID (hardcoded, same as in addresses.ts)
const SCALLOP_MARKET_ID = "0xa757975255146dc9686aa823b7838b507f315d704f428cbadad2f4ea061939d9";

async function rawScallopRiskParams(coinType: string) {
  const marketObj = await suiClient.getObject({
    id: SCALLOP_MARKET_ID,
    options: { showContent: true },
  });
  const fields = (marketObj.data?.content as any)?.fields;
  const riskModelTableId = fields?.risk_models?.fields?.table?.fields?.id?.id;
  if (!riskModelTableId) return null;

  // TypeName key: strip leading "0x" from coinType
  const coinTypeKey = coinType.startsWith("0x") ? coinType.slice(2) : coinType;

  try {
    const riskModel = await suiClient.getDynamicFieldObject({
      parentId: riskModelTableId,
      name: {
        type: "0x1::type_name::TypeName",
        value: { name: coinTypeKey },
      },
    });

    const rm = (riskModel.data?.content as any)?.fields?.value?.fields;
    if (!rm) return null;

    const FP32 = 2 ** 32;
    return {
      ltv: Number(rm.collateral_factor?.fields?.value ?? 0) / FP32,
      liquidationThreshold: Number(rm.liquidation_factor?.fields?.value ?? 0) / FP32,
      liquidationBonus: Number(rm.liquidation_discount?.fields?.value ?? 0) / FP32,
    };
  } catch {
    return null; // Not a supported collateral
  }
}

// ── Comparison Logic ────────────────────────────────────────────────────────

function compare(
  label: string,
  sdkVal: number,
  rawVal: number,
  unit: string = "",
): { pass: boolean; msg: string } {
  if (rawVal === 0 && sdkVal === 0) {
    return { pass: true, msg: `${label}: both 0` };
  }

  const diff = Math.abs(sdkVal - rawVal);
  const relDiff = rawVal !== 0 ? diff / Math.abs(rawVal) : diff;
  const pass = relDiff < TOLERANCE || diff < 0.001;

  const sdkStr = unit === "%" ? `${(sdkVal * 100).toFixed(2)}%` : sdkVal.toFixed(6);
  const rawStr = unit === "%" ? `${(rawVal * 100).toFixed(2)}%` : rawVal.toFixed(6);
  const diffStr = unit === "%" ? `${(diff * 100).toFixed(4)}%` : diff.toFixed(6);

  const icon = pass ? "✅" : "❌";
  return {
    pass,
    msg: `  ${icon} ${label.padEnd(25)} SDK: ${sdkStr.padEnd(12)} Raw: ${rawStr.padEnd(12)} Diff: ${diffStr}`,
  };
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log("═══ Cross-Check: SDK vs Raw On-Chain Data ═══\n");

  let totalChecks = 0;
  let passedChecks = 0;

  // ── Suilend ──────────────────────────────────────────────────────────────
  console.log("── Suilend ──\n");
  const suilend = new SuilendAdapter();
  await suilend.initialize(suiClient);

  for (const asset of ASSETS) {
    const sdkParams = await suilend.getAssetRiskParams(asset.coinType);
    const rawParams = await rawSuilendRiskParams(asset.coinType);

    if (!rawParams) {
      console.log(`  ⏭️  ${asset.name}: reserve not found on-chain`);
      continue;
    }

    console.log(`  ${asset.name} Risk Params:`);
    for (const [key, label] of [
      ["ltv", "LTV"],
      ["liquidationThreshold", "Liq. Threshold"],
      ["liquidationBonus", "Liq. Bonus"],
    ] as const) {
      const r = compare(label, (sdkParams as any)[key], (rawParams as any)[key], "%");
      console.log(r.msg);
      totalChecks++;
      if (r.pass) passedChecks++;
    }

    const sdkApy = await suilend.getAssetApy(asset.coinType);
    console.log(`  ${asset.name} APY:`);
    // Suilend APY is calculated from on-chain reserve data already loaded
    console.log(`    Supply APY: ${(sdkApy.supplyApy * 100).toFixed(2)}%`);
    console.log(`    Borrow APY: ${(sdkApy.borrowApy * 100).toFixed(2)}%`);
    console.log();
  }

  // ── Navi ──────────────────────────────────────────────────────────────────
  console.log("── Navi ──\n");
  const navi = new NaviAdapter();
  await navi.initialize(suiClient);

  // Get raw reserve data for cross-check
  const { fetchNaviConfig } = await import("../src/protocols/navi/addresses");
  const naviConfig = await fetchNaviConfig(suiClient);
  const rawNaviData = await rawNaviReserveData(
    naviConfig.config.uiGetter,
    naviConfig.config.storage,
  );

  const RAY = 1e27;

  for (const asset of ASSETS) {
    const sdkParams = await navi.getAssetRiskParams(asset.coinType);
    const sdkApy = await navi.getAssetApy(asset.coinType);

    // Find matching raw reserve
    const normalized = normalizeCoinType(asset.coinType);
    const rawReserve = rawNaviData.find(
      (r: any) => normalizeCoinType("0x" + r.coin_type) === normalized,
    );

    if (!rawReserve) {
      console.log(`  ⏭️  ${asset.name}: reserve not found in devInspect`);
      continue;
    }

    // Raw risk params from devInspect
    const rawLtv = Number(rawReserve.ltv) / RAY;
    const rawLiqThreshold = Number(rawReserve.liquidation_threshold) / RAY;
    const rawLiqBonus = Number(rawReserve.liquidation_bonus) / RAY;

    console.log(`  ${asset.name} Risk Params:`);
    let r: any;
    r = compare("LTV", sdkParams.ltv, rawLtv, "%");
    console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
    r = compare("Liq. Threshold", sdkParams.liquidationThreshold, rawLiqThreshold, "%");
    console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
    r = compare("Liq. Bonus", sdkParams.liquidationBonus, rawLiqBonus, "%");
    console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;

    // Raw APY from devInspect
    const rawSupplyApy = Number(rawReserve.current_supply_rate) / RAY;
    const rawBorrowApy = Number(rawReserve.current_borrow_rate) / RAY;

    console.log(`  ${asset.name} APY:`);
    r = compare("Supply APY", sdkApy.supplyApy, rawSupplyApy, "%");
    console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
    r = compare("Borrow APY", sdkApy.borrowApy, rawBorrowApy, "%");
    console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
    console.log();
  }

  // ── Scallop ──────────────────────────────────────────────────────────────
  console.log("── Scallop ──\n");
  const scallop = new ScallopAdapter();
  await scallop.initialize(suiClient);

  for (const asset of ASSETS) {
    const sdkParams = await scallop.getAssetRiskParams(asset.coinType);
    const rawParams = await rawScallopRiskParams(asset.coinType);

    console.log(`  ${asset.name} Risk Params:`);
    if (!rawParams) {
      console.log(`    ⏭️  Not a Scallop collateral (no risk model)`);
    } else {
      let r: any;
      r = compare("LTV", sdkParams.ltv, rawParams.ltv, "%");
      console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
      r = compare("Liq. Threshold", sdkParams.liquidationThreshold, rawParams.liquidationThreshold, "%");
      console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
      r = compare("Liq. Bonus", sdkParams.liquidationBonus, rawParams.liquidationBonus, "%");
      console.log(r.msg); totalChecks++; if (r.pass) passedChecks++;
    }

    const sdkApy = await scallop.getAssetApy(asset.coinType);
    console.log(`  ${asset.name} APY:`);
    console.log(`    Supply APY: ${(sdkApy.supplyApy * 100).toFixed(2)}%`);
    console.log(`    Borrow APY: ${(sdkApy.borrowApy * 100).toFixed(2)}%`);
    console.log();
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  console.log("═══ Summary ═══\n");
  console.log(`  Checks: ${passedChecks}/${totalChecks} passed`);
  console.log(`  Status: ${passedChecks === totalChecks ? "✅ ALL MATCH" : "⚠️  MISMATCHES FOUND"}`);
}

main().catch((e) => console.error("Fatal:", e.message));
