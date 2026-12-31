/*
 * 유령의 색과 표정. 색은 사이드바 점과 뜻이 같다: 초록은 내 차례, 파랑은 일하는 중, 빨강은 실패.
 */
export type Mood = "idle" | "busy" | "op" | "turn" | "back" | "mem" | "fail" | "merge" | "tired" | "sleep";

type Eyes = "open" | "wide" | "side" | "up" | "happy" | "shut" | "half" | "sad";
type Mouth = "smile" | "flat" | "grin" | "wavy" | "o";

/** [위쪽 색, 아래쪽 색, 눈, 입] */
export const LOOKS: Record<Mood, readonly [string, string, Eyes, Mouth]> = {
  idle: ["#f0ebff", "#b3a3f8", "open", "smile"],
  busy: ["#e0f0ff", "#74b0ff", "open", "flat"],
  op: ["#e0f0ff", "#74b0ff", "side", "flat"],
  turn: ["#dcfae6", "#5fd08a", "wide", "o"],
  back: ["#dcfae6", "#5fd08a", "happy", "grin"],
  mem: ["#fff5cf", "#f7c948", "up", "smile"],
  fail: ["#ffe4df", "#ff8577", "sad", "wavy"],
  merge: ["#ffe3f2", "#ff86c3", "happy", "grin"],
  tired: ["#e4e7ee", "#a0a8ba", "half", "wavy"],
  sleep: ["#d3d7fa", "#7f88dc", "shut", "flat"],
};

const INK = "#33295a";
const eye = (r: number, dx: number, dy: number, glint: number) =>
  [43, 73].map((x) => `<g class="blink"><circle cx="${x}" cy="57" r="${r}" fill="${INK}"/><circle cx="${x + dx}" cy="${57 + dy}" r="${glint}" fill="#fff"/></g>`).join("");
const lid = (bend: number, y: number) =>
  [38, 68].map((x) => `<path d="M${x} ${y}Q${x + 5} ${bend} ${x + 10} ${y}" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>`).join("");

const EYES: Record<Eyes, string> = {
  open: eye(4.6, 1.5, -1.8, 1.6),
  wide: eye(6, 1.8, -2.2, 2),
  side: eye(4.6, -2.4, 0, 1.6),
  up: eye(4.8, 1.5, -3, 1.6),
  happy: lid(51, 59),
  shut: lid(61, 57),
  half: lid(57, 57),
  sad: `${eye(4, 1, -1.5, 1.4)}<path d="M37 50l9 -4M79 50l-9 -4" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`,
};
const line = (d: string, fill = "none") => `<path d="${d}" fill="${fill}" stroke="${INK}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
const MOUTHS: Record<Mouth, string> = {
  smile: line("M53 66q5 5 10 0"),
  flat: line("M55 67h6"),
  grin: line("M52 65q6 12 12 0z", "#ff7f92"),
  wavy: line("M51 68q3.5 -5 7 0t7 0"),
  o: `<ellipse cx="58" cy="68" rx="3.4" ry="4.4" fill="${INK}"/>`,
};

const BODY = "M58 12C32 12 15 31 15 56V89C15 100 26 103 32 95C37 105 48 106 54 97C59 106 71 106 76 97C82 104 101 102 101 88V56C101 31 84 12 58 12Z";

/** 눈·입. 기분이 바뀔 때 이것만 갈아 끼운다. */
export function faceSvg(mood: Mood) {
  const [, , eyes, mouth] = LOOKS[mood];
  return EYES[eyes] + MOUTHS[mouth] + (mood === "fail" ? '<path class="tear" d="M76 63q4 6 0 8q-4 -2 0 -8z" fill="#6db8ff"/>' : "");
}

/** 유령 한 마리. 색은 속성으로 넣어 두어, 스타일을 쓰지 못하는 휴대폰 앱에서도 그대로 그려진다. */
export function ghostSvg(mood: Mood) {
  const [top, bottom] = LOOKS[mood];
  const lit = mood !== "tired" && mood !== "sleep";
  return `<svg viewBox="0 0 120 122" aria-hidden="true"><defs>
<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="50" y1="10" x2="66" y2="112"><stop class="a" offset=".1" stop-color="${top}"/><stop class="b" offset="1" stop-color="${bottom}"/></linearGradient>
<clipPath id="bd"><path d="${BODY}"/></clipPath>
<radialGradient id="lg"><stop offset="0" stop-color="#fff3c4" stop-opacity=".95"/><stop offset=".28" stop-color="#ffd566" stop-opacity=".6"/><stop offset=".62" stop-color="#ffb938" stop-opacity=".18"/><stop offset="1" stop-color="#ffb938" stop-opacity="0"/></radialGradient>
<radialGradient id="lc"><stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="#fff0b3"/><stop offset="1" stop-color="#ffcf57"/></radialGradient></defs>
<ellipse class="shd" cx="58" cy="119" rx="26" ry="3" fill="#000" fill-opacity=".2"/>
<g class="body"><g class="armL"><ellipse class="c2" cx="14" cy="67" rx="9" ry="7" fill="${bottom}"/></g>
<path class="sheet" d="${BODY}" fill="url(#g)"/>
<g clip-path="url(#bd)"><circle class="glow" cx="106" cy="86" r="42" fill="url(#lg)" opacity="${lit ? 1 : 0}"/></g>
<ellipse cx="40" cy="26" rx="10" ry="5" fill="#fff" opacity=".85"/><circle cx="26" cy="35" r="3" fill="#fff" opacity=".85"/>
<g class="k" transform="translate(-11.6 -11.4) scale(1.2)"><ellipse cx="34" cy="66" rx="6" ry="3.6" fill="#ff8fb4" opacity=".75"/><ellipse cx="82" cy="66" rx="6" ry="3.6" fill="#ff8fb4" opacity=".75"/><g class="face">${faceSvg(mood)}</g></g>
<g class="lan"><circle class="glow" cx="104" cy="86" r="36" fill="url(#lg)" opacity="${lit ? 1 : 0}"/><path d="M104 66v8" stroke="#6a5a9e" stroke-width="2.2" stroke-linecap="round"/><path d="M98.5 76Q104 70 109.5 76Z" fill="#6a5a9e"/><ellipse cx="104" cy="86" rx="8.5" ry="10" fill="#9086bd"/><ellipse class="lit" cx="104" cy="86" rx="8.5" ry="10" fill="url(#lc)" opacity="${lit ? 1 : 0}"/><path d="M99.5 96H108.5" stroke="#6a5a9e" stroke-width="2.6" stroke-linecap="round"/></g>
<ellipse class="c2" cx="101" cy="66" rx="9" ry="7" fill="${bottom}"/></g></svg>`;
}
