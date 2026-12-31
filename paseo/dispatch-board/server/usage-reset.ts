import { cli } from "./exec";

interface UsageEntry {
  sourceId: string;
  report: { windows?: { id: string; resetsAt?: string | null }[] };
}

/**
 * Claude 5시간 사용량 창의 다음 초기화 시각(`paseo usage`, 사용량 표시와 같은 출처).
 * 창이 열려 있지 않거나(이미 초기화된 상태) 읽지 못하면 null.
 */
export async function fiveHourReset(): Promise<{ resetsAt: string | null }> {
  try {
    const entries = JSON.parse(await cli("paseo", ["usage", "--json"], { timeout: 20_000 })) as UsageEntry[];
    const at = entries
      .filter((e) => e.sourceId.startsWith("claude"))
      .flatMap((e) => e.report.windows ?? [])
      .find((w) => w.id === "five_hour" && w.resetsAt)?.resetsAt;
    const time = at ? Date.parse(at) : NaN;
    return { resetsAt: time > Date.now() ? new Date(time).toISOString() : null };
  } catch (error) {
    console.error("[dispatch-board] 사용량 초기화 시각 읽기 실패", error instanceof Error ? error.message : error);
    return { resetsAt: null };
  }
}
