import { defineAttachmentSource, defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { SYSTEM } from "./design-system";
import { pageLook } from "./looks";

/** 워크스페이스마다 쓰는 agent-browser 세션 이름. 세션 이름은 글자·숫자·`-`·`_` 만 된다. */
export function workspaceSession(workspaceId: string) {
  return `paseo-${workspaceId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}`;
}

/** 이 데몬의 id 와, 설정에 적은 다른 기기에서 이 컴퓨터에 닿는 주소. */
export const getRemoteHost = defineRpc({
  name: "ab-browser.remote-host",
  input: z.object({}),
  output: z.object({ serverId: z.string(), address: z.string().nullable() }),
});

export const viewerUrl = defineRpc({
  name: "ab-browser.viewer",
  input: z.object({ workspaceId: z.string(), url: z.string().optional() }),
  /** url 은 뷰어를 서빙하는 127.0.0.1 주소. */
  output: z.object({ url: z.string(), session: z.string() }),
});

/**
 * 에이전트가 브라우저를 쓰면 그 워크스페이스에 브라우저 탭을 띄우라고 앱에 알린다.
 * blankUrl 이 있으면 네이티브 탭 요청이다: 앱이 그 워크스페이스 webview 를 (없으면 숨겨서) 이 빈 페이지로 띄우고
 * nativeAttached 로 알린다. reload 가 있으면 탭을 띄우지 않고 그 워크스페이스 webview 만 새로고침한다.
 * page 가 있으면 에이전트가 그 주소로 옮겼다는 알림이다: 다른 기기의 앱만 자기 webview 를 그 주소로 옮긴다.
 * view 가 있으면 그 워크스페이스 탭의 테마·뷰포트가 바뀌었다는 알림이다: 모든 앱이 자기 webview 에 똑같이 건다.
 * look 가 있으면 화면 위 시안이 떴거나(now) 걷혔다는(null) 알림이다.
 */
const agentPage = z.object({ url: z.string(), at: z.number() });
/** 데몬이 가진 탭 상태. 어느 기기에서 바꿔도 모든 앱이 같은 값을 쓴다. scheme 은 0 기본·1 라이트·2 다크. */
const tabView = z.object({ scheme: z.number().int().min(0).max(2).optional(), preset: z.string().optional() });
export type TabView = z.infer<typeof tabView>;
const lookEvent = z.object({ now: pageLook.nullable() });
export type LookEvent = z.infer<typeof lookEvent>;
export const showRequests = defineSubscription({
  name: "ab-browser.show",
  input: z.object({}),
  event: z.object({ serverId: z.string(), workspaceId: z.string(), blankUrl: z.string().optional(), reload: z.enum(["normal", "ignoreCache"]).optional(), page: agentPage.optional(), view: tabView.optional(), look: lookEvent.optional(), archived: z.boolean().optional() }),
});

/** 네이티브 탭(Paseo 앱이 디버깅 포트로 떠 있을 때 쓰는 webview)을 쓸 수 있는지. 없으면 스트림 뷰어를 쓴다. */
export const nativeInfo = defineRpc({
  name: "ab-browser.native",
  input: z.object({ workspaceId: z.string() }),
  /** needsPort 는 Windows 데몬에서 앱이 디버깅 포트 없이 떠 있다는 뜻이다(Mac 은 가드가 포트를 붙여 다시 연다). page 는 에이전트가 마지막으로 연 주소, tab 은 데몬 맥의 탭에 지금 떠 있는 주소. */
  output: z.object({ available: z.boolean(), needsPort: z.boolean().optional(), blankUrl: z.string().optional(), page: agentPage.optional(), tab: z.string().optional() }),
});

/** 데몬 맥의 localhost 포트가 열렸는지. 닫혀 있으면 열릴 때까지 최대 20초 기다렸다가 답한다(탭이 켜지는 개발 서버를 기다린다). */
export const waitPort = defineRpc({
  name: "ab-browser.wait-port",
  input: z.object({ port: z.number().int().min(1).max(65535) }),
  output: z.object({ open: z.boolean() }),
});

const componentOption = z.object({ name: z.string(), values: z.array(z.union([z.string(), z.number()])), def: z.string().optional() });
/** 컴포넌트가 받는 옵션 하나. values 가 비면 켜고 끄는 옵션이다. */
export type ComponentOption = z.infer<typeof componentOption>;
/** 고른 요소를 그린 컴포넌트(names, 안쪽부터) 중 옵션이 있는 첫 컴포넌트와 그 옵션. 워크스페이스 레포의 타입에서 읽는다. */
export const componentOptions = defineRpc({
  name: "ab-browser.component-options",
  input: z.object({ workspaceId: z.string(), names: z.array(z.string().regex(/^[A-Z]\w*$/)).max(5) }),
  output: z.object({ name: z.string().optional(), options: z.array(componentOption) }),
});

const iconShape = z.tuple([z.string(), z.record(z.string(), z.string())]);
/** 아이콘을 이루는 도형: [태그, 속성]. */
export type IconShape = z.infer<typeof iconShape>;
const pageIcon = z.object({ name: z.string(), shapes: z.array(iconShape), used: z.number().optional() });
/** lucide 아이콘. used 는 이 레포에서 쓰는 곳 수. */
export type PageIcon = z.infer<typeof pageIcon>;
/** 워크스페이스 레포가 쓰는 lucide-react 의 아이콘. 쓰는 것부터. */
export const pageIcons = defineRpc({
  name: "ab-browser.page-icons",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ icons: z.array(pageIcon) }),
});

/** since(ms) 뒤에 그 주소를 그리는 화면 코드가 바뀌었는지. 고친 턴이 끝났을 때만 새로 어긋난 것을 찾으려고 본다. */
export const screenEdited = defineRpc({
  name: "ab-browser.screen-edited",
  input: z.object({ workspaceId: z.string(), since: z.number(), url: z.string() }),
  output: z.object({ edited: z.boolean() }),
});

/** 탭 화면의 움직임을 녹화한다. 끝낼 때 바뀐 장면(JPEG base64, at 은 찍힌 시각)을 돌려준다. */
export const recordMotion = defineRpc({
  name: "ab-browser.record-motion",
  input: z.object({ workspaceId: z.string(), run: z.enum(["start", "stop"]) }),
  output: z.object({ frames: z.array(z.object({ at: z.number(), jpeg: z.string() })) }),
});

/** 탭 안 개발자도구 주소. */
export const nativeDevtools = defineRpc({
  name: "ab-browser.devtools",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ url: z.string() }),
});

/** 탭의 테마·뷰포트를 바꾼다. 데몬이 저장하고 showRequests 의 view 로 모든 앱에 알린다. */
export const setTabView = defineRpc({
  name: "ab-browser.set-view",
  input: z.object({ workspaceId: z.string(), view: tabView }),
  output: z.object({ ok: z.boolean() }),
});

/** 다른 기기의 탭이 쓴 연결과 로딩 시간. 느리다고 할 때 daemon.log 에서 보려고 남긴다(주소는 보내지 않는다). */
export const reportRoute = defineRpc({
  name: "ab-browser.report-route",
  input: z.object({ route: z.enum(["direct", "relay"]), probeMs: z.number().optional(), loadMs: z.number().optional() }),
  output: z.object({ ok: z.boolean() }),
});

/**
 * 데몬 맥 webview 의 상태를 서버에 알린다: 첫 주소(url)를 열 준비가 됨(ready, 서버가 연다)·문서가 바뀜(open)·다 뜸(done).
 * page 는 그 webview 의 빈 페이지 주소.
 * 돌려받은 CDP targetId 를 target 으로 다시 보내면, 서버만 다시 떠 주소를 잊었어도 이어진다.
 */
export const nativeAttached = defineRpc({
  name: "ab-browser.attached",
  input: z.object({ workspaceId: z.string(), page: z.string(), target: z.string().optional(), url: z.string().optional(), state: z.enum(["ready", "open", "done"]) }),
  output: z.object({ target: z.string().optional() }),
});

/** 데몬 맥 webview 의 테마(prefers-color-scheme) 흉내. page 가 있으면 그 주소의 webview 에 건다(첫 주소를 띄우기 전). */
export const nativeMedia = defineRpc({
  name: "ab-browser.media",
  input: z.object({ workspaceId: z.string(), scheme: z.enum(["light", "dark", "no-preference"]), page: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});

/** 데몬 맥 webview 의 기기 흉내(UA·터치). page 는 nativeMedia 와 같다. */
export const nativeDevice = defineRpc({
  name: "ab-browser.device",
  input: z.object({ workspaceId: z.string(), device: z.enum(["phone", "tablet", "none"]), page: z.string().optional() }),
  output: z.object({ ok: z.boolean() }),
});

const elementItem = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  url: z.string().url(),
  text: z.string(),
  resourceType: z.string(),
});
export type ElementItem = z.infer<typeof elementItem>;

/** 요소 선택(⌖)으로 고른 요소. 서버가 최근 것을 기억해 첨부 메뉴에서 다시 고를 수 있게 한다. */
export const recordElement = defineRpc({
  name: "ab-browser.record-element",
  input: z.object({ item: elementItem }),
  output: z.object({ ok: z.boolean() }),
});

export const searchElements = defineRpc({
  name: "ab-browser.search-elements",
  input: z.object({ query: z.string() }),
  output: z.object({ items: z.array(elementItem) }),
});

/** 작성창 첨부(참조 칩)로 붙는 브라우저 요소. 요소 선택이 바로 붙이고, 첨부 메뉴에서는 최근 고른 요소를 다시 고른다. */
export const elementSource = defineAttachmentSource({
  id: "browser-element",
  title: "브라우저 요소",
  icon: "MousePointerClick",
  pickerTitle: "최근 고른 브라우저 요소",
  searchPlaceholder: "요소·주소로 찾기",
  search: searchElements,
});

/**
 * 고른 요소를 사람이 알아볼 이름. 개발 서버의 React 페이지면 디자인 시스템 컴포넌트와 넘긴 옵션, 그것을 쓴 컴포넌트로 부르고
 * (`XxButton variant=ghost · TodoCard · 105×32`), 모르면 태그·클래스 그대로다. short 는 칩에 쓰는 짧은 이름.
 */
export function elementName(detail: string): { full: string; short: string } {
  const field = (key: string) => detail.split("\n").find((l) => l.startsWith(key + ": "))?.slice(key.length + 2) ?? "";
  const label = field("element") || "요소";
  // 칩 이름은 폭이 정해져 있어 Tailwind 클래스처럼 긴 이름은 태그·id·첫 클래스까지만 쓴다.
  const raw = label.split(" ")[0].replace(/^([^.]*\.[^.]*)\..*$/, "$1");
  const what = field("what");
  if (!what) return { full: label, short: raw };
  const [name, at] = what.split(" · ");
  return { full: [what, /\(([^()]*)\)$/.exec(label)?.[1]].filter(Boolean).join(" · "), short: SYSTEM && name.startsWith(SYSTEM.prefix) ? name.split(" ")[0] : (at ?? name) };
}

/** 요소 선택 결과 글(첫 줄 `[브라우저 요소] <주소>`, `element:`·`selector:` 줄)과 사용자 요청을 첨부 항목으로 바꾼다. n 은 페이지 핀과 같은 번호(칩 이름 앞과 글에 넣음), tuned 는 바로 조절한 속성 수(칩 제목 앞에 보임). */
export function elementItemOf(detail: string, note = "", n = 0, tuned = 0): ElementItem {
  const lines = detail.split("\n");
  const field = (key: string) => lines.find((l) => l.startsWith(key + ": "))?.slice(key.length + 2) ?? "";
  const page = lines[0]?.replace(/^\[브라우저 요소\]\s*/, "") ?? "";
  let url = "about:blank";
  try {
    url = new URL(page).href;
  } catch {}
  const first = note.split("\n")[0];
  const head = [note && `요청: ${note}`, n && `번호: ${n}`].filter(Boolean).join("\n");
  const tag = elementName(detail).short;
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    identifier: (n ? `${n} · ` : "") + (tag.length > 24 ? tag.slice(0, 24) + "…" : tag),
    title: note ? (tuned ? `조절 ${tuned} · ` : "") + (first.length > 60 ? first.slice(0, 60) + "…" : first) : field("selector") || tag,
    subtitle: url,
    url,
    text: head ? `${head}\n\n${detail}` : detail,
    resourceType: "browser-element",
  };
}

/** 작성창에 붙은 요소 첨부 다음에 쓸 번호. 첨부가 없으면 1. */
export function nextPickNumber(items: readonly { identifier: string }[]) {
  return Math.max(0, ...items.map((i) => Number(/^(\d+) · /.exec(i.identifier)?.[1] ?? 0))) + 1;
}

/** 영역 캡처·움직임 녹화에 붙이는 요청 칩. 이미지는 작성창에 따로 이미지 첨부로 붙는다. motion 은 움직임 기록 글이다. */
export function captureItemOf(note: string, page: string, size: string, motion?: string): ElementItem {
  let url = "about:blank";
  try {
    url = new URL(page).href;
  } catch {}
  const first = note.split("\n")[0];
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    identifier: motion ? "움직임" : "캡처",
    title: (first.length > 60 ? first.slice(0, 60) + "…" : first) || size,
    subtitle: url,
    url,
    text: (note ? `요청: ${note}\n\n` : "") + (motion ? `[브라우저 움직임] ${page || "(빈 페이지)"}\n${size}\n${motion}` : `[브라우저 캡처] ${page || "(빈 페이지)"}\n영역: ${size} (같이 첨부한 이미지)`),
    resourceType: "browser-capture",
  };
}

/** 화면 위 시안에서 고른 안을 세션에 보낸다. index 가 null 이면 고르지 않고 걷기만 한다. */
export const pickLook = defineRpc({
  name: "ab-browser.pick-look",
  input: z.object({ workspaceId: z.string(), id: z.string(), index: z.number().int().min(0).nullable(), note: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

/** 휴대폰 앱의 브라우저 탭: 그 워크스페이스 화면을 처음부터 끝까지 찍은 그림. width 가 있으면 그 폭으로 다시 맞춰 찍는다. 맥이 잠겨 있어도 된다. */
export const phoneShot = defineRpc({
  name: "ab-browser.phone-shot",
  input: z.object({ workspaceId: z.string(), width: z.number().int().min(280).max(1000).optional(), reload: z.boolean().optional() }),
  output: z.object({ id: z.number(), url: z.string(), width: z.number(), height: z.number(), cut: z.boolean(), tiles: z.array(z.object({ height: z.number(), webp: z.string() })), down: z.boolean().optional() }),
});
/** 그 그림(id)에서 누른 자리의 요소. up 은 그만큼 바깥 상자, outermost 는 더 넓힐 수 없다는 뜻. 그새 다시 찍었거나 찍은 뒤 화면이 바뀌어 찾지 못하면 null. */
export const phonePick = defineRpc({
  name: "ab-browser.phone-pick",
  input: z.object({ workspaceId: z.string(), id: z.number(), x: z.number(), y: z.number(), up: z.number().int().min(0).max(30) }),
  output: z.object({ picked: z.object({ detail: z.string(), outermost: z.boolean(), rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }) }).nullable() }),
});
/** 고른 요소와 요청을 세션에 요소 첨부가 붙은 메시지로 보낸다. */
export const phoneSend = defineRpc({
  name: "ab-browser.phone-send",
  input: z.object({ agentId: z.string(), detail: z.string().optional(), note: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});
