import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useAgents } from "./core/hosts";
import { elementName, nativeInfo, phonePick, phoneSend, phoneShot } from "../shared/contracts";
import { remoteHostOf } from "./host-route";

/*
 * 휴대폰 앱의 브라우저 탭. 휴대폰에는 webview 도 iframe 도 없어 페이지를 그리지 못하므로, 맥이 찍은 그림으로 세션이 보는 화면을 보인다.
 * 맥이 잠겨 있어도 된다(server/shot.ts). 그림에서 요소를 누르면 그 요소에 대한 요청을 세션에 바로 보내고, 세션이 턴을 마치면 다시 찍는다.
 * 다시 찍은 뒤에는 보낼 때의 모습과 번갈아 볼 수 있다. 여백 몇 px 같은 변화는 새 그림만 봐서는 알 수 없다.
 * 움직이거나 눌러 볼 때는 휴대폰 브라우저로 연다. 맥의 개발 서버(localhost)는 Tailscale 주소로 바꾼다.
 */
const LOOPBACK = /^(https?:\/\/)(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?=[:/?#]|$)/i;

/** 서버가 준 오류에서 사람이 읽을 부분만. */
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Request failed: /, "").replace(/\s*requestType=.*$/s, "").replace(/^CDP 연결.*$/, "맥의 브라우저 탭에 닿지 못했습니다. 맥에서 Paseo 앱이 켜져 있는지 봐 주세요.");

type Shot = { id: number; url: string; width: number; height: number; cut: boolean; tiles: { height: number; webp: string }[]; down?: boolean; at: Date };
type Picked = { x: number; y: number; up: number; outermost: boolean; detail: string; rect: { x: number; y: number; width: number; height: number } };
/** 두 그림이 똑같은지. */
const alike = (a: Shot, b: Shot) => a.width === b.width && a.height === b.height && a.tiles.every((t, i) => t.webp === b.tiles[i]?.webp);

export function PhonePanel({ theme, host, workspaceId, params, revision }: PluginWorkspacePanelProps<{ url?: string; app?: string; agent?: string }>) {
  const fetchInfo = useRpc(nativeInfo), shoot = useRpc(phoneShot), pick = useRpc(phonePick), send = useRpc(phoneSend);
  const toast = useToast();
  const [seen, setSeen] = useState<string | null>();
  const [shot, setShot] = useState<Shot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [room, setRoom] = useState(0);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [to, setTo] = useState<string | null>(null);
  const [sent, setSent] = useState<Shot | null>(null);
  const [old, setOld] = useState(false);
  const turn = useRef(0);
  const now = useRef<Shot | null>(null);
  const list = useRef<ScrollView>(null);
  const busyWriting = useRef(false);
  const scrolled = useRef(0);

  const agents = useAgents({ where: (a) => !a.background && a.status !== "closed" && a.workspaceId === workspaceId && !a.labels?.["paseo.parent-agent-id"], orderBy: ["lastActivityAt", "desc"] });
  const running = useAgents({ where: (a) => !a.background && a.workspaceId === workspaceId && a.status === "running" }).length > 0;
  // 세션이 일하는 도중에 페이지를 열 수 있으니, 아직 모르는 동안은 세션이 움직일 때마다 다시 묻는다.
  const stir = String(useAgent(seen ? "" : (agents[0] ?? ""), (a) => a.lastActivityAt));
  useEffect(() => setTo(null), [params.agent]);
  const ask = useCallback(() => fetchInfo({ workspaceId }).then((info) => info.tab ?? info.page?.url ?? null, () => null), [fetchInfo, workspaceId]);
  useEffect(() => {
    let alive = true;
    void ask().then((url) => alive && setSeen((was) => url ?? was ?? null));
    return () => {
      alive = false;
    };
  }, [ask, revision, running, stir]);

  const writing = !!picked;
  busyWriting.current = writing;
  const [asked, setAsked] = useState<string | null>(null);
  // 쓰는 동안 접거나 펴도 고른 자리가 달아나지 않게 고를 때의 폭을 붙들고, 보낸 뒤에는 그 폭으로 견준다(폭 단추를 누르면 풀린다).
  const held = useRef<number | undefined>(undefined);
  if (!writing && !(narrow && held.current && (asked || sent?.width === held.current))) held.current = narrow && room ? Math.round(Math.min(1000, Math.max(280, room))) : undefined;
  const width = held.current;
  const take = useCallback(async (reload = false) => {
    const mine = ++turn.current;
    setBusy(true);
    setError(null);
    try {
      const next = await shoot({ workspaceId, width, reload });
      if (mine !== turn.current) return null;
      now.current = { ...next, at: new Date() };
      setShot(now.current);
      setOld(false);
      return now.current;
    } catch (e) {
      if (mine === turn.current) setError(reason(e));
      return null;
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, [shoot, workspaceId, width]);
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    // 대화를 보고 알약으로 돌아온 것이면(revision) 쓰던 것을 그대로 둔다.
    if (seen && !busyWriting.current) void take();
  }, [seen, take, revision]);

  // 세션이 턴을 마치면 고친 화면으로 다시 찍는다. 요청을 쓰는 중이면 고른 자리가 달아나지 않게 둔다.
  // 요청을 보낸 뒤에는 받은 세션만 본다. 다른 세션이 계속 일하고 있어도 그 세션이 마치면 찍는다.
  const askedStatus = useAgent(asked ?? "", (a) => a.status);
  const working = asked ? askedStatus === "running" : running;
  const ran = useRef(running);
  useEffect(() => {
    if (working) ran.current = true;
    else if (ran.current && !writing && seen) {
      ran.current = false;
      setAsked(null);
      void take();
    }
  }, [working, writing, seen, take]);
  // 금방 끝나 도는 것을 보지 못했거나 그사이 세션이 닫혔으면 더 기다리지 않는다.
  useEffect(() => {
    if (!asked) return;
    const timer = setTimeout(() => {
      if (ran.current) return;
      setAsked(null);
      if (!busyWriting.current) void latest.current();
    }, 10_000);
    return () => clearTimeout(timer);
  }, [asked]);

  const page = params.url ?? shot?.url ?? seen;
  const mac = remoteHostOf(host.id);
  const url = page && mac ? page.replace(LOOPBACK, `$1${mac}`) : page;
  const { colors } = theme;
  const size = theme.fontSize?.sm ?? 14;
  const fit = shot && room ? room / shot.width : 1;
  // 크게 보면 PC 화면의 글자가 원래 크기로 보인다.
  const scale = zoomed ? Math.max(1, fit * 1.5) : fit;
  // 고른 뒤에는 그 세션을 붙든다. 쓰는 동안 다른 세션이 움직여 차례가 바뀌어도 받는 세션은 그대로다.
  const agent = agents.find((a) => a.id === to) ?? agents.find((a) => a.id === params.agent) ?? agents[0];
  const title = useAgent(agent ?? "", (a) => a.title);
  // 보낼 때의 그림. 같은 주소·같은 폭으로 다시 찍은 뒤에만 견준다.
  const before = sent && shot && sent !== shot && sent.url === shot.url && sent.width === shot.width ? sent : null;
  const same = !!before && !!shot && alike(before, shot);
  const view = old && before ? before : shot;
  // 받은 세션이 마쳐 견줄 것이 생겼으면, 다른 세션이 일하고 있어도 견준 결과를 보인다.
  const waiting = asked ? working : running && !before;

  /** 고른 자리가 판과 키보드에 가리지 않게 위쪽으로 굴린다. */
  const reveal = (top: number) => {
    if (top >= scrolled.current && top <= scrolled.current + 200) return;
    setTimeout(() => list.current?.scrollTo({ y: Math.max(0, top - 24), animated: true }), 60);
  };
  const choose = async (x: number, y: number, up: number, again = false): Promise<void> => {
    const on = now.current;
    if (!on || (busy && !again)) return;
    const found = await pick({ workspaceId, id: on.id, x, y, up }).then((r) => r.picked, (e: unknown) => {
      toast.show(reason(e), { variant: "error" });
      return undefined;
    });
    if (found) {
      if (agent) setTo(agent.id);
      setPicked({ x, y, up, ...found });
      return reveal(found.rect.y * scale);
    }
    if (found === undefined) return;
    // 맥이 그림을 잊었거나(쉬면 끈다) 화면이 바뀐 것이다. 다시 찍어 똑같으면 누른 그대로 고른다.
    const next = again ? null : await take();
    if (next && alike(next, on)) return choose(x, y, up, true);
    setPicked(null);
    if (next) toast.show("그사이 화면이 바뀌었습니다. 한 번 더 눌러 주세요");
  };
  const turnTo = () => {
    const ids = agents.map((a) => a.id).sort();
    if (agent) setTo(ids[(ids.indexOf(agent.id) + 1) % ids.length] ?? null);
  };
  const submit = async () => {
    if (!picked || !agent || !note.trim() || sending) return;
    setSending(true);
    try {
      await send({ agentId: agent.id, detail: picked.detail, note: note.trim() });
      toast.show("보냈습니다. 다 고치면 이 화면을 다시 찍습니다", { variant: "success" });
      setSent(shot);
      ran.current = false;
      setAsked(agent.id);
      setPicked(null);
      setNote("");
    } catch (e) {
      toast.show(reason(e), { variant: "error" });
    } finally {
      setSending(false);
    }
  };

  /** 꺼진 개발 서버를 세션에 켜 달라고 한다. 켜고 턴을 마치면 다시 찍는다. */
  const wake = async () => {
    if (!agent || !page || sending) return;
    setSending(true);
    try {
      await send({ agentId: agent.id, note: `${page} 의 서버가 꺼져 있습니다. 서버를 다시 켜고 그 주소를 브라우저 탭에 열어 주세요.` });
      ran.current = false;
      setAsked(agent.id);
    } catch (e) {
      toast.show(reason(e), { variant: "error" });
    } finally {
      setSending(false);
    }
  };

  const round = (icon: string, label: string, onPress: () => void, on = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: on || pressed ? colors.surface2 : "transparent" })}>
      <Icon name={icon} size={20} color={on ? colors.foreground : colors.foregroundMuted} />
    </Pressable>
  );
  const word = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 10 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: size }}>{label}</Text>
    </Pressable>
  );
  const open = url ? () => void openExternalUrl(url) : null;

  const large = (label: string, onPress: () => void, main = false) => (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 20, borderRadius: 999, backgroundColor: main ? colors.accent : colors.surface2 }}>
      <Text style={{ color: main ? colors.accentForeground : colors.foreground, fontSize: size }}>{label}</Text>
    </Pressable>
  );
  if (shot?.down && page) {
    const local = LOOPBACK.test(page);
    return (
      <View key="down" style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24, backgroundColor: colors.surface0 }}>
        <Icon name="ServerOff" size={24} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontSize: size, textAlign: "center" }}>{local ? "이 화면의 서버가 꺼져 있습니다." : "페이지를 열지 못했습니다."}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: size - 1, textAlign: "center" }}>{page.replace(/^https?:\/\//, "")}</Text>
        {asked ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: size, textAlign: "center" }}>세션에 켜 달라고 했습니다. 켜지면 화면이 보입니다.</Text>
        ) : local && agent ? (
          large("세션에 켜 달라고 하기", () => void wake(), true)
        ) : null}
        {busy ? <ActivityIndicator color={colors.foregroundMuted} style={{ height: 44 }} /> : large("다시 확인", () => void take())}
      </View>
    );
  }
  if (!page || (error && !shot))
    return (
      <View key="none" style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24, backgroundColor: colors.surface0 }}>
        <Icon name="Globe" size={24} color={colors.foregroundMuted} />
        <Text style={{ color: page ? colors.foreground : colors.foregroundMuted, fontSize: size, textAlign: "center" }}>
          {page ? `화면을 찍지 못했습니다. ${error}` : seen === undefined ? "" : "세션이 브라우저로 페이지를 열면 여기에 그 화면이 보입니다."}
        </Text>
        {seen === null && !page ? (
          <Pressable accessibilityRole="button" onPress={() => void ask().then((next) => (next ? setSeen(next) : toast.show("아직 연 페이지가 없습니다")))} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 20, borderRadius: 999, backgroundColor: colors.surface2 }}>
            <Text style={{ color: colors.foreground, fontSize: size }}>다시 확인</Text>
          </Pressable>
        ) : null}
        {page ? (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pressable accessibilityRole="button" onPress={() => void take()} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 20, borderRadius: 999, backgroundColor: colors.surface2 }}>
              <Text style={{ color: colors.foreground, fontSize: size }}>다시 찍기</Text>
            </Pressable>
            {open ? (
              <Pressable accessibilityRole="button" onPress={open} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 20, borderRadius: 999, backgroundColor: colors.accent }}>
                <Text style={{ color: colors.accentForeground, fontSize: size }}>휴대폰 브라우저로 열기</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );

  const name = picked ? elementName(picked.detail) : null;
  const words = picked ? /^text: (.+)$/m.exec(picked.detail)?.[1] : null;
  return (
    // key 가 없으면 웹에서 앞의 빈 화면과 같은 View 를 이어 써 onLayout 이 오지 않는다.
    <View key="page" style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }} onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      {picked && name ? (
        // 키보드에 가리지 않게 위에 둔다.
        <View style={{ gap: 8, paddingLeft: 16, paddingRight: 8, paddingTop: 4, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: size }}>
              {name.short}
              {words ? <Text style={{ color: colors.foregroundMuted }}>{`  ${words}`}</Text> : null}
            </Text>
            {picked.up ? word("더 좁게", () => void choose(picked.x, picked.y, picked.up - 1)) : null}
            {picked.outermost ? null : word("더 넓게", () => void choose(picked.x, picked.y, picked.up + 1))}
            {round("X", "고르기 취소", () => (setPicked(null), setNote("")))}
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, paddingRight: 8 }}>
            <TextInput
              value={note}
              onChangeText={setNote}
              multiline
              autoFocus
              placeholder="어떻게 바꿀까요?"
              placeholderTextColor={colors.foregroundMuted}
              style={{ flex: 1, minWidth: 0, minHeight: 44, maxHeight: 120, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, color: colors.foreground, fontSize: 16 }}
            />
            <Pressable accessibilityRole="button" accessibilityLabel="보내기" disabled={!note.trim() || !agent || sending} onPress={() => void submit()} style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: note.trim() && agent ? colors.accent : colors.surface2 }}>
              <Icon name="ArrowUp" size={20} color={note.trim() && agent ? colors.accentForeground : colors.foregroundMuted} />
            </Pressable>
          </View>
          <Pressable disabled={agents.length < 2} onPress={turnTo} style={{ minHeight: agents.length > 1 ? 44 : 0, justifyContent: "center", marginBottom: agents.length > 1 ? -8 : 0 }}>
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: size - 1 }}>
              {agent ? `「${title || "세션"}」에 보냅니다${agents.length > 1 ? " · 눌러서 다른 세션으로" : ""}` : "이 워크스페이스에 세션이 없습니다"}
            </Text>
          </Pressable>
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 4, minHeight: 52, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: size }}>{page.replace(/^https?:\/\//, "")}</Text>
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: size - 1 }}>
              {busy ? "화면을 찍는 중" : error ? `다시 찍지 못했습니다 · ${error}` : waiting ? "세션이 일하는 중 · 끝나면 다시 찍습니다" : view ? `${view.at.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}에 찍음 · ${view === before ? "고치기 전 모습" : same ? "보낼 때와 똑같습니다" : "눌러서 요청하기"}` : ""}
            </Text>
          </View>
          {round("Smartphone", narrow ? "PC 폭으로 보기" : "휴대폰 폭으로 보기", () => (setNarrow((v) => !v), setZoomed(false)), narrow)}
          {narrow ? null : round(zoomed ? "ZoomOut" : "ZoomIn", zoomed ? "폭에 맞추기" : "크게 보기", () => setZoomed((v) => !v), zoomed)}
          {round("RotateCw", "다시 찍기", () => void take())}
          {open ? round("ExternalLink", "휴대폰 브라우저로 열기", open) : null}
        </View>
      )}
      {view && room ? (
        <ScrollView ref={list} onScroll={(e) => (scrolled.current = e.nativeEvent.contentOffset.y)} scrollEventThrottle={64} style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: picked ? 400 : before ? 76 : 0 }} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={false} onRefresh={() => void take()} />}>
          <ScrollView horizontal scrollEnabled={zoomed} keyboardShouldPersistTaps="handled">
            <Pressable
              accessibilityLabel="화면 그림. 누르면 그 자리의 요소를 고릅니다"
              onPress={({ nativeEvent: e }) => {
                if (view === before) return setOld(false);
                // 앱에서는 locationX, 웹에서는 offsetX 로 온다.
                const { offsetX = 0, offsetY = 0 } = e as { offsetX?: number; offsetY?: number };
                void choose(Math.round((e.locationX ?? offsetX) / scale), Math.round((e.locationY ?? offsetY) / scale), 0);
              }}
              style={{ width: view.width * scale, height: view.height * scale, opacity: busy ? 0.6 : 1 }}
            >
              <View style={{ pointerEvents: "none" }}>
                {view.tiles.map((tile, i) => (
                  <Image key={i} source={{ uri: `data:image/webp;base64,${tile.webp}` }} style={{ width: view.width * scale, height: tile.height * scale }} />
                ))}
              </View>
              {picked ? (
                <View style={{ pointerEvents: "none", position: "absolute", left: picked.rect.x * scale - 2, top: picked.rect.y * scale - 2, width: picked.rect.width * scale + 4, height: picked.rect.height * scale + 4, borderWidth: 2, borderRadius: 4, borderColor: colors.accent }} />
              ) : null}
            </Pressable>
          </ScrollView>
          {view.cut ? <Text style={{ padding: 16, color: colors.foregroundMuted, fontSize: size - 1, textAlign: "center" }}>긴 페이지라 여기까지만 찍었습니다.</Text> : null}
        </ScrollView>
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={colors.foregroundMuted} />
        </View>
      )}
      {before && !picked && !(same && (busy || waiting)) ? (
        <View style={{ pointerEvents: "box-none", position: "absolute", left: 0, right: 0, bottom: 16, alignItems: "center" }}>
          <Pressable accessibilityRole="button" onPress={() => (same ? void take(true) : setOld((v) => !v))} style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: old ? colors.accent : colors.surface2 }}>
            <Icon name={same ? "RefreshCw" : "ArrowLeftRight"} size={16} color={old ? colors.accentForeground : colors.foreground} />
            <Text style={{ color: old ? colors.accentForeground : colors.foreground, fontSize: size }}>{same ? "페이지를 새로 고쳐 다시 찍기" : old ? "고친 모습 보기" : "고치기 전 보기"}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
