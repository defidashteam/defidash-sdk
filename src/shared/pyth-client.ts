/**
 * 공유 Pyth Oracle 클라이언트
 *
 * 왜 만들었나?
 * -----------------------------------------------------------------
 * Suilend, Navi, Scallop 모두 Pyth oracle을 사용하지만, 각 프로토콜
 * SDK가 자체적으로 Pyth 클라이언트를 초기화하고 있었다.
 *
 * SDK 의존성을 제거하면서, Pyth 통합을 한 곳에서 관리한다.
 * 이 클라이언트가 담당하는 역할:
 *
 * 1. Hermes API에서 최신 가격 VAA(Verified Action Approval) 가져오기
 * 2. PTB에 Pyth updatePriceFeeds moveCall 추가
 * 3. PriceInfoObject ID 반환 (프로토콜별 oracle refresh에 사용)
 *
 * Pyth on Sui 동작 원리:
 * -----------------------------------------------------------------
 * Pyth는 off-chain 가격을 Wormhole 브릿지를 통해 Sui로 전달한다.
 *
 *   [Pyth Network] → [Wormhole VAA] → [Sui on-chain PriceInfoObject]
 *
 * VAA = Verified Action Approval. Wormhole 가디언 들이 서명한 가격 증거.
 * Sui에서 이 VAA를 검증하고 PriceInfoObject에 가격을 기록한다.
 *
 * SDK에서는:
 *   1. Hermes API에서 최신 VAA 가져옴 (getPriceFeedsUpdateData)
 *   2. PTB에 updatePriceFeeds moveCall 추가 (VAA 검증 + 가격 기록)
 *   3. 업데이트된 PriceInfoObject ID를 프로토콜에 전달
 *
 * Hot Potato 주의:
 * -----------------------------------------------------------------
 * updatePriceFeeds 내부에서 hot potato 패턴을 사용한다.
 * 같은 PTB에서 같은 price feed에 대해 2번 호출하면
 * dynamic_field::add abort 0 발생.
 * → refreshOracles를 swap보다 먼저 호출해야 하는 이유.
 * 상세: docs/presentation/appendix.md - Section A, E
 *
 * @see https://docs.pyth.network/price-feeds/use-real-time-data/sui
 */

import { Transaction } from "@mysten/sui/transactions";
import { SuiClient } from "@mysten/sui/client";
import {
  SuiPythClient,
  SuiPriceServiceConnection,
} from "@pythnetwork/pyth-sui-js";
import {
  PYTH_STATE_ID,
  WORMHOLE_STATE_ID,
  PYTH_HERMES_ENDPOINT,
} from "./constants";

export interface PythClientOptions {
  /** Override Pyth state object ID (default: mainnet) */
  pythStateId?: string;
  /** Override Wormhole state object ID (default: mainnet) */
  wormholeStateId?: string;
  /** Override Hermes API endpoint */
  hermesEndpoint?: string;
}

/**
 * Pyth oracle 클라이언트 — 모든 프로토콜이 공유
 *
 * @example
 * ```ts
 * const pyth = new PythOracleClient(suiClient);
 *
 * // PTB에 가격 업데이트 추가
 * const priceInfoObjectIds = await pyth.updatePriceFeeds(tx, [
 *   "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", // SUI/USD
 *   "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", // USDC/USD
 * ]);
 *
 * // priceInfoObjectIds를 프로토콜별 oracle refresh에 전달
 * ```
 */
export class PythOracleClient {
  private pythClient: SuiPythClient;
  private pythConnection: SuiPriceServiceConnection;

  constructor(suiClient: SuiClient, options: PythClientOptions = {}) {
    const stateId = options.pythStateId ?? PYTH_STATE_ID;
    const wormholeId = options.wormholeStateId ?? WORMHOLE_STATE_ID;
    const endpoint = options.hermesEndpoint ?? PYTH_HERMES_ENDPOINT;

    this.pythClient = new SuiPythClient(suiClient, stateId, wormholeId);
    this.pythConnection = new SuiPriceServiceConnection(endpoint, {
      priceFeedRequestConfig: { binary: true },
    });
  }

  /**
   * PTB에 Pyth 가격 업데이트 moveCall을 추가하고 PriceInfoObject ID를 반환
   *
   * 내부 동작:
   * 1. Hermes API에서 각 priceId의 최신 VAA 가져옴
   * 2. tx.moveCall로 Pyth 컨트랙트의 updatePriceFeeds 호출
   * 3. 업데이트된 PriceInfoObject ID 배열 반환
   *
   * @param tx - Sui Transaction (여기에 moveCall이 추가됨)
   * @param priceIds - Pyth price feed identifier 배열 (hex string)
   * @returns PriceInfoObject ID 배열 (priceIds 순서와 동일)
   */
  async updatePriceFeeds(
    tx: Transaction,
    priceIds: string[],
  ): Promise<string[]> {
    if (priceIds.length === 0) return [];

    // 1. Hermes에서 최신 VAA 가져오기
    const updateData =
      await this.pythConnection.getPriceFeedsUpdateData(priceIds);

    // 2. PTB에 updatePriceFeeds moveCall 추가
    //    내부적으로 hot potato 패턴 사용 (create → update → cleanup)
    const priceInfoObjectIds = await this.pythClient.updatePriceFeeds(
      tx,
      updateData,
      priceIds,
    );

    return priceInfoObjectIds;
  }

  /**
   * Price feed ID로 PriceInfoObject ID 조회 (on-chain lookup)
   *
   * updatePriceFeeds 없이 기존 PriceInfoObject ID만 필요할 때 사용.
   * 예: Navi의 oracle 설정에서 pythPriceInfoObject가 이미 있는 경우.
   */
  async getPriceInfoObjectId(priceId: string): Promise<string> {
    const id = await this.pythClient.getPriceFeedObjectId(priceId);
    if (!id) {
      throw new Error(`PriceInfoObject not found for price feed: ${priceId}`);
    }
    return id;
  }
}
