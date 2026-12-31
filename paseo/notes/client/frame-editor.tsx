import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Loading, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import { editorApi, editorAsset, getEditor, titleOf, writeNote } from "../shared/contracts";
import { remoteEditorDoc } from "../shared/editor-page";
import { ChatStyleProbe, type ChatStyle } from "./chat-style";
import { resolveNoteLink } from "./editor";
import { useStore } from "./store";
import { Button, errorText, font, SPACE } from "./ui";
import { contentMaxWidth, mountFrame, openLinkWindow, onAppSettingsChange, reachable, type MountedFrame } from "./web";

/** 원격 편집기 파일. 이름에 내용 해시가 들어 있어 바뀌지 않으므로 칸을 새로 열 때 릴레이로 다시 받지 않게 둔다. */
const assetCache = new Map<string, Promise<{ body: string }>>();

/*
 * 데스크톱(웹) 편집기. 플러그인 서버가 띄운 노션형 마크다운 편집기(Milkdown Crepe)를 iframe 으로 넣는다.
 * 쓰기·자동 저장·바깥 변경 반영은 편집기가 서버와 직접 한다. 이 컴포넌트는 탭 전환·이름 바꾸기·링크만 이어 준다.
 * 편집기 서버에 닿지 않는 화면(Paseo 와 데몬이 다른 컴퓨터)에서는 같은 편집기를 srcdoc 으로 띄우고 서버 요청을 플러그인 RPC 로 대신한다.
 */
export function FrameEditor({
  path,
  theme,
  onOpenNote,
  onClose,
  onFocus,
  onFallback,
}: {
  path: string;
  theme: PluginTheme;
  onOpenNote(path: string): void;
  onClose(): void;
  /** 편집기를 누르거나 편집기에 커서가 들어왔다(그 칸을 「지금 칸」 으로). */
  onFocus(): void;
  /** 편집기를 띄우지 못할 때 간단 편집기로 바꾼다. */
  onFallback(): void;
}) {
  const store = useStore();
  const toast = useToast();
  const fetchEditor = useRpc(getEditor);
  const write = useRpc(writeNote);
  const fetchAsset = useRpc(editorAsset);
  const callApi = useRpc(editorApi);
  const queryClient = useQueryClient();
  const editor = useQuery({ queryKey: ["notes", "editor"], queryFn: () => fetchEditor({}) });
  const host = useRef<View>(null);
  const frame = useRef<MountedFrame | null>(null);
  /** iframe 이 지금 보여 주는 경로. */
  const shown = useRef(path);
  const latest = useRef({ path, onOpenNote, onClose, onFocus, write, fetchAsset, callApi, colors: theme.colors });
  latest.current = { path, onOpenNote, onClose, onFocus, write, fetchAsset, callApi, colors: theme.colors };
  /** 편집기 페이지가 떠서 첫 문서를 보여 줬는지. 그 전에는 로딩을, 오래 걸리면 다시 시도 단추를 보인다. */
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** 채팅 마크다운 모양(chat-style.tsx). 편집기가 뜨거나 모양이 바뀌면 보낸다. */
  const chatStyle = useRef<ChatStyle | null>(null);
  const sendChatStyle = () => {
    if (chatStyle.current) frame.current?.post({ type: "chatStyle", ...chatStyle.current });
  };
  /** 새로 만든 페이지면 편집기 제목에 커서를 두게 하고 표시를 지운다. */
  const takeFocusTitle = (p: string) => {
    if (store.focusTitle !== p) return false;
    store.focusTitle = null;
    return true;
  };
  const colors = JSON.stringify(theme.colors);
  const url = editor.data?.url;
  const token = editor.data?.token;
  /** 편집기 서버(127.0.0.1)에 닿는지. 닿지 않으면(원격 데몬·릴레이) 편집기 파일과 저장을 플러그인 RPC 로 받는 원격 편집기를 띄운다. */
  const [local, setLocal] = useState<boolean | null>(null);

  useEffect(() => {
    if (!url) return;
    let alive = true;
    void reachable(url).then((ok) => {
      if (alive) setLocal(ok);
    });
    return () => {
      alive = false;
    };
  }, [url]);

  useEffect(() => {
    if (!url || !token || local === null || !editor.data) return;
    let width = contentMaxWidth();
    const first = latest.current.path;
    const focusTitle = takeFocusTitle(first) ? "&focusTitle=1" : "";
    const query = `path=${encodeURIComponent(first)}&colors=${encodeURIComponent(JSON.stringify(latest.current.colors))}&width=${width ?? "full"}${focusTitle}`;
    const page = local
      ? { src: `${url}?token=${encodeURIComponent(token)}&${query}` }
      : { srcdoc: remoteEditorDoc({ entry: editor.data.entry, assets: editor.data.assets, params: query }) };
    shown.current = first;
    setReady(false);
    setSlow(false);
    const slowTimer = setTimeout(() => setSlow(true), 8000);
    const mounted = mountFrame(host.current, page, (message) => {
      if (message.type === "remote" && typeof message.id === "number" && message.req) {
        // 원격 편집기의 부탁(편집기 파일·/api 요청)을 플러그인 RPC 로 대신하고 답을 돌려준다.
        const { id, req } = message;
        let run: Promise<unknown>;
        if (req.kind === "asset") {
          let cached = assetCache.get(req.name);
          if (!cached) {
            assetCache.set(req.name, (cached = latest.current.fetchAsset({ name: req.name })));
            cached.catch(() => assetCache.delete(req.name));
          }
          run = cached;
        } else run = latest.current.callApi({ method: req.method, url: req.url, body: req.body });
        run.then(
          (value) => mounted?.post({ type: "reply", id, ok: true, value }),
          (error: unknown) => mounted?.post({ type: "reply", id, ok: false, error: errorText(error) }),
        );
      } else if (message.type === "ready") {
        sendChatStyle();
        clearTimeout(slowTimer);
        setReady(true);
        setSlow(false);
      } else if (message.type === "focus") {
        latest.current.onFocus();
      } else if (message.type === "rename" && message.path && message.name) {
        const from = message.path;
        store.rename(from, message.name).catch((error: unknown) => {
          toast.error(errorText(error));
          // 편집기 제목을 원래 이름으로 되돌린다.
          mounted?.post({ type: "open", path: from });
        });
      } else if (message.type === "openNote" && message.from && message.href) {
        latest.current.onOpenNote(resolveNoteLink(message.from, message.href));
      } else if (message.type === "openLink" && message.href && /^(https?|mailto):/i.test(message.href)) {
        if (Platform.OS === "web") openLinkWindow(message.href);
        else void Linking.openURL(message.href).catch(() => toast.error("링크를 열지 못했습니다"));
      } else if (message.type === "copy" && typeof message.text === "string") {
        void copyText(message.text).then(
          () => toast.show("코드를 복사했습니다"),
          () => toast.error("복사하지 못했습니다"),
        );
      } else if (message.type === "close") {
        latest.current.onClose();
      } else if (message.type === "stay" && message.path) {
        // 편집기가 저장하지 못해 페이지를 바꾸지 않았다. 탭도 그 페이지로 되돌린다.
        shown.current = message.path;
        latest.current.onOpenNote(message.path);
      } else if (message.type === "rescue" && message.path && typeof message.text === "string") {
        // 편집기 서버와 끊겼을 때 플러그인 RPC 로 대신 저장하고, 새 편집기 주소를 다시 받아 iframe 을 이어 붙인다.
        latest.current
          .write({ path: message.path, text: message.text, base: message.base ?? null })
          .then(({ conflict }) => {
            if (conflict) toast.show(`다른 곳에서 바뀌어 내 내용은 「${titleOf(conflict.copyPath)}」 사본으로 남겼습니다`);
            mounted?.post({ type: "rescued", ok: true });
          })
          .catch(() => mounted?.post({ type: "rescued", ok: false }))
          .finally(() => void queryClient.invalidateQueries({ queryKey: ["notes", "editor"] }));
      }
    });
    frame.current = mounted;
    // 앱 설정(내용 폭)이 저장되면 바로 편집기에 알린다.
    const offSettings = onAppSettingsChange(() => {
      const next = contentMaxWidth();
      if (next === width) return;
      width = next;
      mounted?.post({ type: "width", width: next });
    });
    return () => {
      clearTimeout(slowTimer);
      offSettings();
      mounted?.destroy();
      frame.current = null;
    };
  }, [url, token, local, editor.data, store, toast, queryClient, attempt]);

  // 테마를 바꾸면 iframe 을 다시 띄우지 않고(미저장 내용을 잃지 않게) 색만 보낸다.
  useEffect(() => {
    frame.current?.post({ type: "theme", colors: JSON.parse(colors) as Record<string, string> });
  }, [colors]);

  // 탭을 바꾸거나 이름이 바뀌면 iframe 을 다시 띄우지 않고 그 안에서 페이지를 바꾼다.
  useEffect(() => {
    if (shown.current === path) return;
    shown.current = path;
    frame.current?.post({ type: "open", path, focusTitle: takeFocusTitle(path) });
  }, [path]);

  if (editor.error) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: SPACE[6], backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).body }}>편집기를 띄우지 못했습니다: {String(editor.error)}</Text>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <View ref={host} style={{ flex: 1, minHeight: 0 }} />
      <ChatStyleProbe
        onStyle={(style) => {
          chatStyle.current = style;
          sendChatStyle();
        }}
      />
      {ready ? null : (
        <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", gap: SPACE[3], backgroundColor: theme.colors.surface0 }}>
          {slow ? (
            <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body, textAlign: "center" }}>
                편집기를 불러오지 못했습니다. Paseo 와 데몬이 다른 컴퓨터에 있으면 간단 편집기로 여세요.
              </Text>
              <View style={{ flexDirection: "row", gap: SPACE[2] }}>
                <Button
                  theme={theme}
                  compact={false}
                  label="다시 시도"
                  onPress={() => {
                    void queryClient.invalidateQueries({ queryKey: ["notes", "editor"] });
                    setAttempt((n) => n + 1);
                  }}
                />
                <Button theme={theme} compact={false} label="간단 편집기로 열기" onPress={onFallback} />
              </View>
            </>
          ) : (
            <Loading />
          )}
        </View>
      )}
    </View>
  );
}
