import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { localDay } from "./day";
import { eventsDir } from "./paths";

// 하루 한 파일(YYYY-MM-DD.jsonl, 이벤트 시각의 이 기기 날짜). 지우지 않고 계속 쌓는다.
// 앱 묶음과 데몬 이벤트가 동시에 와도 줄이 섞이지 않게 쓰기를 한 줄로 세운다.
let queue: Promise<void> = Promise.resolve();

export function writeEvents(events: Record<string, unknown>[]): Promise<void> {
  if (events.length === 0) return queue;
  // 자정 무렵 묶음이 다음 날 파일로 가지 않게 이벤트 시각으로 나눈다.
  const byDay = new Map<string, string[]>();
  for (const e of events) {
    const key = localDay(typeof e.t === "number" ? e.t : Date.now());
    byDay.set(key, [...(byDay.get(key) ?? []), JSON.stringify(e)]);
  }
  queue = queue
    .then(async () => {
      await mkdir(eventsDir, { recursive: true });
      for (const [key, lines] of byDay) await appendFile(join(eventsDir, `${key}.jsonl`), lines.join("\n") + "\n");
    })
    .catch((error) => console.error("[usage-log] 쓰기 실패", error));
  return queue;
}
