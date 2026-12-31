import { useAgent, useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { HTML_FILE_KIND, htmlFileCard, readHtmlFile, type HtmlFileCard } from "../shared/html-file";
import { fileName } from "../shared/paths";
import { COMMENT_SCRIPT, CommentBar, useFrameComments } from "./frame-comments";
import { ChatCard } from "./chat-card";
import { FIT_WIDTH } from "./design-pick";
import { openHtmlFile, registerHtmlPage } from "./html-page";
import { Button, controlHeight, font, Icon, RADIUS, SPACE } from "./ui";

/*
 * 세션 답변에 적힌 HTML 파일을 채팅 안에서 바로 보이는 카드로 그린다(행은 서버가 턴 끝에 붙인다, server/html-file.ts).
 * 접힌 상태는 내용 높이에 맞추되 COLLAPSED 까지만 보이고 안에서 스크롤한다. 펼치면 내용 전체 높이로 늘린다.
 */

const COLLAPSED = 480;
/** 휴대폰 앱에서는 카드 안 스크롤이 대화 스크롤과 다퉈 어느 쪽도 잘 안 움직인다. 손가락은 늘 대화를 넘기고 나머지는 크게 보기로 본다. */
const INNER_SCROLL = Platform.OS === "web";
/** 펼친 높이는 잰 내용 높이 그대로다. 이 값은 높이를 따라 늘어나는 페이지(100vh 등)가 끝없이 커지지 않게 막는 안전 상한이다. */
const EXPANDED_LIMIT = 60_000;

/** 파일 경로별 카드 안 스크롤 위치. 다른 탭에 다녀와 채팅이 다시 그려지면 카드 프레임도 새로 떠 맨 위로 가므로 여기 두었다가 돌려준다. 앱이 켜져 있는 동안만 둔다. */
const scrolls = new Map<string, unknown>();
const SCROLL_TAG = "paseoScroll";
/**
 * 카드 HTML 끝에 붙이는 스크롤 유지 스크립트(file-preview 의 SCROLL_KEEPER 와 같은 방식). 페이지와 안쪽 스크롤 영역의 위치를
 * postMessage 로 카드에 맡기고, 다시 뜨면 "ready" 를 보내 받아서 되살린다. 늦게 그려지는 내용을 위해 3초 동안 다시 맞추고,
 * 그 사이 사용자가 스크롤하면 멈춘다. 휠·키·포인터 입력 직후의 스크롤만 저장하고, 입력 없이 맨 위로 튄 스크롤(앱이 탭을 다시 보이며 되돌린 것)은 저장한 위치로 되돌린다.
 */
const SCROLL_KEEPER = `<script>(()=>{try{
const tag="${SCROLL_TAG}";let saved={},touched=false,input=0,held=false,restoring=false,hidden=false,until=0;
const pathOf=el=>{const p=[];for(;el&&el.parentElement&&el!==document.body;el=el.parentElement)p.unshift([].indexOf.call(el.parentElement.children,el));return el&&el.parentElement?p.join("."):""};
const find=p=>{if(!p)return document.scrollingElement;let el=document.body;for(const i of p.split("."))el=el&&el.children[+i];return el};
const each=f=>Object.entries(saved).every(([p,[x,y]])=>{const el=find(p);return !el||f(el,x,y)});
const restore=()=>each((el,x,y)=>{el.scrollLeft=x;el.scrollTop=y;return true});
for(const t of["wheel","keydown","pointerdown","touchstart"])addEventListener(t,()=>{restoring=false;touched=true;input=Date.now()},{capture:true,passive:true});
addEventListener("pointerdown",()=>{held=true},true);addEventListener("pointerup",()=>{held=false;input=Date.now()},true);
const tick=()=>{if(!restoring)return;restore();
if((document.readyState==="complete"&&each((el,x,y)=>Math.abs(el.scrollLeft-x)<2&&Math.abs(el.scrollTop-y)<2))||Date.now()>until)restoring=false;else requestAnimationFrame(tick)};
addEventListener("message",e=>{const d=e.data;if(!d||d[tag]!=="restore"||touched||!d.saved)return;
saved=d.saved;restoring=Object.keys(saved).length>0;until=Date.now()+3000;if(restoring)requestAnimationFrame(tick)});
parent.postMessage({[tag]:"ready"},"*");
addEventListener("scroll",e=>{if(restoring||hidden||innerHeight===0)return;const el=e.target===document?document.scrollingElement:e.target;
if(!el)return;const k=e.target===document?"":pathOf(el);
if(!held&&Date.now()-input>1500){const s=saved[k];if(s&&s[1]>0&&el.scrollTop<1){const put=()=>{el.scrollLeft=s[0];el.scrollTop=s[1]};put();requestAnimationFrame(put)}return}
saved[k]=[el.scrollLeft,el.scrollTop];parent.postMessage({[tag]:"save",saved},"*")},{capture:true,passive:true});
addEventListener("resize",()=>{if(innerHeight===0)hidden=true;else if(hidden){hidden=false;restore()}});
}catch{}})()</script>`;

function HtmlFileCardView({ item, theme, agentId }: PluginTimelineItemProps<HtmlFileCard>) {
  const { path, at } = item.data;
  const workspaceId = useAgent(agentId, (a) => a.workspaceId);
  const read = useRpc(readHtmlFile);
  const query = useQuery({ queryKey: ["html-file", path, at ?? 0], queryFn: () => read({ path }), staleTime: Infinity, retry: false });
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(0);
  const frame = useRef<HtmlFrameHandle>(null);
  const comments = useFrameComments({ frame, key: `html:${path}`, title: path, agentId });
  const onFrameMessage = (message: unknown) => {
    if (comments.onMessage(message)) return;
    const m = message as { [SCROLL_TAG]?: string; saved?: unknown } | null;
    if (m?.[SCROLL_TAG] === "save") scrolls.set(path, m.saved);
    else if (m?.[SCROLL_TAG] === "ready" && scrolls.has(path)) frame.current?.postMessage({ [SCROLL_TAG]: "restore", saved: scrolls.get(path) });
  };
  const muted = theme.colors.foregroundMuted;
  const name = fileName(path);
  return (
    <ChatCard
      theme={theme}
      icon="FileCode"
      title={name}
      right={
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
          {height > COLLAPSED ? <Button theme={theme} size="sm" variant="ghost" icon={expanded ? "ChevronUp" : "ChevronDown"} label={expanded ? "접기" : "펼치기"} onPress={() => setExpanded(!expanded)} /> : null}
          <Button theme={theme} size="sm" icon="PanelRight" label={Platform.OS === "web" ? "탭으로 열기" : "크게 보기"} onPress={() => workspaceId && openHtmlFile(workspaceId, path)} />
        </View>
      }
      note={query.data?.missing ? `이미지·파일 ${query.data.missing}개를 찾지 못했습니다.` : null}
    >
      {query.data ? (
        <View style={{ borderRadius: RADIUS.md, overflow: "hidden", backgroundColor: "#fff" }}>
          <HtmlFrame ref={frame} html={query.data.html + FIT_WIDTH + SCROLL_KEEPER + COMMENT_SCRIPT} onMessage={onFrameMessage} autoHeight={{ min: 120, max: expanded ? Math.min(Math.max(height, COLLAPSED), EXPANDED_LIMIT) : COLLAPSED }} scrollEnabled={INNER_SCROLL} onContentHeight={(e) => setHeight(e.height)} />
          {!INNER_SCROLL && !expanded && height > COLLAPSED ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => workspaceId && openHtmlFile(workspaceId, path)}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: SPACE[1.5], height: controlHeight(true), backgroundColor: theme.colors.surface2 }}
            >
              <Icon name="Maximize2" size={14} color={theme.colors.foreground} />
              <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>아래로 더 있음 · 크게 보기</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <Text style={{ color: muted, fontSize: font(theme).meta }}>{query.error ? (query.error as Error).message : "읽는 중…"}</Text>
      )}
      {query.data ? <CommentBar c={comments} theme={theme} /> : null}
    </ChatCard>
  );
}

export function registerHtmlFile(client: PluginClientContext) {
  const removePage = registerHtmlPage(client);
  const removeRenderer = client.addTimelineRenderer({ kind: HTML_FILE_KIND, version: 1, schema: htmlFileCard, Component: HtmlFileCardView });
  return () => {
    removePage();
    void removeRenderer();
  };
}
