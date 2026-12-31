import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, useWorkspaceLayout, type PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import { listAppServers, startAppServer, stopAppServer, type AppServer } from "../shared/app-servers";
import { DEV_SERVERS_KEY } from "./data";
import { useSay } from "./finish";
import { MONO } from "./run-calendar";
import { Button, font, RADIUS, Section, SPACE } from "./ui";
import { quietTerminals, reportUse } from "./web";

/** 켜기를 다시 기다리는 횟수. 서버가 한 번에 40초를 기다리므로 약 4분이다(첫 빌드가 긴 앱도 이 안에 열린다). */
const WAITS = 6;

type Kind = "start" | "stop" | "wait";

/** 이 워크스페이스에서 켤 수 있는 앱 서버. 키가 DEV_SERVERS_KEY 로 시작해 useDevServers 가 다시 읽을 때 같이 읽힌다. */
export function useAppServers(workspaceId: string) {
  const list = useRpc(listAppServers);
  return useQuery({ queryKey: [...DEV_SERVERS_KEY, "apps", workspaceId], queryFn: () => list({ workspaceId }) }).data?.apps ?? [];
}

/**
 * 서버를 켜는 동안 생기는 터미널 탭을 오른쪽 패널로 옮긴다(패널이 닫혀 있으면 닫힌 채). Paseo 는 새 터미널 탭을 지금 칸에 열어
 * 보던 채팅을 가린다. 돌려주는 함수를 부르면 멈춘다.
 */
function tuckTerminals(layout: PluginWorkspaceLayout) {
  const seen = new Set(layout.get().tabs.map((t) => t.id));
  const focused = layout.get().focusedTabId;
  const loud = quietTerminals(layout.workspaceId);
  const stop = layout.subscribe(() => {
    for (const tab of layout.get().tabs) {
      if (seen.has(tab.id)) continue;
      seen.add(tab.id);
      if (tab.panelId !== "paseo/terminal") continue;
      layout.move(tab.id, { type: "explorer" });
      if (focused) layout.focus(focused);
    }
  });
  return () => {
    stop();
    loud();
  };
}

/** 앱 서버를 켜고 끄는 줄들. 켜지면 바로 열고, 그 사이 창을 닫았으면 켜졌다고만 알린다. */
export function AppServers({ theme, compact, workspaceId, apps, onOpen, onClose }: { theme: PluginTheme; compact: boolean; workspaceId: string; apps: readonly AppServer[]; onOpen(url: string, app: string | null): void; onClose(): void }) {
  const start = useRpc(startAppServer);
  const stop = useRpc(stopAppServer);
  const toast = useToast();
  const queryClient = useQueryClient();
  const layout = useWorkspaceLayout(workspaceId);
  /** 켜지다 꺼진 앱 → 마지막 출력. */
  const [failed, setFailed] = useState<Record<string, string>>({});
  const owner = useAgent(useAgents({ where: (a) => a.workspaceId === workspaceId && !a.parentAgentId && !a.background, orderBy: ["lastActivityAt", "desc"] })[0] ?? "", (a) => a.id);
  const say = useSay(owner, onClose);
  const [busy, setBusy] = useState<Record<string, Kind>>({});
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);
  /** 켜는 중에 끈 앱. 그때 켜기가 실패로 끝나는 것은 알리지 않는다. */
  const stopped = useRef(new Set<string>());
  const run = async (app: AppServer, kind: Kind, work: () => Promise<void>) => {
    if (kind === "stop") stopped.current.add(app.name);
    else stopped.current.delete(app.name);
    setBusy((b) => ({ ...b, [app.name]: kind }));
    setFailed(({ [app.name]: _, ...rest }) => rest);
    const untuck = kind === "start" ? tuckTerminals(layout) : null;
    try {
      await work();
    } catch (error) {
      if (kind === "stop" || !stopped.current.has(app.name)) toast.error(`${app.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
    untuck?.();
    await queryClient.invalidateQueries({ queryKey: DEV_SERVERS_KEY });
    setBusy(({ [app.name]: _, ...rest }) => rest);
  };
  const launch = (app: AppServer, open = true) => {
    if (open) reportUse("dispatch-board", "app-server-start");
    return run(app, open ? "start" : "wait", async () => {
      for (let i = 0; i < WAITS; i++) {
        const { port, failed: log } = await start({ workspaceId, name: app.name });
        if (log !== null) {
          if (stopped.current.has(app.name)) return;
          if (shown.current) setFailed((f) => ({ ...f, [app.name]: log }));
          else toast.error(`${app.label} 서버가 켜지다 꺼졌습니다`);
          return;
        }
        if (port === null) continue;
        if (!open) return;
        if (shown.current) onOpen(`http://localhost:${port}`, app.profile);
        else toast.show(`${app.label} 서버가 켜졌습니다 (localhost:${port})`);
        return;
      }
      throw new Error("아직 켜지지 않았습니다. 오른쪽 패널의 터미널에서 확인하세요");
    });
  };
  // 다른 곳에서 켜는 중이던 앱은 켜질 때까지 기다렸다가 상태만 바꾼다.
  const waiting = apps.filter((a) => a.state === "starting" && !busy[a.name]);
  useEffect(() => {
    for (const app of waiting) void launch(app, false);
  }, [waiting.map((a) => a.name).join()]);
  if (apps.length === 0) return null;
  return (
    <Section theme={theme} icon="Play" title="앱 서버">
      {apps.map((app, i) => {
        const starting = app.state === "starting" || busy[app.name] === "start";
        const on = app.state === "on" && !starting;
        const log = on || starting ? undefined : failed[app.name];
        const detail = busy[app.name] === "stop" ? "끄는 중" : starting ? (busy[app.name] === "start" ? "켜는 중 · 켜지면 바로 열립니다" : "켜는 중") : on ? `localhost:${app.port}${app.outside ? " · 세션이 띄움" : ""}` : log !== undefined ? "켜지다 꺼졌습니다" : "꺼짐";
        return (
          <View key={app.name} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: theme.colors.border }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3], paddingHorizontal: SPACE[4], paddingVertical: SPACE[2] }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: on ? theme.colors.statusSuccess : starting ? theme.colors.statusWarning : log !== undefined ? theme.colors.statusDanger : theme.colors.border }} />
            <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: SPACE[2] }}>
              <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>{app.label}</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{detail}</Text>
            </View>
            {(on && !app.outside) || starting ? (
              <Button theme={theme} compact={compact} variant="ghost" icon="Square" label="끄기" accessibilityLabel={`${app.label} 서버 끄기`} onPress={() => void run(app, "stop", async () => void (await stop({ workspaceId, name: app.name })))} />
            ) : null}
            {on ? (
              <Button theme={theme} compact={compact} variant="outline" icon="Globe" label="열기" accessibilityLabel={`${app.label} 열기`} onPress={() => onOpen(`http://localhost:${app.port}`, app.profile)} />
            ) : starting ? null : (
              <Button theme={theme} compact={compact} variant="outline" icon="Play" label={log === undefined ? "켜고 열기" : "다시 켜기"} accessibilityLabel={`${app.label} 켜고 열기`} onPress={() => void launch(app)} />
            )}
          </View>
          {log === undefined ? null : (
            <View style={{ gap: SPACE[2], alignItems: "flex-start", paddingHorizontal: SPACE[4], paddingBottom: SPACE[3] }}>
              {log ? (
                <Text selectable style={{ alignSelf: "stretch", padding: SPACE[3], borderRadius: RADIUS.md, backgroundColor: theme.colors.surface2, color: theme.colors.foreground, fontFamily: MONO, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 }}>{log}</Text>
              ) : null}
              {owner ? (
                <Button theme={theme} compact={compact} size="sm" variant="secondary" icon="Wrench" label="세션에 고쳐 달라고 하기" onPress={() => say("app-server-fix", `${app.label} 서버가 켜지다 꺼졌어. 원인을 찾아 고치고 다시 켜 줘.${log ? `\n\n\`\`\`\n${log}\n\`\`\`` : ""}`)} />
              ) : null}
            </View>
          )}
          </View>
        );
      })}
    </Section>
  );
}
