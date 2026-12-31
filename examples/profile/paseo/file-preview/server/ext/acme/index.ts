import type { PluginServerContext } from "@getpaseo/plugin/server";
import { appendFile, readFile } from "node:fs/promises";
import { summary } from "../../../shared/ext/acme/contracts";
import { dataPath } from "../../core/data-path";
import { askSmallModel } from "../../core/small-model";

const SCHEMA = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] };

/** 서버 확장 예시: 작은 모델로 파일을 요약하고 기록을 남긴다. */
export default (server: PluginServerContext) => {
  const log = dataPath(server, "file-preview/acme-summaries.jsonl");
  server.handle(summary, async ({ path }) => {
    const text = await readFile(path, "utf8");
    const answer = await askSmallModel<{ summary: string }>("파일 내용을 한 문장으로 요약한다.", SCHEMA, text.slice(0, 20_000));
    const result = { summary: answer?.summary ?? "" };
    await appendFile(log, `${JSON.stringify({ path, ...result })}\n`);
    return result;
  });
};
