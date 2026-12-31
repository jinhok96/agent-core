import { useRpc, useSettings, useWorkspace, useWorkspaceLayout, type PluginWorkspaceLayout, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import { z } from "zod";
import {
  browserSettings,
  getTailscaleStatus,
  serveTailscale,
  unserveTailscale,
  type DevServer,
} from "../shared/contracts";
import { AppServers, useAppServers } from "./app-servers";
import { serversIn, useDevServers } from "./data";
import { hostUrl, isRemote, tailscaleUrl } from "./loopback";
import { openInAbBrowser, openInBrowser } from "./session";
import { closeActivePanelTab, focusRightPane } from "./web";
import { Button, Empty, FieldInput, font, Section, SPACE } from "./ui";

const RECENT_LIMIT = 10;

/** "3000", ":3000/a", "localhost:5173" 처럼 짧게 써도 http URL 로 바꾼다. */
export function normalizeUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  if (/^\d{2,5}(\/.*)?$/.test(value)) return `http://localhost:${value}`;
  if (/^:\d{2,5}(\/.*)?$/.test(value)) return `http://localhost${value}`;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/.*)?$/i.test(value)) return `http://${value}`;
  return `https://${value}`;
}

/** 헤더 「브라우저」·/browser 가 방금 연 패널인지 표시한다. 다시 연(복원된) 패널 탭은 모달을 띄우지 않는다. */
const launches = new Map<string, number>();
const LAUNCH_WINDOW_MS = 5_000;

export function requestBrowserLaunch(workspaceId: string) {
  launches.set(workspaceId, Date.now());
}

function consumeLaunch(workspaceId: string) {
  const at = launches.get(workspaceId);
  launches.delete(workspaceId);
  return at !== undefined && Date.now() - at < LAUNCH_WINDOW_MS;
}

/**
 * `url` 은 대화 속 링크가 이 패널을 거쳐 열 주소다(앱 안 브라우저는 패널 navigation 으로만 열 수 있다).
 * 같은 주소는 탭 하나로 합친다. 버튼으로 연 바로가기는 `url` 없이 워크스페이스에 하나다.
 */
export const browserParams = z.object({ url: z.string().optional() });
export const browserIdentity = (params: z.infer<typeof browserParams>) => params.url ?? "";

/** 워크스페이스·주소별로 앱 안 브라우저 탭 id. 그 탭이 아직 열려 있으면 새로 만들지 않고 그 탭으로 간다. */
const browserTabs = new Map<string, string>();
const REMEMBER_WINDOW_MS = 3_000;

/** openBrowser 가 만든 새 앱 안 브라우저 탭을 찾아 주소에 묶는다(openBrowser 는 탭 id 를 돌려주지 않는다). */
function rememberNewBrowserTab(workspaceLayout: PluginWorkspaceLayout, before: Set<string>, key: string) {
  const find = () => {
    const created = workspaceLayout.get().tabs.find((t) => t.panelId === "paseo/browser" && !before.has(t.id));
    if (!created) return false;
    browserTabs.set(key, created.id);
    return true;
  };
  if (find()) return;
  const done = () => {
    clearTimeout(timer);
    stop();
  };
  const stop = workspaceLayout.subscribe(() => {
    if (find()) done();
  });
  const timer = setTimeout(done, REMEMBER_WINDOW_MS);
}

function shortPath(path: string) {
  return path.replace(/^\/Users\/[^/]+/, "~");
}

/**
 * 워크스페이스 브라우저 바로가기. 헤더 「브라우저」 버튼이 열면 모달로 띄우고, 고르거나 닫으면 이 패널 탭을 닫는다
 * (왼쪽에 바로가기 탭이 남지 않게). 고른 주소는 앱 안 브라우저 탭으로 열어 오른쪽 칸으로 보낸다.
 * 복원된 탭처럼 버튼으로 연 것이 아니면 모달 없이 패널로 보여 준다.
 */
export function BrowserPanel({ theme, layout, navigation, workspaceId, host, params, revision, tab }: PluginWorkspacePanelProps<z.infer<typeof browserParams>>) {
  const [modal, setModal] = useState(() => consumeLaunch(workspaceId));
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const mounted = useRef(false);
  const closeTab = () => closeActivePanelTab(host.id, workspaceId, "browser");
  const content = (onOpen: (url: string, app?: string | null) => void, onClose: () => void) => (
    <BrowserPicker theme={theme} compact={layout.compact} workspaceId={workspaceId} inApp={Boolean(navigation?.openBrowser)} onOpen={onOpen} onClose={onClose} />
  );
  const openUrl = async (url: string, app?: string | null) => {
    if (openInAbBrowser({ url: hostUrl(url, host.id), workspaceId, app })) return;
    const key = `${workspaceId}\n${url}`;
    const known = browserTabs.get(key);
    if (navigation?.openBrowser && known && workspaceLayout.get().tabs.some((t) => t.id === known)) {
      workspaceLayout.focus(known);
      return;
    }
    // 오른쪽 칸을 먼저 잡아 두면 탭이 거기 열려, 열고 나서 옮기는 단계가 없다.
    if (navigation?.openBrowser) await focusRightPane(host.id, workspaceId);
    const before = new Set(workspaceLayout.get().tabs.map((t) => t.id));
    // 앱 안 브라우저는 호스트를 거쳐 나가므로 localhost 로, 바깥 브라우저는 Tailscale 주소로 연다.
    const target = navigation?.openBrowser ? hostUrl(url, host.id) : (tailscaleUrl(url, host.id) ?? url);
    openInBrowser(navigation, { url: target, workspaceId, serverId: host.id });
    if (navigation?.openBrowser) rememberNewBrowserTab(workspaceLayout, before, key);
  };
  // 주소를 받을 때마다(같은 주소로 다시 열면 revision 만 오른다) 바로가기 탭을 닫고 연다.
  // 닫지 못하고 남은 탭이 앱을 다시 열 때 복원되면 이미 연 주소를 또 열지 않는다.
  useEffect(() => {
    const restored = !mounted.current && tab.state === "opened";
    mounted.current = true;
    const url = params.url;
    if (!url || restored) return;
    tab.setState("opened");
    void closeTab().then(() => openUrl(url));
  }, [revision]);
  if (modal) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <Modal
          title="브라우저 열기"
          open
          onOpenChange={(open) => {
            if (open) return;
            setModal(false);
            void closeTab();
          }}
        >
          <Modal.Content>
            {content((url, app) => {
              setModal(false);
              // 패널 탭을 먼저 닫은 뒤 브라우저 탭을 연다(열린 뒤에는 활성 탭이 브라우저라 닫을 수 없다).
              void closeTab().then(() => openUrl(url, app));
            }, () => {
              setModal(false);
              void closeTab();
            })}
          </Modal.Content>
        </Modal>
      </View>
    );
  }
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? SPACE[3] : SPACE[6] }}
    >
      {content(openUrl, () => {})}
    </ScrollView>
  );
}

function BrowserPicker({
  theme,
  compact,
  workspaceId,
  inApp,
  onOpen,
  onClose,
}: {
  theme: PluginWorkspacePanelProps["theme"];
  compact: boolean;
  workspaceId: string;
  inApp: boolean;
  onOpen(url: string, app?: string | null): void;
  /** 창을 닫는다(작성창에 글을 넣을 때). */
  onClose(): void;
}): ReactNode {
  const layout = { compact };
  const toast = useToast();
  const directory = useWorkspace(workspaceId, (w) => w.directory);
  const all = useDevServers().data?.servers ?? [];
  const apps = useAppServers(workspaceId);
  const own = serversIn(all, directory);
  const others = all.filter((s) => !own.includes(s));
  // 앱 서버 줄에 이미 나온 포트는 빼고 보인다.
  const mine = own.filter((s) => !apps.some((a) => a.port === s.port));
  const settings = useSettings(browserSettings);
  const recent = settings.status === "ready" ? settings.values.recent : [];
  const [text, setText] = useState("");
  // 원격 기기의 바깥 브라우저에서만 Tailscale https 로 연다(사용자 모드 tailscaled 의 맥은 자기 ts.net 주소에 닿지 못하고,
  // 앱 안 브라우저는 호스트를 거쳐 나가 localhost 가 그대로 보안 컨텍스트다).
  const remote = isRemote() && !inApp;
  const tailscale = useTailscale(remote);
  const tsHost = tailscale.status?.host ?? null;

  const open = (url: string) => {
    try {
      onOpen(url);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return;
    }
    if (settings.status === "ready") {
      const next = [url, ...recent.filter((u) => u !== url)].slice(0, RECENT_LIMIT);
      void settings.save({ recent: next }, settings.revision);
    }
  };

  const submit = () => {
    const url = normalizeUrl(text);
    if (!url) return;
    setText("");
    open(url);
  };

  const serverRow = (s: DevServer) => (
    <View
      key={s.port}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[3],
        paddingHorizontal: SPACE[4],
        paddingVertical: SPACE[3],
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>localhost:{s.port}</Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          {s.command} · {shortPath(s.cwd)}
        </Text>
      </View>
      {tsHost ? (
        <Button
          theme={theme}
          compact={layout.compact}
          variant="outline"
          icon="Lock"
          label="Tailscale"
          accessibilityLabel={`${s.port} 포트를 Tailscale https 로 열기`}
          onPress={() => void tailscale.serve(s.port).then(open, (error) => toast.error(errorText(error)))}
        />
      ) : null}
      <Button theme={theme} compact={layout.compact} variant="outline" icon="Globe" label="열기" onPress={() => open(`http://localhost:${s.port}`)} />
    </View>
  );

  return (
    <View style={{ gap: SPACE[6] }}>
      <View style={{ flexDirection: "row", gap: SPACE[2], alignItems: "center" }}>
        <FieldInput
          theme={theme}
          compact={layout.compact}
          value={text}
          onChangeText={setText}
          onSubmitEditing={submit}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="주소 또는 포트 (예: 3000, :5173/login, localhost:4000)"
          accessibilityLabel="열 주소"
          style={{ flex: 1 }}
        />
        <Button theme={theme} compact={layout.compact} variant="default" icon="ArrowRight" label="열기" onPress={submit} />
      </View>
      {!inApp && Platform.OS !== "web" ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          이 기기에서는 앱 안 브라우저를 쓸 수 없어 외부 브라우저로 엽니다.
        </Text>
      ) : null}
      <AppServers theme={theme} compact={layout.compact} workspaceId={workspaceId} apps={apps} onOpen={onOpen} onClose={onClose} />
      {mine.length > 0 || apps.length === 0 ? (
        <Section theme={theme} icon="Server" title={apps.length > 0 ? "세션이 띄운 서버" : "이 워크스페이스의 dev 서버"} count={mine.length}>
          {mine.length === 0 ? <Empty theme={theme} text="이 워크스페이스 폴더에서 띄운 서버가 없습니다." /> : null}
          {mine.map(serverRow)}
        </Section>
      ) : null}
      {recent.length > 0 ? (
        <Section theme={theme} icon="History" title="최근 연 주소">
          {recent.map((url) => (
            <View
              key={url}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[3],
                paddingHorizontal: SPACE[4],
                paddingVertical: SPACE[3],
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
                {url}
              </Text>
              <Button theme={theme} compact={layout.compact} variant="outline" icon="Globe" label="열기" onPress={() => open(url)} />
            </View>
          ))}
        </Section>
      ) : null}
      {others.length > 0 ? (
        <Section theme={theme} icon="ServerCog" title="다른 로컬 서버" count={others.length}>
          {others.map(serverRow)}
        </Section>
      ) : null}
      {remote && tailscale.status ? (
        <Section theme={theme} icon="Lock" title="Tailscale https 연결" count={tailscale.status.serves.length}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, paddingHorizontal: SPACE[4], paddingBottom: SPACE[3] }}>
            {tsHost
              ? "dev 서버 줄의 「Tailscale」 은 그 포트를 https://" + tsHost + ":(dev 포트+10000) 으로 연결해 엽니다(이미 연결돼 있으면 그대로 씀). Next dev 서버는 next.config 의 allowedDevOrigins 에 '**.ts.net' 이 있어야 화면이 동작합니다."
              : `Tailscale https 를 쓸 수 없습니다: ${tailscale.status.error ?? "알 수 없는 이유"}`}
          </Text>
          {tailscale.status.serves.map((serve) => (
            <View
              key={serve.httpsPort}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[3],
                paddingHorizontal: SPACE[4],
                paddingVertical: SPACE[3],
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
                  {serve.url}
                </Text>
                <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
                  → {serve.target ?? "경로별 설정"}
                </Text>
              </View>
              <Button
                theme={theme}
                compact={layout.compact}
                variant="outline"
                danger
                icon="Unplug"
                label="끊기"
                accessibilityLabel={`${serve.url} 연결 끊기`}
                onPress={() => void tailscale.unserve(serve.httpsPort).catch((error) => toast.error(errorText(error)))}
              />
              <Button theme={theme} compact={layout.compact} variant="outline" icon="Globe" label="열기" onPress={() => open(serve.url)} />
            </View>
          ))}
        </Section>
      ) : null}
    </View>
  );
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** 데몬 맥의 Tailscale https 상태와 연결·해제. enabled 가 false 면 부르지 않는다. */
function useTailscale(enabled: boolean) {
  const status = useRpc(getTailscaleStatus);
  const serveRpc = useRpc(serveTailscale);
  const unserveRpc = useRpc(unserveTailscale);
  // Tailscale 상태는 알림이 없어 연결·해제 뒤와 앱으로 돌아올 때 다시 읽는다.
  const query = useQuery({ queryKey: ["tailscale"], queryFn: () => status({}), enabled });
  return {
    status: query.data ?? null,
    async serve(port: number) {
      const { url } = await serveRpc({ port });
      void query.refetch();
      return url;
    },
    async unserve(httpsPort: number) {
      await unserveRpc({ httpsPort });
      await query.refetch();
    },
  };
}
