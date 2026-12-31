import { openExternalUrl, useAgent, useRpc, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps, type PluginButtonContentProps, type PluginButtonIconProps, type PluginButtonRegistration, type PluginClientContext } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useEffect, useState, type ComponentType } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { listWorkspacePrs, prUrlsOf, unlinkPr, type PrInfo } from "../shared/contracts";
import { getPrReach, reachText } from "../shared/reach";
import { onFileChanges, usePrs } from "./data";
import type { Linked } from "./extension";
import { PrChips, prCompactLabel, prsOverall, shownPrs } from "./pr";
import { PrReach, REACH_KEY } from "./pr-reach";
import { Button, font, SPACE, toneColor, WEIGHT, type Tone } from "./ui";
import { reportUse } from "./web";

const REACH_MS = 10 * 60_000;
const NARROW = 900;

/** 워크스페이스 id → 지금 PR 들(라벨 순서). 팝오버가 열릴 때 읽는다. */
const latest = new Map<string, PrInfo[]>();
/** 워크스페이스 id → 그 PR 을 연(없으면 확장이 이은 것이 있는) 세션. */
const owners = new Map<string, string>();
/** 확장이 세션에 이은 것 하나. */
interface Link {
  key: string;
  data: unknown;
}
const links = new Map<string, Link>();

/** 세션에 이어진 것을 PR 옆에 보이는 확장. 진입점이 화면을 등록하기 전에 정한다. */
let linked: Linked | undefined;
export function setLinked(next: Linked | undefined) {
  linked = next;
}

/** 헤더 버튼 아이콘은 이름만으로는 색을 못 정하므로 상태 색을 입힌 컴포넌트를 만든다. 같은 모양은 재사용해 다시 그리지 않게 한다. */
const toneIcons = new Map<string, ComponentType<PluginButtonIconProps>>();
function toneIcon(name: string, tone: Tone) {
  const key = `${name}:${tone}`;
  let component = toneIcons.get(key);
  if (!component) {
    component = ({ size, color, theme }: PluginButtonIconProps) => (
      <Icon name={name} size={size} color={tone === "muted" ? color : toneColor(theme, tone)} />
    );
    toneIcons.set(key, component);
  }
  return component;
}

function checkLine(pr: PrInfo) {
  const c = pr.checkCounts;
  if (c.total === 0) return "체크 없음";
  return `체크 ${c.total}개: 통과 ${c.passed} · 실패 ${c.failed} · 진행 ${c.pending}`;
}

function PrPopover({ workspaceId, theme, layout, close }: PluginButtonContentProps) {
  useEffect(() => reportUse("dispatch-board", "pr-header"), []);
  return (
    <ScrollView>
      <PrList prs={latest.get(workspaceId) ?? []} link={links.get(workspaceId)} agentId={owners.get(workspaceId)} theme={theme} compact={layout.compact} close={close} />
    </ScrollView>
  );
}

function PrList({ prs, link, agentId, theme, compact, close }: { prs: readonly PrInfo[]; link: Link | undefined; agentId: string | undefined; theme: PluginButtonContentProps["theme"]; compact: boolean; close(): void }) {
  const data = useLinkedData(agentId, link?.key ?? null) ?? link?.data ?? null;
  const reach = useReachTexts(link ? prs : []);
  const Block = linked?.Block;
  return (
    <View style={{ padding: SPACE[3], maxWidth: compact ? undefined : 360 }}>
      {link && Block ? <Block theme={theme} compact={compact} linkKey={link.key} data={data} prs={prs} reached={(url) => reach.get(url)} agentId={agentId} close={close} /> : null}
      {prs.map((pr, i) => (
        <View
          key={pr.url}
          style={{
            gap: SPACE[3],
            ...(i > 0 || link ? { marginTop: SPACE[3], paddingTop: SPACE[3], borderTopWidth: 1, borderColor: theme.colors.border } : null),
          }}
        >
          <PrDetail pr={pr} agentId={agentId} theme={theme} compact={compact} close={close} />
        </View>
      ))}
    </View>
  );
}

function PrDetail({ pr, agentId, theme, compact, close }: { pr: PrInfo; agentId: string | undefined; theme: PluginButtonContentProps["theme"]; compact: boolean; close(): void }) {
  return (
    <>
      <View style={{ gap: SPACE[1] }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>PR #{pr.number}</Text>
        <Text numberOfLines={3} style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium, lineHeight: font(theme).body + 6 }}>
          {pr.title}
        </Text>
      </View>
      <PrChips pr={pr} theme={theme} />
      {pr.state === "OPEN" && !pr.draft ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{checkLine(pr)}</Text> : null}
      <PrReach theme={theme} compact={compact} pr={pr} agentId={agentId} close={close} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", marginLeft: -SPACE[3] }}>
        <Button
          theme={theme}
          compact={compact}
          size="sm"
          variant="ghost"
          icon="ExternalLink"
          label="GitHub 에서 열기"
          onPress={() => {
            void openExternalUrl(pr.url);
            close();
          }}
        />
        {agentId ? <Unlink theme={theme} compact={compact} pr={pr} agentId={agentId} close={close} /> : null}
      </View>
    </>
  );
}

/** 이 세션 일이 아닌 PR(예: 대신 열어 준 release PR)을 목록에서 뺀다. PR 자체는 그대로다. 잘못 누르지 않게 두 번 누른다. */
function Unlink({ theme, compact, pr, agentId, close }: { theme: PluginButtonContentProps["theme"]; compact: boolean; pr: PrInfo; agentId: string; close(): void }) {
  const unlink = useRpc(unlinkPr);
  const [step, setStep] = useState<"idle" | "sure" | "busy" | "failed">("idle");
  const press = () => {
    if (step === "busy") return;
    if (step !== "sure") return setStep("sure");
    setStep("busy");
    reportUse("dispatch-board", "pr-unlink");
    unlink({ agentId, url: pr.url }).then(({ ok }) => (ok ? close() : setStep("failed")), () => setStep("failed"));
  };
  return <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="Unlink" danger={step === "sure"} label={{ idle: "목록에서 빼기", sure: "한 번 더 누르면 뺍니다", busy: "빼는 중", failed: "빼지 못했습니다. 다시 누르기" }[step]} onPress={press} />;
}

/** 보이는 PR 들이 어디까지 나갔는지(url → 글). 팝오버와 같은 조회를 쓴다. */
function useReachTexts(prs: readonly PrInfo[]) {
  const read = useRpc(getPrReach);
  const results = useQueries({ queries: prs.filter((pr) => pr.state !== "CLOSED").map((pr) => ({ queryKey: [...REACH_KEY, pr.url, pr.state], queryFn: async () => ({ url: pr.url, ...(await read({ url: pr.url })) }), staleTime: REACH_MS })) });
  return new Map(results.flatMap(({ data }) => (data ? [[data.url, reachText(data.stages)] as const] : [])));
}

/** 확장이 읽는 지금 상태. linked 는 플러그인이 떠 있는 동안 바뀌지 않아 훅 순서가 그대로다. */
// biome-ignore lint/correctness/useHookAtTopLevel: linked 는 떠 있는 동안 바뀌지 않는다.
const useLinkedData = (agentId: string | null | undefined, key: string | null): unknown => (linked ? linked.useData(agentId, key) : null);

const usePrsOf = (agentId: string | null | undefined) => usePrs(useAgent(agentId ?? "", (a) => prUrlsOf(a.labels?.pr)));

const useLinkKey = (agentId: string | null | undefined) => useAgent(agentId ?? "", (a) => linked?.keyOf(a.labels ?? {}) ?? null) ?? null;

/** 단추 글. 폭이 좁아 뒤가 잘리므로 PR 을 앞에 두고, 이어진 것이 PR 을 못 따라왔을 때만 그것을 앞세운다. */
function buttonLabel(prs: readonly PrInfo[], reach: (url: string) => string | undefined, link: ReturnType<Linked["text"]> | null) {
  const { shown, rest } = shownPrs(prs);
  const parts = [...shown.map((pr) => prCompactLabel(pr, reach(pr.url))), ...(rest > 0 ? [`외 ${rest}`] : [])];
  return (!link ? parts : link.late ? [link.late, ...parts] : [...parts, link.short]).join(" · ");
}

function PillPopover({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const prs = usePrsOf(agentId);
  const key = useLinkKey(agentId);
  useEffect(() => reportUse("dispatch-board", "pr-pill"), []);
  return (
    <ScrollView>
      <PrList prs={prs} link={key ? { key, data: null } : undefined} agentId={agentId ?? undefined} theme={theme} compact={layout.compact} close={close} />
    </ScrollView>
  );
}

/** 폴드·휴대폰 폭에서는 Paseo 가 상단바 단추를 「…」 안으로 숨긴다. 그때만 작성창 위에 같은 내용을 여는 알약을 둔다. */
export function PrPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const prs = usePrsOf(agentId);
  const narrow = useWindowDimensions().width < NARROW;
  const top = prsOverall(prs);
  const reach = useReachTexts(narrow ? shownPrs(prs).shown : []);
  const key = useLinkKey(agentId);
  const data = useLinkedData(agentId, narrow ? key : null);
  const reachOf = (url: string) => reach.get(url);
  if (!narrow || !(top || key)) return null;
  return <ComposerPill icon={top?.icon ?? linked?.icon ?? "Link"} label={buttonLabel(prs, reachOf, linked && key ? linked.text(key, data, prs, reachOf) : null)} onPress={() => openPopover(PillPopover)} />;
}

/** 세션 상단바(워크스페이스 헤더)에 그 워크스페이스 세션의 PR 번호·상태 버튼을 단다. 누르면 자세한 상태를 띄운다. */
export function registerPrButtons(client: PluginClientContext) {
  const buttons = new Map<string, { registration: PluginButtonRegistration; key: string }>();
  let stopped = false;
  let seq = 0;
  /** PR url → 어디까지 나갔는지(「dev」「main」「운영」). 상단바에는 한 번 읽은 값을 보이고 REACH_MS 가 지나면 다시 읽는다. 자세한 것은 팝오버가 새로 읽는다. */
  const reached = new Map<string, { at: number; text: string }>();
  const readReach = async (prs: readonly PrInfo[]) => {
    const stale = prs.filter((pr) => pr.state !== "CLOSED" && Date.now() - (reached.get(pr.url)?.at ?? 0) > REACH_MS);
    let changed = false;
    for (const pr of stale) {
      const before = reached.get(pr.url)?.text ?? "";
      reached.set(pr.url, { at: Date.now(), text: before });
      const { stages } = await client.rpc(getPrReach, { url: pr.url }).catch(() => ({ stages: null }));
      if (stopped || !stages) continue;
      const text = reachText(stages);
      reached.set(pr.url, { at: Date.now(), text });
      changed ||= text !== before;
    }
    if (changed) void tick();
  };
  const tick = async () => {
    const mine = ++seq;
    try {
      const { items, linked: found } = await client.rpc(listWorkspacePrs, {});
      // 알림이 몰려 겹친 요청 중 늦게 온 옛 응답이 최신 상태를 덮지 않게 한다.
      if (stopped || mine !== seq) return;
      const grouped = new Map<string, PrInfo[]>();
      for (const { workspaceId, agentId, pr } of items) {
        grouped.set(workspaceId, [...(grouped.get(workspaceId) ?? []), pr]);
        owners.set(workspaceId, agentId);
      }
      links.clear();
      for (const { workspaceId, agentId, key, data } of found) {
        links.set(workspaceId, { key, data });
        if (grouped.has(workspaceId)) continue;
        grouped.set(workspaceId, []);
        owners.set(workspaceId, agentId);
      }
      const seen = new Set<string>();
      for (const [workspaceId, prs] of grouped) {
        seen.add(workspaceId);
        latest.set(workspaceId, prs);
        const top = prsOverall(prs);
        const link = links.get(workspaceId);
        if (!top && !link) continue;
        // 상태는 아이콘·색으로 나타내고, 글자는 번호와 손봐야 할 것(CI 실패·수정 요청·충돌)만 쓴다. 자세한 건 팝오버에 있다.
        // 끝난 PR 에 열린 PR 이 가리지 않게 세션 줄 배지와 같은 순서·줄임을 쓴다.
        const reachOf = (url: string) => reached.get(url)?.text;
        const text = linked && link ? linked.text(link.key, link.data, prs, reachOf) : null;
        const label = buttonLabel(prs, reachOf, text);
        const { icon, tone } = top ?? { icon: linked?.icon ?? "Link", tone: "muted" as const };
        const prTitle = prs.length === 1 ? `PR #${prs[0].number} ${prs[0].title}` : prs.length > 0 ? `PR ${prs.map((pr) => `#${pr.number}`).join(", ")}` : null;
        const title = [text?.title, prTitle].filter(Boolean).join(" · ");
        const key = `${icon}:${tone}:${title}:${label}:${prs.map((pr) => pr.title).join("|")}`;
        const existing = buttons.get(workspaceId);
        if (existing?.key === key) continue;
        const button = {
          title,
          icon: toneIcon(icon, tone),
          label,
          behavior: { kind: "popover" as const, Content: PrPopover },
        };
        if (existing) {
          existing.registration.update(button);
          existing.key = key;
        } else {
          buttons.set(workspaceId, { registration: client.addHeaderButton({ id: "pr", workspaceId, button }), key });
        }
      }
      for (const [workspaceId, { registration }] of buttons) {
        if (seen.has(workspaceId)) continue;
        registration.remove();
        buttons.delete(workspaceId);
        latest.delete(workspaceId);
      }
      void readReach([...grouped.values()].flatMap((prs) => shownPrs(prs).shown));
    } catch (error) {
      if (!stopped) console.error("[dispatch-board] 상단바 PR 상태 읽기 실패", error instanceof Error ? error.message : error);
    }
  };
  void tick();
  // PR 상태가 바뀌거나(prs) 카드 동기화가 PR 라벨을 맞추거나(board) 구독이 다시 시작되면(all) 다시 읽는다.
  const offChanges = onFileChanges((kind) => {
    if (kind === "prs" || kind === "board" || kind === "all") void tick();
  });
  return () => {
    stopped = true;
    offChanges();
    for (const { registration } of buttons.values()) registration.remove();
    buttons.clear();
    latest.clear();
    links.clear();
  };
}
