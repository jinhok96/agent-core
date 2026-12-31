import { randomUUID } from "node:crypto";
import type { Place, Run } from "../shared/contracts.ts";
import { openPty, type OpenPty, type Pty } from "./pty.ts";

/** 다시 붙을 때 보여 줄 출력. 넘치면 앞에서부터 버린다. */
const KEEP = 1_000_000;
/** 끝난 실행을 이만큼만 남긴다. */
const KEEP_FINISHED = 30;
/** Ctrl+C 뒤 이만큼 지나도 살아 있으면 끈다. */
const STOP_MS = 3_000;

interface Entry extends Run {
  workspaceId: string | null;
  pty: Pty;
  output: string;
  listeners: Set<(data: string, exit: number | null) => void>;
}

const view = ({ id, place, cwd, exit }: Entry): Run => ({ id, place, cwd, exit });
const samePlace = (a: Place, b: Place) => a.agentId === b.agentId && a.messageId === b.messageId && a.code === b.code;

export function createRuns() {
  const runs = new Map<string, Entry>();
  const watchers = new Set<() => void>();
  const changed = () => watchers.forEach((watch) => watch());
  const close = (id: string) => {
    const entry = runs.get(id);
    if (!entry) return;
    runs.delete(id);
    changed();
    if (entry.exit === null) entry.pty.kill();
  };
  return {
    list: (): Run[] => [...runs.values()].map(view),
    start(input: { place: Place; command: string; cwd: string; workspaceId: string | null; cols: number; rows: number }, open: OpenPty = openPty): Run {
      for (const old of [...runs.values()]) {
        if (!samePlace(old.place, input.place)) continue;
        // 두 화면에서 같이 눌러도 한 번만 돈다.
        if (old.exit === null) return view(old);
        runs.delete(old.id);
      }
      const id = randomUUID();
      const emit = (data: string) => {
        entry.output = (entry.output + data).slice(-KEEP);
        entry.listeners.forEach((listen) => listen(data, entry.exit));
      };
      const entry: Entry = {
        id,
        place: input.place,
        cwd: input.cwd,
        workspaceId: input.workspaceId,
        output: "",
        exit: null,
        listeners: new Set(),
        pty: open(
          {
            ...input,
            // 세션이 모두 보관되면 dispatch-board 가 남은 서버를 끌 때 이 값으로 주인을 찾는다.
            env: { PASEO_AGENT_ID: input.place.agentId, ...(input.workspaceId ? { PASEO_WORKSPACE_ID: input.workspaceId } : {}) },
          },
          {
            data: emit,
            exit(code) {
              entry.exit = code;
              emit("");
              changed();
              const finished = [...runs.values()].filter((r) => r.exit !== null);
              for (const old of finished.slice(0, -KEEP_FINISHED)) close(old.id);
            },
          },
        ),
      };
      runs.set(id, entry);
      changed();
      return view(entry);
    },
    onChange(watch: () => void) {
      watchers.add(watch);
      return () => void watchers.delete(watch);
    },
    write: (id: string, data: string) => runs.get(id)?.pty.write(data),
    resize: (id: string, cols: number, rows: number) => runs.get(id)?.pty.resize(cols, rows),
    stop(id: string) {
      const entry = runs.get(id);
      if (!entry || entry.exit !== null) return;
      entry.pty.write("\x03");
      setTimeout(() => entry.exit === null && entry.pty.kill(), STOP_MS).unref();
    },
    close,
    closeWorkspace: (workspaceId: string) => [...runs.values()].filter((r) => r.workspaceId === workspaceId).forEach((r) => close(r.id)),
    closeAll: () => [...runs.keys()].forEach(close),
    /** 지금까지의 출력을 돌려주고 그 뒤 출력을 알린다. */
    watch(id: string, listener: (data: string, exit: number | null) => void) {
      const entry = runs.get(id);
      if (!entry) return null;
      entry.listeners.add(listener);
      return { output: entry.output, exit: entry.exit, off: () => void entry.listeners.delete(listener) };
    },
  };
}
