import { defineAgentTool } from "@getpaseo/plugin/server";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { workspaceSession } from "../shared/contracts";
import { AUDIT_JS, auditText } from "../shared/audit";
import { WATCH_END_JS, WATCH_JS, watchText } from "../shared/watch";
import { WINDOWS } from "./core/system";
import { runText } from "./viewer-server";

/*
 * 에이전트용 브라우저 도구. Paseo 내장 브라우저 도구(mcp__paseo__browser_*) 대신 쓴다.
 * agent-browser 명령을 이 워크스페이스 세션으로 돌리고, 사용자가 같은 화면을 보도록 워크스페이스에 브라우저 탭을 띄운다.
 */

/** 화면을 찍어 둘 자리의 예. Windows 에는 /tmp 가 없다. */
const shotPath = (name: string) => (WINDOWS ? join(tmpdir(), name).replaceAll("\\", "/") : `/tmp/${name}`);

export const BROWSER_PROMPT = [
  `브라우저 조작은 \`browser\` 도구(agent-browser 명령, 예: ["open","https://…"]·["snapshot","-i"]·["click","@e3"]·["screenshot","${shotPath("a.png")}"])로 한다.`,
  "이 도구와 Bash 의 `agent-browser` 는 기본 세션이 이 워크스페이스 세션(환경변수 AGENT_BROWSER_SESSION)이라, 사용자가 워크스페이스 「브라우저(ab)」 탭에서 같은 화면을 실시간으로 본다.",
  "Paseo 내장 브라우저 도구(mcp__paseo__browser_*)와 앱 안 브라우저 탭은 쓰지 않는다.",
  `사용자가 데몬 ${WINDOWS ? "컴퓨터가" : "맥이"} 아닌 다른 기기의 앱에서 보면 그 탭은 여기서 연 주소만 따라가고, 클릭·입력으로 바뀐 화면 상태는 보이지 않는다.`,
  "Paseo 앱 탭에 붙은 이 세션은 새 탭·창을 열 수 없고, target=_blank 링크·window.open 은 같은 탭에서 열린다.",
  "화면을 고친 뒤에는 [\"audit\"] 로 지금 화면과 390·844·1440px 폭에서 혼자 크기가 다른 단추·아이콘, 너비가 제각각인 칸, 잘리거나 넘치거나 겹친 글, 혼자 다른 간격, 올려도 반응이 없는 단추, 혼자 툴팁이 없는 아이콘 단추, 안 보이는 글(반대 테마까지), 옆으로 굴러가는 페이지, 이 탭에서 앞서 본 다른 화면과 크기가 다른 같은 단추·필터·제목을 찾아 고치고, 일부러 그런 것은 둔다. 간격·색 같은 값 하나만 바꿨으면 부르지 않는다(턴이 끝나면 플러그인이 훑는다).",
  "모달·메뉴·탭·펼치기·끌어 놓기·편집 전환처럼 누르면 바뀌는 것을 고친 뒤에는 조작 앞에 watch 를 붙여([\"watch\",\"click\",\"@e3\"]·[\"watch\",\"press\",\"Escape\"]·[\"watch\",\"drag\",\"@e1\",\"@e5\"]) 열 때·바꿀 때·닫을 때 화면이 튀거나 깜빡이거나 밀리는지, 움직임 없이 툭 뜨거나 사라지는지 보고 고친다.",
  "열려 있는 화면에 이미 있는 것의 모양을 시안으로 보여 줄 때는 시안 HTML 을 따로 그리지 않고 `page_looks` 로 진짜 화면 위에 얹는다.",
  "사용자 화면과 겹치면 안 되는 병렬 시험만 `agent-browser --config ~/.agent-browser/config.json --session <다른 이름>` 으로 따로 띄운다(--config 를 빼면 그 세션도 사용자 탭에 붙는다).",
].join(" ");

const MAX_TEXT = 20_000;

const FORBIDDEN = new Set(["--session", "--cdp", "--profile", "--auto-connect", "--config"]);

export function browserTool(onShow: (workspaceId: string) => void, envFor: (workspaceId: string) => Promise<Record<string, string> | undefined>) {
  return defineAgentTool({
    name: "browser",
    title: "브라우저(agent-browser)",
    description:
      "Run an agent-browser command in this workspace's shared browser session, which the user watches live in the workspace 「브라우저(ab)」 tab. " +
      'Pass the command as an argument array without the binary name, e.g. ["open","https://example.com"], ["snapshot","-i"], ["click","@e2"], ["fill","@e3","text"], ' +
      `["screenshot","${shotPath("shot.png")}"] (then Read the file to see it), ["get","url"]. ` +
      "Prefer [\"snapshot\",\"-i\",\"-c\"] (add -s <selector> to scope, --delta for repeat snapshots); output over 20k chars is cut. " +
      '["audit"] lists what looks off in the current view and, on local dev pages, over the whole page at the current, 390, 844 and 1440px widths and in the opposite light/dark theme, leaving the shared view untouched (odd-sized controls and icons, uneven columns or gaps, cut, spilling or overlapping text, controls without the hover feedback or tooltip their peers have, painted rows with dead edges, unreadable text, sideways page scroll), plus same-named buttons, tabs, filters and titles sized differently from the other pages this tab visited recently (open a sibling page first to compare), with selectors. It takes about 5 seconds. ' +
      '["watch", ...command] runs one command (click, press, drag, select...) while sampling every painted frame until the page settles, and reports what a person would notice: things that jump and return, blink or flash, layout shifts, a scrollbar that comes and goes, dialogs and menus that open or close with no motion, long freezes. ' +
      "Run [\"--help\"] or [\"skills\",\"get\",\"core\"] for the full command list. An empty array only opens the tab for the user.",
    input: z.object({
      command: z.array(z.string()).max(64).describe("agent-browser arguments, without the binary name"),
      show: z.boolean().optional().describe("Open the 「브라우저(ab)」 tab for the user (default true)"),
    }),
    async execute({ command, show }, { agent, signal }) {
      if (!agent.workspaceId) return { isError: true, text: "워크스페이스가 없는 세션에서는 쓸 수 없습니다." };
      if (show !== false) onShow(agent.workspaceId);
      if (command.length === 0) return { text: "브라우저 탭을 띄웠습니다." };
      const bad = command.find((a) => FORBIDDEN.has(a.split("=")[0]));
      if (bad) return { isError: true, text: `${bad} 는 이 도구에서 쓸 수 없습니다. 다른 세션이 필요하면 Bash 로 agent-browser 를 쓰세요.` };
      if (command[0] === "close" && command.includes("--all")) return { isError: true, text: "close --all 은 다른 세션까지 닫아 쓸 수 없습니다." };
      if (command[0] === "connect") return { isError: true, text: "connect 는 이 도구에서 쓸 수 없습니다. 이 세션은 사용자 탭에 이미 붙어 있습니다." };
      if (command[0] === "watch") {
        const env = await envFor(agent.workspaceId), run = (args: string[]) => runText(workspaceSession(agent.workspaceId!), args, signal, env);
        if (command.length < 2) return { isError: true, text: '지켜볼 조작을 함께 적습니다. 예: ["watch","click","@e3"]' };
        const begun = await run(["eval", WATCH_JS]);
        if (!begun.ok) return { isError: true, text: begun.text };
        const done = await run(command.slice(1));
        const line = (await run(["eval", WATCH_END_JS])).text.split("\n").find((l) => l.startsWith('"'));
        return { isError: !done.ok, text: `${done.text}\n${done.ok ? watchText(line ? (JSON.parse(line) as string) : "") : ""}`.trim() };
      }
      const audit = command[0] === "audit";
      const { ok, text } = await runText(workspaceSession(agent.workspaceId), audit ? ["eval", AUDIT_JS] : command, signal, await envFor(agent.workspaceId));
      if (audit && ok) {
        const line = text.split("\n").find((l) => l.startsWith('"'));
        return { text: line ? auditText(JSON.parse(line) as string) : text };
      }
      // 큰 페이지 snapshot 이 컨텍스트를 한 번에 채우지 않게 자르고, 범위를 좁히는 옵션을 알려 준다.
      // 이모지 같은 서로게이트 쌍 가운데서 끊으면 반쪽 글자가 남아 결과 직렬화가 깨지므로 한 글자 앞에서 자른다.
      const cut = MAX_TEXT - (/[\uD800-\uDBFF]/.test(text[MAX_TEXT - 1] ?? "") ? 1 : 0);
      const out = text.length > MAX_TEXT ? `${text.slice(0, cut)}\n…(${text.length}자 중 ${MAX_TEXT}자만 보임. snapshot 은 -i -c, -d <깊이>, -s <선택자>, --delta 로 좁히세요)` : text;
      return { isError: !ok, text: out || (ok ? "완료" : "실패") };
    },
  });
}
