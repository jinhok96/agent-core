import { SYSTEM } from "./design-system";

/** 툴바 아이콘. lucide(0.536) 의 SVG 노드를 그대로 옮겼다. 네이티브 탭(DOM)과 스트림 뷰어(HTML 문자열)가 같이 쓴다. */
const NODES = {
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  forward: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  reload: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  stop: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  fit: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  tablet: '<rect width="16" height="20" x="4" y="2" rx="2" ry="2"/><line x1="12" x2="12.01" y1="18" y2="18"/>',
  phoneLandscape: '<rect width="20" height="14" x="2" y="5" rx="2" ry="2"/><path d="M18 12h.01"/>',
  tabletLandscape: '<rect width="20" height="16" x="2" y="4" rx="2" ry="2"/><line x1="18" x2="18" y1="12" y2="12.01"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  user: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  motion: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  capture: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  pick: '<path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/>',
  schemeAuto: '<path d="M12 2v2"/><path d="M14.837 16.385a6 6 0 1 1-7.223-7.222c.624-.147.97.66.715 1.248a4 4 0 0 0 5.26 5.259c.589-.255 1.396.09 1.248.715"/><path d="M16 12a4 4 0 0 0-4-4"/><path d="m19 5-1.256 1.256"/><path d="M20 12h2"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  dark: '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
  devtools: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"/>',
};
export type IconName = keyof typeof NODES;

export const icon = (name: IconName, size = 16) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NODES[name]}</svg>`;

/** 뷰포트 프리셋. 값은 "폭x높이"(fit 은 패널에 맞춤). */
export type Preset = { value: string; label: string; icon: IconName };
export const PRESET_GROUPS: { title: string; items: Preset[] }[] = [
  {
    title: "기기",
    items: [
      { value: "fit", label: "패널에 맞춤", icon: "fit" },
      { value: "390x844", label: "모바일 390×844", icon: "phone" },
      { value: "844x390", label: "모바일 가로 844×390", icon: "phoneLandscape" },
      { value: "768x1024", label: "태블릿 768×1024", icon: "tablet" },
      { value: "1024x768", label: "태블릿 가로 1024×768", icon: "tabletLandscape" },
      { value: "1280x800", label: "노트북 1280×800", icon: "monitor" },
      { value: "1440x900", label: "데스크톱 1440×900", icon: "monitor" },
      { value: "1920x1080", label: "FHD 1920×1080", icon: "monitor" },
    ],
  },
  ...(SYSTEM ? [{ title: `${SYSTEM.name} 반응형 기준`, items: SYSTEM.viewports }] : []),
];

/**
 * 툴바 CSS. 내장 브라우저 툴바와 같은 치수(36px 줄, 28px 버튼, 6px 모서리, 16px 아이콘)와
 * 호버(surface2 배경)·눌림·비활성(0.45)·켜짐(accent 20% 배경과 accent 아이콘) 상태를 쓴다.
 * 색은 --ab-bg·--ab-fg·--ab-muted·--ab-line·--ab-field·--ab-hover·--ab-accent 변수로 받는다.
 */
export const TOOLBAR_CSS = `
.abx-bar{height:36px;flex:0 0 36px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 8px;border-bottom:1px solid var(--ab-line);background:var(--ab-bg);user-select:none}
.abx-grp{display:flex;align-items:center;gap:4px;flex-shrink:0}
.abx-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:2px;min-width:28px;height:28px;padding:0 6px;box-sizing:border-box;border:0;border-radius:6px;background:transparent;color:var(--ab-muted);cursor:pointer;transition:background-color .12s,color .12s}
.abx-btn svg{flex-shrink:0;display:block}
.abx-btn:hover,.abx-btn[aria-expanded="true"]{background:var(--ab-hover);color:var(--ab-fg)}
.abx-btn:active{background:color-mix(in srgb,var(--ab-hover) 70%,var(--ab-fg) 10%)}
.abx-btn:focus-visible{outline:2px solid var(--ab-accent);outline-offset:-2px}
.abx-btn:disabled{opacity:.45;cursor:default;background:transparent;color:var(--ab-muted)}
.abx-btn.on{background:var(--ab-accent);color:var(--ab-accent-fg)}
.abx-btn.on:hover{background:color-mix(in srgb,var(--ab-accent) 85%,var(--ab-fg));color:var(--ab-accent-fg)}
.abx-btn[data-tip]:hover::after{content:attr(data-tip);position:absolute;top:calc(100% + 8px);left:50%;transform:translateX(-50%);z-index:30;padding:4px 8px;border-radius:6px;border:1px solid var(--ab-line);background:var(--ab-field);color:var(--ab-fg);font:500 12px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap;pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,.18)}
.abx-grp:last-child .abx-btn[data-tip]:last-child:hover::after{left:auto;right:0;transform:none}
.abx-btn[aria-expanded="true"]::after{display:none}
.abx-url{flex:1;min-width:0;height:28px;box-sizing:border-box;padding:0 8px;border:1px solid var(--ab-line);border-radius:6px;background:var(--ab-field);color:var(--ab-fg);font:14px/1 -apple-system,BlinkMacSystemFont,sans-serif;outline:none;transition:border-color .12s,box-shadow .12s}
.abx-url:hover{border-color:color-mix(in srgb,var(--ab-line) 50%,var(--ab-muted))}
.abx-url:focus{border-color:var(--ab-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--ab-accent) 25%,transparent)}
.abx-url::placeholder{color:var(--ab-muted)}
.abx-menu{position:absolute;z-index:40;min-width:200px;max-height:360px;overflow:auto;padding:4px;box-sizing:border-box;border:1px solid var(--ab-line);border-radius:8px;background:var(--ab-field);color:var(--ab-fg);box-shadow:0 8px 24px rgba(0,0,0,.22);font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif}
.abx-menu-title{padding:6px 8px 4px;color:var(--ab-muted);font-size:11px;font-weight:600}
.abx-menu-sep{height:1px;margin:4px 0;background:var(--ab-line)}
.abx-item{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;box-sizing:border-box;border:0;border-radius:6px;background:transparent;color:var(--ab-fg);font:inherit;text-align:left;cursor:pointer}
.abx-item svg{color:var(--ab-muted);flex-shrink:0}
.abx-item:hover,.abx-item:focus-visible{background:var(--ab-hover);outline:none}
.abx-item span:not(.abx-check):not(.abx-dot){flex:1;white-space:nowrap}
.abx-check{display:flex;margin-left:12px}
.abx-item .abx-check{visibility:hidden;color:var(--ab-accent)}
.abx-item[aria-checked="true"] .abx-check{visibility:visible}
.abx-profile{max-width:160px;gap:6px;padding:0 8px;flex-shrink:0}
.abx-profile span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:500 12px/1 -apple-system,BlinkMacSystemFont,sans-serif}
.abx-dot{width:10px;height:10px;border-radius:50%;flex-shrink:0;margin:0 3px}
.abx-new{display:flex;align-items:center;gap:8px;height:30px;padding:0 8px;color:var(--ab-muted)}
.abx-new input{flex:1;min-width:0;height:24px;padding:0 6px;border:1px solid var(--ab-line);border-radius:6px;background:var(--ab-bg);color:var(--ab-fg);font:inherit;outline:none}
.abx-new input:focus{border-color:var(--ab-accent)}
`;

/** 프리셋 드롭다운 메뉴 HTML. 항목은 data-preset 에 값을 둔다. */
export const presetMenuHtml = () =>
  PRESET_GROUPS.map(
    (g, i) =>
      (i ? '<div class="abx-menu-sep"></div>' : "") +
      `<div class="abx-menu-title">${g.title}</div>` +
      g.items
        .map((p) => `<button class="abx-item" role="menuitemradio" data-preset="${p.value}">${icon(p.icon)}<span>${p.label}</span><span class="abx-check">${icon("check", 14)}</span></button>`)
        .join(""),
  ).join("");

/** 값에 맞는 프리셋 아이콘(같은 값이 두 그룹에 있으면 앞의 것). */
export const presetIcon = (value: string): IconName =>
  PRESET_GROUPS.flatMap((g) => g.items).find((p) => p.value === value)?.icon ?? "fit";
