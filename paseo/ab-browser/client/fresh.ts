import { auditFramesJs, type AuditLike, type AuditPart, newOdds, type Odd } from "../shared/audit";
import { icon } from "../shared/icons";
import { LOCAL_RE } from "../shared/react-hook";
import { ODD_OFF_JS, oddJs } from "./review";
import { reportUse } from "./web";

/*
 * 고친 화면 자동 점검(네이티브 탭 전용, 툴바 아래 막대). 세션이 화면 코드를 고친 턴이 끝나면 보고 있던 개발 화면을 여러 폭으로 다시 훑어,
 * 고치기 전에는 없던 어긋남만 보인다. 고쳐 달라고 보낸 것이 그대로면 그것도 알린다. 견줄 것이 없는 페이지(처음 본 주소)와 전부터 있던 것은 알리지 않는다.
 */

interface El {
  style: { display: string };
  innerHTML: string;
  textContent: string | null;
  title: string;
  disabled: boolean;
  querySelector(selector: string): El;
  addEventListener(type: string, listener: () => void): void;
}

export const FRESH_HTML = `
<div class="abx-review" data-k="fresh" role="group" aria-label="이번에 새로 어긋난 것" style="display:none">
  <button class="abx-btn" data-r="prev" aria-label="이전 것">${icon("back")}</button>
  <span class="abx-count" data-r="count"></span>
  <button class="abx-btn" data-r="next" aria-label="다음 것">${icon("forward")}</button>
  <button class="abx-what" data-r="what"></button>
  <button class="abx-btn abx-text" data-r="keep" title="일부러 그렇게 둔 것이면 목록에서 뺍니다">괜찮음</button>
  <button class="abx-btn abx-text on" data-r="fix" title="남은 것을 고쳐 달라고 세션에 보냅니다. 쓰던 글이 있으면 첨부로 붙이기만 합니다"></button>
  <button class="abx-btn" data-r="close" aria-label="모두 닫기">${icon("stop")}</button>
</div>`;

/** 턴이 끝나고 이만큼 조용해야 본다. 줄 세운 메시지가 바로 다음 턴을 시작하거나 개발 서버가 다시 만드는 중일 수 있다. */
const SETTLE_MS = 2500;
/** 앞모습이 이보다 오래됐으면 턴이 시작할 때 다시 찍는다. 그사이 데이터가 바뀌었을 수 있다. */
const STALE_MS = 2 * 60_000;
/** 기억해 두는 페이지 수. */
const PAGES = 30;

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
/** 같은 화면인지 견줄 열쇠: 주소(# 뒤까지)와 지금 테마. 테마가 다르면 색에서 찾은 것이 통째로 달라진다. */
const PAGE_JS = `location.href + " " + [document.documentElement, document.body].map((e) => [e.dataset.theme, e.dataset.mode, e.dataset.colorScheme, /(?:^|\\s)(dark|light)(?:\\s|$)/.exec(e.getAttribute("class") ?? "")?.[1]].filter(Boolean).join("")).join("") + (matchMedia("(prefers-color-scheme: dark)").matches ? " 밤" : "")`;
/** 사용자가 페이지에서 누르거나 치고 있으면 멈출 때까지 기다린다(틀을 여는 동안 버벅일 수 있어). */
const CALM_JS = `(async () => { for (let i = 0; i < 40 && navigator.userActivation?.isActive; i++) await new Promise((r) => setTimeout(r, 500)); })()`;

export interface Fresh {
  /** 이 워크스페이스에 도는 세션이 있는지. 패널이 내려가 알 수 없으면 null. */
  busy(now: boolean | null): void;
  /** 페이지가 새로 떴거나 주소가 바뀌었다. */
  loaded(): void;
  dispose(): void;
}

type Seen = { lines: string[]; width: number; like: AuditLike | null; at: number };

export function createFresh(page: {
  bar: unknown;
  run(code: string): Promise<unknown>;
  /** since 뒤에 그 주소의 화면 코드가 바뀌었는지. */
  edited(since: number, url: string): Promise<boolean>;
  /** 남은 것을 고쳐 달라고 보내거나 작성창에 붙인다. 붙일 작성창이 없으면 false. */
  attach(url: string, count: number, text: string): boolean;
  /** 그 폭으로 바꾼다. null 이면 바꾸기 전으로. */
  width(px: number | null): void;
}): Fresh {
  const bar = page.bar as El;
  const $ = (k: string) => bar.querySelector(`[data-r="${k}"]`);
  /** 페이지마다 지난번에 있던 것. 막대에 떠 있는 것은 넣지 않아, 고칠 때까지 새것으로 남는다. */
  const known = new Map<string, Seen>();
  /** 고쳐 달라고 보낸 것. 그 턴이 끝나도 남아 있으면 「아직 그대로」 로 다시 알린다. */
  const asked = new Map<string, string[]>();
  let odds: Odd[] = [];
  /** 막대에 뜬 것이 있는 페이지. 다른 페이지로 가면 막대를 감췄다가 돌아오면 다시 보인다. */
  let home = "";
  let away = false;
  let href = "";
  let at = 0;
  let running = false;
  /** 아직 점검하지 않은 고침이 시작된 때. 점검을 마치면 0. */
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 새 턴이 시작하거나 탭이 없어지면 하던 점검의 결과를 버린다. */
  let round = 0;

  /** like 는 지난번에 본 범위(견준 화면·폭). 고치기 전과 뒤에 같은 범위로 보아야 새것인지 알 수 있다. */
  const scan = async (like: AuditLike | null = null) => {
    await page.run(CALM_JS);
    const got = (await page.run(`${LOCAL_RE}.test(location.hostname) ? ${auditFramesJs(like)}.then((found) => [location.href, found, ${PAGE_JS}]) : null`)) as [string, string, string] | null;
    const parts = got && (JSON.parse(got[1]) as AuditPart[]);
    return parts?.length && !parts.some((p) => p.shut) ? { key: got![2], url: got![0], parts, lines: parts.flatMap((p) => p.lines), width: parseInt(parts[0].at), like: parts[0].like ?? null } : null;
  };
  const remember = (key: string, seen: Omit<Seen, "at">) => {
    known.delete(key);
    known.set(key, { lines: seen.lines, width: seen.width, like: seen.like, at: Date.now() });
    if (known.size > PAGES) known.delete(known.keys().next().value!);
  };
  const here = async () => {
    const now = (await page.run(PAGE_JS)) as string;
    return /^https?:/.test(now) ? now : "";
  };
  /** 고치기 전 모습. 막대에 떠 있거나 고쳐 달라고 보낸 것은 넣지 않는다. */
  const before = async (mine: number) => {
    const key = await here();
    const last = known.get(key);
    if (!key || (last && Date.now() - last.at < STALE_MS)) return;
    const seen = await scan(last?.like);
    if (seen?.key !== key || mine !== round) return;
    // 보는 동안 벌써 고쳤으면 고친 뒤 모습이 섞였을 수 있다.
    if (last && (await page.edited(since, seen.url))) return;
    const open = [...(home === key ? odds.map((o) => o.line) : []), ...(asked.get(key) ?? [])];
    remember(key, { ...seen, lines: seen.lines.filter((l) => !open.includes(l)) });
  };
  const after = async (mine: number) => {
    const key = await here();
    const last = known.get(key);
    const wanted = asked.get(key) ?? [];
    if (!last || mine !== round) return;
    if (!wanted.length && !(await page.edited(since, key.split(" ")[0]))) return;
    const was = last.lines;
    const seen = await scan(last.like);
    if (seen?.key !== key || mine !== round) return;
    // 그사이 칸을 줄이거나 늘렸으면 지금 폭에서만 어긋난 것은 고침 때문인지 알 수 없다.
    const resized = Math.abs(seen.width - last.width) > 40;
    let found = newOdds(was, seen.parts).filter((o) => o.at || !resized);
    // 늦게 온 데이터나 움직이는 중이던 것을 새로 어긋난 것으로 알리지 않게 한 번 더 보고, 두 번 다 있는 것만 남긴다.
    if (found.length) {
      const again = await scan(seen.like);
      if (again?.key !== key || mine !== round) return;
      const kept = newOdds(was, again.parts).map((o) => o.line);
      found = found.filter((o) => kept.includes(o.line));
    }
    const lines = found.map((o) => o.line);
    remember(key, { ...seen, lines: seen.lines.filter((l) => !lines.includes(l)) });
    asked.delete(key);
    if (!found.length) return odds.length && home === key ? close(false) : undefined;
    if (!odds.length) reportUse("ab-browser", "fresh-shown");
    odds = found.map((o) => ({ ...o, still: wanted.includes(o.line) })).sort((a, b) => Number(b.still) - Number(a.still));
    home = key;
    away = false;
    href = seen.url;
    show(0, false);
  };

  const draw = () => {
    bar.style.display = odds.length && !away ? "flex" : "none";
    const odd = odds[at];
    if (!odd) return;
    $("count").textContent = `${at + 1} / ${odds.length}`;
    $("what").innerHTML = `<b class="off">${odd.still ? "아직 그대로" : "새로 어긋남"}${odd.at ? ` · ${escapeHtml(odd.at)}` : ""}</b>${escapeHtml(odd.say)}${escapeHtml(odd.text ? ` 「${odd.text}」` : "")}`;
    $("what").title = `${odd.kind}: ${odd.say}\n${[odd.text, odd.at].filter(Boolean).join(" · ")}\n누르면 그 자리로 갑니다`;
    $("fix").textContent = `${odds.length}개 고치기`;
    $("prev").disabled = at === 0;
    $("next").disabled = at === odds.length - 1;
  };
  /** go 면 그 폭으로 바꾸고 그 자리까지 굴린다. 막대가 처음 뜰 때는 보던 화면을 움직이지 않는다. */
  const show = (next: number, go = true) => {
    at = Math.min(next, odds.length - 1);
    draw();
    if (go) page.width(odds[at].width);
    page.run(oddJs(odds[at].selector, at + 1, go)).catch(() => {});
  };
  /** 사용자가 보고 괜찮다고 한 것이라 다음에는 새것으로 알리지 않는다. */
  const accept = (lines: string[]) => {
    const seen = known.get(home);
    if (seen) seen.lines.push(...lines);
  };
  const close = (seen = true) => {
    if (seen) accept(odds.map((o) => o.line));
    odds = [];
    draw();
    page.width(null);
    page.run(ODD_OFF_JS).catch(() => {});
  };

  $("prev").addEventListener("click", () => show(at - 1));
  $("next").addEventListener("click", () => show(at + 1));
  $("what").addEventListener("click", () => (reportUse("ab-browser", "fresh-go"), show(at)));
  $("close").addEventListener("click", () => close());
  $("keep").addEventListener("click", () => {
    reportUse("ab-browser", "fresh-keep");
    if (odds.length === 1) return close();
    accept([odds[at].line]);
    odds = odds.filter((_, i) => i !== at);
    show(at);
  });
  $("fix").addEventListener("click", () => {
    const groups = new Map<string, string[]>();
    for (const o of odds) groups.set(o.at, [...(groups.get(o.at) ?? []), o.line]);
    const text = [...groups].map(([where, lines]) => `${where || "지금 폭"}\n${lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}`).join("\n");
    if (!page.attach(href, odds.length, text)) return;
    reportUse("ab-browser", "fresh-fix");
    asked.set(home, odds.map((o) => o.line));
    close(false);
  });

  return {
    busy(now) {
      clearTimeout(timer);
      if (now === null) return;
      if (now) {
        if (running) return;
        running = true;
        since ||= Date.now();
        before(++round).catch(() => {});
        return;
      }
      running = false;
      if (!since) return;
      timer = setTimeout(() => {
        const mine = ++round;
        void after(mine).catch(() => {}).finally(() => mine === round && (since = 0));
      }, SETTLE_MS);
    },
    loaded() {
      if (!odds.length) return;
      here()
        .then((key) => {
          if (!odds.length) return;
          away = key !== home;
          draw();
          return page.run(away ? ODD_OFF_JS : oddJs(odds[at].selector, at + 1, false));
        })
        .catch(() => {});
    },
    dispose: () => (clearTimeout(timer), void round++),
  };
}
