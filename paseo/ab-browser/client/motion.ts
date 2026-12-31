import { WATCH_JS } from "../shared/watch";
import { DETAIL_JS } from "../shared/detail";

/*
 * 움직임 녹화에서 볼 만한 장면만 골라 한 장으로 이어 붙이고, 페이지가 적은 일(누름·레이아웃 시프트·멈춤)을 글로 만든다.
 * 에이전트는 영상을 볼 수 없어, 바뀐 자리만 잘라 시간 순으로 늘어놓은 그림과 「무엇이 몇 px 밀렸는지」로 바꿔 준다.
 */

interface Ctx {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textBaseline: string;
  drawImage(image: unknown, ...at: number[]): void;
  getImageData(x: number, y: number, w: number, h: number): { data: ArrayLike<number> };
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, max?: number): void;
}
type Canvas = { width: number; height: number; getContext(kind: "2d", options?: { willReadFrequently: boolean }): Ctx; toDataURL(type: string): string };
type Picture = { src: string; naturalWidth: number; naturalHeight: number; decode(): Promise<void> };
declare const document: { createElement(tag: "canvas"): Canvas };
declare const Image: new () => Picture;

export type Frame = { at: number; jpeg: string };
/** 페이지가 적은 일. shift 는 레이아웃 시프트다. */
type Entry = { at: number; kind: "input" | "shift" | "stall" | "page"; text: string };
export type Motion = { png: string; scenes: number; shifts: number; seconds: number; log: string };

/** 누름·키·스크롤 시작, 레이아웃 시프트와 밀린 요소, 50ms 넘는 멈춤을 적는다. 읽으면 끝난다. */
export const MOTION_JS = `(() => { window.__abMotion?.(); ${DETAIL_JS}
  const list = [], add = (at, kind, text) => list.length < 200 && list.push({ at: performance.timeOrigin + at, kind, text });
  const who = (n) => { const el = n?.nodeType === 1 ? n : n?.parentElement; if (!el) return "(사라진 요소)"; const text = words(el).slice(0, 24); return (identity(el) || name(el)) + (text ? " 「" + text + "」" : ""); };
  const move = (a, b) => [["가로", b.x - a.x], ["세로", b.y - a.y], ["너비", b.width - a.width], ["높이", b.height - a.height]].filter(([, v]) => Math.abs(v) >= 1).map(([k, v]) => k + " " + (v > 0 ? "+" : "") + Math.round(v) + "px").join(", ");
  const shift = (records) => { for (const e of records) { const moved = e.sources.map((s) => { const m = move(s.previousRect, s.currentRect); return m && who(s.node) + " " + m; }).filter(Boolean); add(e.startTime, "shift", "레이아웃 시프트 " + e.value.toFixed(3) + (moved.length ? ": " + moved.join("; ") : "")); } };
  const stall = (records) => { for (const e of records) add(e.startTime, "stall", "화면이 " + Math.round(e.duration) + "ms 멈춤"); };
  const watch = [["layout-shift", shift], ["longtask", stall]].map(([type, take]) => { const o = new PerformanceObserver((l) => take(l.getEntries())); try { o.observe({ type }); } catch {} return [o, take]; });
  let scrolled = 0;
  const on = { pointerdown: (e) => add(e.timeStamp, "input", "누름 " + who(e.target)), keydown: (e) => { if (!e.repeat) add(e.timeStamp, "input", "키 " + (e.key.length === 1 && !e.metaKey && !e.ctrlKey ? "(글자)" : e.key)); },
    scroll: (e) => { if (e.timeStamp - scrolled > 400) add(e.timeStamp, "input", "스크롤 " + (e.target === document ? "페이지" : who(e.target))); scrolled = e.timeStamp; } };
  for (const t in on) addEventListener(t, on[t], true);
  window.__abMotion = () => { for (const t in on) removeEventListener(t, on[t], true); for (const [o, take] of watch) { take(o.takeRecords()); o.disconnect(); } window.__abMotion = undefined; return list; }; ${WATCH_JS}; })()`;
/** 적은 일에, 그려질 때마다 본 자리에서 찾은 것(튐·깜빡임·번쩍임·스크롤바·움직임 없이 뜨거나 사라진 창)을 더한다. 밀림과 멈춤은 이미 적었다. */
export const MOTION_END_JS = `(async () => { const list = window.__abMotion ? window.__abMotion() : [], seen = await window.__abWatch?.(false, true); if (seen) { const { at, lines } = JSON.parse(seen); for (const line of lines) { const m = /^(튐|깜빡임|번쩍임|스크롤바|툭): .* · (\\d+)ms 뒤$/.exec(line); if (m) list.push({ at: at + +m[2], kind: "page", text: line.slice(0, line.lastIndexOf(" · ")) }); } } return list; })()`;

const SCENES = 12;
const GRID = 96;
const EDGE = 1560;
const LABEL = 20;

function draw(image: unknown, w: number, h: number): ArrayLike<number> {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

/** 그림 주소를 원래 크기의 픽셀로. */
export async function pixels(src: string): Promise<{ data: ArrayLike<number>; w: number; h: number }> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return { data: draw(image, image.naturalWidth, image.naturalHeight), w: image.naturalWidth, h: image.naturalHeight };
}

type Box = { x0: number; y0: number; x1: number; y1: number };
/** 두 장면에서 달라진 칸 수와 그 자리. */
function changed(a: ArrayLike<number>, b: ArrayLike<number>, w: number, h: number): { n: number; box: Box } {
  const box = { x0: w, y0: h, x1: 0, y1: 0 };
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    if (Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2]) < 18) continue;
    n++;
    const x = i % w;
    const y = Math.floor(i / w);
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x + 1);
    box.y1 = Math.max(box.y1, y + 1);
  }
  return { n, box };
}

/**
 * 바뀌었다가 0.4초 안에 앞 모습으로 돌아온 장면(깜빡임)과 그 자리. 칸마다 따로 보아, 로딩 표시처럼 계속 도는 것이 있어도 옆에서 깜빡인 것을 찾는다.
 * 녹화 내내 자꾸 바뀌는 칸은 도는 것이라 뺀다.
 */
function findFlashes(small: ArrayLike<number>[], at: number[], w: number, h: number): Map<number, Box> {
  const found = new Map<number, Box>();
  const far = (a: ArrayLike<number>, b: ArrayLike<number>, p: number) => Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2]);
  for (let c = 0; c < w * h; c++) {
    const steps: number[] = [];
    for (let i = 1; i < small.length; i++) if (far(small[i - 1], small[i], c * 4) >= 24) steps.push(i);
    if (steps.length < 2 || steps.length > 8) continue;
    for (const i of steps) {
      if (!steps.some((k) => k > i && at[k] - at[i] < 400 && far(small[i - 1], small[k], c * 4) < 12)) continue;
      const x = c % w;
      const y = Math.floor(c / w);
      const b = found.get(i);
      found.set(i, b ? { x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x + 1), y1: Math.max(b.y1, y + 1) } : { x0: x, y0: y, x1: x + 1, y1: y + 1 });
    }
  }
  return found;
}

/** 보일 장면 번호. 처음과 끝, 잠깐 나왔다 돌아온 장면, 레이아웃 시프트 바로 뒤 장면을 먼저 넣고 남은 자리는 많이 바뀐 때로 채운다. */
function choose(steps: number[], flashes: number[], marks: number[]): number[] {
  const last = steps.length - 1;
  const picked = new Set([0, last]);
  for (const i of [...flashes.flatMap((f) => [f, f - 1, f + 1]), ...marks]) if (i >= 0 && i <= last && picked.size < SCENES - 2) picked.add(i);
  const weight = steps.map((n, i) => (i && n ? 0.3 + Math.sqrt(n / (GRID * GRID)) : 0));
  const total = weight.reduce((a, b) => a + b, 0);
  const free = SCENES - picked.size;
  let sum = 0;
  let next = 1;
  for (let i = 0; i <= last && next <= free; i++) {
    sum += weight[i];
    if (sum < (total * next) / (free + 1)) continue;
    if (weight[i]) picked.add(i);
    while (next <= free && sum >= (total * next) / (free + 1)) next++;
  }
  return [...picked].sort((a, b) => a - b);
}

/** 장면 하나도 바뀌지 않았으면 null. */
export async function composeMotion(raw: readonly Frame[], entries: readonly Entry[], began: number): Promise<Motion | null> {
  const frames = [...raw].sort((a, b) => a.at - b.at);
  const images = await Promise.all(
    frames.map(async (f) => {
      const image = new Image();
      image.src = `data:image/jpeg;base64,${f.jpeg}`;
      await image.decode();
      return image;
    }),
  );
  const [one] = images;
  if (!one) return null;
  const W = one.naturalWidth;
  const H = one.naturalHeight;
  const gw = GRID;
  const gh = Math.max(1, Math.round((GRID * H) / W));
  const small = images.map((image) => draw(image, gw, gh));
  const diff = small.map((s, i) => (i ? changed(small[i - 1], s, gw, gh) : { n: 0, box: { x0: gw, y0: gh, x1: 0, y1: 0 } }));
  if (!diff.some((d) => d.n)) return null;
  const blinks = findFlashes(small, frames.map((f) => f.at), gw, gh);
  // 바뀌었다가 곧 앞 모습으로 돌아온 장면(깜빡임).
  const flashes = diff.flatMap((d, i) => (blinks.has(i) || (d.n && [1, 2, 3, 4].some((k) => i + k < small.length && frames[i + k].at - frames[i].at < 400 && changed(small[i - 1], small[i + k], gw, gh).n < d.n * 0.2)) ? [i] : []));
  const shifts = entries.filter((e) => e.kind === "shift");
  const marks = shifts.map((e) => frames.findIndex((f) => f.at >= e.at)).filter((i) => i >= 0);
  const scenes = choose(diff.map((d) => d.n), flashes, marks);

  // 바뀐 자리만 크게 보인다. 거의 전체가 바뀌었으면 그대로 둔다.
  const area = diff.filter((d) => d.n).reduce((a, d) => ({ x0: Math.min(a.x0, d.box.x0), y0: Math.min(a.y0, d.box.y0), x1: Math.max(a.x1, d.box.x1), y1: Math.max(a.y1, d.box.y1) }), { x0: gw, y0: gh, x1: 0, y1: 0 });
  const pad = 6;
  const crop = { x: (Math.max(0, area.x0 - pad) * W) / gw, y: (Math.max(0, area.y0 - pad) * H) / gh, r: (Math.min(gw, area.x1 + pad) * W) / gw, b: (Math.min(gh, area.y1 + pad) * H) / gh };
  // 너무 납작하거나 좁으면 글자를 읽을 수 없어 둘레를 조금 더 넣는다.
  const grow = (from: number, to: number, min: number, max: number) => {
    const need = Math.max(0, min - (to - from)) / 2;
    const a = Math.max(0, from - need);
    return [a, Math.min(max, Math.max(to + need, a + min))];
  };
  [crop.x, crop.r] = grow(crop.x, crop.r, Math.min(W, 320), W);
  [crop.y, crop.b] = grow(crop.y, crop.b, Math.min(H, (crop.r - crop.x) / 3), H);
  const cw = crop.r - crop.x;
  const ch = crop.b - crop.y;
  const layouts = [1, 2, 3, 4, 5, 6].map((cols) => {
    const rows = Math.ceil(scenes.length / cols);
    const w = Math.min((EDGE - 8 * (cols - 1)) / cols, cw, (((EDGE - 8 * (rows - 1)) / rows - LABEL) * cw) / ch);
    return { cols, rows, w: Math.floor(w), h: Math.floor((w * ch) / cw) };
  });
  const { cols, rows, w, h } = layouts.reduce((a, b) => (b.w > a.w ? b : a));
  const sheet = document.createElement("canvas");
  sheet.width = cols * w + 8 * (cols - 1);
  sheet.height = rows * (h + LABEL) + 8 * (rows - 1);
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "#18181b";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.font = "600 13px -apple-system, sans-serif";
  ctx.textBaseline = "middle";
  const time = (at: number) => `${(Math.max(0, at - began) / 1000).toFixed(2)}초`;
  scenes.forEach((i, n) => {
    const x = (n % cols) * (w + 8);
    const y = Math.floor(n / cols) * (h + LABEL + 8);
    const note = flashes.includes(i) ? " 잠깐 보임" : marks.includes(i) ? " 레이아웃 시프트" : "";
    ctx.fillStyle = note ? "#fca5a5" : "#fafafa";
    ctx.fillText(`${n + 1}  ${time(frames[i].at)}${note}`, x + 4, y + LABEL / 2, w - 8);
    ctx.drawImage(images[i], crop.x, crop.y, cw, ch, x, y + LABEL, w, h);
    if (!n) return;
    const d = changed(small[scenes[n - 1]], small[i], gw, gh);
    if (!d.n) return;
    const sx = (v: number) => Math.min(w, Math.max(0, ((v * W) / gw - crop.x) * (w / cw)));
    const sy = (v: number) => Math.min(h, Math.max(0, ((v * H) / gh - crop.y) * (h / ch)));
    // 잠깐 바뀐 자리를 알면 그 자리만 짚는다(옆에서 도는 것까지 두르지 않게).
    const box = blinks.get(i) ?? d.box;
    ctx.strokeStyle = "rgba(236,72,153,.9)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + sx(box.x0), y + LABEL + sy(box.y0), sx(box.x1) - sx(box.x0), sy(box.y1) - sy(box.y0));
  });
  const seconds = (Math.max(frames[frames.length - 1].at, ...entries.map((e) => e.at)) - began) / 1000;
  const log = [
    `장면 ${scenes.length}개를 시간 순(왼쪽 위부터)으로 이어 붙인 이미지를 같이 첨부했습니다. 바뀐 자리만 잘랐고, 분홍 테두리는 앞 장면과 달라진 자리입니다.`,
    ...[...entries, ...flashes.slice(0, 8).map((i) => ({ at: frames[i].at, kind: "page" as const, text: "잠깐 바뀌었다가 앞 모습으로 돌아옴" }))]
      .sort((a, b) => a.at - b.at)
      .slice(0, 40)
      .map((e) => `${time(e.at)} ${e.text}`),
  ].join("\n");
  return { png: sheet.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""), scenes: scenes.length, shifts: shifts.length, seconds, log };
}
