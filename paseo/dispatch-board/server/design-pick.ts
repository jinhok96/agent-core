import { defineAgentTool } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import type { PaseoApi } from "./paseo-api";
import { DESIGN_PICK_KIND, optionLabel, type DesignPickCard } from "../shared/design-pick";
import { closeAskCard, openAskCard, pickedOnCard } from "./ask-dock";
import { readHtmlBytes } from "./html-file";

const MAX_OPTIONS = 6;

export const designPick = defineAgentTool({
  name: "design_pick",
  title: "시안 고르기",
  description: [
    "시안 HTML 파일 여러 개(2~6개)를 채팅에 나란히(좁은 화면은 탭) 보여 주고 사용자가 하나를 고르게 한다.",
    "사용자가 고르고 덧붙일 말을 적어 보내면 「[시안 선택] B 안 — <경로>」 로 시작하는 사용자 메시지가 다음 턴으로 온다.",
    "부른 뒤에는 시안을 다시 설명하거나 고르라고 묻지 말고 턴을 마쳐 답을 기다린다. 시안은 상대경로 자산을 그 파일이 든 git 레포(레포 밖이면 파일 폴더) 안에 둔다.",
  ].join(" "),
  input: z.object({
    paths: z.array(z.string()).min(2).max(MAX_OPTIONS).describe("시안 HTML 절대경로(~/… 가능). 순서대로 A, B, C … 안이 된다."),
    question: z.string().optional().describe("카드 위에 보일 질문. 예: 「대시보드 헤더 시안 중 어느 쪽으로 갈까요?」"),
  }),
  async execute(input, { agent, paseo }) {
    const paths = input.paths.map((p) => resolve(p.replace(/^~(?=\/)/, homedir())));
    const bad = paths.filter((p) => !/\.html?$/i.test(p) || !existsSync(p) || !statSync(p).isFile());
    if (bad.length) return { isError: true, text: `HTML 파일이 아니거나 없습니다: ${bad.join(", ")}` };
    const card: DesignPickCard = { id: `design-pick:${Date.now()}`, question: input.question?.trim() || "시안을 하나 고르세요.", paths, picked: null };
    const appended = paseo.agents.ref(agent.id).timeline.append({ type: "plugin", id: card.id, kind: DESIGN_PICK_KIND, version: 1, data: card });
    for (const path of paths) prepare(path);
    // 행과 판을 함께 보낸다(차례로 보내면 판이 그만큼 늦게 뜬다).
    const opened = openAskCard(paseo, agent.id, { kind: "design", card }).catch((error: unknown) => console.error("[dispatch-board] 시안 판 띄우기 실패", error instanceof Error ? error.message : error));
    await appended;
    await opened;
    return { text: `시안 ${paths.length}개(${paths.map((_, i) => optionLabel(i)).join("·")})를 카드로 띄웠습니다. 턴을 마치고 사용자의 「[시안 선택]」 메시지를 기다리세요.` };
  },
});

/** 곧 뜰 카드가 읽을 시안. 자산을 싣는 데 시안마다 수십 ms 가 들어, 카드가 화면에 붙기를 기다리지 않고 행을 보내며 시작한다. 한 번 쓰거나 PREPARED_MS 가 지나면 버린다. */
const prepared = new Map<string, ReturnType<typeof readHtmlBytes>>();
const PREPARED_MS = 3000;

function prepare(path: string) {
  const html = readHtmlBytes({ path });
  html.catch(() => {}); // 실패하면 읽는 쪽(readDesign)이 새로 읽는다.
  prepared.set(path, html);
  setTimeout(() => prepared.get(path) === html && prepared.delete(path), PREPARED_MS).unref();
}

export async function readDesign({ path, have }: { path: string; have?: string }) {
  const early = prepared.get(path);
  prepared.delete(path);
  const ready = await early?.catch(() => null);
  // 미리 읽은 뒤(읽는 도중 포함) 시안이나 자산이 바뀌었으면 새로 읽는다.
  const { html } = ready?.unchanged() ? ready : await readHtmlBytes({ path });
  const hash = createHash("sha1").update(html).digest("hex");
  return hash === have ? new Uint8Array() : Buffer.concat([Buffer.from(hash), html]);
}

/** 고른 안을 세션에 사용자 메시지로 보내고, 카드를 고른 상태로 바꾼다. */
export async function submitDesignPick(paseo: PaseoApi, input: { agentId: string; card: DesignPickCard; index: number; note: string }) {
  const path = input.card.paths[input.index];
  if (!path) throw new Error(`없는 안입니다: ${input.index}`);
  const note = input.note.trim();
  const text = [`[시안 선택] ${optionLabel(input.index)} 안 — ${path}`, `질문: ${input.card.question}`, note ? `덧붙임: ${note}` : null].filter(Boolean).join("\n");
  const handle = paseo.agents.ref(input.agentId);
  const row = (picked: DesignPickCard["picked"]) => ({ type: "plugin" as const, id: input.card.id, kind: DESIGN_PICK_KIND, version: 1, data: { ...input.card, picked } });
  // 같은 id 로 다시 붙이면 행이 옮겨질 수 있어, 보낼 메시지보다 먼저 붙여 카드가 내 메시지 위에 남게 한다.
  pickedOnCard.add(input.card.id);
  await handle.timeline.append(row({ index: input.index, note }));
  await handle.send(text, { activeTurnBehavior: "queue" }).catch(async (error: unknown) => {
    pickedOnCard.delete(input.card.id);
    await handle.timeline.append(row(null)).catch(() => {});
    throw error;
  });
  // 답은 이미 갔다. 판을 내리지 못했다고 실패로 알리면 같은 답을 다시 보내게 된다.
  await closeAskCard(paseo, input.agentId, input.card.id).catch((error: unknown) => console.error("[dispatch-board] 답한 판 내리기 실패", error instanceof Error ? error.message : error));
  return { ok: true };
}
