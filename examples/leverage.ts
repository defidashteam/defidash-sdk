/**
 * DefiDash SDK - Leverage Example
 *
 * Demonstrates the build + execute pattern for leverage.
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { DefiDashSDK, LendingProtocol } from "../src";
import {
  logHeader,
  logFooter,
  logWallet,
  logSDKInit,
  logPosition,
  logLeverageParams,
  logLeveragePreview,
  logStrategyResult,
} from "../src/utils/logger";

const SUI_FULLNODE_URL =
  process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet");

async function main() {
  logHeader("🧪 DefiDash SDK - Leverage Example");

  // Setup
  const secretKey = process.env.SECRET_KEY;
  if (!secretKey || secretKey === "YOUR_SECRET_KEY_HERE") {
    console.error("❌ Error: SECRET_KEY not found in .env.test file.");
    return;
  }

  const txMode = process.env.TX_MODE || "dryrun";
  const dryRun = txMode === "dryrun";
  if (!dryRun) {
    console.log(
      "\n   ⚠️ EXECUTION MODE - Real transactions will be submitted!",
    );
  }

  const suiClient = new SuiClient({ url: SUI_FULLNODE_URL });
  const keypair = Ed25519Keypair.fromSecretKey(secretKey as any);
  const address = keypair.getPublicKey().toSuiAddress();
  logWallet(address);

  // Initialize SDK (pass secretKey for Scallop support)
  const sdk = await DefiDashSDK.create(suiClient, keypair);
  logSDKInit(true);

  // Config
  const depositAsset = process.env.LEVERAGE_DEPOSIT_COIN_TYPE || "LBTC";
  const multiplier = parseFloat(process.env.LEVERAGE_MULTIPLIER || "1.5");
  const protocolEnv = process.env.LEVERAGE_PROTOCOL || "suilend";
  const protocol =
    protocolEnv === "navi"
      ? LendingProtocol.Navi
      : protocolEnv === "scallop"
        ? LendingProtocol.Scallop
        : LendingProtocol.Suilend;

  // Support both depositAmount and depositValueUsd
  let depositAmount: string | undefined;
  let depositValueUsd: number | undefined;

  if (process.env.LEVERAGE_DEPOSIT_VALUE_USD) {
    depositValueUsd = parseFloat(process.env.LEVERAGE_DEPOSIT_VALUE_USD);
    console.log(`   💵 Using USD value: $${depositValueUsd}`);
  } else if (process.env.LEVERAGE_DEPOSIT_AMOUNT) {
    depositAmount = (
      Number(process.env.LEVERAGE_DEPOSIT_AMOUNT) / 1e8
    ).toString();
    console.log(`   🪙 Using token amount: ${depositAmount} ${depositAsset}`);
  } else {
    depositAmount = "0.00001";
    console.log(`   🪙 Using default amount: ${depositAmount} ${depositAsset}`);
  }

  // Check position
  const position = await sdk.getPosition(protocol);
  logPosition(position, protocol);

  // Preview
  logLeverageParams({
    protocol,
    depositAsset,
    depositAmount: depositAmount || `$${depositValueUsd}`,
    multiplier,
  });

  try {
    const preview = await sdk.previewLeverage({
      protocol,
      depositAsset,
      depositAmount,
      depositValueUsd,
      multiplier,
    });
    logLeveragePreview(preview);
  } catch (error: any) {
    console.error(`   ⚠️ Preview error: ${error.message}`);
  }

  // Build + Execute
  const tx = new Transaction();
  tx.setSender(address);
  await sdk.buildLeverageTransaction(tx, {
    protocol,
    depositAsset,
    depositAmount,
    depositValueUsd,
    multiplier,
  });

  const result = dryRun ? await sdk.dryRun(tx) : await sdk.execute(tx);
  logStrategyResult(result, "leverage", dryRun);

  logFooter("Example complete!");
}

main().catch(console.error);
