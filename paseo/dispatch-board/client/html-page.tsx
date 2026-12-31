import { useRpc, type PluginClientContext, type PluginFilePanelProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, ScrollView, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import { z } from "zod";
import { readHtmlFile } from "../shared/html-file";
import { fileName } from "../shared/paths";
import { IconButton } from "./ask-dock";
import { Button, font, SPACE } from "./ui";
import { reportUse } from "./web";

/*
 * 휴대폰 앱에서 HTML 파일을 여는 화면. 데스크톱은 file-preview 가 로컬 서버를 iframe 으로 열지만 휴대폰에는 iframe 이 없고,
 * Paseo 내장 미리보기는 따로 있는 이미지·CSS 를 읽지 못한다. 채팅 카드처럼 자산을 실은 HTML 을 HtmlFrame 에 그린다.
 */

let openFile: ((workspaceId: string, path: string) => void) | null = null;

/** HTML 파일을 탭으로 연다. 데스크톱은 파일 탭(보통 file-preview), 휴대폰은 파일을 열 방식을 묻지 않게 이 화면을 바로 연다. */
export function openHtmlFile(workspaceId: string, path: string) {
  openFile?.(workspaceId, path);
}

/**
 * 앱에서는 화면 어디서든 오른쪽으로 끌면 사이드바가 열려, 확대한 페이지를 옮길 수 없다. Paseo 는 가로 스크롤 영역에서 시작한 손짓에는 열지 않으므로
 * 움직이지 않는 가로 스크롤로 감싼다. 배율에 따라 감싸고 풀면 WebView 가 다시 떠, 늘 감싸 둔다(사이드바는 왼쪽 위 단추와 위쪽 막대에서 연다).
 */
function KeepTouches({ children }: { children: ReactNode }) {
  return (
    <ScrollView horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ width: "100%", height: "100%" }}>
      <View style={{ flex: 1 }}>{children}</View>
    </ScrollView>
  );
}

/** 확대 배율. 1 은 화면 폭에 맞춘 크기다. */
const MAX_ZOOM = 8;
const STEP = 1.5;

/**
 * 폭 맞춤과 확대. Paseo 의 휴대폰 WebView 는 두 손가락 확대가 꺼져 있어 페이지 안에서 한다.
 * 페이지가 프레임보다 넓으면 줄여 폭에 맞추고, 확대할 때는 배치 폭을 고정해 글이 다시 흐르지 않고 이미지까지 커진다.
 * 벌리는 동안에는 transform 으로만 키우고 손을 떼면 zoom 으로 바꾼다(움직일 때마다 배치를 다시 하지 않게).
 */
const PAGE_VIEW = `<style>html{touch-action:pan-x pan-y}</style><script>(()=>{
const r=document.documentElement,post=m=>parent.postMessage({pageView:m},"*");
let w=0,layout=0,fit=1,k=1,timer=0;
const lay=()=>{const z=fit*k;r.style.zoom=z===1?"":String(z);r.style.width=z===1?"":layout+"px";r.style.overflowX=k>1?"auto":""};
const measure=()=>{r.style.zoom=r.style.width=r.style.overflowX="";w=r.clientWidth;layout=Math.max(w,r.scrollWidth);fit=layout>w+1?w/layout:1;lay()};
const save=()=>{clearTimeout(timer);timer=setTimeout(()=>post({k,x:scrollX/k,y:scrollY/k}),150)};
const to=(next,x,y,fromX,fromY)=>{next=Math.min(${MAX_ZOOM},Math.max(1,next));if(next<1.05)next=1;
const px=(scrollX+(fromX??x))/k,py=(scrollY+(fromY??y))/k;k=next;lay();scrollTo(px*k-x,py*k-y);save()};
const refit=()=>{if(!r.clientWidth||r.clientWidth===w)return;const x=scrollX/r.scrollWidth,y=scrollY/r.scrollHeight;measure();scrollTo(x*r.scrollWidth,y*r.scrollHeight)};
addEventListener("load",()=>{measure();post("ready")});addEventListener("resize",refit);
if(document.fonts)document.fonts.ready.then(()=>{if(k===1&&w)measure()});
addEventListener("scroll",save,{passive:true});
// 탭을 누르거나 늦게 그려져 페이지가 더 넓어지면 다시 맞춘다.
const wider=()=>{if(k===1&&w&&r.scrollWidth>r.clientWidth+1)measure()};
addEventListener("click",()=>setTimeout(wider,60));setTimeout(wider,1200);
addEventListener("message",e=>{const m=e.data&&e.data.pageView;if(!m)return;if(m.by!==undefined)to(m.by*k,innerWidth/2,innerHeight/3);else if(m.k){k=m.k;lay();scrollTo(m.x*k,m.y*k);save()}});
let pinch=null,tap=null;
const mid=t=>({x:(t[0].clientX+t[1].clientX)/2,y:(t[0].clientY+t[1].clientY)/2,d:Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY)});
addEventListener("touchstart",e=>{if(e.touches.length!==2)return;const m=mid(e.touches);pinch={...m,now:m,k:k};tap=null;
const z=fit*k;r.style.transformOrigin=(scrollX+m.x)/z+"px "+(scrollY+m.y)/z+"px";e.preventDefault()},{capture:true,passive:false});
addEventListener("touchmove",e=>{if(!pinch||e.touches.length!==2)return;e.preventDefault();const m=mid(e.touches),z=fit*k;pinch.now=m;
pinch.k=Math.min(${MAX_ZOOM},Math.max(1,k*m.d/pinch.d));r.style.transform="translate("+(m.x-pinch.x)/z+"px,"+(m.y-pinch.y)/z+"px) scale("+pinch.k/k+")"},{capture:true,passive:false});
const end=e=>{if(pinch){if(e.touches.length>1)return;const p=pinch;pinch=null;r.style.transform=r.style.transformOrigin="";to(p.k,p.now.x,p.now.y,p.x,p.y);return}
if(e.type!=="touchend"||e.touches.length||e.target.closest&&e.target.closest("a,button,input,textarea,select,summary,label,[role=button],[onclick]"))return;
const t=e.changedTouches[0],was=tap;tap={x:t.clientX,y:t.clientY,at:Date.now()};
if(was&&tap.at-was.at<300&&Math.hypot(tap.x-was.x,tap.y-was.y)<30){tap=null;e.preventDefault();to(k>1?1:2.5,t.clientX,t.clientY)}};
addEventListener("touchend",end,{capture:true,passive:false});addEventListener("touchcancel",end,true);
})()</script>`;

type PageView = { k: number; x: number; y: number };

export function HtmlPage({ path, theme, watch, revision = 0 }: { path: string; theme: PluginTheme; watch?: PluginFilePanelProps["file"]["watch"]; revision?: number }) {
  const read = useRpc(readHtmlFile);
  const query = useQuery({ queryKey: ["html-page", path], queryFn: () => read({ path }), refetchOnMount: "always", retry: false });
  const frame = useRef<HtmlFrameHandle>(null);
  /** 마지막으로 보던 배율과 자리. 파일이 바뀌거나 앱이 화면을 다시 띄워도 그 자리에서 이어 본다. */
  const view = useRef<PageView | null>(null);
  const [zoom, setZoom] = useState(1);
  const { refetch } = query;

  useEffect(() => reportUse("dispatch-board", "html-page"), []);
  useEffect(() => watch?.(() => void refetch()), [watch, refetch]);
  // 열려 있는 탭을 카드에서 다시 열면 그 사이 고친 파일을 읽는다.
  useEffect(() => {
    if (revision) void refetch();
  }, [revision, refetch]);

  const source = query.data?.html;
  const html = useMemo(() => (source === undefined ? null : source + PAGE_VIEW), [source]);
  const onMessage = (raw: unknown) => {
    const message = (raw as { pageView?: "ready" | PageView } | null)?.pageView;
    if (!message) return;
    if (message === "ready") {
      if (view.current) frame.current?.postMessage({ pageView: view.current });
      return;
    }
    view.current = message;
    setZoom(message.k);
  };
  const by = (factor: number) => frame.current?.postMessage({ pageView: { by: factor } });
  const muted = { color: theme.colors.foregroundMuted, fontSize: font(theme).meta };

  if (html === null) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[3], padding: SPACE[4] }}>
        <Text style={muted}>{query.error ? `페이지를 읽지 못했습니다: ${(query.error as Error).message}` : "읽는 중…"}</Text>
        {query.error ? <Button theme={theme} compact label="다시 읽기" onPress={() => void refetch()} /> : null}
      </View>
    );
  }
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: SPACE[3], paddingRight: SPACE[1], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Text numberOfLines={1} style={{ flex: 1, ...muted }}>
          {query.data?.missing ? `이미지·파일 ${query.data.missing}개를 찾지 못함` : "두 손가락으로 확대"}
        </Text>
        <IconButton theme={theme} compact name="Minus" label="작게" onPress={() => by(1 / STEP)} />
        <Button theme={theme} compact size="sm" variant="ghost" label={zoom === 1 ? "폭 맞춤" : `${Math.round(zoom * 100)}%`} accessibilityLabel="화면 폭에 맞추기" onPress={() => by(0)} />
        <IconButton theme={theme} compact name="Plus" label="크게" onPress={() => by(STEP)} />
        <IconButton theme={theme} compact name="RotateCw" label="다시 읽기" onPress={() => void refetch()} />
      </View>
      <View style={{ flex: 1, minHeight: 0, backgroundColor: "#fff" }}>
        <KeepTouches>
          <HtmlFrame ref={frame} html={html} fill onMessage={onMessage} />
        </KeepTouches>
      </View>
    </View>
  );
}

const PANEL = "html-page";
const panelParams = z.object({ path: z.string() });

function HtmlPagePanel({ params, revision, theme, tab }: PluginWorkspacePanelProps<z.infer<typeof panelParams>>) {
  const { setTitle } = tab;
  useEffect(() => setTitle(fileName(params.path)), [setTitle, params.path]);
  return <HtmlPage key={params.path} path={params.path} theme={theme} revision={revision} />;
}

function HtmlFilePanel({ file, theme }: PluginFilePanelProps) {
  const watch = useCallback<typeof file.watch>((listener) => file.watch(listener), [file]);
  return <HtmlPage path={file.path} theme={theme} watch={watch} />;
}

export function registerHtmlPage(client: PluginClientContext) {
  if (Platform.OS === "web") {
    openFile = (workspaceId, path) => void client.workspaceLayout(workspaceId).open({ panelId: "paseo/file", params: { path } });
    return () => void (openFile = null);
  }
  openFile = (workspaceId, path) => void client.workspaceLayout(workspaceId).open({ panelId: PANEL, params: { path } });
  const removePanel = client.addWorkspacePanel({ id: PANEL, title: "HTML 보기", icon: "Globe", params: panelParams, identity: (p) => p.path, Component: HtmlPagePanel });
  // 채팅 글의 파일 경로를 누르면 Paseo 가 파일 탭을 열며 여는 방식을 묻는다. 이름으로 내장 「HTML」 과 구분되게 한다.
  const removeFilePanel = client.addFilePanel({ id: "html-file", title: "이미지까지 보기", icon: "Globe", files: { extensions: ["html", "htm"] }, Component: HtmlFilePanel });
  return () => {
    openFile = null;
    void removePanel();
    void removeFilePanel();
  };
}
