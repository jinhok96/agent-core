import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, useSettings, type PluginClientContext, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { prUrlsOf } from "../shared/contracts";
import { baseLabel, finishPrompt, finishSettings, getFinish, type FinishInfo, type FinishPlan } from "../shared/finish";
import { usePrs } from "./data";
import { Button, controlHeight, font, Icon, RADIUS, Segmented, SPACE, WEIGHT } from "./ui";
import { reportUse } from "./web";

/*
 * 마무리. 검수·전후 비교·PR·머지·dev 반영을 하나씩 부탁하지 않고 골라서 한 번에 시킨다. 머지·배포는 되돌리기 어려워
 * 바로 보내지 않고 작성창에 넣는다. 검수·전후 비교는 고른 대로 기억해 다음에 켜 둔다.
 */

const FINISH_KEY = ["finish"];
let composers: PluginClientContext["composers"] = () => [];
export function registerFinish(client: PluginClientContext) {
  composers = (selector) => client.composers(selector);
}

/** 그 세션 작성창에 글을 넣는 함수. 쓰던 글이 있으면 다음 줄에 붙인다. */
export function useSay(agentId: string | null | undefined, close: () => void) {
  const toast = useToast();
  return (use: string, text: string) => {
    reportUse("dispatch-board", use);
    close();
    const composer = agentId ? composers({ agentId })[0] : undefined;
    if (!composer) return void toast.error("이 세션의 작성창을 찾지 못했습니다");
    composer.focus().then(
      () => composer.insertText(composer.prompt.trim() ? `\n${text}` : text),
      () => toast.error("작성창을 열지 못했습니다"),
    );
  };
}

function Step({ theme, compact, on, disabled = false, label, hint, onToggle }: { theme: PluginTheme; compact: boolean; on: boolean; disabled?: boolean; label: string; hint?: string; onToggle(): void }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      aria-checked={on}
      disabled={disabled}
      accessibilityLabel={label}
      onPress={onToggle}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE[2], minHeight: controlHeight(compact), paddingHorizontal: SPACE[2], borderRadius: RADIUS.md, backgroundColor: hovered && !disabled ? theme.colors.surface2 : "transparent", opacity: disabled ? 0.55 : 1 })}
    >
      <View style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center", borderRadius: 4, borderWidth: 1, borderColor: on ? theme.colors.accent : theme.colors.border, backgroundColor: on ? theme.colors.accent : "transparent" }}>
        {on ? <Icon name="Check" size={12} color={theme.colors.accentForeground} /> : null}
      </View>
      <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>{label}</Text>
      {hint ? <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{hint}</Text> : null}
    </Pressable>
  );
}

/** 세션 작업 폴더의 변경. 다시 열 때마다 읽는다. */
export function useFinishInfo(workspaceId: string | null | undefined) {
  const read = useRpc(getFinish);
  return useQuery({ queryKey: [...FINISH_KEY, workspaceId], queryFn: () => read({ workspaceId: workspaceId as string }), enabled: Boolean(workspaceId) }).data?.info ?? null;
}

/** 마무리 단계 고르기. pr 이 있으면 그 PR 을, 없으면 info 의 브랜치를 마무리한다. */
export function FinishForm({ theme, compact, agentId, info, pr, merged, close }: { theme: PluginTheme; compact: boolean; agentId: string | null | undefined; info: FinishInfo | null; pr?: { number: number; draft: boolean; base: string; dev: "out" | "in" | "pending" }; merged?: number; close(): void }) {
  const settings = useSettings(finishSettings);
  const [changed, setChanged] = useState<Partial<FinishPlan>>({});
  const plan: FinishPlan = { review: true, compare: true, merge: false, dev: false, ...(settings.status === "ready" ? settings.values : null), ...changed };
  const [base, setBase] = useState(pr?.base ?? info?.bases[0] ?? "main");
  const say = useSay(agentId, close);
  const toggle = (key: keyof FinishPlan) => () => setChanged((now) => ({ ...now, [key]: !plan[key] }));
  const canCompare = info ? info.ui : true;
  // dev 가 없는 레포에서는 뺀다. PR 이 dev 에 있는지 읽는 동안에도 줄은 두어, 뒤늦게 끼어들며 아래 단추를 밀지 않게 한다.
  const dev = info?.dev === false || pr?.base === "dev" ? null : pr ? pr.dev : info ? "out" : null;
  const compare = canCompare && !info?.compared && plan.compare;
  const chosen: FinishPlan = { ...plan, compare, dev: dev === "out" && plan.dev };
  const empty = pr && !chosen.review && !chosen.compare && !chosen.merge && !chosen.dev;
  return (
    // PR 팝오버는 바깥 여백이 있어, 줄 안쪽 여백만큼 당겨 위 글과 왼쪽을 맞춘다.
    <View style={{ gap: SPACE[2], marginHorizontal: pr ? -SPACE[2] : 0 }}>
      {pr || !info || info.bases.length < 2 ? null : (
        <View style={{ gap: SPACE[1], paddingHorizontal: SPACE[2], alignItems: "flex-start" }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>PR 을 열 곳</Text>
          <Segmented theme={theme} compact={compact} value={base} options={info.bases.map((value) => ({ value, label: baseLabel(value) }))} onChange={setBase} />
        </View>
      )}
      <View>
        <Step theme={theme} compact={compact} on={chosen.review} label="검수" hint="리뷰하고 검증 돌리기" onToggle={toggle("review")} />
        {canCompare ? (
          info?.compared ? null : <Step theme={theme} compact={compact} on={chosen.compare} label="전후 비교" hint={chosen.merge ? "보고 나서 머지" : "바뀐 화면 보기"} onToggle={toggle("compare")} />
        ) : null}
        <Step theme={theme} compact={compact} on={chosen.merge} label="머지" hint={`${baseLabel(base)} 에, 문제가 없을 때만`} onToggle={toggle("merge")} />
        {dev ? <Step theme={theme} compact={compact} on={chosen.dev} disabled={dev !== "out"} label="dev 에도" hint={dev === "out" ? "배포가 끝나는 것까지" : dev === "in" ? "이미 올라감" : "올라갔는지 확인하는 중"} onToggle={toggle("dev")} /> : null}
      </View>
      <View style={{ alignItems: "flex-end", paddingHorizontal: SPACE[2], opacity: empty ? 0.45 : 1 }} pointerEvents={empty ? "none" : "auto"}>
        <Button
          theme={theme}
          compact={compact}
          variant="default"
          icon="TextCursorInput"
          label="작성창에 넣기"
          onPress={() => {
            if (settings.status === "ready") void settings.save({ review: plan.review, compare: plan.compare }, settings.revision);
            say(pr ? "finish-pr" : "finish", finishPrompt(chosen, { base, pr, merged }));
          }}
        />
      </View>
    </View>
  );
}

/** 세션이 쉬고 있을 때만 읽는다(git 을 부르고, 도는 동안에는 변경이 계속 바뀐다). 턴이 끝날 때마다 다시 읽는다. 열린 PR 이 있으면 PR 창이 맡고, 낸 PR 이 모두 머지된 뒤 이어 고치면 다시 뜬다. */
function useFinish(agentId: string | null | undefined) {
  const read = useRpc(getFinish);
  const agent = useAgent(agentId ?? "", (a) => ({ workspaceId: a.workspaceId, idle: a.status !== "running", at: a.lastActivityAt, child: Boolean(a.labels?.["paseo.parent-agent-id"]), prUrls: prUrlsOf(a.labels?.pr) }));
  const prs = usePrs(agent?.child ? null : agent?.prUrls);
  const open = prs.length < (agent?.prUrls.length ?? 0) || prs.some((pr) => pr.state === "OPEN");
  const merged = prs.filter((pr) => pr.state === "MERGED").at(-1)?.number;
  const enabled = Boolean(agent?.workspaceId && agent.idle && !agent.child && !open);
  const { data } = useQuery({ queryKey: [...FINISH_KEY, agent?.workspaceId, agent?.at], queryFn: () => read({ workspaceId: agent?.workspaceId as string }), enabled, staleTime: 60_000 });
  return { info: enabled ? (data?.info ?? null) : null, merged };
}

function FinishPopover({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const { info, merged } = useFinish(agentId);
  useEffect(() => reportUse("dispatch-board", "finish-open"), []);
  if (!info) return null;
  return (
    <ScrollView contentContainerStyle={{ padding: SPACE[2], gap: SPACE[2] }}>
      <View style={{ paddingHorizontal: SPACE[2], paddingTop: SPACE[1], gap: 2 }}>
        {/* 휴대폰 시트에는 제목 「마무리」 가 이미 있다. */}
        {layout.compact ? null : <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>마무리</Text>}
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${info.branch} · ${merged ? `#${merged} 머지 뒤 ` : ""}파일 ${info.files}개 바뀜`}</Text>
      </View>
      <FinishForm theme={theme} compact={layout.compact} agentId={agentId} info={info} merged={merged} close={close} />
    </ScrollView>
  );
}

/** 내보낼 변경이 있는데 열린 PR 이 없는 세션에만 뜬다. 열린 PR 이 있으면 PR 팝오버가 같은 것을 보인다. */
export function FinishPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { info } = useFinish(agentId);
  if (!info) return null;
  return <ComposerPill icon="Flag" label="마무리" onPress={() => openPopover(FinishPopover)} />;
}
