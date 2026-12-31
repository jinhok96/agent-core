import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { workspaceSession } from "../shared/contracts";
import { LOOK_END_JS, lookCheckJs, lookInput, lookJs, lookLabel, lookShowJs, type PageLook } from "../shared/looks";
import { cli } from "./viewer-server";

type PaseoApi = PluginServerContext["paseo"];

/*
 * 화면 위 시안(shared/looks.ts)의 서버 쪽. 세션이 page_looks 로 낸 시안을 확인하고, 안마다 그 자리를 찍어 채팅 카드(design_pick)로도 고를 수 있는
 * HTML 을 만들고, 앱에 알려 「브라우저(ab)」 탭의 막대로 바꿔 보게 한다. 워크스페이스마다 한 벌만 띄운다.
 */

const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** 시안 그림에 요소 둘레를 이만큼 더 담는다. */
const AROUND = 16;
/** 사람이 보내지 않은 메시지로 연 턴에서는 시안을 걷지 않는다. */
const AUTO = /^\[(auto-resume|session-keeper|scheduled-resume|compact|계속\]|하위 세션 직접 입력|하위 턴 종료)/;

type Rect = { x: number; y: number; width: number; height: number };
type Checked = { wrong: string[]; url: string; bg: string; width: number; height: number };

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

/** 찍은 화면에서 그 자리만 잘라 보이는 페이지. 좁은 카드에서는 폭에 맞춰 줄고, 두 배보다 크게 늘어나지는 않는다. */
function cardHtml(name: string, image: string, rect: Rect, view: Checked) {
  const x = Math.max(0, rect.x - AROUND), y = Math.max(0, rect.y - AROUND);
  const width = Math.max(1, Math.min(view.width, rect.x + rect.width + AROUND) - x), height = Math.max(1, Math.min(view.height, rect.y + rect.height + AROUND) - y);
  const pct = (n: number) => `${+(n * 100).toFixed(3)}%`;
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(name)}</title>
<body style="margin:0;background:${escapeHtml(view.bg)}"><div style="position:relative;width:min(100%,${Math.round(width * 2)}px);aspect-ratio:${width}/${height};margin:0 auto;overflow:hidden"><img src="${image}" alt="${escapeHtml(name)}" style="position:absolute;width:${pct(view.width / width)};left:${pct(-x / width)};top:${pct(-y / height)}"></div></body></html>`;
}

export function createLooks(folder: string, notify: (workspaceId: string, look: PageLook | null) => void, onShow: (workspaceId: string) => void, envFor: (workspaceId: string) => Promise<Record<string, string> | undefined>) {
  const file = join(folder, "open.json");
  let open: Record<string, PageLook> = {};
  try {
    open = JSON.parse(readFileSync(file, "utf8")) as Record<string, PageLook>;
  } catch {}
  const save = () => (mkdirSync(folder, { recursive: true }), writeFileSync(file, JSON.stringify(open)));
  /** 시안을 걷는다. 앱이 페이지에서도 걷는다. */
  const end = (workspaceId: string, id?: string) => {
    if (!open[workspaceId] || (id && open[workspaceId].id !== id)) return;
    delete open[workspaceId];
    save();
    notify(workspaceId, null);
  };
  const prune = () => {
    for (const name of readdirSync(folder)) if (name !== "open.json" && Date.now() - statSync(join(folder, name)).mtimeMs > KEEP_MS) rmSync(join(folder, name), { recursive: true, force: true });
  };

  const tool = defineAgentTool({
    name: "page_looks",
    title: "화면 위 시안",
    description:
      "Lay 2-5 design variants of something already on the page over the real page in the workspace 「브라우저(ab)」 tab, so the user flips A/B/C in place (real styles, data and surroundings) and picks one. No code is changed. " +
      "Use it instead of drawing separate mockup HTML when the page is running and the user asks for variants, says something looks off without saying how to fix it, or you are unsure between looks. " +
      "Open the page with `browser` first, read the element's outerHTML and classes, then pass css and/or replacement html per option. Make the options differ in direction, not by a few pixels. " +
      "It returns a preview HTML path per option: Read the images to check them, then call design_pick with those paths and end the turn. The answer comes as 「[시안 선택] B 안 — <path>」; then build that option in code with the project's own components and tokens.",
    input: z.object(lookInput),
    async execute(input, { agent, signal }) {
      const workspaceId = agent.workspaceId;
      if (!workspaceId) return { isError: true, text: "워크스페이스가 없는 세션에서는 쓸 수 없습니다." };
      onShow(workspaceId);
      const session = workspaceSession(workspaceId);
      const env = await envFor(workspaceId);
      const run = async (js: string) => {
        if (signal.aborted) throw new Error("멈췄습니다");
        const { success, data, error } = await cli(session, ["eval", js], 30_000, env);
        if (!success) throw new Error(error ?? "페이지에서 코드를 돌리지 못했습니다");
        return (data as { result?: unknown } | null)?.result;
      };
      const view = JSON.parse(String(await run(lookCheckJs(input)))) as Checked;
      if (view.wrong.length) return { isError: true, text: `시안을 얹지 않았습니다. 고쳐서 다시 부르세요(${view.url}).\n${view.wrong.slice(0, 20).map((w) => `- ${w}`).join("\n")}` };
      end(workspaceId);
      const id = `look-${Date.now()}`;
      const dir = join(folder, id);
      mkdirSync(dir, { recursive: true });
      prune();
      const look: PageLook = { id, url: view.url, agentId: agent.id, target: input.target, question: input.question.trim(), options: input.options, paths: input.options.map((_, i) => join(dir, `${lookLabel(i)}.html`)) };
      try {
        await run(lookJs(look));
        const rects: Rect[] = [];
        for (const [i, option] of input.options.entries()) {
          const rect = JSON.parse(String(await run(lookShowJs(i)))) as Rect | null;
          if (!rect || rect.width < 1 || rect.height < 1) throw new Error(`${lookLabel(i)}안을 얹으니 target 이 보이지 않습니다`);
          const image = `${lookLabel(i)}.jpg`;
          const shot = await cli(session, ["screenshot", join(dir, image), "--screenshot-format", "jpeg", "--screenshot-quality", "88"], 30_000, env);
          if (!shot.success) throw new Error(shot.error ?? "화면을 찍지 못했습니다");
          writeFileSync(look.paths[i], cardHtml(option.name, image, rect, view));
          rects.push(rect);
        }
        await run("window.__abLook?.show(0)");
        open[workspaceId] = look;
        save();
        notify(workspaceId, look);
        const list = look.paths.map((path, i) => `- ${lookLabel(i)}안 ${input.options[i].name} (${Math.round(rects[i].width)}×${Math.round(rects[i].height)}): ${path} · 그림 ${path.replace(/html$/, "jpg")}`);
        return { text: `시안 ${list.length}개를 ${view.url} 위에 얹었습니다. 사용자는 브라우저 탭에서 바꿔 볼 수 있습니다.\n${list.join("\n")}\n그림을 Read 로 확인해 어색하면 고쳐 다시 부르고, 괜찮으면 design_pick 을 위 HTML 경로와 같은 질문으로 부른 뒤 턴을 마치세요.` };
      } catch (error) {
        await run(LOOK_END_JS).catch(() => {});
        rmSync(dir, { recursive: true, force: true });
        return { isError: true, text: `시안을 얹지 못했습니다: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  });

  return {
    tool,
    end,
    all: () => Object.entries(open),
    /** 탭의 막대에서 고른 안을 세션에 내 메시지로 보낸다. 글 모양은 design_pick 카드의 답과 같다(dispatch-board 가 카드도 고른 것으로 바꾼다). */
    async pick(paseo: PaseoApi, workspaceId: string, id: string, index: number, note: string) {
      const look = open[workspaceId];
      const path = look?.id === id ? look.paths[index] : undefined;
      if (!path) throw new Error("이미 답했거나 사라진 시안입니다");
      await paseo.agents.ref(look.agentId).send([`[시안 선택] ${lookLabel(index)} 안 — ${path}`, `질문: ${look.question}`, note.trim() ? `덧붙임: ${note.trim()}` : null].filter(Boolean).join("\n"), { activeTurnBehavior: "queue" });
      end(workspaceId, id);
    },
    /** 채팅에서 답했거나 다른 말로 넘어갔으면 걷는다. 이 턴이 띄운 시안은 둔다. */
    async onTurn(paseo: PaseoApi, workspaceId: string | null | undefined, agentId: string, turnId: string | null, startedAt: number) {
      const look = workspaceId ? open[workspaceId] : undefined;
      if (!look || look.agentId !== agentId || Number(look.id.slice(5)) >= startedAt) return;
      const page = (await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true })) as unknown as { entries?: { turnId?: string | null; item?: { type?: string; text?: string; agentMessage?: unknown } }[] };
      const first = page.entries?.find((e) => e.turnId === turnId && e.item?.type === "user_message")?.item;
      if (first && !first.agentMessage && !AUTO.test((first.text ?? "").trim())) end(workspaceId!, look.id);
    },
  };
}
