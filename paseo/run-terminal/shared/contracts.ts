import { defineAttachmentSource, defineRpc, defineSubscription, PluginAttachmentSearchPayloadSchema } from "@getpaseo/plugin";
import { z } from "zod";

const size = { cols: z.number().int().min(2).max(500), rows: z.number().int().min(2).max(200) };
/**
 * 실행한 코드 블록의 자리. 대화가 다시 그려지거나 앱을 다시 켜도 같은 블록 아래에 붙인다.
 * messageId 는 웹·데스크톱에서만 안다. 휴대폰 앱에서는 빈 값이고, 그 세션의 같은 명령 블록에 붙는다.
 */
const place = z.object({ agentId: z.string(), messageId: z.string(), code: z.string().min(1) });
export type Place = z.infer<typeof place>;
const run = z.object({ id: z.string(), place, cwd: z.string(), /** 도는 중이면 null. */ exit: z.number().nullable() });
export type Run = z.infer<typeof run>;

const asset = z.object({ js: z.string(), css: z.string(), /** 명령을 ConPTY 로 돌리는 Windows 의 빌드 번호. 나머지는 null. */ conptyBuild: z.number().nullable() });
export type TerminalAsset = z.infer<typeof asset>;
export const terminalAsset = defineRpc({ name: "terminal.asset", input: z.object({}), output: asset });
/** 지금 있는 실행 전체. 바뀔 때마다 온다(다른 기기에서 누른 것 포함). */
export const runsList = defineSubscription({ name: "runs.list", input: z.object({}), event: z.object({ runs: z.array(run) }) });
export const startRun = defineRpc({ name: "runs.start", input: z.object({ place, ...size }), output: run });
export const writeRun = defineRpc({ name: "runs.write", input: z.object({ id: z.string(), data: z.string() }), output: z.object({}) });
export const resizeRun = defineRpc({ name: "runs.resize", input: z.object({ id: z.string(), ...size }), output: z.object({}) });
export const stopRun = defineRpc({ name: "runs.stop", input: z.object({ id: z.string() }), output: z.object({}) });
/** 끝난 실행의 출력을 버린다. 도는 중이면 끈다. */
export const closeRun = defineRpc({ name: "runs.close", input: z.object({ id: z.string() }), output: z.object({}) });
/** 첫 이벤트는 지금까지의 출력 전체(reset)다. 다시 연결돼도 처음부터 다시 온다. */
export const watchRun = defineSubscription({
  name: "runs.watch",
  input: z.object({ id: z.string() }),
  event: z.object({ reset: z.boolean(), data: z.string(), exit: z.number().nullable(), gone: z.boolean() }),
});

/** 작성창 첨부는 원본 등록이 있어야 붙는다. 붙이는 것은 터미널의 「결과 보내기」뿐이라 고를 목록은 비어 있다. */
export const searchResults = defineRpc({ name: "results.search", input: z.object({ query: z.string() }), output: PluginAttachmentSearchPayloadSchema });
export const resultSource = defineAttachmentSource({
  id: "run-result",
  title: "실행 결과",
  icon: "SquareTerminal",
  pickerTitle: "실행 결과",
  searchPlaceholder: "코드 블록을 실행한 뒤 「결과 보내기」를 누르세요",
  search: searchResults,
});
