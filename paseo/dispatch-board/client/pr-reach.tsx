import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { Text, View } from "react-native";
import type { PrInfo } from "../shared/contracts";
import { getPrReach, type ReachStage } from "../shared/reach";
import { useFileChanges } from "./data";
import { FinishForm, useFinishInfo, useSay } from "./finish";
import { Button, font, Icon, SPACE, toneColor, WEIGHT } from "./ui";

/*
 * PR 상세의 「어디까지 나갔나」 줄과, 열린 PR 을 마무리하는 단계 고르기(finish.tsx).
 */

export const REACH_KEY = ["pr-reach"];
const LOOK = {
  in: { icon: "CircleCheck", tone: "success" },
  part: { icon: "CircleDashed", tone: "warning" },
  wait: { icon: "CircleDashed", tone: "warning" },
  unsure: { icon: "CircleHelp", tone: "warning" },
  out: { icon: "Circle", tone: "muted" },
} as const;

function Stages({ theme, stages }: { theme: PluginTheme; stages: readonly ReachStage[] }) {
  const details = stages.flatMap((stage) => (stage.detail && stage.state !== "in" ? [`${stage.label}: ${stage.detail}`] : []));
  return (
    <View style={{ gap: SPACE[1] }}>
      <View accessibilityLabel={stages.map((stage) => `${stage.label} ${{ in: "나감", part: "일부", wait: "배포 전", unsure: "확인 못 함", out: "아직" }[stage.state]}`).join(", ")} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE[1.5], rowGap: SPACE[1] }}>
        {stages.map((stage, i) => (
          <Fragment key={stage.id}>
            {i > 0 ? <View style={{ width: 10, height: 1, backgroundColor: theme.colors.border }} /> : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
              <Icon name={LOOK[stage.state].icon} size={14} color={toneColor(theme, LOOK[stage.state].tone)} />
              <Text style={{ color: stage.state === "out" ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: font(theme).meta, fontWeight: stage.state === "out" ? WEIGHT.normal : WEIGHT.medium }}>{stage.label}</Text>
            </View>
          </Fragment>
        ))}
      </View>
      {details.length > 0 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{details.join(" · ")}</Text> : null}
    </View>
  );
}

export function PrReach({ theme, compact, pr, agentId, close }: { theme: PluginTheme; compact: boolean; pr: PrInfo; agentId: string | undefined; close(): void }) {
  const read = useRpc(getPrReach);
  const say = useSay(agentId, close);
  const info = useFinishInfo(useAgent(agentId ?? "", (a) => a.workspaceId));
  useFileChanges("deploy", REACH_KEY);
  const { data, isPending } = useQuery({ queryKey: [...REACH_KEY, pr.url, pr.state], queryFn: () => read({ url: pr.url }), staleTime: 30_000 });
  const stages = data?.stages ?? [];
  const dev = stages.find((stage) => stage.id === "dev");
  const reach = isPending ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>어디까지 나갔는지 확인하는 중</Text> : stages.length > 0 ? <Stages theme={theme} stages={stages} /> : null;
  // 도달 판정은 5~9초 걸린다. 열린 PR 은 단계를 먼저 보이고, 늦게 오는 줄은 그 아래에 두어 누르려던 단추를 밀지 않는다.
  if (pr.state === "OPEN")
    return (
      <View style={{ gap: SPACE[3] }}>
        <FinishForm theme={theme} compact={compact} agentId={agentId} info={info} pr={{ number: pr.number, draft: pr.draft, base: pr.base, dev: isPending ? "pending" : dev && dev.state !== "out" ? "in" : "out" }} close={close} />
        {reach}
      </View>
    );
  if (!reach) return null;
  return (
    <View style={{ gap: SPACE[3] }}>
      {reach}
      {dev?.state === "out" && pr.base !== "dev" ? (
        <View style={{ alignItems: "flex-start" }}>
          <Button theme={theme} compact={compact} size="sm" icon="Rocket" label="dev 에 올리기" onPress={() => say("pr-dev", `PR #${pr.number} 변경을 dev 에 올리고 배포가 끝나는 것까지 확인해 줘.`)} />
        </View>
      ) : null}
    </View>
  );
}
