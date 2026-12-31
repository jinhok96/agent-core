import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { answer, greet, say, stop, watchBot, type BotAction, type BotState, type News, type Talk } from "../shared/contracts";
import { faceSvg, ghostSvg, LOOKS, type Mood } from "../shared/look";
import { getPinnedHost } from "./core/pinned-host";
import { link, onLink, setGhost } from "./link";
import { CSS } from "./style";

/*
 * 화면 위에 떠다니는 유령(웹·데스크톱 전용). 네이티브 앱에서는 아무것도 하지 않고, 작성창 위 알약(pill.tsx)이 대신한다.
 * 평소에는 표정과 색으로만 말한다. 말풍선은 답을 오래 기다릴 때, 실패·머지, 돌아왔을 때, 아침·저녁에만 먼저 띄운다.
 * 플러그인은 DOM 라이브러리 없이 타입 검사하므로 쓰는 전역만 느슨하게 선언한다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const document: any;
declare const window: any;
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** 질문은 대개 2분 안에 답한다. 이만큼 지나도 남아 있을 때만 말을 건다. */
const NAG_MS = 5 * 60_000;
const SNOOZE_MS = 15 * 60_000;
/** 보고 있어서 알리지 않은 세션을 다른 곳으로 옮겼는지 다시 보는 간격. */
const LOOK_AGAIN_MS = 30_000;
/** 이만큼 만지지 않다가 돌아오면 인사한다. */
const AWAY_MS = 10 * 60_000;
/** 글을 치는 동안과 멈춘 뒤 이만큼은 가만히 있는다. */
const TYPING_MS = 3_000;
/** 답을 요구하지 않는 말은 이만큼 뒤에 거둔다. */
const BRIEF_MS = 7_000;
const TIRED_PCT = 90;
const EVENING_MIN = 18 * 60 + 30;
/** 말풍선 꼬리가 들어갈 틈. */
const GAP = 25;
/** 꼬리가 유령 한가운데에서 비켜 붙는 거리 */
const BEND = 11;
const EDGE = 12;
const POS_KEY = "paseo-bot:place";
const ASLEEP_KEY = "paseo-bot:asleep";
const ID = "paseo-bot";

const PETS = ["헤헤, 간지러워요.", "좋아요, 한 번만 더요!", "저도 좋아해요."];

interface Notice {
  mood: Mood;
  text: string;
  actions: BotAction[];
  /** 이 세션의 줄 옆으로 날아가서 말한다. */
  agentId?: string | null;
  brief?: boolean;
}

const minutes = (ms: number) => (ms >= 60 * 60_000 ? `${Math.floor(ms / 3_600_000)}시간` : `${Math.floor(ms / 60_000)}분`);
const clock = (iso: string) => {
  const at = new Date(iso);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return at.toDateString() === new Date().toDateString() ? time : `${at.getMonth() + 1}월 ${at.getDate()}일 ${time}`;
};

function el(tag: string, cls = "", text?: string): any {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function startGhost(client: PluginClientContext): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};
  // 플러그인을 다시 불러오거나 다른 호스트에 붙으면 새 유령이 옛 유령을 대신한다.
  document.getElementById(ID)?.leave?.();

  const host = el("div");
  host.id = ID;
  const root = host.attachShadow({ mode: "open" });
  root.appendChild(el("style", "", CSS));
  const wrap = el("div");
  const bub = el("div", "bub");
  bub.setAttribute("role", "status");
  const bot = el("button", "bot");
  bot.type = "button";
  // 직접 적은 고정 문자열이다. 세션에서 온 글은 모두 textContent 로 넣는다.
  bot.innerHTML = `${ghostSvg("idle")}<span class="zz">z</span><span class="zz">z</span>`;
  wrap.append(bub, bot);
  root.appendChild(wrap);
  document.body.appendChild(host);
  // 앱은 단축키를 window 에서 먼저 받는다. 열린 popover 가 있을 때만 Escape 를 앱이 쓰지 않으므로(도는 세션을 멈추는 키다),
  // 봇과 이야기하는 동안 보이지 않는 popover 를 열어 둔다.
  const guard = el("div");
  guard.popover = "manual";
  guard.style.cssText = "width:0;height:0;border:0;padding:0;overflow:hidden;pointer-events:none";
  host.appendChild(guard);
  const face = bot.querySelector(".face");

  let state: BotState = { running: 0, waiting: [], usage: null, headId: null, talk: null };
  let notice: Notice | null = null;
  /** 말풍선이 무엇을 보이는지. talk 는 봇과의 대화, notice 는 봇이 먼저 건 말. */
  let mode: "talk" | "notice" | null = null;
  let mood: Mood | null = null;
  // 한 호스트로 고정한 동안 나오는 것은 그 호스트의 몽실이다. 재워 둔 것도 호스트마다 기억한다(처음에는 고정하지 않았을 때의 값을 따른다).
  const pinned = getPinnedHost();
  const asleepKey = pinned ? `${ASLEEP_KEY}:${pinned}` : ASLEEP_KEY;
  let asleep = (localStorage.getItem(asleepKey) ?? localStorage.getItem(ASLEEP_KEY)) === "1";
  let draft = "";
  let picked: Record<string, string[]> = {};
  let at = { x: 0, y: 0 };
  let away = false;
  let lastTouch = Date.now();
  let lastTyped = 0;
  /** 인사는 앱을 켰을 때 한 번 살펴보고, 그 뒤에는 돌아올 때 본다. */
  const snoozed = new Map<string, number>();
  /** 이미 말한 기다림(세션·시작 시각). 같은 것을 되풀이해 말하지 않는다. */
  const nagged = new Set<string>();
  let tiredTold = "";
  const queue: Notice[] = [];
  const timers: Record<string, ReturnType<typeof setTimeout> | undefined> = {};
  const later = (name: string, ms: number, run: () => void) => {
    clearTimeout(timers[name]);
    timers[name] = setTimeout(run, ms);
  };
  const offs: (() => void)[] = [];
  const on = (target: any, type: string, run: (event: any) => void, options: object | boolean = true) => {
    target.addEventListener(type, run, options);
    offs.push(() => target.removeEventListener(type, run, options));
  };
  const failed = (what: string) => (error: unknown) => console.error(`[bot] ${what} 실패`, error);

  // ---- 자리 ----
  const view = () => {
    const box = window.visualViewport;
    return { w: box?.width ?? window.innerWidth, h: box?.height ?? window.innerHeight };
  };
  const compact = () => view().w < 768;
  const size = () => (compact() ? 60 : 84);
  /** 사용자가 끌어다 둔 자리. 창 크기가 바뀌어도 같은 구석에 있게 가까운 변까지의 거리로 적는다. */
  const home = () => {
    const { w, h } = view();
    const s = size();
    let place = { right: true, dx: compact() ? 8 : 24, bottom: true, dy: compact() ? 150 : 170 };
    try {
      place = { ...place, ...JSON.parse(localStorage.getItem(POS_KEY) ?? "{}") };
    } catch {
      // 읽지 못하면 처음 자리에 둔다.
    }
    return keep({ x: place.right ? w - s - place.dx : place.dx, y: place.bottom ? h - s - place.dy : place.dy });
  };
  const keep = (p: { x: number; y: number }) => {
    const { w, h } = view();
    return { x: Math.min(Math.max(p.x, 4), w - size() - 4), y: Math.min(Math.max(p.y, 4), h - size() * 1.02 - 4) };
  };
  const rowOf = (agentId: string) => {
    const workspaceId = state.waiting.find((one) => one.agentId === agentId)?.workspaceId;
    const rows = [...document.querySelectorAll(`[data-testid="session-row-${agentId}"]${workspaceId ? `, [data-testid^="sidebar-workspace-row-"][data-testid$=":${workspaceId}"]` : ""}`)];
    const { w, h } = view();
    return rows.map((row: any) => row.getBoundingClientRect()).find((r) => r.width > 0 && r.top >= 0 && r.bottom <= h && r.left >= 0 && r.right < w - 200) ?? null;
  };
  const place = (fly: boolean) => {
    const target = mode === "notice" ? notice?.agentId : mood === "op" ? state.talk?.steps.at(-1)?.agentId : null;
    const row = target && !compact() ? rowOf(target) : null;
    away = Boolean(row);
    at = row ? keep({ x: row.right - size() * 0.35, y: row.top + row.height / 2 - size() * 0.55 }) : home();
    bot.classList.toggle("fly", fly);
    draw();
  };
  const draw = () => {
    const { w, h } = view();
    const s = size();
    wrap.style.setProperty("--w", `${s}px`);
    wrap.style.setProperty("--x", `${at.x}px`);
    wrap.style.setProperty("--y", `${at.y}px`);
    wrap.classList.toggle("compact", compact());
    bot.classList.toggle("away", away);
    if (!mode) return;
    const [bw, bh] = [bub.offsetWidth, bub.offsetHeight];
    let x = at.x + s / 2 - bw / 2;
    let y = at.y - bh - GAP;
    // 위에 자리가 없으면 옆에 둔다. 사이드바에 붙어 있을 때도 옆이 줄을 덜 가린다.
    if (away || y < EDGE) {
      const right = at.x + s + GAP;
      x = right + bw + EDGE <= w ? right : at.x - bw - GAP;
      y = at.y + s / 2 - bh / 2;
      if (x < EDGE) [x, y] = [at.x + s / 2 - bw / 2, at.y + s + GAP];
    }
    x = Math.min(Math.max(x, EDGE), Math.max(EDGE, w - bw - EDGE));
    y = Math.min(Math.max(y, EDGE), Math.max(EDGE, h - bh - EDGE));
    bub.style.setProperty("--bx", `${Math.round(x)}px`);
    bub.style.setProperty("--by", `${Math.round(y)}px`);
    const [ox, oy] = [at.x + s / 2 - x, at.y + s / 2 - y];
    // 유령을 마주 보는 변에 꼬리를 단다. 둥근 모서리에는 걸치지 않게 안쪽으로 넣는다.
    const [dx, dy] = oy > bh ? [0, 1] : oy < 0 ? [0, -1] : [ox < 0 ? -1 : 1, 0];
    const inner = (value: number, length: number) => Math.min(Math.max(value, Math.min(34, length / 2)), Math.max(length - 34, length / 2));
    // 꼬리는 유령에서 조금 비켜 붙고, 방울 둘이 유령 쪽으로 휘어 내려간다.
    const side = (dy ? ox >= bw / 2 : oy >= bh / 2) ? 1 : -1;
    const [tx, ty] = dy ? [inner(ox - side * BEND, bw), dy > 0 ? bh - 2 : 2] : [dx > 0 ? bw - 2 : 2, inner(oy - side * BEND, bh)];
    const drop = (out: number, across: number) => (dy ? [across * side, out * dy] : [out * dx, across * side]);
    const [[mx, my], [ex, ey]] = [drop(15, 4), drop(22, 11)];
    // 말풍선 그라디언트(155deg, 70% 에서 끝남)가 꼬리 자리에서 어디쯤인지 구해 같은 색으로 잇는다. span 은 꼬리 안에서 바뀌는 폭이다.
    const [gx, gy] = [Math.sin((155 * Math.PI) / 180), -Math.cos((155 * Math.PI) / 180)];
    const long = bw * gx + bh * gy;
    const mid = (0.5 + ((tx - bw / 2) * gx + (ty - bh / 2) * gy) / long) / 0.7;
    const span = (10 * (gx + gy)) / long / 0.7;
    const share = (value: number) => `${Math.round(Math.min(Math.max(value, 0), 1) * 1000) / 10}%`;
    for (const [key, value] of [["--ox", `${ox}px`], ["--oy", `${oy}px`], ["--tx", `${tx}px`], ["--ty", `${ty}px`], ["--mx", `${mx}px`], ["--my", `${my}px`], ["--ex", `${ex - mx}px`], ["--ey", `${ey - my}px`], ["--t0", share(mid - span)], ["--t1", share(mid)], ["--t2", share(mid + span)]] as const) bub.style.setProperty(key, value);
  };

  // ---- 모습 ----
  const nowMood = (): Mood => {
    const { talk, waiting, running, usage } = state;
    if (talk?.pending) return "turn";
    if (talk?.running) return talk.memory ? "mem" : "op";
    if (mode === "notice" && notice) return notice.mood;
    if (mode === "talk" && talk?.reply) return talk.memory ? "mem" : "idle";
    if (waiting.length) return "turn";
    if ((usage?.pct ?? 0) >= TIRED_PCT) return "tired";
    if (running) return "busy";
    return Date.now() - lastTouch > AWAY_MS || new Date().getHours() * 60 + new Date().getMinutes() >= EVENING_MIN ? "sleep" : "idle";
  };
  const label = () => {
    const { running, waiting, usage } = state;
    const parts = [waiting.length ? `답을 기다리는 세션 ${waiting.length}개` : "", running ? `일하는 세션 ${running}개` : "", usage ? `한도 ${usage.pct}% 사용` : ""].filter(Boolean);
    return `몽실이${parts.length ? ` · ${parts.join(" · ")}` : ""}`;
  };
  const look = () => {
    const next = nowMood();
    bot.title = label();
    bot.setAttribute("aria-label", label());
    if (next === mood) return;
    mood = next;
    wrap.dataset.mood = next;
    wrap.style.setProperty("--c1", LOOKS[next][0]);
    wrap.style.setProperty("--c2", LOOKS[next][1]);
    face.innerHTML = faceSvg(next);
  };
  const paint = () => {
    const theme = link()?.theme;
    const body = window.getComputedStyle(document.body);
    // 휴대폰 폭에서는 사이드바를 열기 전까지 테마를 못 받으므로 앱이 :root 에 둔 색을 먼저 읽는다.
    const app = window.getComputedStyle(document.documentElement);
    const own = (name: string) => app.getPropertyValue(name).trim();
    const scheme = own("--color-scheme") || theme?.appearance;
    const dark = scheme ? scheme !== "light" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    const colors = own("--colors-surface1") ? { surface1: own("--colors-surface1"), foreground: own("--colors-foreground"), foregroundMuted: own("--colors-foreground-muted") } : theme?.colors ?? (dark ? { surface1: "#2e3341", foreground: "#eceef4", foregroundMuted: "#a2a9b9" } : { surface1: "#ffffff", foreground: "#20232c", foregroundMuted: "#5d6475" });
    for (const [key, value] of [["--up", colors.surface1], ["--fg", colors.foreground], ["--muted", colors.foregroundMuted], ["--size", `${theme?.fontSize?.sm ?? 13}px`], ["--font", body.fontFamily], ["--tint", dark ? "24%" : "30%"]] as const) host.style.setProperty(key, value);
    wrap.classList.toggle("light", !dark);
  };

  // ---- 말풍선 ----
  const act = (text: string, run: () => void, cls = "") => {
    const button = el("button", `act ${cls}`, text);
    button.type = "button";
    button.onclick = run;
    return button;
  };
  const open = (agentId: string) => {
    const go = link()?.navigation?.openAgent;
    if (go) go({ agentId });
    else client.openScreen({ screenId: "bot", params: { open: agentId } });
  };
  const tellHead = (text: string) => {
    // 답을 기다리는 동안 비어 보이지 않게 먼저 그린다. 곧 서버가 보낸 것으로 바뀐다.
    state = { ...state, talk: { ask: text, running: true, steps: [], memory: false, reply: "", pending: null } };
    show("talk");
    client.rpc(say, { text }).catch((error) => {
      failed("말 전하기")(error);
      if (state.talk) state = { ...state, talk: { ...state.talk, running: false, reply: "힝, 파세오와 연결이 끊긴 것 같아요. 잠시 뒤에 다시 말해 주세요." } };
      refresh();
    });
  };
  const run = (action: BotAction) => {
    if (action.type === "say") return tellHead(action.text);
    if (action.type === "snooze") snoozed.set(action.agentId, Date.now() + SNOOZE_MS);
    close();
    if (action.type === "open") open(action.agentId);
    if (action.type === "snooze") watchWaiting();
  };
  const reply = (requestId: string, answers: Record<string, string> | null) => {
    picked = {};
    if (state.talk) state = { ...state, talk: { ...state.talk, pending: null } };
    refresh();
    client.rpc(answer, { requestId, answers }).catch(failed("답 보내기"));
  };
  const pendingNodes = ({ requestId, kind, questions }: NonNullable<Talk["pending"]>) => {
    if (kind === "permission") {
      const row = el("div", "acts");
      row.append(act("응, 해도 돼", () => reply(requestId, {}), "main"), act("아니, 하지 마", () => reply(requestId, null)));
      return [el("div", "text", questions[0]?.text ?? ""), row];
    }
    // 하나만 고르는 질문 하나면 누르는 대로 답한다. 여럿이면 다 고른 뒤 보낸다.
    const instant = questions.length === 1 && !questions[0].multi;
    const nodes = questions.flatMap((q) => {
      const row = el("div", "acts");
      for (const option of q.options) {
        const button = act(option.label, () => {
          if (instant) return reply(requestId, { [q.text]: option.label });
          const had = picked[q.text] ?? [];
          picked = { ...picked, [q.text]: q.multi ? (had.includes(option.label) ? had.filter((one) => one !== option.label) : [...had, option.label]) : [option.label] };
          refresh();
        });
        if (option.description) button.append(el("small", "", option.description));
        if (!instant) button.setAttribute("aria-pressed", String(Boolean(picked[q.text]?.includes(option.label))));
        row.append(button);
      }
      return [el("div", "text", q.text), row];
    });
    const end = el("div", "acts");
    if (!instant) {
      const ready = questions.every((q) => picked[q.text]?.length);
      const send = act("이렇게 해 줘", () => reply(requestId, Object.fromEntries(questions.map((q) => [q.text, (picked[q.text] ?? []).join(", ")]))), "main");
      send.disabled = !ready;
      if (!ready) send.style.opacity = ".5";
      end.append(send);
    }
    end.append(act("안 고를래", () => reply(requestId, null), "quiet"));
    return [...nodes, end];
  };
  /** 말풍선의 글 부분과 아래 입력칸을 따로 그려, 상태가 바뀔 때 입력 중인 글과 포커스가 날아가지 않게 한다. */
  const scroll = el("div", "scroll");
  const dock = el("div");
  bub.append(scroll, dock);
  // 입력칸은 shadow root 밖에 두고 끼워 보인다. 안에 두면 앱이 글 쓰는 중인 줄 몰라 「?」 같은 글자를 단축키로 쓴다.
  const input = el("textarea");
  input.slot = "in";
  host.appendChild(input);
  input.rows = 1;
  input.placeholder = "무엇이든 부탁해 주세요";
  input.setAttribute("aria-label", "봇에게 할 말");
  input.oninput = () => {
    draft = input.value;
    draw();
  };
  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    draft = input.value = "";
    tellHead(text);
  };
  input.onkeydown = (event: any) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submit();
  };
  const row = el("div", "row");
  const hole = el("slot");
  hole.setAttribute("name", "in");
  row.append(hole, act("보내기", submit, "main"));
  const foot = el("div", "foot");
  const strength = el("span");
  const halt = act("멈춰", () => void client.rpc(stop, {}).catch(failed("멈추기")), "quiet");
  foot.append(
    strength,
    halt,
    act("대화와 기억", () => {
      close();
      client.openScreen({ screenId: "bot" });
    }, "quiet"),
    act("재우기", () => sleep(true), "quiet"),
  );
  dock.append(row, foot);
  dock.style.cssText = "display:flex;flex-direction:column;gap:6px";

  const refresh = () => {
    look();
    if (!mode) return;
    const nodes: any[] = [];
    if (mode === "notice" && notice) {
      nodes.push(el("div", "text", notice.text));
      if (notice.actions.length) {
        const acts = el("div", "acts");
        notice.actions.forEach((action, i) => acts.append(act(action.label, () => run(action), i ? "" : "main")));
        nodes.push(acts);
      }
    } else {
      const { talk, usage } = state;
      // 앞 말의 답이 나온 뒤 줄 세운 말을 하는 중이다.
      if (talk?.running && talk.reply) nodes.push(el("div", "text", talk.reply));
      if (talk?.ask) nodes.push(el("div", "ask", talk.ask));
      for (const [i, step] of (talk?.steps ?? []).slice(-4).entries()) {
        const now = talk?.running && !talk.pending && i === Math.min(talk.steps.length, 4) - 1;
        const line = el("div", `step ${now ? "now" : ""}`);
        line.append(el("i"), el("span", "", step.text));
        nodes.push(line);
      }
      if (talk?.pending) nodes.push(...pendingNodes(talk.pending));
      else if (talk?.running && !talk.steps.length) nodes.push(Object.assign(el("div", "step now"), { innerHTML: "<i></i><span>네, 잠시만요!</span>" }));
      else if (talk?.reply) nodes.push(el("div", "text", talk.reply));
      if (!talk) nodes.push(el("div", "text", "네, 부르셨어요? 세션 찾기, 끝난 것 정리하기, 루틴 다시 돌리기처럼 파세오에서 할 일을 말씀해 주세요."));
      strength.textContent = usage ? `남은 힘 ${Math.max(0, 100 - usage.pct)}%` : "";
      halt.hidden = !talk?.running;
    }
    const bottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 8;
    scroll.replaceChildren(...nodes);
    if (bottom && mode === "talk") scroll.scrollTop = scroll.scrollHeight;
    dock.hidden = mode !== "talk";
    bub.classList.toggle("talk", mode === "talk");
    dock.style.display = mode === "talk" ? "flex" : "none";
    draw();
  };
  const show = (next: "talk" | "notice") => {
    clearTimeout(timers.brief);
    const fresh = mode === null;
    mode = next;
    // 닫힌 말풍선은 지난 자리에 있다. 새 자리로 옮겨 둔 뒤에 열어 화면을 가로질러 미끄러지지 않게 한다.
    if (fresh) bub.style.transition = "none";
    refresh();
    place(true);
    if (fresh) {
      bub.getBoundingClientRect();
      bub.style.transition = "";
    }
    bub.classList.add("on");
  };
  const close = () => {
    clearTimeout(timers.brief);
    const had = mode !== null;
    mode = null;
    notice = null;
    bub.classList.remove("on");
    if (document.activeElement === input) input.blur();
    root.activeElement?.blur();
    claim(false);
    look();
    if (had && away) place(true);
    later("next", 600, next);
  };
  /** 마지막으로 만진 것이 봇인지. 그동안 Escape 는 말풍선을 닫는 키다. */
  let mine = false;
  const claim = (value: boolean) => {
    mine = value && mode !== null;
    if (guard.matches(":popover-open") !== mine) guard.togglePopover(mine);
  };
  const typing = () => Date.now() - lastTyped < TYPING_MS;
  /** 봇이 먼저 거는 말은 한 번에 하나만, 글을 치거나 봇과 이야기하는 중에는 끝난 뒤에 한다. */
  const next = () => {
    if (asleep || mode || !queue.length) return;
    if (typing() || document.visibilityState !== "visible") return later("next", TYPING_MS, next);
    notice = queue.shift() ?? null;
    if (!notice) return;
    // 줄 서 있는 사이 이미 답했으면 말하지 않는다.
    if (notice.mood === "turn" && !state.waiting.some((one) => one.agentId === notice?.agentId)) {
      notice = null;
      return next();
    }
    show("notice");
    if (notice.mood === "merge") sparkle(["●", "■", "▲"], 8);
    if (notice.brief) later("brief", BRIEF_MS, close);
  };
  const speak = (item: Notice) => {
    queue.push(item);
    next();
  };
  const sleep = (value: boolean) => {
    asleep = value;
    localStorage.setItem(asleepKey, value ? "1" : "0");
    // 재운 동안의 기다림은 깨어나서 다시 살핀다.
    queue.length = 0;
    nagged.clear();
    close();
    host.hidden = value;
    host.style.display = value ? "none" : "";
    watchWaiting();
  };

  // ---- 일어난 일 ----
  /** 그 세션의 탭을 보고 있으면 옆에서 알려 줄 필요가 없다. */
  const watching = (agentId: string) => [...document.querySelectorAll(`[data-testid="workspace-tab-agent_${agentId}"][aria-selected="true"]`)].some((tab: any) => tab.getBoundingClientRect().width > 0);
  const watchWaiting = () => {
    clearTimeout(timers.nag);
    if (asleep) return;
    if (mode === "notice" && notice?.mood === "turn" && !state.waiting.some((one) => one.agentId === notice?.agentId)) close();
    let soonest = Infinity;
    for (const one of state.waiting) {
      const key = `${one.agentId}:${one.since}`;
      const due = Math.max(one.since + NAG_MS, snoozed.get(one.agentId) ?? 0);
      if (due > Date.now()) {
        soonest = Math.min(soonest, due);
        if (snoozed.has(one.agentId)) nagged.delete(key);
      } else if (nagged.has(key)) continue;
      else if (watching(one.agentId)) soonest = Math.min(soonest, Date.now() + LOOK_AGAIN_MS);
      else {
        nagged.add(key);
        snoozed.delete(one.agentId);
        speak({
          mood: "turn",
          agentId: one.agentId,
          text: `저기요, 「${one.title}」 세션이 ${minutes(Date.now() - one.since)}째 기다리고 있어요. 잠깐만 봐 주실래요?`,
          actions: [{ type: "open", label: "보러 갈게", agentId: one.agentId }, { type: "snooze", label: "조금 이따가", agentId: one.agentId }],
        });
      }
    }
    if (soonest < Infinity) timers.nag = setTimeout(watchWaiting, soonest - Date.now() + 500);
  };
  const heard = (news: News) => {
    if (asleep || news.kind === "done") return;
    if (news.kind === "merge") return speak({ mood: "merge", text: `우와, 「${news.title}」 머지됐어요! 정말 고생 많으셨어요.`, actions: [], brief: true });
    if (!news.agentId || watching(news.agentId)) return;
    const retry = news.routine ? "왜 실패했는지 보고, 다시 돌리면 될 일이면 그 루틴을 다시 돌려 줘." : "왜 멈췄는지 보고, 이어서 하면 될 일이면 이어서 하라고 전해 줘.";
    speak({
      mood: "fail",
      agentId: news.agentId,
      text: `힝, 「${news.title}」${news.routine ? " 루틴이 실패했어요." : " 세션이 멈췄어요."} 제가 한 번 더 해 볼까요?`,
      actions: [{ type: "say", label: "응, 부탁해", text: `「${news.title}」(세션 ${news.agentId})이 실패했어. ${retry}` }, { type: "open", label: "직접 볼래", agentId: news.agentId }],
    });
  };
  const hello = (awayMs: number) => {
    if (asleep) return;
    client
      .rpc(greet, { awayMs })
      .then(({ greeting }) => {
        if (!greeting) return;
        // 인사가 기다리는 세션을 함께 말하므로 따로 또 말하지 않는다.
        for (const one of state.waiting) nagged.add(`${one.agentId}:${one.since}`);
        speak(greeting);
      })
      .catch(failed("인사"));
  };
  const touched = () => {
    const now = Date.now();
    const gone = now - lastTouch;
    lastTouch = now;
    if (gone >= AWAY_MS) hello(gone);
    if (gone >= AWAY_MS) look();
    later("idle", AWAY_MS + 1_000, look);
  };
  /** 다음 저녁 인사 시각. 그때 자리에 있으면 바로, 없으면 돌아왔을 때 인사한다. */
  const waitEvening = () => {
    const then = new Date();
    then.setHours(Math.floor(EVENING_MIN / 60), EVENING_MIN % 60, 5, 0);
    if (then.getTime() <= Date.now()) then.setDate(then.getDate() + 1);
    later("evening", then.getTime() - Date.now(), () => {
      look();
      if (Date.now() - lastTouch < AWAY_MS) hello(0);
      waitEvening();
    });
  };

  // ---- 만지기 ----
  const sparkle = (marks: string[], n: number) => {
    for (let i = 0; i < n; i++) {
      const spark = el("span", "fx", marks[i % marks.length]);
      const spread = i - (n - 1) / 2;
      for (const [key, value] of [["--fx", `${at.x + size() / 2 - 8}px`], ["--fy", `${at.y + 8}px`], ["--dx", `${spread * 16}px`], ["--r", `${spread * 20}deg`]]) spark.style.setProperty(key, value);
      spark.style.color = ["#ff8fa3", "#ffd166", "#5fd08a", "#62a8ff"][i % 4];
      spark.style.animationDelay = `${i * 40}ms`;
      wrap.append(spark);
      setTimeout(() => spark.remove(), 1_500);
    }
  };
  const squash = () => bot.querySelector("svg").animate([{ transform: "scale(1)" }, { transform: "scale(1.12,.86)" }, { transform: "scale(.95,1.08)" }, { transform: "scale(1)" }], { duration: 380 });
  let drag: { x: number; y: number; from: typeof at; moved: boolean } | null = null;
  bot.onpointerdown = (event: any) => {
    if (event.button) return;
    drag = { x: event.clientX, y: event.clientY, from: at, moved: false };
    bot.setPointerCapture(event.pointerId);
  };
  // 누르지 않고 위에서 좌우로 문지르면 쓰다듬기다.
  let rub = { dir: 0, turns: 0, x: 0, at: 0 };
  bot.onpointermove = (event: any) => {
    if (drag) {
      const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      at = keep({ x: drag.from.x + dx, y: drag.from.y + dy });
      away = false;
      bot.classList.remove("fly");
      draw();
      return;
    }
    const dir = Math.sign(event.clientX - rub.x);
    const now = Date.now();
    if (now - rub.at > 500) rub.turns = 0;
    if (dir && dir !== rub.dir) rub = { ...rub, dir, turns: rub.turns + 1 };
    rub = { ...rub, x: event.clientX, at: now };
    if (rub.turns < 6) return;
    rub.turns = 0;
    sparkle(["♥"], 5);
    squash();
    if (!mode) {
      notice = { mood: "back", text: PETS[Math.floor(Math.random() * PETS.length)], actions: [] };
      show("notice");
      later("brief", 1_800, close);
    }
  };
  bot.onpointerup = () => {
    if (drag?.moved) {
      const { w, h } = view();
      const s = size();
      const [right, bottom] = [at.x + s / 2 > w / 2, at.y + s / 2 > h / 2];
      localStorage.setItem(POS_KEY, JSON.stringify({ right, dx: Math.round(right ? w - s - at.x : at.x), bottom, dy: Math.round(bottom ? h - s - at.y : at.y) }));
    }
  };
  bot.onpointercancel = () => (drag = null);
  const toggle = () => {
    if (asleep) sleep(false);
    else if (mode === "talk") return close();
    show("talk");
    claim(true);
    if (!compact()) input.focus();
  };
  bot.onclick = () => {
    const moved = drag?.moved;
    drag = null;
    if (moved) return;
    squash();
    toggle();
  };
  // 안에서 친 글자가 앱의 단축키로 새지 않게 한다.
  for (const type of ["keydown", "keyup", "keypress", "paste", "copy", "cut"]) root.addEventListener(type, (event: any) => {
    if (event.target === input) event.stopPropagation();
  });
  on(document, "pointerdown", (event) => {
    touched();
    const inside = event.composedPath().includes(host);
    claim(inside);
    if (mode === "talk" && !draft && !inside) close();
  });
  on(document, "keydown", (event) => {
    touched();
    if (event.key === "Escape" && mine && !event.isComposing) {
      event.stopPropagation();
      return close();
    }
    const target = event.composedPath?.()[0] ?? event.target;
    if (target === input || !(target?.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target?.tagName ?? ""))) return;
    lastTyped = Date.now();
    wrap.classList.add("still");
    later("still", TYPING_MS, () => wrap.classList.remove("still"));
  });
  on(document, "focusin", (event) => claim(event.composedPath().includes(host)));
  let moveAt = 0;
  on(document, "pointermove", () => {
    if (Date.now() - moveAt < 1_000) return;
    moveAt = Date.now();
    touched();
  }, { capture: true, passive: true });
  on(document, "visibilitychange", () => document.visibilityState === "visible" && next());
  on(window, "resize", () => place(false));
  if (window.visualViewport) on(window.visualViewport, "resize", () => place(false));

  offs.push(onLink(paint));
  const themed = new window.MutationObserver(paint);
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  offs.push(() => themed.disconnect());
  setGhost({ toggle });
  paint();
  look();
  place(false);
  if (asleep) host.style.display = "none";

  let first = true;
  /** 봇이 답했거나 일하러 갈 곳이 생겼을 때. 다른 곳에 글을 치는 중이면 멈춘 뒤에 한다. */
  let toShow = false;
  const settle = () => {
    if (asleep) return;
    if (typing()) return later("settle", TYPING_MS, settle);
    if (toShow && mode !== "talk") show("talk");
    else if (mode !== "notice" && (mood === "op" || away)) place(true);
    toShow = false;
  };
  const heardState = (event: { type: "state"; state: BotState } | { type: "news"; news: News }) => {
    if (event.type === "news") return heard(event.news);
    const before = state.talk;
    state = event.state;
    const { talk, usage } = state;
    // 봇이 물어보거나 답했는데 말풍선이 닫혀 있으면 연다(시켜 놓고 다른 일을 하던 중). 봇 화면에는 같은 말이 이미 보인다.
    if (!asleep && !first && !/\/plugin\/bot\//.test(window.location.pathname) && mode !== "talk" && talk && ((talk.pending && before?.pending?.requestId !== talk.pending.requestId) || (before?.running && !talk.running))) toShow = true;
    refresh();
    settle();
    watchWaiting();
    if (!asleep && usage && usage.pct >= TIRED_PCT && tiredTold !== `${usage.resetsAt}`) {
      tiredTold = `${usage.resetsAt}`;
      speak({ mood: "tired", text: `저 조금 지쳤어요… 한도를 ${usage.pct}% 썼거든요.${usage.resetsAt ? ` ${clock(usage.resetsAt)}에 다시 기운 날 거예요.` : ""}`, actions: [], brief: true });
    }
    if (first) {
      first = false;
      hello(0);
    }
  };
  // 데몬 쪽에서 닫히면(플러그인을 다시 불러옴) 다시 건다. 연결 끊김은 Paseo 가 다시 이어 준다.
  let leave = () => {};
  const listen = () => (leave = client.subscribe(watchBot, {}, heardState, { onClosed: () => later("listen", 2_000, listen) }));
  listen();
  waitEvening();
  later("idle", AWAY_MS + 1_000, look);

  const stopGhost = () => {
    leave();
    for (const off of offs) off();
    for (const timer of Object.values(timers)) clearTimeout(timer);
    if (host.isConnected) setGhost(null);
    host.remove();
  };
  host.leave = stopGhost;
  return stopGhost;
}
