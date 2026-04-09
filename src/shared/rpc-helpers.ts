/**
 * 공통 RPC 헬퍼 함수
 *
 * 왜 만들었나?
 * -----------------------------------------------------------------
 * 프로토콜 SDK를 제거하면, 이전에 SDK가 내부적으로 처리하던 RPC 조회를
 * 직접 해야 한다. 특히 세 가지 패턴이 반복적으로 필요:
 *
 * 1. 특정 타입의 소유 오브젝트 조회 (예: ObligationOwnerCap 찾기)
 * 2. 오브젝트의 content.fields 파싱 (예: Reserve 데이터 읽기)
 * 3. Dynamic field 조회 (예: Scallop flash loan fee rate)
 *
 * Sui의 오브젝트 모델:
 * -----------------------------------------------------------------
 * Sui에서 모든 상태는 Object로 존재한다. Object를 읽으려면 RPC를 통해
 * `getObject()`를 호출하고, 반환된 JSON에서 `content.fields`를 파싱한다.
 *
 * 소유 오브젝트(예: ObligationOwnerCap)는 `getOwnedObjects()`로 조회하는데,
 * 한번에 50개씩 페이지네이션된다.
 *
 * 이 헬퍼들은 이런 보일러플레이트를 줄여준다.
 */

import { SuiClient, SuiObjectData } from "@mysten/sui/client";

/**
 * 특정 타입의 소유 오브젝트를 모두 조회 (페이지네이션 자동 처리)
 *
 * 사용 예:
 * - Suilend: ObligationOwnerCap 조회
 * - Scallop: ObligationKey 조회
 * - Navi: AccountCap 조회 (있는 경우)
 *
 * @param client - SuiClient
 * @param owner - 오브젝트 소유자 주소
 * @param structType - Move struct 타입 필터 (예: "0xf95b...::lending_market::ObligationOwnerCap<...>")
 * @returns SuiObjectData 배열 (content 포함)
 */
export async function getOwnedObjectsByType(
  client: SuiClient,
  owner: string,
  structType: string,
): Promise<SuiObjectData[]> {
  const results: SuiObjectData[] = [];
  let cursor: string | null | undefined = undefined;

  do {
    const page = await client.getOwnedObjects({
      owner,
      filter: { StructType: structType },
      options: { showContent: true },
      cursor: cursor ?? undefined,
    });

    for (const item of page.data) {
      if (item.data) {
        results.push(item.data);
      }
    }

    cursor = page.hasNextPage ? page.nextCursor : null;
  } while (cursor);

  return results;
}

/**
 * 오브젝트의 content.fields를 가져오기
 *
 * Sui에서 오브젝트 데이터를 읽는 가장 흔한 패턴:
 *   getObject({ id, options: { showContent: true } })
 *   → data.content.fields
 *
 * Move struct의 필드가 JSON으로 직렬화되어 반환된다.
 * 예: Reserve { price: { value: "1500000000000000000" }, ... }
 *
 * @returns fields 객체, 또는 오브젝트를 찾지 못하면 null
 */
export async function getObjectFields(
  client: SuiClient,
  objectId: string,
): Promise<Record<string, any> | null> {
  const obj = await client.getObject({
    id: objectId,
    options: { showContent: true },
  });

  if (
    obj.data?.content?.dataType === "moveObject" &&
    "fields" in obj.data.content
  ) {
    return obj.data.content.fields as Record<string, any>;
  }

  return null;
}

/**
 * Upgrade cap에서 최신 패키지 ID를 resolve
 *
 * Sui 패키지 업그레이드 메커니즘:
 * -----------------------------------------------------------------
 * Sui에서 패키지는 immutable이다. 업그레이드하면 새 패키지 ID가 발급된다.
 * 하지만 UpgradeCap 오브젝트의 `package` 필드는 항상 최신 버전을 가리킨다.
 *
 * 이를 이용하면 UpgradeCap ID만 알면 최신 패키지 ID를 동적으로 resolve할 수 있다.
 * Suilend의 PUBLISHED_AT가 이 방식으로 관리됨.
 *
 * @param client - SuiClient
 * @param upgradeCapId - UpgradeCap 오브젝트 ID
 * @returns 최신 패키지 ID
 */
export async function resolveLatestPackageId(
  client: SuiClient,
  upgradeCapId: string,
): Promise<string> {
  const fields = await getObjectFields(client, upgradeCapId);
  if (!fields?.package) {
    throw new Error(
      `Failed to resolve latest package ID from UpgradeCap ${upgradeCapId}`,
    );
  }
  return fields.package as string;
}
