/**
 * DeFi Dash SDK - Leverage Strategy Builder
 *
 * Builds leverage transactions using flash loan + swap + deposit + borrow
 */

import { Transaction } from "@mysten/sui/transactions";
import { getTokenPrice } from "@7kprotocol/sdk-ts";
import {
  LeverageBuildParams,
  UNSUPPORTED_COIN_TYPES,
  SUPPORTED_FLASH_LOAN_ASSETS,
  FlashLoanAsset,
} from "../types";
import { normalizeCoinType, getDecimals } from "../utils";
import { UnsupportedAssetError } from "../utils/errors";
import { cetusSwap } from "../protocols/cetus/client";

export async function buildLeverageTransaction(
  tx: Transaction,
  params: LeverageBuildParams,
): Promise<void> {
  const {
    protocol,
    flashLoanClient,
    swapClient,
    suiClient,
    userAddress,
    depositCoinType,
    depositAmount,
    multiplier,
  } = params;

  // Reset per-TX adapter state:
  //   Scallop: clears unstaked obligation tracking
  //   Suilend: clears obligation caps cache (avoids redundant RPC across deposit/borrow/withdraw)
  protocol.prepareForTransaction?.();

  // Resolve flash loan asset (default: usdc)
  const flashLoanAsset: FlashLoanAsset = params.flashLoanAsset ?? "usdc";
  const borrowCoinType = SUPPORTED_FLASH_LOAN_ASSETS[flashLoanAsset];
  if (!borrowCoinType) {
    throw new UnsupportedAssetError(
      flashLoanAsset,
      `Unsupported flash loan asset. Supported: ${Object.keys(SUPPORTED_FLASH_LOAN_ASSETS).join(", ")}`,
    );
  }

  // Reject unsupported deposit assets (cannot leverage stablecoins against themselves)
  const normalizedDeposit = normalizeCoinType(depositCoinType);
  if (UNSUPPORTED_COIN_TYPES.includes(normalizedDeposit)) {
    throw new UnsupportedAssetError(
      normalizedDeposit.split("::").pop() ?? normalizedDeposit,
      "Stablecoins cannot be used as collateral for leverage",
    );
  }

  const normalized = normalizedDeposit;
  const decimals = getDecimals(normalized);

  // Calculate flash loan amount
  const depositPrice = await getTokenPrice(normalized);
  const initialEquityUsd =
    (Number(depositAmount) / 10 ** decimals) * depositPrice;
  const flashLoanAmount = BigInt(
    Math.ceil(initialEquityUsd * (multiplier - 1) * 1e6),
  );

  // 1. Flash loan from Scallop
  const [loanCoin, receipt] = flashLoanClient.borrowFlashLoan(
    tx,
    flashLoanAmount,
    flashLoanAsset,
  );

  // 2. Refresh oracles BEFORE swap to avoid Pyth hot potato conflicts.
  await protocol.refreshOracles(tx, [normalized, borrowCoinType], userAddress);

  // 3. Swap borrowed stablecoin → deposit asset via Cetus CLMM direct
  const { coinOut: swappedAsset, coinInRemainder: swapRemainder } = cetusSwap(
    tx,
    {
      coinTypeIn: borrowCoinType,
      coinTypeOut: normalized,
      coinIn: loanCoin as any,
      amountIn: flashLoanAmount,
    },
  );
  // Transfer leftover input coin (should be zero for full-input swap,
  // but Coin<T> has no drop — must be consumed)
  tx.transferObjects([swapRemainder as any], userAddress);

  // 4. Prepare deposit coin (merge user's asset with swapped)
  let depositCoin: any;
  const isSui = normalized.endsWith("::sui::SUI");

  if (isSui) {
    // For SUI: swappedAsset is already Coin<SUI> from swap
    // Split user's deposit from gas and merge INTO swapped asset
    // TODO(#9): Optimize SUI handling - consider checking balance first
    const [userDeposit] = tx.splitCoins(tx.gas, [tx.pure.u64(depositAmount)]);
    tx.mergeCoins(swappedAsset, [userDeposit]);
    depositCoin = swappedAsset;
  } else {
    // For non-SUI: fetch ALL user's coins (paginated), merge, split exact amount
    const allCoins: Array<{ coinObjectId: string; balance: string }> = [];
    let cursor: string | null | undefined = undefined;
    do {
      const page = await suiClient.getCoins({
        owner: userAddress,
        coinType: normalized,
        cursor: cursor ?? undefined,
      });
      allCoins.push(...page.data);
      cursor = page.hasNextPage ? page.nextCursor : null;
    } while (cursor);

    if (allCoins.length === 0) {
      throw new Error(
        `No ${normalized.split("::").pop()} coins found in wallet`,
      );
    }

    const primaryCoin = tx.object(allCoins[0].coinObjectId);
    if (allCoins.length > 1) {
      const otherCoins = allCoins
        .slice(1)
        .map((c) => tx.object(c.coinObjectId));
      tx.mergeCoins(primaryCoin, otherCoins);
    }

    // Split exact deposit amount and merge with swapped
    const [userContribution] = tx.splitCoins(primaryCoin, [
      tx.pure.u64(depositAmount),
    ]);
    tx.mergeCoins(swappedAsset, [userContribution]);
    depositCoin = swappedAsset;
  }

  // 5. Deposit to lending protocol
  await protocol.deposit(tx, depositCoin, normalized, userAddress);

  // 6. Calculate repayment amount (flash loan + fee)
  // No borrow interest buffer needed: borrow → repay happens in the same PTB,
  // so no interest accrues between them.
  const flashLoanFee = await flashLoanClient.getFlashLoanFee(flashLoanAmount, flashLoanAsset);
  const repaymentNeeded = flashLoanAmount + flashLoanFee;

  // Some protocols (Scallop) deduct a borrow fee from the borrowed amount.
  // To ensure we receive enough after the fee deduction, we over-borrow.
  // borrowFeeRate is protocol-specific; if unknown, add a small buffer.
  const borrowFeeBuffer = protocol.name === "scallop"
    ? (repaymentNeeded * 5n) / 1000n  // 0.5% buffer for Scallop borrow fee
    : 0n;
  const borrowAmount = repaymentNeeded + borrowFeeBuffer;

  // 7. Borrow stablecoin to repay flash loan
  const borrowedCoin = await protocol.borrow(
    tx,
    borrowCoinType,
    borrowAmount.toString(),
    userAddress,
    true, // Skip oracle (already done)
  );

  // 8. Repay flash loan (excess amount is returned to user)
  flashLoanClient.repayFlashLoan(tx, borrowedCoin, receipt, flashLoanAsset);
}
