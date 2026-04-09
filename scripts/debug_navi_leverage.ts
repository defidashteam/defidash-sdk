/**
 * Debug script: Navi XBTC $1 2x leverage — dryRun 상세 출력
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { DefiDashSDK, LendingProtocol } from "../src";

async function main() {
  const suiClient = new SuiClient({
    url: process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet"),
  });
  const keypair = Ed25519Keypair.fromSecretKey(process.env.SECRET_KEY as any);
  const address = keypair.getPublicKey().toSuiAddress();

  console.log(`Address: ${address}`);

  // 잔액 확인
  const balance = await suiClient.getBalance({ owner: address });
  console.log(`SUI Balance: ${Number(balance.totalBalance) / 1e9} SUI`);

  // XBTC 잔액 확인
  const xbtcCoinType = "0x876a4b7bce8aeaef60464c11f4026903e9afacab79b9b142686158aa86560b50::xbtc::XBTC";
  try {
    const xbtcBalance = await suiClient.getBalance({ owner: address, coinType: xbtcCoinType });
    console.log(`XBTC Balance: ${Number(xbtcBalance.totalBalance) / 1e8} XBTC (${xbtcBalance.totalBalance} raw)`);
  } catch {
    console.log("XBTC Balance: 0 (no coins)");
  }

  // SDK 초기화
  const sdk = await DefiDashSDK.create(suiClient, keypair);
  console.log("SDK initialized");

  // TX 빌드
  const tx = new Transaction();
  tx.setSender(address);

  // 가격 확인
  const { getTokenPrice } = await import("@7kprotocol/sdk-ts");
  const { COIN_TYPES } = await import("../src/types/constants");
  const { getDecimals } = await import("../src/utils/coin");
  const xbtcType = COIN_TYPES.XBTC;
  const xbtcPrice = await getTokenPrice(xbtcType);
  const xbtcDecimals = getDecimals(xbtcType);
  console.log(`\nXBTC price: $${xbtcPrice}, decimals: ${xbtcDecimals}`);

  // $1 → raw amount 계산
  const amountInToken = 1.0 / xbtcPrice;
  const rawAmount = Math.floor(amountInToken * 10 ** xbtcDecimals);
  console.log(`$1 → ${amountInToken.toFixed(10)} XBTC → ${rawAmount} raw`);

  // flash loan amount 계산
  const flashLoanUsdc = Math.ceil(1.0 * (2.0 - 1) * 1e6);
  console.log(`Flash loan USDC: ${flashLoanUsdc} (= $${flashLoanUsdc / 1e6})`);

  console.log("\nBuilding leverage TX: Navi XBTC $1 2x...");
  await sdk.buildLeverageTransaction(tx, {
    protocol: LendingProtocol.Navi,
    depositAsset: "XBTC",
    depositValueUsd: 1,
    multiplier: 2.0,
  });

  // TX commands 확인 (build 전)
  const txData = tx.getData();
  const cmds = (txData as any).commands || [];
  console.log(`\nTX Commands (${cmds.length}):`);
  cmds.forEach((cmd: any, i: number) => {
    const kind = cmd.$kind || cmd.kind || Object.keys(cmd)[0];
    if (kind === "MoveCall" && cmd.MoveCall) {
      const mc = cmd.MoveCall;
      console.log(`  [${i}] MoveCall: ${mc.target}`);
    } else {
      console.log(`  [${i}] ${kind}`);
    }
  });

  // dryRun 상세 출력
  tx.setGasBudget(200_000_000);
  console.log("\nDryRunning...");

  const result = await suiClient.dryRunTransactionBlock({
    transactionBlock: await tx.build({ client: suiClient }),
  });

  console.log(`\nStatus: ${result.effects.status.status}`);
  if (result.effects.status.error) {
    console.log(`Error: ${result.effects.status.error}`);
  }

  // Gas 상세
  const gas = result.effects.gasUsed;
  console.log(`\nGas Details:`);
  console.log(`  Computation: ${Number(gas.computationCost) / 1e9} SUI`);
  console.log(`  Storage:     ${Number(gas.storageCost) / 1e9} SUI`);
  console.log(`  Rebate:      ${Number(gas.storageRebate) / 1e9} SUI`);
  const total = Number(gas.computationCost) + Number(gas.storageCost) - Number(gas.storageRebate);
  console.log(`  Total:       ${total / 1e9} SUI`);

  // TX commands — input 구조에서 추출
  const txKind = (result.input as any)?.transaction?.data?.transaction;
  const commands = txKind?.commands || txKind?.transactions;
  if (commands) {
    console.log(`\nTX Commands (${commands.length}):`);
    commands.forEach((cmd: any, i: number) => {
      if (cmd.MoveCall) {
        const mc = cmd.MoveCall;
        console.log(`  [${i}] MoveCall: ${mc.package?.slice(0,10)}...::${mc.module}::${mc.function}`);
      } else {
        console.log(`  [${i}] ${Object.keys(cmd)[0]}`);
      }
    });
  } else {
    // fallback: build 시점에서 직접 확인
    console.log("\n(TX commands not available in dryRun result — check build output)");
  }
}

main().catch(console.error);
