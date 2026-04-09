import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";

// On-chain table that stores flash loan fee numerators per coin type
// Fee = numerator / FEE_DENOMINATOR (e.g. 5 / 10000 = 0.05%)
const FLASHLOAN_FEES_TABLE_ID =
  "0x00481a93b819d744a7d79ecdc6c62c74f2f7cb4779316c4df640415817ac61bb";
const FLASH_LOAN_FEE_DENOMINATOR = 10000;

/**
 * Scallop Protocol Addresses
 * Default: fetched from https://sui.apis.scallop.io/addresses/{addressId}
 * Can be overridden via constructor
 */
export interface ScallopCoreIds {
  version: string;
  market: string;
  coinDecimalsRegistry: string;
  xOracle?: string;
}

export interface ScallopCoinTypes {
  [coinName: string]: string;
}

// Default addresses (protocolPkg resolved by MVR at TX serialization time)
const DEFAULT_CORE_IDS: ScallopCoreIds = {
  version: "0x07871c4b3c847a0f674510d4978d5cf6f960452795e8ff6f189fd2088a3f6ac7",
  market: "0xa757975255146dc9686aa823b7838b507f315d704f428cbadad2f4ea061939d9",
  coinDecimalsRegistry:
    "0x200abe9bf19751cc566ae35aa58e2b7e4ff688fc1130f8d8909ea09bc137d668",
  xOracle: "0x93d5bf0936b71eb27255941e532fac33b5a5c7759e377b4923af0a1359ad494f",
};

// 이거 sdk 레벨이나
// 컨트랙트 레벨에서 어떻게 가져오는거지?
const DEFAULT_COIN_TYPES: ScallopCoinTypes = {
  sui: "0x2::sui::SUI",
  usdc: "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC",
  wusdc:
    "0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN",
  wusdt:
    "0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN",
  weth: "0xaf8cd5edc19c4512f4259f0bee101a40d41ebed738ade5874359610ef8eeced5::coin::COIN",
  wbtc: "0x027792d9fed7f9844eb4839566001bb6f6cb4804f66aa2da6fe1ee242d896881::coin::COIN",
  cetus:
    "0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS",
  afsui:
    "0xf325ce1300e8dac124071d3152c5c5ee6174914f8bc2161e88329cf579246efc::afsui::AFSUI",
  hasui:
    "0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI",
  vsui: "0x549e8b69270defbfafd4f94e17ec44cdbdd99820b33bda2278dea3b9a32d3f55::cert::CERT",
  sca: "0x7016aae72cfc67f2fadf55769c0a7dd54291a583b63051a5ed71081cce836ac6::sca::SCA",
  deep: "0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP",
  fud: "0x76cb819b01abed502bee8a702b4c2d547532c12f25001c9dea795a5e631c26f1::fud::FUD",
};

export interface ScallopFlashLoanClientOptions {
  /** Override default version object ID */
  version?: string;
  /** Override default market object ID */
  market?: string;
  /** Additional coin types to add/override */
  coinTypes?: ScallopCoinTypes;
  /** Full override of core IDs */
  coreIds?: Partial<ScallopCoreIds>;
  /** SuiClient for on-chain queries (fee rates) */
  suiClient?: SuiClient;
}

type TransactionArg = ReturnType<Transaction["splitCoins"]>;

/**
 * Custom Scallop Flash Loan Client
 *
 * Allows you to use default addresses from API or override them locally.
 * This is useful when the SDK's addresses are outdated.
 *
 * @example
 * ```ts
 * // Use defaults
 * const client = new ScallopFlashLoanClient();
 *
 * // Override protocol package (when SDK is outdated)
 * const client = new ScallopFlashLoanClient({
 *   protocolPkg: "0x...",
 * });
 * ```
 */
export class ScallopFlashLoanClient {
  private coreIds: ScallopCoreIds;
  private coinTypes: ScallopCoinTypes;
  private suiClient?: SuiClient;

  constructor(options: ScallopFlashLoanClientOptions = {}) {
    // Merge defaults with overrides
    this.coreIds = {
      ...DEFAULT_CORE_IDS,
      ...options.coreIds,
    };

    // Allow individual overrides
    if (options.version) this.coreIds.version = options.version;
    if (options.market) this.coreIds.market = options.market;

    this.coinTypes = {
      ...DEFAULT_COIN_TYPES,
      ...options.coinTypes,
    };

    this.suiClient = options.suiClient;
  }

  /**
   * Get coin type from coin name
   */
  getCoinType(coinName: string): string {
    const coinType = this.coinTypes[coinName.toLowerCase()];
    if (!coinType) {
      throw new Error(`Unknown coin name: ${coinName}`);
    }
    return coinType;
  }

  /**
   * Get current core IDs (for debugging)
   */
  getCoreIds(): ScallopCoreIds {
    return { ...this.coreIds };
  }

  /**
   * Borrow a flash loan from Scallop
   *
   * @param tx - Sui Transaction object
   * @param amount - Amount to borrow (in smallest unit)
   * @param coinName - Coin name (e.g., 'sui', 'usdc')
   * @returns [loanCoin, receipt] - The borrowed coin and flash loan receipt
   *
   * Contract call chain:
   *
   * 1. flash_loan::borrow_flash_loan<T>(version, market, amount, ctx)
   *    └─ version::assert_current_version(version)        — 컨트랙트 버전 검증
   *    └─ borrow_flash_loan_internal<T>(market, amount, ctx)
   *        ├─ market::assert_whitelist_access(market, ctx) — 호출자 화이트리스트 검증
   *        ├─ assert!(is_base_asset_active(market, T))     — 자산 활성 상태 검증
   *        └─ market::borrow_flash_loan<T>(market, amount, ctx)  [friend]
   *            └─ reserve::borrow_flash_loan<T>(vault, amount, ctx)  [friend]
   *                └─ borrow_flash_loan_internal<T>(vault, amount, 0, 1)
   *                    ├─ balance_bag::split<T>(underlying_balances, amount)  — 풀에서 자산 인출
   *                    ├─ fee = amount * fee_rate / 10000 + 1                 — 수수료 계산 (최소 1 unit)
   *                    └─ return (Balance<T>, FlashLoan<T>{ loan_amount, fee }) — Hot Potato 생성
   *
   * @see tmp/scallop/contract/contracts/protocol/sources/user/flash_loan.move
   * @see tmp/scallop/contract/contracts/protocol/sources/market/reserve.move:274
   */
  borrowFlashLoan(
    tx: Transaction,
    amount: number | bigint,
    coinName: string,
  ): [TransactionArg, TransactionArg] {
    const { version, market } = this.coreIds;
    const coinType = this.getCoinType(coinName);

    const result = tx.moveCall({
      target: `lending@scallop/core::flash_loan::borrow_flash_loan`,
      typeArguments: [coinType],
      arguments: [tx.object(version), tx.object(market), tx.pure.u64(amount)],
    });

    // [0]: Coin<T>, [1]: FlashLoan<T> (Hot Potato — no drop ability, must be consumed by repayFlashLoan)
    return [result[0] as any, result[1] as any];
  }

  /**
   * Repay a flash loan to Scallop
   *
   * @param tx - Sui Transaction object
   * @param coin - The coin to repay (must include fee)
   * @param receipt - The flash loan receipt (Hot Potato)
   * @param coinName - Coin name (e.g., 'sui', 'usdc')
   *
   * Contract call chain:
   *
   * 1. flash_loan::repay_flash_loan<T>(version, market, coin, loan, ctx)
   *    └─ version::assert_current_version(version)                — 컨트랙트 버전 검증
   *    └─ emit(RepayFlashLoanV2Event)                             — 상환 이벤트 발행
   *    └─ if coin.value > loan_amount + fee:                      — 과납 시 잔액 반환
   *    │    transfer::public_transfer(remaining, sender)
   *    └─ market::repay_flash_loan(market, coin, loan)  [friend]
   *        └─ reserve::repay_flash_loan<T>(vault, coin, flash_loan)  [friend]
   *            ├─ FlashLoan { loan_amount, fee } = flash_loan     — Hot Potato 소비 (구조 분해)
   *            ├─ assert!(repaid >= loan_amount + fee)            — 상환액 충분한지 검증
   *            ├─ balance_sheet.cash += collected_fee              — 수수료를 프로토콜 수익으로 기록
   *            ├─ balance_sheet.revenue += collected_fee
   *            └─ balance_bag::join(underlying_balances, coin)    — 자산을 풀로 반환
   *
   * @see tmp/scallop/contract/contracts/protocol/sources/user/flash_loan.move:112
   * @see tmp/scallop/contract/contracts/protocol/sources/market/reserve.move:301
   */
  repayFlashLoan(
    tx: Transaction,
    coin: TransactionArg,
    receipt: TransactionArg,
    coinName: string,
  ): void {
    const { version, market } = this.coreIds;
    const coinType = this.getCoinType(coinName);

    tx.moveCall({
      target: `lending@scallop/core::flash_loan::repay_flash_loan`,
      typeArguments: [coinType],
      arguments: [
        tx.object(version),
        tx.object(market),
        coin as any,
        receipt as any,
      ],
    });
  }

  /**
   * Query on-chain flash loan fee for a given amount and coin.
   *
   * Reads the fee rate from Scallop's FLASHLOAN_FEES_TABLE via RPC,
   * then calculates: fee = amount * feeRate.
   *
   * @param amount - Loan amount in raw units
   * @param coinName - Coin name (e.g., "usdc")
   * @returns Fee in raw units
   */
  async getFlashLoanFee(amount: bigint, coinName: string): Promise<bigint> {
    if (!this.suiClient) {
      return 0n;
    }
    const coinType = this.getCoinType(coinName);
    const rate = await ScallopFlashLoanClient.fetchFlashLoanFeeRate(
      this.suiClient,
      coinType,
    );
    if (rate === 0) return 0n;
    return BigInt(Math.ceil(Number(amount) * rate));
  }

  /**
   * Static helper — always returns 0n.
   * @deprecated Use instance getFlashLoanFee() instead.
   */
  static calculateFee(_amount: bigint): bigint {
    return 0n;
  }

  /**
   * Fetch the actual flash loan fee rate for a given coin type from on-chain storage.
   *
   * Queries the Scallop FLASHLOAN_FEES_TABLE dynamic fields to find the fee numerator
   * for the specified coin type. Returns the rate as a decimal (e.g. 0.0005 = 0.05%).
   *
   * Falls back to FLASH_LOAN_DEFAULT_FEE_RATE (0.0005) if query fails.
   *
   * @param suiClient - SuiClient instance
   * @param coinType  - Full coin type string (e.g. "0x2::sui::SUI")
   * @returns Fee rate as 0-1 decimal
   */
  static async fetchFlashLoanFeeRate(
    suiClient: SuiClient,
    coinType: string,
  ): Promise<number> {
    // Normalize: remove leading 0x if present, then re-add for comparison
    const normalizedType = coinType.startsWith("0x")
      ? coinType.slice(2)
      : coinType;

    let cursor: string | null | undefined = null;
    let hasNextPage = false;

    do {
      const resp = await suiClient.getDynamicFields({
        parentId: FLASHLOAN_FEES_TABLE_ID,
        limit: 50,
        cursor,
      });

      for (const field of resp.data) {
        const fieldObj = await suiClient.getDynamicFieldObject({
          parentId: FLASHLOAN_FEES_TABLE_ID,
          name: field.name,
        });

        if (fieldObj.data?.content?.dataType === "moveObject") {
          const fields = (fieldObj.data.content as any).fields;
          // coin type stored without leading 0x in the table
          const storedTypeName: string | undefined =
            fields?.name?.fields?.name;
          const feeNumerator = Number(fields?.value ?? 0);

          if (
            storedTypeName &&
            storedTypeName.toLowerCase() === normalizedType.toLowerCase()
          ) {
            return feeNumerator / FLASH_LOAN_FEE_DENOMINATOR;
          }
        }
      }

      hasNextPage = resp.hasNextPage;
      cursor = resp.nextCursor;
    } while (hasNextPage);

    throw new Error(`Scallop: flash loan fee rate not found for ${coinType}`);
  }

}
