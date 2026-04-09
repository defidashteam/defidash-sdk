/**
 * 지갑의 모든 코인 잔액 조회
 */
import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

import { SuiClient, getFullnodeUrl } from "@mysten/sui/client";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";

async function main() {
  const client = new SuiClient({
    url: process.env.SUI_FULLNODE_URL || getFullnodeUrl("mainnet"),
  });
  const keypair = Ed25519Keypair.fromSecretKey(process.env.SECRET_KEY as any);
  const address = keypair.getPublicKey().toSuiAddress();

  console.log(`Address: ${address}\n`);

  const allBalances = await client.getAllBalances({ owner: address });
  for (const b of allBalances) {
    const symbol = b.coinType.split("::").pop() || "???";
    console.log(`${symbol.padEnd(10)} ${b.totalBalance.padStart(20)}  ${b.coinType}`);
  }
}

main().catch(console.error);
