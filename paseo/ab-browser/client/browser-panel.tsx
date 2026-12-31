import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useComposers, useRpc, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import { captureItemOf, elementItemOf, elementSource, nativeDevtools, nativeInfo, nextPickNumber, recordElement, viewerUrl } from "../shared/contracts";
import { isRemoteHost } from "./host-route";
import { type AgentPage, closeExtraTab, ELECTRON, ensureResident, followAgent, freshUrlRequest, pasteImageIntoFocused, type Picked, presentResident, removeClosed, sendFocused } from "./native-view";
import { mountFrame } from "./web";

declare const navigator: { clipboard?: { writeText(text: string): Promise<void> } };
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };

type Mode = { kind: "native"; blankUrl: string; page?: AgentPage } | { kind: "stream"; src: string; needsPort?: boolean };
/** Windows 에는 포트 없이 열린 앱을 다시 열어 주는 가드가 없어, 스트림으로 열리면 포트를 여는 방법을 알린다. 닫으면 다시 띄우지 않는다. */
const PORT_COMMAND = 'setx PASEO_ELECTRON_FLAGS "--remote-debugging-port=9333 --remote-allow-origins=paseo://app"';
const PORT_NOTICE_KEY = "ab-browser:port-notice-closed";
type Params = { url?: string; app?: string };

/*
 * agent-browser 브라우저 탭.
 * - Paseo 앱이 디버깅 포트(9333)로 떠 있으면 탭 안에 진짜 webview 를 붙이고 agent-browser 가 그 webview 에 붙는다(native-view).
 * - 아니면 플러그인 서버(127.0.0.1)가 띄운 스트림 뷰어 페이지를 iframe 으로 넣는다. agent-browser 스트림은 localhost 출처만 받아서
 *   앱 화면에서 바로 붙지 않고 뷰어 페이지를 거친다.
 */
export function BrowserPanel({ theme, host: daemon, workspaceId, params, revision }: PluginWorkspacePanelProps<Params>) {
  const fetchInfo = useRpc(nativeInfo);
  const devtools = useRpc(nativeDevtools);
  const fetchUrl = useRpc(viewerUrl);
  const record = useRpc(recordElement);
  const host = useRef<View>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<"open" | "copied" | "closed">("open");
  const nav = useRef<{ navigate(url: string, app?: string): void; keepPins(ids: string[], agents: readonly string[]): void; running(ids: readonly string[] | null): void; busy(now: boolean | null): void } | null>(null);
  // 요소 선택 결과를 넣을 입력창: 마지막으로 포커스된 세션 작성창.
  // 탭 제목을 누르거나 새로 연 뒤처럼 이 탭에 포커스가 있으면 옆 칸에 보이는 대화의 작성창에 넣는다.
  const layout = useWorkspaceLayout(workspaceId);
  const beside = useSyncExternalStore(
    (changed) => layout.subscribe(changed),
    () => {
      const { panes, tabs } = layout.get();
      for (const pane of panes) {
        const tab = tabs.find((t) => t.id === pane.activeTabId);
        if (tab?.panelId === "paseo/agent" && typeof tab.params.agentId === "string") return tab.params.agentId;
      }
      return "";
    },
  );
  const [focused] = useComposers({ focused: true });
  const [visible] = useComposers({ agentId: beside });
  const composer = focused ?? visible;
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const startUrl = useRef(params.url);
  // 고른 요소와 그 요소에 대한 요청을 작성창에 인용 칩(첨부)으로 붙인다. 보낼 때 요청과 요소 정보가 글 첨부로 에이전트에 간다.
  const onPick = (detail: string, note: string, { old, send, tuned }: { old?: Picked; send?: boolean; tuned?: number } = {}) => {
    const target = composerRef.current;
    if (!target) return null;
    const swapped = !!old && target.attachments.some((a) => a.item.id === old.id);
    if (swapped) target.removeAttachment({ sourceId: elementSource.id, itemId: old.id });
    const n = swapped ? old.n : nextPickNumber(target.attachments.map((a) => a.item));
    const item = elementItemOf(detail, note, n, tuned);
    target.addAttachment({ sourceId: elementSource.id, item });
    void record({ item: elementItemOf(detail, note) }).catch(() => {});
    void target.focus().then(async () => {
      if (!send) return;
      // 첨부가 작성창에 들어간 뒤에 보낸다.
      for (let i = 0; i < 40 && !composerRef.current?.attachments.some((a) => a.item.id === item.id); i++) await new Promise((r) => setTimeout(r, 25));
      sendFocused();
    }, () => {});
    return { id: item.id, n, swapped };
  };

  // 영역 캡처·움직임 녹화: 요청이나 움직임 기록이 있으면 칩을 붙이고, 작성창에 포커스를 준 뒤 이미지를 붙여 넣어 이미지 첨부로 넣는다.
  const onCapture = async (png: string, note: string, url: string, size: string, motion?: string) => {
    const target = composerRef.current;
    if (!target) return false;
    if (note || motion) target.addAttachment({ sourceId: elementSource.id, item: captureItemOf(note, url, size, motion) });
    await target.focus();
    return pasteImageIntoFocused(png);
  };

  // 네이티브 탭은 워크스페이스마다 webview 하나를 상주시키고, 같은 탭에 주소를 다시 보내면 그 webview 를 옮긴다.
  useEffect(() => {
    let alive = true;
    setError(null);
    setMode(null);
    fetchInfo({ workspaceId })
      .then(async (info) => {
        if (!alive) return;
        if (ELECTRON && info.available && info.blankUrl) return setMode({ kind: "native", blankUrl: info.blankUrl, page: info.page });
        const result = await fetchUrl({ workspaceId, url: startUrl.current });
        if (alive) setMode({ kind: "stream", src: result.url, needsPort: ELECTRON && !isRemoteHost(daemon.id) && info.needsPort && !localStorage.getItem(PORT_NOTICE_KEY) });
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [workspaceId, fetchInfo, fetchUrl]);

  useEffect(() => {
    if (!params.url || !mode) return;
    if (mode.kind === "native") freshUrlRequest(workspaceId, params.url, revision) && nav.current?.navigate(params.url, params.app);
    // 스트림 뷰어는 주소를 쿼리로 받아 다시 띄운다. revision 을 붙여 같은 주소도 다시 가게 한다.
    else void fetchUrl({ workspaceId, url: params.url }).then((r) => setMode((was) => ({ ...(was?.kind === "stream" && was), kind: "stream", src: `${r.url}&rev=${revision}` })));
    // revision 은 같은 탭에 url 을 다시 보낼 때마다 바뀐다.
  }, [params.url, revision]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!mode) return;
    if (mode.kind === "stream") {
      const c = theme.colors;
      const mounted = mountFrame(host.current, mode.src, (detail, note) => !!onPick(detail, note), {
        bg: c.surface1, fg: c.foreground, muted: c.foregroundMuted, line: c.border, field: c.surface0, accent: c.accent, accentFg: c.accentForeground,
      });
      return () => mounted?.destroy();
    }
    const resident = ensureResident(workspaceId, mode.blankUrl, daemon.id);
    if (isRemoteHost(daemon.id)) followAgent(workspaceId, mode.page);
    if (startUrl.current && freshUrlRequest(workspaceId, startUrl.current, revision)) resident.navigate(startUrl.current, params.app);
    startUrl.current = undefined;
    nav.current = resident;
    const hide = presentResident(resident, host.current, {
      colors: theme.colors,
      devtoolsUrl: () => devtools({ workspaceId }).then((r) => r.url),
      onPick,
      hasDraft: (except) => {
        const c = composerRef.current;
        return !!c && (!!c.prompt.trim() || c.attachments.some((a) => a.item.id !== except));
      },
      focusComposer: () => void composerRef.current?.focus().catch(() => {}),
      onCapture,
    });
    closeExtraTab(workspaceId);
    removeClosed();
    return () => {
      resident.running(null);
      resident.busy(null);
      nav.current = null;
      hide();
      removeClosed();
    };
    // 테마가 바뀌면 색만 다시 칠한다. webview 는 상주라 다시 띄우지 않는다.
  }, [mode, theme.colors]); // eslint-disable-line react-hooks/exhaustive-deps

  // 보내거나 지운 첨부의 번호 핀을 페이지에서 없애고, 보낸 지적은 그 세션의 턴이 끝나면 다시 보여 준다.
  const agents = useAgents({ where: (a) => !a.background });
  const working = useAgents({ where: (a) => !a.background && a.status === "running" });
  const here = useAgents({ where: (a) => !a.background && a.status === "running" && a.workspaceId === workspaceId });
  const attached = composer?.attachments.map((a) => a.item.id).join(" ") ?? "";
  useEffect(() => {
    nav.current?.keepPins(attached.split(" "), agents.map((a) => a.id));
    nav.current?.running(working.map((a) => a.id));
  }, [attached, agents, working, mode, theme.colors]);
  // 다른 워크스페이스의 세션이 바뀔 때마다 부르면 턴이 끝나고 기다리는 시계가 처음부터 다시 간다.
  const busy = here.length > 0;
  useEffect(() => nav.current?.busy(busy), [busy, mode, theme.colors]);

  const { colors } = theme;
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
      {mode?.kind === "stream" && mode.needsPort && notice !== "closed" && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderColor: colors.border }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text style={{ color: colors.foreground, fontSize: 13 }}>이 탭을 진짜 브라우저로 쓰려면 터미널에서 아래 명령을 한 번 실행하고, Paseo 를 완전히 종료했다가 다시 여세요. 포트가 열려 있는 동안 이 컴퓨터의 다른 프로그램이 Paseo 를 조작할 수 있습니다.</Text>
            <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, fontFamily: "Menlo, Consolas, monospace" }}>{PORT_COMMAND}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={() => void navigator.clipboard?.writeText(PORT_COMMAND).then(() => setNotice("copied"), () => {})}>
            <Text style={{ color: colors.foreground, fontSize: 13 }}>{notice === "copied" ? "복사했습니다" : "명령 복사"}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => (localStorage.setItem(PORT_NOTICE_KEY, "1"), setNotice("closed"))}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>닫기</Text>
          </Pressable>
        </View>
      )}
      <View ref={host} style={{ flex: 1, minHeight: 0 }} />
      {!mode && (
        <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", padding: 16 }}>
          {error ? <Text style={{ color: colors.statusDanger }}>브라우저를 띄우지 못했습니다: {error}</Text> : <Loading />}
        </View>
      )}
    </View>
  );
}
