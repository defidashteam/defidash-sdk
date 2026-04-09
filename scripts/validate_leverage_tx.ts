/**
 * Validate Leverage TX — Blockberry API로 실행된 TX의 moveCall 순서를 검증
 *
 * Usage:
 *   npx tsx scripts/validate_leverage_tx.ts <txDigest>
 *
 * Expected leverage flow:
 *   1. flash_loan::borrow_flash_loan (Scallop)
 *   2. oracle refresh (protocol-specific)
 *   3. 7k swap (USDC → collateral asset)
 *   4. coin merge/split (deposit preparation)
 *   5. deposit (protocol-specific)
 *   6. borrow USDC (protocol-specific)
 *   7. flash_loan::repay_flash_loan (Scallop)
 */

import * as dotenv from "dotenv";
dotenv.config({ path: ".env" });

const API_KEY = process.env.BLOCKBERRY_API_TOKEN;
if (!API_KEY) {
  console.error("BLOCKBERRY_API_TOKEN not found in .env");
  process.exit(1);
}

const txDigest = process.argv[2];
if (!txDigest) {
  console.error("Usage: npx tsx scripts/validate_leverage_tx.ts <txDigest>");
  process.exit(1);
}

// ── Known MVR names & package patterns ──────────────────────────────────────

const PROTOCOL_PATTERNS: Record<string, string> = {
  // Suilend
  "lending_market::create_obligation": "suilend:create_obligation",
  "lending_market::deposit_liquidity_and_mint_ctokens": "suilend:deposit",
  "lending_market::deposit_ctokens_into_obligation": "suilend:deposit_ctokens",
  "lending_market::rebalance_staker": "suilend:rebalance_staker",
  "lending_market::borrow_request": "suilend:borrow",
  "lending_market::fulfill_liquidity_request": "suilend:fulfill_borrow",
  "lending_market::unstake_sui_from_staker": "suilend:unstake_sui",
  "lending_market::repay": "suilend:repay",
  "lending_market::refresh_reserve_price": "suilend:oracle_refresh",

  // Navi
  "incentive_v3::entry_deposit": "navi:deposit",
  "incentive_v3::borrow_v2": "navi:borrow",
  "incentive_v3::borrow": "navi:borrow",
  "incentive_v3::entry_repay": "navi:repay",
  "incentive_v3::withdraw_v2": "navi:withdraw",
  "incentive_v3::withdraw": "navi:withdraw",
  "pool::refresh_stake": "navi:refresh_stake",
  "oracle_pro::update_single_price_v2": "navi:oracle_refresh",

  // Scallop
  "flash_loan::borrow_flash_loan": "scallop:flash_loan_borrow",
  "flash_loan::repay_flash_loan": "scallop:flash_loan_repay",
  "open_obligation::open_obligation": "scallop:open_obligation",
  "open_obligation::return_obligation": "scallop:return_obligation",
  "deposit_collateral::deposit_collateral": "scallop:deposit",
  "borrow::borrow": "scallop:borrow",
  "repay::repay": "scallop:repay",
  "withdraw_collateral::withdraw_collateral": "scallop:withdraw",
  "x_oracle::price_update_request": "scallop:oracle_request",
  "rule::set_price_as_primary": "scallop:oracle_pyth",
  "x_oracle::confirm_price_update_request": "scallop:oracle_confirm",
  "user::unstake_v2": "scallop:unstake",
  "user::stake": "scallop:stake",

  // Pyth
  "pyth::update_single_price_feed": "pyth:update_feed",
  "state::create_price_infos": "pyth:create_price_infos",
  "pyth::create_price_infos_hot_potato": "pyth:create_hot_potato",

  // Common
  "coin::from_balance": "sui:coin_from_balance",
  "coin::value": "sui:coin_value",
  "option::none": "sui:option_none",
};

// ── Leverage flow expected steps ────────────────────────────────────────────

interface ExpectedStep {
  name: string;
  match: (label: string) => boolean;
  required: boolean;
}

const LEVERAGE_FLOW: ExpectedStep[] = [
  {
    name: "1. Flash loan borrow (Scallop)",
    match: (l) => l === "scallop:flash_loan_borrow",
    required: true,
  },
  {
    name: "2. Oracle refresh",
    match: (l) =>
      l.includes("oracle") || l.includes("pyth") || l === "navi:oracle_refresh",
    required: true,
  },
  {
    name: "3. 7k swap (USDC → collateral)",
    match: (l) => l === "7k:swap",
    required: true,
  },
  {
    name: "4. Deposit to protocol",
    match: (l) => l.includes(":deposit"),
    required: true,
  },
  {
    name: "5. Borrow USDC from protocol",
    match: (l) => l.includes(":borrow") && !l.includes("flash"),
    required: true,
  },
  {
    name: "6. Flash loan repay (Scallop)",
    match: (l) => l === "scallop:flash_loan_repay",
    required: true,
  },
];

const DELEVERAGE_FLOW: ExpectedStep[] = [
  {
    name: "1. Unstake obligation (Scallop only, if locked)",
    match: (l) => l === "scallop:unstake",
    required: false,
  },
  {
    name: "2. Flash loan borrow (Scallop)",
    match: (l) => l === "scallop:flash_loan_borrow",
    required: true,
  },
  {
    name: "3. Oracle refresh (Pyth VAA + protocol oracle)",
    match: (l) =>
      l.includes("oracle") || l.includes("pyth") || l === "navi:oracle_refresh",
    required: true, // Required: withdraw_collateral checks price::get_price (stale → abort 0x401)
  },
  {
    name: "4. Repay debt",
    match: (l) => l.includes(":repay") && !l.includes("flash"),
    required: true,
  },
  {
    name: "5. Withdraw collateral",
    match: (l) => l.includes(":withdraw"),
    required: true,
  },
  {
    name: "6. 7k swap (collateral → USDC)",
    match: (l) => l === "7k:swap",
    required: true,
  },
  {
    name: "7. Flash loan repay (Scallop)",
    match: (l) => l === "scallop:flash_loan_repay",
    required: true,
  },
  {
    name: "8. Transfer remaining to user",
    match: (l) => l === "sui:transferobjects",
    required: true,
  },
];

// ── Fetch & Parse ───────────────────────────────────────────────────────────

interface MoveCall {
  package: string;
  module: string;
  function: string;
  type_arguments?: string[];
  arguments?: any[];
}

interface TxCommand {
  index: number;
  type: string;
  moveCall?: MoveCall;
  raw?: any;
}

function labelCommand(cmd: TxCommand): string {
  if (cmd.type !== "MoveCall" || !cmd.moveCall) {
    return `sui:${cmd.type.toLowerCase()}`;
  }

  const { module, function: fn } = cmd.moveCall;
  const key = `${module}::${fn}`;

  // Check known patterns
  for (const [pattern, label] of Object.entries(PROTOCOL_PATTERNS)) {
    if (key === pattern || key.endsWith(pattern)) {
      return label;
    }
  }

  // 7k swap detection — any unknown module with "swap" in function name
  if (fn.includes("swap")) return "7k:swap";

  return `unknown:${key}`;
}

async function fetchTx(digest: string): Promise<any> {
  const url = `https://api.blockberry.one/sui/v1/raw-transactions/${digest}`;
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "x-api-key": API_KEY!,
    },
  });

  if (!res.ok) {
    throw new Error(`Blockberry API error: ${res.status} ${res.statusText}`);
  }

  return res.json();
}

function parseCommands(txData: any): TxCommand[] {
  // Blockberry raw-transactions wraps in { result: { transaction: { data: { transaction: { transactions } } } } }
  const transactions =
    txData?.result?.transaction?.data?.transaction?.transactions ??
    txData?.transaction?.data?.transaction?.transactions ??
    txData?.transactions ??
    [];

  return transactions.map((t: any, i: number) => {
    if (t.MoveCall) {
      return {
        index: i,
        type: "MoveCall",
        moveCall: {
          package: t.MoveCall.package,
          module: t.MoveCall.module,
          function: t.MoveCall.function,
          type_arguments: t.MoveCall.type_arguments,
          arguments: t.MoveCall.arguments,
        },
        raw: t,
      };
    }

    const type = Object.keys(t)[0] || "Unknown";
    return { index: i, type, raw: t };
  });
}

// ── Validation ──────────────────────────────────────────────────────────────

function validate(commands: TxCommand[], rawTxData: any): void {
  const labels = commands.map((c) => labelCommand(c));

  console.log("\n═══ TX Commands ═══\n");
  commands.forEach((cmd, i) => {
    const label = labels[i];
    const target = cmd.moveCall
      ? `${cmd.moveCall.module}::${cmd.moveCall.function}`
      : cmd.type;
    const typeArgs = cmd.moveCall?.type_arguments?.length
      ? ` <${cmd.moveCall.type_arguments.map((t: string) => t.split("::").pop()).join(", ")}>`
      : "";
    console.log(
      `  [${String(i).padStart(2)}] ${label.padEnd(35)} ${target}${typeArgs}`,
    );
  });

  // Auto-detect: deleverage has repay+withdraw BEFORE swap, leverage has deposit+borrow AFTER swap
  const hasRepayBeforeSwap = labels.some(
    (l, i) =>
      l.includes(":repay") &&
      !l.includes("flash") &&
      labels.findIndex((l2) => l2 === "7k:swap") > i,
  );
  const flowType = hasRepayBeforeSwap ? "deleverage" : "leverage";
  const flow = flowType === "deleverage" ? DELEVERAGE_FLOW : LEVERAGE_FLOW;

  console.log(`\n═══ Flow Validation (${flowType}) ═══\n`);

  let lastMatchIdx = -1;
  let allPassed = true;

  for (const step of flow) {
    // Find first matching label AFTER lastMatchIdx
    const matchIdx = labels.findIndex(
      (l, i) => i > lastMatchIdx && step.match(l),
    );

    if (matchIdx === -1) {
      if (step.required) {
        console.log(`  ❌ ${step.name} — NOT FOUND`);
        allPassed = false;
      } else {
        console.log(`  ⏭️  ${step.name} — skipped (optional)`);
      }
    } else {
      console.log(`  ✅ ${step.name} — cmd[${matchIdx}] ${labels[matchIdx]}`);
      lastMatchIdx = matchIdx;
    }
  }

  // Gas breakdown
  const effects = rawTxData?.result?.effects ?? {};
  const gas = effects?.gasUsed ?? {};
  const status = effects?.status?.status ?? "unknown";
  const computation = Number(gas.computationCost ?? 0);
  const storage = Number(gas.storageCost ?? 0);
  const rebate = Number(gas.storageRebate ?? 0);
  const totalGas = computation + storage - rebate;

  // Summary
  console.log(`\n═══ Summary ═══\n`);
  console.log(`  TX Status:  ${status}`);
  console.log(`  Type:       ${flowType}`);
  console.log(`  Commands:   ${commands.length}`);
  console.log(
    `  Flow Check: ${allPassed ? "✅ ALL PASSED" : "❌ ISSUES FOUND"}`,
  );
  console.log(`\n  Gas Breakdown:`);
  console.log(`    Computation: ${(computation / 1e9).toFixed(6)} SUI`);
  console.log(`    Storage:     ${(storage / 1e9).toFixed(6)} SUI`);
  console.log(`    Rebate:     -${(rebate / 1e9).toFixed(6)} SUI`);
  console.log(`    Total:       ${(totalGas / 1e9).toFixed(6)} SUI`);
}

// ── Main ────────────────────────────────────────────────────────────────────

let txData: any;

async function main() {
  console.log(`\nValidating leverage TX: ${txDigest}`);
  console.log(`https://suiscan.xyz/mainnet/tx/${txDigest}`);

  txData = await fetchTx(txDigest);

  // Save raw response for debugging
  const fs = await import("fs");
  const outDir = "tmp/debug";
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = `${outDir}/tx_${txDigest.slice(0, 8)}.json`;
  fs.writeFileSync(outPath, JSON.stringify(txData, null, 2));
  console.log(`\nRaw TX saved to: ${outPath}`);

  const commands = parseCommands(txData);

  if (commands.length === 0) {
    console.error("No commands found in TX. Raw data:");
    console.log(JSON.stringify(txData, null, 2).slice(0, 2000));
    return;
  }

  validate(commands, txData);
}

main().catch((e) => console.error("Fatal:", e.message));
