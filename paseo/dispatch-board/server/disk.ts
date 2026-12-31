import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { notify } from "./notify";

/*
 * 디스크가 바닥나기 전에 알린다. 가득 차면 세션이 결과를 못 써 에러 표시도 없이 멈추고 앱도 제목·카드를 저장하지 못한다
 * (2026-12-25 12:45, 세션 둘이 말없이 멈춤). 용량이 줄었다는 신호를 주는 이벤트가 없어 가끔 재 본다(한 번에 1ms 미만).
 */
const CHECK_MS = 5 * 60_000;
/** 워크트리 하나가 2GB 안팎이라, 새 세션 몇 개를 더 띄울 만큼은 남았을 때 알린다. */
const LEVELS_GB = [10, 3];

/** 마지막으로 알린 단계. 여유가 다시 늘면 풀려 다음에 또 알린다. */
let told = 0;

export function diskLevel(freeGb: number) {
  return LEVELS_GB.filter((gb) => freeGb < gb).length;
}

async function check() {
  const { bavail, bsize } = await statfs(homedir());
  const free = (bavail * bsize) / 1e9;
  const level = diskLevel(free);
  if (level > told) {
    notify({
      title: `디스크 여유가 ${free < 10 ? free.toFixed(1) : Math.round(free)}GB 남았습니다`,
      body: level === LEVELS_GB.length ? "곧 세션이 파일을 쓰지 못해 멈춥니다. 끝난 하위 세션을 보관하면 워크트리가 지워집니다." : "바닥나면 세션이 말없이 멈춥니다. 끝난 하위 세션을 보관하면 워크트리가 지워집니다.",
      key: `disk-low:${level}`,
    });
  }
  told = level;
}

/** 플러그인이 내려갈 때 부를 정리 함수를 돌려준다. */
export function watchDisk() {
  const run = () => void check().catch((error) => console.error("[dispatch-board] 디스크 여유 확인 실패", error instanceof Error ? error.message : error));
  run();
  const timer = setInterval(run, CHECK_MS);
  return () => clearInterval(timer);
}
