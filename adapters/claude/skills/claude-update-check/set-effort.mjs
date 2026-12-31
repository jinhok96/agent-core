#!/usr/bin/env node
// 루틴(Paseo 예약 작업)의 effort 를 바꾼다. paseo CLI 와 MCP update_schedule 은 effort 를 받지 않아 데몬에 직접 요청한다.
// 클라이언트를 npm 에서 받아 쓴다. 버전은 Paseo 앱과 맞춘다.
// 사용법: npm exec --yes --ignore-scripts --package=@getpaseo/client@<앱 버전> -- node set-effort.mjs <low|medium|high> <루틴 id>...
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [effort, ...ids] = process.argv.slice(2);
if (!["low", "medium", "high"].includes(effort) || !ids.length) throw new Error("사용법: set-effort.mjs <low|medium|high> <루틴 id>...");
const clientPath = process.env.PATH.split(delimiter).map((bin) => join(dirname(bin), "@getpaseo/client/dist/daemon-client.js")).find((path) => existsSync(path));
if (!clientPath) throw new Error("npm exec --package=@getpaseo/client@<앱 버전> 으로 부릅니다");
const { DaemonClient } = await import(pathToFileURL(clientPath));
const client = new DaemonClient({ url: "ws://127.0.0.1:6767/ws", clientId: `set-effort-${randomUUID()}`, clientType: "cli" });
await client.connect();
try {
  for (const id of ids) {
    const { schedule, error } = await client.scheduleUpdate({ id, newAgentConfig: { thinkingOptionId: effort } });
    console.log(id, error ?? `${schedule.name}: ${schedule.target.config.model} ${schedule.target.config.thinkingOptionId}`);
  }
} finally {
  await client.close();
}
