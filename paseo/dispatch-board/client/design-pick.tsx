import { useAgent, useRpc, useWorkspaceLayout, type PluginClientContext, type PluginTimelineItemProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { HtmlFrame, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import { z } from "zod";
import { DESIGN_HASH, DESIGN_PICK_KIND, designPickCard, optionLabel, readDesign, submitDesignPick, type DesignPickCard } from "../shared/design-pick";
import { IconButton, labelOf, PaneBar, PaneButton, PaneHead, useAskCardRow, type PaneProps } from "./ask-dock";
import { useAskState } from "./ask-state";
import { decodeUtf8 } from "./bytes";
import { ChatCard } from "./chat-card";
import { HtmlPage, openHtmlFile } from "./html-page";
import { Button, controlHeight, FieldInput, font, Icon, RADIUS, SPACE, WEIGHT } from "./ui";
import { reportUse } from "./web";

/*
 * 시안 고르기(대화 행은 design_pick 도구가 붙인다, server/design-pick.ts).
 * 웹·데스크톱은 답할 판의 DesignPane 에서 고르고 대화에는 한 줄만 남는다. 휴대폰 앱은 대화 안 카드에서 고른다.
 * 시안 페이지가 프레임보다 넓으면(가로로 넘치면) 프레임 폭에 맞춰 축소해 모바일·좁은 칸에서도 레이아웃이 깨지지 않게 한다.
 * 고르고 「보내기」를 누르면 서버가 세션에 「[시안 선택] …」 메시지를 보내고 카드를 고른 상태로 바꾼다.
 */

const FRAME = { min: 240, max: 640 };

function fileName(path: string) {
  return path.split("/").pop() ?? path;
}

/** 프레임 안 클릭은 바깥 Pressable 에 닿지 않아, 페이지가 클릭을 알리게 한다. */
const CLICK_RELAY = `<script>document.addEventListener("click", function () { window.parent.postMessage({ designPick: "click" }, "*"); }, true);</script>`;

/** 페이지가 프레임 폭보다 넓으면 html zoom 으로 폭에 맞춘다(폭이 바뀔 때만 다시 잰다). */
export const FIT_WIDTH = `<script>(function(){var r=document.documentElement,w=-1;function fit(){if(r.clientWidth===w)return;w=r.clientWidth;r.style.zoom="";var s=r.scrollWidth;if(s>w+1)r.style.zoom=String(w/s);}addEventListener("load",fit);addEventListener("resize",fit);if(document.fonts)document.fonts.ready.then(function(){w=-1;fit();});})();</script>`;

/**
 * 화면 밖에서 뜬 페이지의 높이를 알린다. HtmlFrame 은 requestAnimationFrame 에서 재는데 화면 밖 프레임에서는 멈춰, 위로 밀려난 시안이 스크롤로 보일 때에야 늘어나며 화면을 민다.
 * 화면 안 프레임은 HtmlFrame 이 재게 두고 알리지 않는다(100vh 를 쓰는 페이지가 두 번 늘어나지 않게).
 */
const HEIGHT_REPORT = `<script>addEventListener("load",function(){var t=setTimeout(function(){var b=document.body;if(b)window.parent.postMessage({designPick:"height",height:Math.ceil(b.getBoundingClientRect().bottom+scrollY+(parseFloat(getComputedStyle(b).marginBottom)||0))},"*");},100);requestAnimationFrame(function(){clearTimeout(t);});});</script>`;

function useDesign(path: string) {
  const read = useRpc(readDesign);
  const client = useQueryClient();
  const queryKey = ["design-pick", path];
  const load = async () => {
    const known = client.getQueryData<{ hash: string; html: string }>(queryKey);
    const bytes = await read({ path, have: known?.hash });
    if (known && !bytes.length) return known;
    return { hash: decodeUtf8(bytes.subarray(0, DESIGN_HASH)), html: decodeUtf8(bytes.subarray(DESIGN_HASH)) };
  };
  return useQuery({ queryKey, queryFn: load, staleTime: Infinity, refetchOnMount: "always", retry: false }); // 같은 경로를 고쳐 다시 띄운 시안이 옛 캐시로 보이지 않게
}

/** fixed 를 주면 그 높이로 고정하고 안에서 스크롤한다. max 를 주면 거기까지만 보이고 손가락은 대화를 넘긴다. */
function Preview({ path, theme, onPress, fixed, max }: { path: string; theme: PluginTheme; onPress?(): void; fixed?: number; max?: number }) {
  const query = useDesign(path);
  const [height, setHeight] = useState<number>();
  // 문서가 몇 MB 라 다시 그릴 때마다 이어 붙이면 프레임이 매번 통째로 비교한다.
  const clickable = Boolean(onPress);
  const design = query.data?.html;
  const html = useMemo(() => (design ? FIT_WIDTH + HEIGHT_REPORT + (clickable ? CLICK_RELAY : "") + design : null), [design, clickable]);
  if (!html) {
    return <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, padding: SPACE[3] }}>{query.error ? (query.error as Error).message : "읽는 중…"}</Text>;
  }
  return (
    <View style={{ borderRadius: RADIUS.md, overflow: "hidden", backgroundColor: "#fff" }}>
      <HtmlFrame
        html={html}
        autoHeight={fixed ? false : max ? { min: 120, max } : FRAME}
        height={fixed ?? (height && max ? Math.min(height, max) : height)}
        // 휴대폰 앱에서는 카드 안 스크롤이 대화 스크롤과 다퉈 늘 대화를 넘기게 한다.
        scrollEnabled={Platform.OS === "web" && !max}
        onMessage={(raw) => {
          const m = raw as { designPick?: string; height?: unknown } | null;
          if (m?.designPick === "click") onPress?.();
          else if (m?.designPick === "height" && typeof m.height === "number") setHeight(m.height);
        }}
      />
    </View>
  );
}

/** 시안 문서의 <title>. 없으면 파일 이름. */
export function useDesignName(path: string) {
  const html = useDesign(path).data?.html;
  return useMemo(() => /<title[^>]*>([^<]{1,80})<\/title>/i.exec(html ?? "")?.[1].trim() || fileName(path), [html, path]);
}

/** 나란히 볼 때의 축소판. 좁은 칸에서도 데스크톱 배치 그대로 보이게 THUMB.width 로 그려 줄인다. 누름은 카드가 받는다. */
const THUMB = { width: 1280, height: 860 };
function Thumb({ path, theme }: { path: string; theme: PluginTheme }) {
  const query = useDesign(path);
  const [width, setWidth] = useState(0);
  const scale = width / THUMB.width;
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} pointerEvents="none" style={{ height: Math.round(THUMB.height * scale) || 160, overflow: "hidden", backgroundColor: "#fff" }}>
      {query.data && width ? (
        <View style={{ position: "absolute", top: 0, left: 0, width: THUMB.width, height: THUMB.height, transform: [{ scale }], transformOrigin: "0 0" }}>
          <HtmlFrame html={query.data.html} autoHeight={false} height={THUMB.height} scrollEnabled={false} />
        </View>
      ) : (
        <Text style={{ color: query.error ? theme.colors.statusDanger : "#666", fontSize: font(theme).meta, padding: SPACE[3] }}>{query.error ? (query.error as Error).message : "읽는 중…"}</Text>
      )}
    </View>
  );
}

/** 축소판을 누르면 고르고, 「크게」를 누르면 판 안에서 크게 연다. */
function ThumbCard({ path, index, chosen, onChoose, onOpen, theme, compact }: { compact: boolean; path: string; index: number; chosen: boolean; onChoose(): void; onOpen(): void; theme: PluginTheme }) {
  const name = useDesignName(path);
  return (
    <Pressable
      testID="db-ask-option"
      accessibilityRole="radio"
      accessibilityLabel={labelOf(name, `${optionLabel(index)} 안 고르기`)}
      aria-checked={chosen}
      onPress={onChoose}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flex: 1,
        minWidth: 0,
        borderRadius: RADIUS.lg,
        borderWidth: 2,
        borderColor: chosen ? theme.colors.accent : hovered ? theme.colors.foregroundMuted : theme.colors.border,
        backgroundColor: theme.colors.surface0,
        overflow: "hidden",
      })}
    >
      <Thumb path={path} theme={theme} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingLeft: SPACE[3], paddingRight: SPACE[1], paddingVertical: SPACE[1], borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <Text style={{ color: chosen ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{optionLabel(index)}</Text>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
          {name}
        </Text>
        {compact ? (
          <IconButton theme={theme} compact name="Maximize2" label={`${name} 크게 보기`} onPress={onOpen} />
        ) : (
          <Button theme={theme} size="sm" variant="ghost" icon="Maximize2" label="크게" accessibilityLabel={labelOf(name, "크게 보기")} onPress={onOpen} />
        )}
      </View>
    </Pressable>
  );
}

/** 이름까지 적은 탭 하나가 읽히는 최소 폭. 이보다 좁으면 A·B·C 만 두고 보고 있는 안의 이름을 옆에 적는다. */
const NAMED_TAB = 200;

/** 시안을 하나씩 넘겨 보는 줄. */
function DesignTabs({ card, index, onChange, theme, compact, children }: { card: DesignPickCard; index: number; onChange(index: number): void; theme: PluginTheme; compact: boolean; children?: ReactNode }) {
  const [width, setWidth] = useState(0);
  const named = width / card.paths.length >= NAMED_TAB;
  const name = useDesignName(card.paths[index]);
  return (
    <View accessibilityRole="radiogroup" onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
      {card.paths.map((path, i) => (
        <DesignTab key={path} path={path} index={i} named={named} selected={index === i} onPress={() => onChange(i)} theme={theme} compact={compact} />
      ))}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, paddingLeft: SPACE[1], color: theme.colors.foreground, fontSize: font(theme).body }}>
        {named ? "" : name}
      </Text>
      {children}
    </View>
  );
}

function DesignTab({ path, index, named, selected, onPress, theme, compact }: { path: string; index: number; named: boolean; selected: boolean; onPress(): void; theme: PluginTheme; compact: boolean }) {
  const name = useDesignName(path);
  return (
    <Pressable
      testID="db-ask-option"
      accessibilityRole="radio"
      aria-checked={selected}
      accessibilityLabel={labelOf(name, `${optionLabel(index)} 안 크게 보기`)}
      onPress={onPress}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexShrink: 1, flexDirection: "row", alignItems: "center", gap: SPACE[1.5], height: controlHeight(compact, "sm"), paddingHorizontal: SPACE[3], borderRadius: RADIUS.lg, backgroundColor: selected || hovered ? theme.colors.surface2 : "transparent" })}
    >
      <Text style={{ color: selected ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{optionLabel(index)}</Text>
      {named ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, color: selected ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font(theme).body }}>
          {name}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** 판 높이는 창의 80%(ask-place.ts 의 CSS). head 는 제목·덧붙일 말·여백, foot 은 축소판 아래 이름 줄, min 은 높이에 맞춰 줄일 때의 최소 폭이다. */
const PANE = { ratio: 0.8, head: 136, foot: 44, min: 300 };

/** 시안을 모두 같은 크기로 놓는 열 수와 카드 폭. 넷은 2×2, 그 밖에는 한 줄에 셋까지. 모든 줄이 판 높이에 들어오게 폭을 줄이고, min 보다 작아질 때만 스크롤한다. */
function gridOf(count: number, width: number, height: number, compact: boolean) {
  const fit = Math.max(1, Math.floor((width + SPACE[2]) / ((compact ? 140 : 200) + SPACE[2])));
  const columns = Math.min(count === 4 ? 2 : 3, count, fit);
  const rows = Math.ceil(count / columns);
  const rowHeight = (height * PANE.ratio - PANE.head - SPACE[2] * (rows - 1)) / rows;
  const card = Math.floor(Math.min((width - SPACE[2] * (columns - 1)) / columns, Math.max(PANE.min, ((rowHeight - PANE.foot) * THUMB.width) / THUMB.height)));
  return { card, total: card * columns + SPACE[2] * (columns - 1) };
}

/** 답할 판의 시안 고르기. 나란히 보다가 「크게」를 누르면 그 안이 크게 열리고, 보고 있는 안이 곧 고른 안이다. */
export function DesignPane({ id, agentId, theme, compact, tools, card }: PaneProps & { card: DesignPickCard }) {
  const submit = useRpc(submitDesignPick);
  const [state, patch] = useAskState(id);
  const { height } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const grid = gridOf(card.paths.length, width, height, compact);
  const chosen = state.picks[0]?.[0] ?? null;
  const note = state.texts[0] ?? "";
  const choose = (index: number, big = state.big) => patch({ picks: { 0: [index] }, big: big === null ? null : index, error: null });

  const send = () => {
    if (chosen === null) return;
    patch({ sent: true, error: null });
    reportUse("dispatch-board", "ask-design");
    submit({ agentId, card, index: chosen, note }).catch((e: unknown) => patch({ sent: false, error: e instanceof Error ? e.message : String(e) }));
  };
  return (
    <>
      <PaneHead theme={theme} icon="Columns3" title={card.question} tools={tools} />
      {state.big === null ? (
        <ScrollView style={{ flexShrink: 1 }}>
          <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2], alignSelf: "center", width: width ? grid.total : "100%" }}>
              {card.paths.map((path, i) => (
                // 마지막 줄에 남은 시안이 늘어나지 않게 폭을 모두 같게 정한다.
                <View key={path} style={{ width: width ? grid.card : "30%", flexDirection: "row" }}>
                  <ThumbCard path={path} index={i} chosen={chosen === i} onChoose={() => choose(i)} onOpen={() => choose(i, i)} theme={theme} compact={compact} />
                </View>
              ))}
            </View>
          </View>
        </ScrollView>
      ) : (
        <>
          <DesignTabs card={card} index={state.big} onChange={(i) => choose(i)} theme={theme} compact={compact}>
            <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="Columns3" label="나란히" onPress={() => patch({ big: null })} />
          </DesignTabs>
          <View style={{ flexShrink: 1, minHeight: 0, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" }}>
            <Preview key={card.paths[state.big]} path={card.paths[state.big]} theme={theme} fixed={Math.max(200, Math.round(height * PANE.ratio) - 180)} />
          </View>
        </>
      )}
      <PaneBar theme={theme} compact={compact} value={note} placeholder="덧붙일 말" onChange={(text) => patch({ texts: { 0: text }, error: null })} onEnter={send} error={state.error}>
        <View testID="db-ask-primary" aria-disabled={chosen === null}>
          <PaneButton theme={theme} compact={compact} variant={chosen === null ? "secondary" : "default"} disabled={chosen === null} label={chosen === null ? "보내기" : `${optionLabel(chosen)} 안 보내기`} onPress={send} />
        </View>
      </PaneBar>
    </>
  );
}

/**
 * 휴대폰 앱의 시안 하나. 카드 전체가 고르기 버튼이다. 시안은 세로로 쌓는다(2026-12-22 사용자가 탭 대신 정함).
 * 셋을 한두 화면 안에서 견줄 수 있게 하나에 창 높이의 1/3 까지만 보이고, 나머지는 크게 보기로 본다.
 */
function Option({ card, index, chosen, onChoose, onOpen, theme }: { card: DesignPickCard; index: number; chosen: boolean; onChoose(): void; onOpen(): void; theme: PluginTheme }) {
  const path = card.paths[index];
  const name = useDesignName(path);
  const { height } = useWindowDimensions();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={labelOf(name, `${optionLabel(index)} 안 고르기`)}
      aria-selected={chosen}
      onPress={onChoose}
      style={{ gap: SPACE[2], padding: SPACE[2], borderRadius: RADIUS.lg, borderWidth: chosen ? 2 : 1, borderColor: chosen ? theme.colors.accent : theme.colors.border }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>
          {optionLabel(index)} · {name}
        </Text>
        {chosen ? <Icon name="CircleCheck" size={16} color={theme.colors.accent} /> : null}
        <IconButton theme={theme} compact name="Maximize2" label={`${name} 크게 보기`} onPress={onOpen} />
      </View>
      <Preview path={path} theme={theme} onPress={onChoose} max={Math.round(height * 0.32)} />
    </Pressable>
  );
}

/** 휴대폰 앱에서 고른 안과 덧붙일 말. 대화 안 카드와 크게 보기 탭이 같이 쓴다. */
function useDesignAnswer(agentId: string, card: DesignPickCard) {
  const submit = useRpc(submitDesignPick);
  const [state, patch] = useAskState(card.id);
  const chosen = state.picks[0]?.[0] ?? null;
  const note = state.texts[0] ?? "";
  return {
    chosen,
    note,
    sending: state.sent,
    error: state.error,
    choose: (index: number) => patch({ picks: { 0: [index] }, error: null }),
    setNote: (text: string) => patch({ texts: { 0: text } }),
    /** 보냈으면 true. 실패하면 고른 안과 말은 그대로 두고 이유를 남긴다. */
    send: async () => {
      if (chosen === null || state.sent) return false;
      patch({ sent: true, error: null });
      try {
        await submit({ agentId, card, index: chosen, note });
        return true;
      } catch (e) {
        patch({ sent: false, error: e instanceof Error ? e.message : String(e) });
        return false;
      }
    },
  };
}

const PANEL = "design-view";
/** 탭 params 에는 글과 숫자만 담긴다. */
const panelParams = z.object({ workspaceId: z.string(), agentId: z.string(), id: z.string(), question: z.string(), paths: z.string(), index: z.number() });
type DesignView = z.infer<typeof panelParams>;
let openDesigns: ((workspaceId: string, view: { agentId: string; card: DesignPickCard; index: number }) => void) | null = null;

/** 휴대폰 앱의 시안 크게 보기. 대화로 돌아가지 않고 안을 넘겨 보고 그 자리에서 보낸다. 보고 있는 안이 곧 고른 안이다. */
function DesignViewPanel({ params, revision, theme, tab }: PluginWorkspacePanelProps<DesignView>) {
  const { agentId, id, question, paths } = params;
  const card = useMemo<DesignPickCard>(() => ({ id, question, paths: z.array(z.string()).parse(JSON.parse(paths)), picked: null }), [id, question, paths]);
  const layout = useWorkspaceLayout(params.workspaceId);
  const { chosen, choose, sending, error, send } = useDesignAnswer(agentId, card);
  const index = chosen ?? params.index;
  const { setTitle } = tab;
  useEffect(() => setTitle("시안"), [setTitle]);
  // 카드에서 다른 안을 크게 열면 같은 탭이 그 안으로 넘어간다.
  useEffect(() => choose(params.index), [params.index, revision]);
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingHorizontal: SPACE[2], paddingVertical: SPACE[1], gap: SPACE[1], borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <DesignTabs card={card} index={index} onChange={choose} theme={theme} compact>
          <PaneButton theme={theme} compact size="sm" variant="default" disabled={sending} label={sending ? "보내는 중…" : `${optionLabel(index)} 안 보내기`} onPress={() => void send().then((ok) => ok && layout.close(tab.id))} />
        </DesignTabs>
        {error ? <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).meta }}>{error}</Text> : null}
      </View>
      <HtmlPage key={card.paths[index]} path={card.paths[index]} theme={theme} />
    </View>
  );
}

/** 대화 안 카드. 판이 있는 화면에서는 한 줄로 줄이고, 휴대폰 앱에서는 카드에서 바로 고른다. */
function DesignPickView({ item, theme, agentId, layout }: PluginTimelineItemProps<DesignPickCard>) {
  const card = item.data;
  const workspaceId = useAgent(agentId, (a) => a.workspaceId);
  const docked = useAskCardRow(agentId, { kind: "design", card });
  const [shown, setShown] = useState(false);
  const { chosen, choose, note, setNote, sending, error, send } = useDesignAnswer(agentId, card);
  const { picked } = card;

  if (picked || docked)
    return (
      <ChatCard
        theme={theme}
        icon="Columns3"
        title={card.question}
        right={
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
            <Button theme={theme} compact={layout.compact} size="sm" variant="ghost" icon={shown ? "ChevronUp" : "ChevronDown"} label={shown ? "접기" : `시안 ${card.paths.length}개 보기`} onPress={() => setShown(!shown)} />
            {!picked && docked?.reopen ? <Button theme={theme} compact={layout.compact} size="sm" label="고르기" onPress={docked.reopen} /> : null}
          </View>
        }
        note={picked ? null : docked?.reopen ? "아직 고르지 않았습니다." : "아래에서 고릅니다."}
      >
        {shown ? <Shown card={card} theme={theme} compact={layout.compact} onOpen={(path) => workspaceId && openHtmlFile(workspaceId, path)} /> : null}
      </ChatCard>
    );

  return (
    <ChatCard
      theme={theme}
      icon="Columns3"
      title={card.question}
      error={error}
      actions={<PaneButton theme={theme} compact={layout.compact} variant="default" disabled={chosen === null || sending} label={sending ? "보내는 중…" : chosen === null ? "보내기" : `${optionLabel(chosen)} 안 보내기`} onPress={() => void send()} />}
    >
      {card.paths.map((path, index) => (
        <Option key={path} card={card} index={index} chosen={chosen === index} onChoose={() => choose(index)} onOpen={() => workspaceId && openDesigns?.(workspaceId, { agentId, card, index })} theme={theme} />
      ))}
      <FieldInput theme={theme} compact={layout.compact} multiline value={note} onChangeText={setNote} placeholder="덧붙일 말" style={{ minHeight: 64 }} />
    </ChatCard>
  );
}

/** 지난 시안 다시 보기: 탭으로 하나씩. 고른 안부터 보인다. */
function Shown({ card, theme, compact, onOpen }: { card: DesignPickCard; theme: PluginTheme; compact: boolean; onOpen(path: string): void }) {
  const [index, setIndex] = useState(card.picked?.index ?? 0);
  return (
    <>
      <DesignTabs card={card} index={index} onChange={setIndex} theme={theme} compact={compact}>
        {card.picked?.index === index ? <Text style={{ paddingRight: SPACE[2], color: theme.colors.accent, fontSize: font(theme).meta }}>고른 안</Text> : null}
        <IconButton theme={theme} compact={compact} name="Maximize2" label="크게 보기" onPress={() => onOpen(card.paths[index])} />
      </DesignTabs>
      <Preview key={card.paths[index]} path={card.paths[index]} theme={theme} />
    </>
  );
}

export function registerDesignPick(client: PluginClientContext) {
  const removeRenderer = client.addTimelineRenderer({ kind: DESIGN_PICK_KIND, version: 1, schema: designPickCard, Component: DesignPickView });
  if (Platform.OS === "web") return () => void removeRenderer();
  openDesigns = (workspaceId, { agentId, card, index }) =>
    void client.workspaceLayout(workspaceId).open({ panelId: PANEL, params: { workspaceId, agentId, id: card.id, question: card.question, paths: JSON.stringify(card.paths), index } });
  const removePanel = client.addWorkspacePanel({ id: PANEL, title: "시안", icon: "Columns3", params: panelParams, identity: (p) => p.id, Component: DesignViewPanel });
  return () => {
    openDesigns = null;
    void removeRenderer();
    void removePanel();
  };
}
