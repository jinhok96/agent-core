import type { PluginServerContext } from "@getpaseo/plugin/server";
import { join } from "node:path";
import { clearPingAttention } from "./server/attention";
import { dataPath, paseoHome } from "./server/core/data-path";
import { createKeeper } from "./server/keeper";

/** 다음 핑 시각이 멀어도 이 시간 안에 한 번은 다시 본다(잠자기로 타이머가 밀리는 것 대비). */
const MAX_WAIT_MS = 30 * 60_000;

export default function contribute(server: PluginServerContext) {
  const log = (msg: string) => console.log(`[session-keeper] ${msg}`);
  // dispatch-board 가 PASEO_HOME 바로 아래의 이 파일을 읽으므로 자리를 설정으로 옮기지 않는다.
  const stateFile = join(paseoHome(server), "session-keeper-state.json");
  // 작업 보드(dispatch-board) 카드 파일. 「완료」 칸 세션은 캐시를 살리지 않는다.
  const keeper = createKeeper(server.paseo, stateFile, dataPath(server, "dispatch-board/board.json"), log);

  const removeTurn = server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    // 핑 턴이 남긴 「확인 필요」 표시는 지운다(핑 전에 이미 안 읽은 세션은 그대로 둔다).
    if (keeper.onTurnEnd(agent.id, outcome.kind === "failed")) void clearPingAttention(paseo, agent.id, log);
    arm(); // 이 세션의 핑 시각이 새로 생겼다.
  });
  const removeArchive = server.addHook("agent.archive.after", async ({ agent }) => {
    keeper.onArchived(agent.id);
  });

  // 분마다 점검하지 않고, 다음 핑 시각(마지막 턴 끝 + 50분)에 맞춘 타이머로 돈다.
  let running = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  function arm() {
    if (timer) clearTimeout(timer);
    // 리로드 뒤 옛 인스턴스가 타이머를 다시 걸어 상태 파일을 낡은 값으로 덮지 않게 한다.
    if (disposed) return;
    const at = keeper.nextCheckAt();
    timer = at === null ? null : setTimeout(run, Math.min(Math.max(at - Date.now(), 0), MAX_WAIT_MS));
  }
  function run() {
    if (running || disposed) return;
    running = true;
    keeper
      .tick(() => disposed)
      .catch((err) => console.error("[session-keeper] 점검 실패", err instanceof Error ? err.message : err))
      .finally(() => {
        running = false;
        arm();
      });
  }
  run();

  return () => {
    disposed = true;
    if (timer) clearTimeout(timer);
    removeTurn();
    removeArchive();
  };
}
