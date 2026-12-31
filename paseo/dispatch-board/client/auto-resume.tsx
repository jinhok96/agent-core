import { useAgent, useRpc, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { autoResumeWhen, resumeLabel, stopAutoResume } from "../shared/contracts";

/**
 * 한도나 연결 끊김으로 멈춘 최상위 세션의 작성창에 「자동 이어하기」 토글을 단다(켜짐 상태로만 보인다).
 * 누르면 끈다: 서버가 세션을 다시 열어 에러를 풀고, 세션이 에러 상태를 벗어나 토글이 사라진다.
 */
export function AutoResumePill({ agentId }: PluginComposerPillItemProps) {
  const stop = useRpc(stopAutoResume);
  // 하위 세션은 스스로 이어 하지 않고 상위 세션이 맡으므로(server/auto-resume.ts) 토글을 달지 않는다.
  const when = useAgent(agentId, (agent) => (agent.parentAgentId ? null : autoResumeWhen(agent.status, agent.metadata)));
  if (!when) return null;
  return (
    <ComposerPill
      icon="ToggleRight"
      label={resumeLabel(when)}
      title={`자동 이어하기 켜짐 · ${when} 이어 갑니다. 누르면 끄고 에러를 풉니다`}
      onPress={async () => {
        await stop({ agentId });
      }}
    />
  );
}
