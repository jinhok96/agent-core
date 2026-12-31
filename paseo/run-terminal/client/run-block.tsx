import { openExternalUrl, useRpc, type PluginCodeBlockRenderInput } from "@getpaseo/plugin/client";
import { HtmlFrame, Icon, Markdown, useToast, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { closeRun, resizeRun, startRun, stopRun, terminalAsset, writeRun, type Run, type TerminalAsset } from "../shared/contracts";
import { FONT_SIZE, ROWS, type FromFrame, type FrameTheme, type ToFrame } from "../shared/frame";
import { resultItem } from "../shared/result";
import { terminalPage } from "./page";
import type { RunStore } from "./store";

type PluginTheme = PluginCodeBlockRenderInput["theme"];

let asset: Promise<TerminalAsset> | null = null;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 이 코드 블록이 든 메시지. 같은 명령이 대화에 여러 번 나와도 누른 블록 아래에만 보이게 한다. 휴대폰 앱에는 DOM 이 없어 빈 값이다. */
function messageIdOf(node: unknown): string {
  if (Platform.OS !== "web") return "";
  const row = (node as { closest?(selector: string): { getAttribute(name: string): string | null } | null } | null)?.closest?.("[data-message-id]");
  return row?.getAttribute("data-message-id") ?? "";
}

/** 웹에서는 격리된 iframe 이 스스로 포커스를 가져오지 못해 바깥에서 준다. 안에서는 받은 포커스를 터미널로 넘긴다. */
function focusFrame(node: unknown) {
  if (Platform.OS === "web") (node as { querySelector(selector: string): { focus(options: object): void } | null } | null)?.querySelector("iframe")?.focus({ preventScroll: true });
}

/** Paseo 가 그리는 코드 블록 그대로(강조·복사 단추). 「.sh」 는 「sh」 로 강조되면서 이 플러그인이 다시 받지 않는 이름이다. */
function fenced(code: string) {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}.sh\n${code}\n${fence}`;
}

export function RunBlock({ code, agentId, theme, store }: { code: string; agentId: string; theme: PluginTheme; store: RunStore }) {
  const root = useRef<View>(null);
  const width = useRef(640);
  const [messageId, setMessageId] = useState("");
  useLayoutEffect(() => setMessageId(messageIdOf(root.current)), []);
  const place = { agentId, messageId, code };
  const run = store.use(place);
  const [starting, setStarting] = useState(false);
  const start = useRpc(startRun);
  const stop = useRpc(stopRun);
  const toast = useToast();
  const c = theme.colors;

  const press = async () => {
    if (run?.exit === null) return void stop({ id: run.id }).catch((error: unknown) => toast.error(`중지하지 못했습니다: ${errorText(error)}`));
    if (starting) return;
    setStarting(true);
    try {
      const cols = Math.max(20, Math.min(500, Math.floor((width.current - 16) / (FONT_SIZE * 0.602))));
      store.fresh.add((await start({ place, cols, rows: ROWS })).id);
    } catch (error) {
      toast.error(`실행하지 못했습니다: ${errorText(error)}`);
    } finally {
      setStarting(false);
    }
  };
  const active = run?.exit === null;
  const color = active ? c.foreground : c.accentForeground;
  return (
    <View ref={root} onLayout={(e) => void (width.current = e.nativeEvent.layout.width)} style={{ backgroundColor: c.surface2, borderRadius: 8, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Markdown>{fenced(code)}</Markdown>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={active ? "중지" : "실행"}
          disabled={starting}
          onPress={() => void press()}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            height: 28,
            paddingHorizontal: 10,
            margin: 7,
            marginLeft: 0,
            borderRadius: 6,
            backgroundColor: active ? c.border : c.accent,
            opacity: starting ? 0.5 : pressed ? 0.75 : hovered ? 0.88 : 1,
          })}
        >
          <Icon name={active ? "Square" : "Play"} size={12} color={color} />
          <Text style={{ color, fontSize: 13, fontWeight: "600" }}>{active ? "중지" : "실행"}</Text>
        </Pressable>
      </View>
      {run ? <Output key={run.id} run={run} theme={theme} store={store} /> : null}
    </View>
  );
}

function Output({ run, theme, store }: { run: Run; theme: PluginTheme; store: RunStore }) {
  const frame = useRef<HtmlFrameHandle>(null);
  const box = useRef<View>(null);
  const [page, setPage] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const { exit } = run;
  const [failed, setFailed] = useState<string | null>(null);
  const [height, setHeight] = useState(store.heights.get(run.id) ?? 38);
  const load = useRpc(terminalAsset);
  const write = useRpc(writeRun);
  const resize = useRpc(resizeRun);
  const close = useRpc(closeRun);
  const toast = useToast();
  const c = theme.colors;
  const colors = useMemo<FrameTheme>(() => ({ background: c.surface1, foreground: c.foreground, selection: c.border }), [c.surface1, c.foreground, c.border]);
  const send = (message: ToFrame) => frame.current?.postMessage(message);

  useEffect(() => {
    let left = false;
    asset ??= load({});
    asset.then(
      (loaded) => !left && setPage(terminalPage(loaded, colors)),
      (error: unknown) => {
        asset = null;
        if (!left) setFailed(errorText(error));
      },
    );
    return () => {
      left = true;
    };
    // 페이지는 한 번만 만든다. 색이 바뀌면 아래에서 메시지로 보낸다.
  }, []);
  useEffect(() => {
    if (ready) send({ type: "theme", theme: colors });
  }, [ready, colors]);
  useEffect(() => {
    if (!ready) return;
    if (store.fresh.delete(run.id)) {
      focusFrame(box.current);
      send({ type: "focus" });
    }
    return store.watch(run.id, (event) => {
      if (event.gone) return;
      if (event.reset || event.data) send({ type: "output", reset: event.reset, data: event.data });
      if (event.exit !== null) send({ type: "exit" });
    });
  }, [ready]);

  const onMessage = (raw: unknown) => {
    const message = raw as FromFrame;
    if (message.type === "ready") setReady(true);
    else if (message.type === "input") void write({ id: run.id, data: message.data }).catch(() => {});
    else if (message.type === "size") void resize({ id: run.id, cols: message.cols, rows: message.rows }).catch(() => {});
    else if (message.type === "height") {
      store.heights.set(run.id, message.height);
      setHeight(message.height);
    } else if (message.type === "text") {
      if (!store.attach(run.place.agentId, resultItem(run, message.text))) toast.error("작성창을 찾지 못해 결과를 붙이지 못했습니다.");
    } else if (message.type === "open" && /^https?:/i.test(message.url)) void openExternalUrl(message.url);
  };
  const folder = run.cwd.replace(/^(?:\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, "~");
  const state = failed ? `터미널을 띄우지 못했습니다: ${failed}` : exit === null ? "실행 중" : exit === 0 ? "끝남" : exit === 130 ? "중지함" : `실패 (종료 코드 ${exit})`;
  const bad = failed !== null || (exit !== null && exit !== 0 && exit !== 130);
  return (
    <View style={{ borderTopWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
      <View ref={box} style={{ height }}>{page ? <HtmlFrame ref={frame} html={page} autoHeight={false} height={height} onMessage={onMessage} onError={(e) => console.warn("[run-terminal]", e.message)} /> : null}</View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 12, paddingRight: 6, paddingVertical: 4 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, color: c.foregroundMuted }}>
          <Text style={{ color: bad ? c.statusDanger : c.foregroundMuted }}>{state}</Text> · {folder}
        </Text>
        {exit !== null || failed ? (
          <>
            {ready && !failed ? <FooterButton label="결과 보내기" theme={theme} onPress={() => send({ type: "copy" })} /> : null}
            <FooterButton label="닫기" theme={theme} onPress={() => void close({ id: run.id }).catch(() => {})} />
          </>
        ) : (
          <View style={{ height: 24 }} />
        )}
      </View>
    </View>
  );
}

function FooterButton({ label, theme, onPress }: { label: string; theme: PluginTheme; onPress(): void }) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ height: 24, justifyContent: "center", paddingHorizontal: 8, borderRadius: 5, backgroundColor: hovered ? c.surface2 : "transparent" })}
    >
      <Text style={{ fontSize: 12, color: c.foreground }}>{label}</Text>
    </Pressable>
  );
}
