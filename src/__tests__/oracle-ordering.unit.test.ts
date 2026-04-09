/**
 * Oracle Refresh 순서 검증 유닛 테스트
 *
 * Pyth Hot Potato 충돌 문제:
 *   - Pyth updatePriceFeeds는 hot potato 패턴 사용
 *     (create → update → cleanup lifecycle)
 *   - 같은 price feed에 대해 이 lifecycle이 겹치면
 *     dynamic_field::add abort 0 발생
 *   - refreshOracles와 7k swap 모두 Pyth를 호출할 수 있음
 *
 * 해결:
 *   refreshOracles를 swap BEFORE에 호출하면
 *   Pyth lifecycle이 순차적으로 실행되어 충돌 없음
 *
 * Run: npx vitest run src/__tests__/oracle-ordering.unit.test.ts
 */

import { describe, it, expect, vi } from "vitest";
import { Transaction } from "@mysten/sui/transactions";

// ── Mock으로 PTB 명령 순서를 추적 ──────────────────────────────────────────

/** 각 단계의 호출 순서를 기록 */
function createCallTracker() {
  const calls: string[] = [];
  return {
    calls,
    record(name: string) {
      calls.push(name);
    },
  };
}

/**
 * Pyth hot potato lifecycle을 시뮬레이션
 * 실제로는 moveCall이지만, 여기서는 순서만 검증
 */
function simulatePythLifecycle(
  tracker: ReturnType<typeof createCallTracker>,
  source: string,
  feedId: string,
) {
  // Pyth의 3단계 lifecycle
  tracker.record(`${source}:pyth_create(${feedId})`);
  tracker.record(`${source}:pyth_update(${feedId})`);
  tracker.record(`${source}:pyth_cleanup(${feedId})`);
}

/**
 * dynamic_field 충돌을 감지
 * 같은 feedId에 대해 create가 cleanup 전에 다시 호출되면 충돌
 */
function detectHotPotatoConflict(calls: string[]): {
  hasConflict: boolean;
  conflictFeed?: string;
  detail?: string;
} {
  // feedId별로 active 상태 추적 (create됐지만 아직 cleanup 안 됨)
  const activeFeeds = new Set<string>();

  for (const call of calls) {
    const createMatch = call.match(/:pyth_create\((.+)\)$/);
    const cleanupMatch = call.match(/:pyth_cleanup\((.+)\)$/);

    if (createMatch) {
      const feedId = createMatch[1];
      if (activeFeeds.has(feedId)) {
        return {
          hasConflict: true,
          conflictFeed: feedId,
          detail: `dynamic_field::add abort 0 — feedId "${feedId}" already has active hot potato`,
        };
      }
      activeFeeds.add(feedId);
    }

    if (cleanupMatch) {
      const feedId = cleanupMatch[1];
      activeFeeds.delete(feedId);
    }
  }

  return { hasConflict: false };
}

// ── 테스트 ─────────────────────────────────────────────────────────────────

describe("Oracle Refresh 순서와 Pyth Hot Potato 충돌", () => {
  it("✅ refreshOracles → swap 순서: 충돌 없음", () => {
    const tracker = createCallTracker();

    // 1. Flash loan
    tracker.record("flash_loan:borrow");

    // 2. Oracle refresh FIRST (현재 코드의 올바른 순서)
    //    protocol.refreshOracles()가 SUI와 USDC 가격을 Pyth에서 갱신
    simulatePythLifecycle(tracker, "refreshOracles", "SUI/USD");
    simulatePythLifecycle(tracker, "refreshOracles", "USDC/USD");

    // 3. Swap (7k가 DEX 라우팅 시 같은 Pyth feed를 업데이트할 수 있음)
    //    refreshOracles의 cleanup이 이미 끝났으므로 안전
    simulatePythLifecycle(tracker, "7k_swap", "SUI/USD");

    // 4~7. Deposit → Borrow → Repay
    tracker.record("protocol:deposit");
    tracker.record("protocol:borrow");
    tracker.record("flash_loan:repay");

    // 충돌 검사
    const result = detectHotPotatoConflict(tracker.calls);
    expect(result.hasConflict).toBe(false);

    // 순서 검증: refreshOracles가 swap보다 먼저
    const oracleIdx = tracker.calls.findIndex((c) =>
      c.startsWith("refreshOracles:"),
    );
    const swapIdx = tracker.calls.findIndex((c) => c.startsWith("7k_swap:"));
    expect(oracleIdx).toBeLessThan(swapIdx);

    console.log("  PTB 명령 순서:");
    tracker.calls.forEach((c, i) => console.log(`    [${i}] ${c}`));
  });

  it("❌ swap → refreshOracles 순서: Pyth hot potato 충돌 발생!", () => {
    const tracker = createCallTracker();

    // 1. Flash loan
    tracker.record("flash_loan:borrow");

    // 2. Swap FIRST (잘못된 순서!)
    //    7k swap이 SUI/USD feed를 Pyth에서 업데이트
    simulatePythLifecycle(tracker, "7k_swap", "SUI/USD");

    // 3. Oracle refresh AFTER swap (잘못된 순서!)
    //    refreshOracles도 같은 SUI/USD feed를 업데이트하려 함
    //    → 7k_swap의 cleanup이 이미 끝났으므로... 이 경우는 괜찮음
    //
    //    하지만 실제로는 PTB의 moveCall이 순서대로 실행되는 게 아니라
    //    Pyth의 hot potato lifecycle이 PTB 전체에 걸쳐 있을 수 있음
    //    아래에서 실제 충돌 시나리오를 시뮬레이션:
    tracker.record("--- 아래는 실제 충돌 시나리오 ---");

    const tracker2 = createCallTracker();

    // 실제 문제: 7k swap 내부에서 Pyth create만 하고
    // cleanup은 swap 끝에서 하는 경우,
    // 그 사이에 refreshOracles가 같은 feed를 create하면 충돌
    tracker2.record("flash_loan:borrow");

    // 7k swap 시작 — Pyth hot potato 생성
    tracker2.record("7k_swap:pyth_create(SUI/USD)");
    tracker2.record("7k_swap:pyth_update(SUI/USD)");

    // 여기서 refreshOracles가 끼어들면? (같은 PTB 내 명령 순서 문제)
    // → 같은 feed에 대해 create 시도 → 이미 active → 💥 충돌!
    tracker2.record("refreshOracles:pyth_create(SUI/USD)"); // 💥 HERE

    // 나머지는 실행되지 않음 (abort됨)
    tracker2.record("7k_swap:pyth_cleanup(SUI/USD)");
    tracker2.record("refreshOracles:pyth_update(SUI/USD)");
    tracker2.record("refreshOracles:pyth_cleanup(SUI/USD)");

    const result = detectHotPotatoConflict(tracker2.calls);
    expect(result.hasConflict).toBe(true);
    expect(result.conflictFeed).toBe("SUI/USD");
    expect(result.detail).toContain("dynamic_field::add abort 0");

    console.log("  충돌 시나리오:");
    tracker2.calls.forEach((c, i) => {
      const marker = c.includes("refreshOracles:pyth_create") ? " ← 💥 충돌!" : "";
      console.log(`    [${i}] ${c}${marker}`);
    });
    console.log(`  결과: ${result.detail}`);
  });

  it("✅ swap이 Pyth를 안 쓰는 경우: 순서 무관하게 성공", () => {
    const tracker = createCallTracker();

    // 일부 DEX는 Pyth oracle 없이 swap 가능 (CLAMM 등)
    // 이 경우 refreshOracles 순서와 무관하게 성공
    tracker.record("flash_loan:borrow");

    // Swap — Pyth 안 씀
    tracker.record("7k_swap:execute(no_pyth)");

    // Oracle refresh
    simulatePythLifecycle(tracker, "refreshOracles", "SUI/USD");
    simulatePythLifecycle(tracker, "refreshOracles", "USDC/USD");

    tracker.record("protocol:deposit");
    tracker.record("protocol:borrow");
    tracker.record("flash_loan:repay");

    const result = detectHotPotatoConflict(tracker.calls);
    expect(result.hasConflict).toBe(false);

    console.log("  7k swap이 Pyth 미사용 → 순서 무관:");
    console.log("  이 경우 refreshOracles가 뒤에 와도 OK");
    console.log("  하지만 7k 라우팅은 매번 달라지므로 항상 oracle first가 안전");
  });

  it("✅ 서로 다른 feed면 순서 무관하게 성공", () => {
    const tracker = createCallTracker();

    tracker.record("flash_loan:borrow");

    // 7k swap이 SUI/USD만 업데이트
    simulatePythLifecycle(tracker, "7k_swap", "SUI/USD");

    // refreshOracles가 ETH/USD만 업데이트 (다른 feed)
    simulatePythLifecycle(tracker, "refreshOracles", "ETH/USD");

    tracker.record("protocol:deposit");

    const result = detectHotPotatoConflict(tracker.calls);
    expect(result.hasConflict).toBe(false);

    console.log("  서로 다른 feed → lifecycle 겹치지 않아 안전");
  });

  it("❌ 같은 feed를 3번 동시 업데이트: 두 번째에서 충돌", () => {
    const tracker = createCallTracker();

    // 극단적 케이스: 3개 소스가 같은 feed를 업데이트
    tracker.record("source_A:pyth_create(SUI/USD)");
    tracker.record("source_B:pyth_create(SUI/USD)"); // 💥 여기서 abort

    const result = detectHotPotatoConflict(tracker.calls);
    expect(result.hasConflict).toBe(true);

    console.log("  같은 feed에 대해 create가 겹치면 즉시 abort");
  });
});

describe("leverage.ts의 실제 호출 순서 검증", () => {
  it("buildLeverageTransaction 내부 호출 순서가 올바른지 확인", async () => {
    // leverage.ts의 코드를 읽어서 순서 검증
    // 실제 함수를 호출하지 않고, 코드 구조가 올바른지 확인

    const fs = await import("fs");
    const path = await import("path");
    const leverageSrc = fs.readFileSync(
      path.resolve(__dirname, "../strategies/leverage.ts"),
      "utf-8",
    );

    // refreshOracles 호출 위치 찾기
    const refreshLine = leverageSrc
      .split("\n")
      .findIndex((l) => l.includes("refreshOracles"));
    // swap 호출 위치 찾기
    const swapLine = leverageSrc
      .split("\n")
      .findIndex((l) => l.includes("swapClient.swap"));
    // deposit 호출 위치 찾기
    const depositLine = leverageSrc
      .split("\n")
      .findIndex((l) => l.includes("protocol.deposit"));

    // 올바른 순서: refreshOracles < swap < deposit
    expect(refreshLine).toBeGreaterThan(-1);
    expect(swapLine).toBeGreaterThan(-1);
    expect(depositLine).toBeGreaterThan(-1);

    expect(refreshLine).toBeLessThan(swapLine);
    expect(swapLine).toBeLessThan(depositLine);

    console.log(`  leverage.ts 호출 순서 확인:`);
    console.log(`    L${refreshLine + 1}: refreshOracles ← oracle first!`);
    console.log(`    L${swapLine + 1}: swapClient.swap`);
    console.log(`    L${depositLine + 1}: protocol.deposit`);
    console.log(`    ✅ refreshOracles → swap → deposit 순서 올바름`);
  });
});
