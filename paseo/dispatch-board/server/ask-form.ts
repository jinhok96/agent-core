import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { PaseoApi } from "./paseo-api";
import { ASK_FORM_KIND, type AskFormCard } from "../shared/ask-form";
import { closeAskCard, openAskCard } from "./ask-dock";

export const askForm = defineAgentTool({
  name: "ask_form",
  title: "질문 폼",
  description: [
    "AskUserQuestion 선택지로 담기 어려운 입력(색 고르기, 슬라이더 값, 날짜, 순서 바꾸기, 표 편집)을 HTML 폼 카드로 채팅에 띄운다.",
    // 2026-12 기록: 실제 쓰임은 모두 작은 모양 고르기였고, 항목이 많은 결정은 AskUserQuestion 4개씩으로 끊어 물었다.
    "이럴 때도 쓴다: (1) 항목 5개 이상을 같은 선택지로 하나씩 정할 때(진행·보류·제외 등). AskUserQuestion 은 한 번에 4개라 끊기므로, 항목마다 <fieldset><legend>항목 이름</legend>근거 한 줄, 같은 name 의 radio(required, 권장안은 글에 「(권장)」 만 붙이고 미리 체크하지 않는다), 메모 <input name=\"메모-항목id\"></fieldset> 를 한 폼에 넣는다. (2) 아이콘·색·간격처럼 작은 모양을 보면서 고를 때. radio 의 <label> 안에 실제 모양(svg·색 면)을 함께 그린다. 화면 전체 시안은 design_pick 을 쓴다.",
    "사용자가 채워 「보내기」를 누르면 「[폼 응답] <제목>」 과 name 별 값을 담은 JSON 코드 블록이 사용자 메시지로 다음 턴에 온다.",
    "부른 뒤에는 폼 내용을 다시 설명하거나 묻지 말고 턴을 마쳐 답을 기다린다.",
    "html 은 <body> 안에 들어갈 조각이다. 값을 받을 요소마다 name 을 붙인다. 카드가 기본 스타일·스크립트를 앞에 붙이므로 <form>·제출 버튼·스크립트는 쓰지 않는다(필요한 <style> 만 덧붙인다).",
    "기본 입력: <label>제목 <input name=…></label> 꼴. input type text·number·range(현재 값 자동 표시)·color·date·time·checkbox·radio, select(multiple 가능), textarea. required·min·max·step 검사가 보내기 전에 돈다.",
    "값: number·range 는 숫자, 같은 name 의 checkbox 가 하나면 true/false, 여럿이면 체크한 value 배열, radio 는 고른 value(없으면 null).",
    "색 견본: <div data-swatches name=\"accent\" data-colors=\"#2563eb,#16a34a,#f59e0b\" data-value=\"#2563eb\"></div> 는 견본 버튼과 「직접」 색 입력을 그리고, 값은 고른 색이다.",
    "순서: <ol data-sortable name=\"order\"><li data-value=\"a\">A</li>…</ol> 는 끌어 놓기·↑↓ 버튼으로 순서를 바꾸고, 값은 data-value(없으면 글) 배열이다.",
    "표: <table data-table name=\"rows\"><thead><tr><th data-col=\"name\">이름</th>…</tr></thead><tbody><tr><td>…</td>…</tr></tbody></table> 는 칸을 바로 고치고 행 추가·삭제 버튼이 붙으며, 값은 행마다 { data-col: 글 } 객체 배열이다.",
  ].join(" "),
  input: z.object({
    title: z.string().describe("카드 위에 보일 질문. 예: 「대시보드 강조색과 섹션 순서를 정해 주세요」"),
    html: z.string().min(1).describe("폼 HTML 조각(<body> 안). 값을 받을 요소마다 name."),
  }),
  async execute(input, { agent, paseo }) {
    if (!/\bname\s*=/.test(input.html)) return { isError: true, text: "name 이 붙은 입력 요소가 없습니다. 값을 받을 요소마다 name 을 붙이세요." };
    const card: AskFormCard = { id: `ask-form:${Date.now()}`, title: input.title.trim(), html: input.html, submitted: null };
    const appended = paseo.agents.ref(agent.id).timeline.append({ type: "plugin", id: card.id, kind: ASK_FORM_KIND, version: 1, data: card });
    // 행과 판을 함께 보낸다(차례로 보내면 판이 그만큼 늦게 뜬다).
    const opened = openAskCard(paseo, agent.id, { kind: "form", card }).catch((error: unknown) => console.error("[dispatch-board] 폼 판 띄우기 실패", error instanceof Error ? error.message : error));
    await appended;
    await opened;
    return { text: "폼 카드를 띄웠습니다. 턴을 마치고 사용자의 「[폼 응답]」 메시지를 기다리세요." };
  },
});

/** 폼 값을 세션에 사용자 메시지로 보내고, 카드를 보낸 상태로 바꾼다. */
export async function submitAskForm(paseo: PaseoApi, input: { agentId: string; card: AskFormCard; values: NonNullable<AskFormCard["submitted"]>; note?: string }) {
  const text = [`[폼 응답] ${input.card.title}`, "```json", JSON.stringify(input.values, null, 2), "```", input.note?.trim() ? `덧붙임: ${input.note.trim()}` : null].filter((line) => line !== null).join("\n");
  const handle = paseo.agents.ref(input.agentId);
  const row = (submitted: AskFormCard["submitted"]) => ({ type: "plugin" as const, id: input.card.id, kind: ASK_FORM_KIND, version: 1, data: { ...input.card, submitted } });
  // 같은 id 로 다시 붙이면 행이 옮겨질 수 있어, 보낼 메시지보다 먼저 붙여 카드가 내 메시지 위에 남게 한다.
  await handle.timeline.append(row(input.values));
  await handle.send(text, { activeTurnBehavior: "queue" }).catch(async (error: unknown) => {
    await handle.timeline.append(row(null)).catch(() => {});
    throw error;
  });
  // 답은 이미 갔다. 판을 내리지 못했다고 실패로 알리면 같은 답을 다시 보내게 된다.
  await closeAskCard(paseo, input.agentId, input.card.id).catch((error: unknown) => console.error("[dispatch-board] 답한 판 내리기 실패", error instanceof Error ? error.message : error));
  return { ok: true };
}
