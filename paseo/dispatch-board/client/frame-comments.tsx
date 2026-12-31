import type { PluginTheme } from "@getpaseo/plugin";
import { useComposers, type PluginComposerSelector } from "@getpaseo/plugin/client";
import type { HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import { Pressable, Text, View } from "react-native";
import { Button, font, Icon, RADIUS, SPACE } from "./ui";

/*
 * HtmlFrame 화면 위 코멘트. 코멘트 모드를 켜고 프레임 안 요소를 누르면 프레임 안에 입력칸이 뜨고,
 * 적어서 「추가」하면 부트스트랩 스크립트(COMMENT_SCRIPT)가 CSS 선택자·텍스트·좌표를 postMessage 로 보낸다.
 * 모은 코멘트는 「이 화면 코멘트 N건」 글로 세션 작성창에 넣는다. 결과물 HTML 카드·ui-diff 리포트·전후 비교가 함께 쓴다.
 */

const TAG = "paseoComment";
const PIN = "#2f80ed";

/** 프레임이 보내는 코멘트 한 건. fx·fy 는 누른 점의 요소 안 비율(핀 위치), point 는 data-paseo-size 단위 좌표(스크린숏 px). */
export interface FrameComment {
  comment: string;
  selector: string;
  tag: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fx: number;
  fy: number;
  label?: string;
  point?: [number, number];
  /** 끌어 옮긴 거리(CSS px, 오른쪽·아래가 +). 옮긴 코멘트에만 있고, 이때 x·y 는 옮기기 전 위치다. */
  dx?: number;
  dy?: number;
}

/**
 * 프레임 HTML 끝에 붙이는 스크립트. 부모가 {paseoComment:"state", on, pins} 를 보내면 모드와 번호 핀을 맞추고,
 * 켜져 있을 때 누른 요소의 정보를 {paseoComment:"add", …} 로 보낸다. 다시 뜨면 "ready" 를 보내 상태를 받는다.
 * 페이지 요소에 `data-paseo-label`(이름)·`data-paseo-size`("W,H")가 있으면 누른 점을 그 단위 좌표로도 보낸다.
 * 켜져 있을 때 요소를 끌면 프레임 사본에서만 CSS translate 로 옮기고, 놓으면 입력칸을 띄워 dx·dy 를 함께 보낸다(메모는 비워도 됨).
 * 옮긴 양은 핀 목록의 dx·dy 로 다시 받아 적용하므로 코멘트를 지우면 되돌아간다. Space 를 누르고 있으면 원래 위치를 보여 준다.
 * 폭에 맞춰 줄인 페이지(html zoom)에서는 핀·입력칸을 그만큼 되키우고, 위치·크기는 줄이기 전 px 로 보낸다.
 */
export const COMMENT_SCRIPT = `<script>(()=>{try{
const T="${TAG}",A="${PIN}";let on=false,pins=[],pop=null,raf=0,drag=null,pend=null,skip=false,peek=false;
const moved=new Map(),offs=new Map();
const mk=(t,css,txt)=>{const e=document.createElement(t);if(css)e.style.cssText=css;if(txt)e.textContent=txt;return e};
const ui=mk("div","position:fixed;inset:0;pointer-events:none;z-index:2147483647;font:13px/1.4 -apple-system,system-ui,sans-serif;color:#1f2328");
ui.setAttribute("data-paseo-comment","");
const box=mk("div","position:fixed;display:none;border:2px solid "+A+";background:rgba(47,128,237,.08);border-radius:2px");
const css=mk("style","",'html[data-paseo-commenting] *{cursor:crosshair!important}[data-paseo-comment] textarea,[data-paseo-comment] button{cursor:auto!important}');
ui.append(box,css);
const mount=()=>{if(!ui.isConnected)document.documentElement.append(ui)};
const mine=el=>el&&el.closest&&el.closest("[data-paseo-comment]");
const q=s=>{try{return document.querySelector(s)}catch{return null}};
const part=el=>{if(el.id&&document.querySelectorAll("#"+CSS.escape(el.id)).length===1)return"#"+CSS.escape(el.id);
let s=el.tagName.toLowerCase();const cls=[...el.classList].filter(c=>/^[a-zA-Z_-][\\w-]*$/.test(c)).slice(0,2);if(cls.length)s+="."+cls.join(".");
const p=el.parentElement;if(p){const same=[...p.children].filter(c=>c.tagName===el.tagName);if(same.length>1)s+=":nth-of-type("+(same.indexOf(el)+1)+")"}return s};
const selectorOf=el=>{const out=[];for(let e=el;e&&e.nodeType===1&&e!==document.documentElement;e=e.parentElement){const p=part(e);out.unshift(p);if(p[0]==="#"||e===document.body)break}return out.join(" > ")};
const zoomed=()=>parseFloat(document.documentElement.style.zoom)||1;
const draw=()=>{raf=0;ui.style.zoom=String(1/zoomed());for(const p of pins){const el=q(p.selector),r=el&&el.getBoundingClientRect();
if(!r||!r.width&&!r.height){p.dot.style.display="none";continue}
Object.assign(p.dot.style,{display:"flex",left:Math.max(0,r.left+p.fx*r.width-10)+"px",top:Math.max(0,r.top+p.fy*r.height-10)+"px"})}};
const later=()=>{if(!raf)raf=requestAnimationFrame(draw)};
const setT=(el,x,y)=>{if(!moved.has(el))moved.set(el,el.style.translate);el.style.translate=peek?moved.get(el):x+"px "+y+"px"};
const unT=el=>{const o=offs.get(el);if(o)setT(el,o[0],o[1]);else if(moved.has(el)){el.style.translate=moved.get(el);moved.delete(el)}};
const applyMoves=()=>{for(const[el,o]of moved)el.style.translate=o;moved.clear();offs.clear();
for(const p of pins){if(!p.dx&&!p.dy)continue;const el=q(p.selector);if(!el)continue;const o=offs.get(el)||[0,0];offs.set(el,[o[0]+p.dx,o[1]+p.dy])}
for(const[el,[x,y]]of offs)setT(el,x,y);if(pend)setT(pend.el,pend.x,pend.y)};
const setPeek=v=>{if(peek===v)return;peek=v;for(const[el,[x,y]]of offs)setT(el,x,y);if(pend)setT(pend.el,pend.x,pend.y);later()};
const dragTarget=el=>{if(el.closest("[data-paseo-label]"))return null;for(let e=el;e&&e!==document.body&&e!==document.documentElement;e=e.parentElement)if(getComputedStyle(e).display!=="inline")return e;return null};
const close=()=>{if(pop){pop.remove();pop=null}if(pend){const el=pend.el;pend=null;unT(el);later()}};
const setOn=v=>{on=v;if(on)document.documentElement.setAttribute("data-paseo-commenting","");else{document.documentElement.removeAttribute("data-paseo-commenting");box.style.display="none";close();drag=null;setPeek(false)}};
const setPins=list=>{for(const p of pins)p.dot.remove();pins=(list||[]).map(p=>{const dot=mk("div","position:fixed;display:none;width:20px;height:20px;border-radius:10px;background:"+A+";color:#fff;font-size:11px;font-weight:600;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,.4)",String(p.n));ui.append(dot);return{...p,dot}});applyMoves();later()};
const pick=(el,e,mv)=>{if(!mv)close();ui.style.zoom=String(1/zoomed());const z=zoomed(),r=el.getBoundingClientRect(),ox=mv?pend.x:0,oy=mv?pend.y:0;
const info={selector:selectorOf(el),tag:el.tagName.toLowerCase(),text:(el.innerText||el.textContent||el.getAttribute("alt")||el.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,120),
x:Math.round((r.left+scrollX)/z-ox),y:Math.round((r.top+scrollY)/z-oy),w:Math.round(r.width/z),h:Math.round(r.height/z),fx:r.width?Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)):0,fy:r.height?Math.min(1,Math.max(0,(e.clientY-r.top)/r.height)):0};
if(mv){info.dx=mv.dx;info.dy=mv.dy}
const lab=el.closest("[data-paseo-label]");if(lab){info.label=lab.getAttribute("data-paseo-label");const sz=(lab.getAttribute("data-paseo-size")||"").split(",").map(Number),lr=lab.getBoundingClientRect();
if(sz[0]&&sz[1]&&lr.width&&lr.height)info.point=[Math.round((e.clientX-lr.left)/lr.width*sz[0]),Math.round((e.clientY-lr.top)/lr.height*sz[1])]}
const W=Math.min(280,innerWidth-16);pop=mk("div","position:fixed;pointer-events:auto;width:"+W+"px;padding:8px;background:#fff;border:1px solid #d0d7de;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:6px;box-sizing:border-box");
const what=mk("div","color:#59636e;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis",(mv?"옮김 "+mv.dx+","+mv.dy+" · ":"")+(info.label?info.label+" · ":"")+info.tag+(info.text?" · "+info.text:""));
const ta=mk("textarea","width:100%;box-sizing:border-box;min-height:56px;resize:vertical;font:inherit;padding:6px;border:1px solid #d0d7de;border-radius:6px;outline-color:"+A);ta.placeholder=mv?"메모 (선택 · Enter 추가 · 취소하면 되돌림)":"코멘트 (Enter 추가 · Shift+Enter 줄바꿈)";
const row=mk("div","display:flex;justify-content:flex-end;gap:6px");
const btn=(t,primary)=>mk("button","font:inherit;font-size:12px;padding:4px 10px;border-radius:999px;border:1px solid "+(primary?A:"#d0d7de")+";background:"+(primary?A:"#fff")+";color:"+(primary?"#fff":"#1f2328"),t);
const cancel=btn("취소"),add=btn("추가",true);row.append(cancel,add);pop.append(what,ta,row);ui.append(pop);
const H=pop.offsetHeight;let top=r.bottom+6;if(top+H>innerHeight-4)top=r.top-H-6;if(top<4)top=Math.max(4,Math.min(e.clientY+8,innerHeight-H-4));
pop.style.left=Math.max(8,Math.min(e.clientX-W/2,innerWidth-W-8))+"px";pop.style.top=top+"px";
const submit=()=>{const c=ta.value.trim();if(!c&&!mv)return ta.focus();parent.postMessage({[T]:"add",...info,comment:c},"*");pend=null;close()};
cancel.onclick=close;add.onclick=submit;
ta.addEventListener("keydown",k=>{if(k.key==="Escape")close();else if(k.key==="Enter"&&!k.shiftKey&&!k.isComposing){k.preventDefault();submit()}});
ta.focus()};
const block=e=>{if(!on||mine(e.target))return;e.stopPropagation();if(e.type==="mousedown"||e.type==="click")e.preventDefault();
if(e.type==="pointerdown"){skip=false;drag=e.button===0&&e.target.nodeType===1?{el:e.target,x:e.clientX,y:e.clientY,go:false}:null}
else if(e.type==="pointerup"&&drag){const d=drag;drag=null;if(d.go&&pend){skip=true;pick(d.t,e,{dx:Math.round(pend.x-d.bx),dy:Math.round(pend.y-d.by)})}}
else if(e.type==="click"&&e.target.nodeType===1){if(skip)skip=false;else pick(e.target,e)}};
for(const t of["pointerdown","mousedown","pointerup","mouseup","click","dblclick"])addEventListener(t,block,true);
addEventListener("pointermove",e=>{if(!drag)return;if(!e.buttons){drag=null;return}const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
if(!drag.go){if(Math.hypot(dx,dy)<4)return;const el=dragTarget(drag.el);if(!el){drag=null;return}close();const o=offs.get(el)||[0,0];Object.assign(drag,{go:true,t:el,bx:o[0],by:o[1]});box.style.display="none"}
pend={el:drag.t,x:drag.bx+dx/zoomed(),y:drag.by+dy/zoomed()};setT(pend.el,pend.x,pend.y);later()},true);
addEventListener("mousemove",e=>{if(!on||pop||(drag&&drag.go)||mine(e.target)||e.target.nodeType!==1){box.style.display="none";return}
const r=e.target.getBoundingClientRect();Object.assign(box.style,{display:"block",left:r.left+"px",top:r.top+"px",width:r.width+"px",height:r.height+"px"})},true);
document.addEventListener("mouseleave",()=>{box.style.display="none"});
const typing=el=>el&&(el.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
addEventListener("keydown",e=>{if(e.key==="Escape"&&pop)close();else if(e.key===" "&&on&&!typing(e.target)&&(offs.size||pend)){e.preventDefault();setPeek(true)}},true);
addEventListener("keyup",e=>{if(e.key===" ")setPeek(false)},true);
addEventListener("blur",()=>setPeek(false));
addEventListener("scroll",()=>{box.style.display="none";later()},{capture:true,passive:true});
addEventListener("resize",later);
addEventListener("message",e=>{const d=e.data;if(d&&d[T]==="state"){mount();setOn(!!d.on);setPins(d.pins)}else later()});
parent.postMessage({[T]:"ready"},"*");
}catch{}})()</script>`;

// 같은 화면을 카드와 탭이 함께 띄울 수 있어, 화면 키별 코멘트를 앱이 켜져 있는 동안 한 곳에 둔다.
type Entry = { on: boolean; items: readonly FrameComment[] };
const EMPTY: Entry = { on: false, items: [] };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const current = (key: string) => entries.get(key) ?? EMPTY;
/** 프레임 메시지는 렌더 사이에도 오므로, 렌더 때 읽은 값이 아니라 지금 값에 덧붙인다. */
function update(key: string, patch: (cur: Entry) => Partial<Entry>) {
  entries.set(key, { ...current(key), ...patch(current(key)) });
  for (const l of listeners) l();
}

export function formatComments(title: string, items: readonly FrameComment[]) {
  const lines = items.map((c, i) => {
    const where = [`\`${c.selector}\``, c.text ? `"${c.text}"` : c.tag, `위치 ${c.x},${c.y} 크기 ${c.w}×${c.h}`];
    if (c.dx || c.dy) where.push(`옮김 가로 ${c.dx ?? 0}px 세로 ${c.dy ?? 0}px`);
    if (c.point) where.push(`${c.label ?? "이미지"} 좌표 ${c.point[0]},${c.point[1]}`);
    else if (c.label) where.push(c.label);
    return `${i + 1}. ${(c.comment || "이 요소를 옮겼습니다.").replace(/\n/g, "\n   ")}\n   요소: ${where.join(" · ")}`;
  });
  const head = [`이 화면 코멘트 ${items.length}건 — ${title}`];
  if (items.some((c) => c.dx || c.dy)) head.push("「옮김」은 화면 사본에서 요소를 끌어 옮긴 거리(CSS px, 오른쪽·아래가 +)이고, 위치는 옮기기 전 값입니다. 그 배치를 실제 레이아웃에 반영해 주세요.");
  return [...head, ...lines].join("\n");
}

/**
 * 프레임 하나의 코멘트 상태. `key` 는 화면(파일·결과 폴더) 하나를 가리키고, `title` 은 보낼 글 첫 줄에 들어간다.
 * 반환한 `onMessage` 를 HtmlFrame 의 onMessage 에서 먼저 불러 코멘트 메시지를 가로챈다(처리했으면 true).
 * 보낼 곳은 `agentId` 세션의 작성창이고, 모르면 지금 보고 있는 세션의 작성창이다.
 */
export function useFrameComments({ frame, key, title, agentId }: { frame: RefObject<HtmlFrameHandle | null>; key: string; title: string; agentId: string | null }) {
  const entry = useSyncExternalStore(subscribe, () => current(key));
  const selector = useMemo<PluginComposerSelector>(() => (agentId ? { agentId } : { focused: true }), [agentId]);
  const composer = useComposers(selector)[0] ?? null;
  const [error, setError] = useState<string | null>(null);
  const post = () => {
    const { on, items } = current(key);
    frame.current?.postMessage({ [TAG]: "state", on, pins: items.map((c, i) => ({ n: i + 1, selector: c.selector, fx: c.fx, fy: c.fy, dx: c.dx, dy: c.dy })) });
  };
  useEffect(post, [entry]);
  return {
    ...entry,
    error,
    canSend: composer !== null,
    onMessage(message: unknown) {
      const m = message as ({ [TAG]?: string } & FrameComment) | null;
      if (!m?.[TAG]) return false;
      if (m[TAG] === "ready") post();
      else if (m[TAG] === "add") {
        const { [TAG]: _, ...c } = m;
        update(key, (cur) => ({ items: [...cur.items, c] }));
      }
      return true;
    },
    toggle: () => update(key, (cur) => ({ on: !cur.on })),
    remove: (i: number) => update(key, (cur) => ({ items: cur.items.filter((_, j) => j !== i) })),
    clear: () => update(key, () => ({ items: [] })),
    send() {
      const { items } = current(key);
      if (!composer || !items.length) return;
      const text = formatComments(title, items);
      composer.setPrompt(composer.prompt.trim() ? `${composer.prompt.trimEnd()}\n\n${text}` : text);
      update(key, () => ({ on: false, items: [] }));
      setError(null);
      composer.focus().catch((e: unknown) => setError(`작성창에 넣었지만 포커스를 옮기지 못했습니다: ${e instanceof Error ? e.message : String(e)}`));
    },
  };
}

export type FrameComments = ReturnType<typeof useFrameComments>;

/** 코멘트 모드 토글·안내, 모은 코멘트 목록, 「작성창에 보내기」. 프레임 바로 아래에 둔다. */
export function CommentBar({ c, theme }: { c: FrameComments; theme: PluginTheme }) {
  const muted = theme.colors.foregroundMuted;
  const fs = font(theme);
  const n = c.items.length;
  const warn = c.error ?? (c.canSend ? null : "보낼 세션 작성창을 찾지 못했습니다.");
  const hint = warn ?? (c.on ? "요소를 눌러 코멘트를 적거나 끌어 옮기세요. 옮긴 뒤 Space 를 누르고 있으면 원래 화면을 봅니다." : n ? `코멘트 ${n}건이 모였습니다.` : "");
  return (
    <View style={{ gap: SPACE[2] }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[2] }}>
        <Button theme={theme} size="sm" variant={c.on ? "default" : "outline"} icon="MessageSquarePlus" label={c.on ? "코멘트 끝내기" : "코멘트"} onPress={c.toggle} />
        <Text style={{ flex: 1, minWidth: 120, color: warn ? theme.colors.statusWarning : muted, fontSize: fs.meta }}>{hint}</Text>
        {n ? (
          <>
            <Button theme={theme} size="sm" variant="ghost" label="비우기" onPress={c.clear} />
            <View pointerEvents={c.canSend ? "auto" : "none"} style={{ opacity: c.canSend ? 1 : 0.5 }}>
              <Button theme={theme} size="sm" variant={c.on ? "secondary" : "default"} icon="Send" label={`작성창에 보내기 (${n}건)`} onPress={c.send} />
            </View>
          </>
        ) : null}
      </View>
      {c.items.map((item, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] }}>
          <View style={{ width: 20, height: 20, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center", backgroundColor: PIN }}>
            <Text style={{ color: "#fff", fontSize: 11, fontWeight: "600" }}>{i + 1}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: item.comment ? theme.colors.foreground : muted, fontSize: fs.meta }}>{item.comment || "메모 없음"}</Text>
            <Text numberOfLines={1} style={{ color: muted, fontSize: fs.meta }}>
              {item.dx || item.dy ? `옮김 ${item.dx ?? 0},${item.dy ?? 0} · ` : ""}
              {item.label ? `${item.label} · ` : ""}
              {item.selector}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`코멘트 ${i + 1} 지우기`} onPress={() => c.remove(i)} style={{ padding: SPACE[1] }}>
            <Icon name="X" size={14} color={muted} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
