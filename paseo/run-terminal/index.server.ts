import { release } from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { commandOf } from "./shared/command";
import { closeRun, resizeRun, runsList, searchResults, startRun, stopRun, terminalAsset, watchRun, writeRun } from "./shared/contracts";
import { WINDOWS } from "./server/core/system";
import { openPty } from "./server/pty";
import { windowsPty } from "./server/pty-windows";
import { createRuns } from "./server/runs";
import { TERMINAL_ASSET } from "./server/terminal-asset";

export default function contribute(server: PluginServerContext) {
  const runs = createRuns();
  server.handle(searchResults, () => ({ items: [] }));
  server.handle(terminalAsset, async () => ({ ...TERMINAL_ASSET, conptyBuild: WINDOWS ? Number(release().split(".")[2]) : null }));
  server.handle(runsList, async (_input, { push, signal }) => {
    const send = () => void push({ runs: runs.list() }).catch(() => {});
    const off = runs.onChange(send);
    send();
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    off();
  });
  server.handle(startRun, async ({ place, cols, rows }, { paseo }) => {
    const agent = (await paseo.agents.ref(place.agentId).refresh())?.agent;
    if (!agent) throw new Error("세션을 찾지 못했습니다.");
    const command = commandOf(place.code);
    return runs.start({ place, command, cwd: agent.cwd, workspaceId: agent.workspaceId ?? null, cols, rows }, WINDOWS ? await windowsPty(server, command) : openPty);
  });
  server.handle(writeRun, async ({ id, data }) => {
    runs.write(id, data);
    return {};
  });
  server.handle(resizeRun, async ({ id, cols, rows }) => {
    runs.resize(id, cols, rows);
    return {};
  });
  server.handle(stopRun, async ({ id }) => {
    runs.stop(id);
    return {};
  });
  server.handle(closeRun, async ({ id }) => {
    runs.close(id);
    return {};
  });
  server.handle(watchRun, async ({ id }, { push, signal }) => {
    let queued = "";
    let exit: number | null = null;
    let wake = () => {};
    const watched = runs.watch(id, (data, code) => {
      queued += data;
      exit = code;
      wake();
    });
    if (!watched) return void (await push({ reset: true, data: "", exit: null, gone: true }));
    signal.addEventListener("abort", () => wake(), { once: true });
    try {
      exit = watched.exit;
      await push({ reset: true, data: watched.output, exit, gone: false });
      let ended = exit !== null;
      // 보내는 동안 쌓인 출력은 한 번에 보낸다.
      while (!signal.aborted && !ended) {
        if (!queued && exit === null) await new Promise<void>((resolve) => (wake = resolve));
        if (signal.aborted) break;
        const data = queued;
        queued = "";
        ended = exit !== null;
        await push({ reset: false, data, exit, gone: false });
      }
      // 끝난 뒤에도 구독을 열어 둔다(닫히면 화면이 끊긴 것으로 보고 다시 건다).
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      watched.off();
    }
  });
  server.addHook("workspace.archive.after", async ({ workspace }) => runs.closeWorkspace(workspace.id));
  return () => runs.closeAll();
}
