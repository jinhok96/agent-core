import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text } from "react-native";
import { completeWork, suggestsDone } from "../shared/contracts";
import { useSession, type SessionInfo } from "./session";
import { Button, font, Icon, SPACE, toneColor, translucent } from "./ui";
import { reportUse } from "./web";

/*
 * 「완료할까요?」. 서버(server/suggest-done.ts)가 PR 없이 끝난 것으로 본 세션에 띄운다. 누르면 「작업 완료하기」와 같다.
 * 돌고 있거나 답을 아직 읽지 않은(확인 필요) 세션에는 띄우지 않는다.
 */

const LABEL = "완료할까요?";

function useSuggestDone(session: SessionInfo | null) {
  const on = useAgent(session?.ref ?? "", (a) => suggestsDone(a.metadata)) ?? false;
  const complete = useRpc(completeWork);
  const client = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!on || !session || session.state.section !== "idle" || session.keep || session.resumeAt) return null;
  const run = async () => {
    if (busy) return;
    setBusy(true);
    reportUse("dispatch-board", "suggest-done");
    try {
      const result = await complete({ agentId: session.id });
      client.setQueryData(["board"], result.board);
      if (result.needsConfirm) toast.error(`끝내지 않았습니다. ${result.needsConfirm}. ⋯ 메뉴의 「작업 완료하기」로 확인하세요.`);
      else toast.show("작업을 완료했습니다");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return { run, label: busy ? "완료하는 중..." : LABEL };
}

/** Paseo 알약(components/ui/pill.tsx)은 색을 받지 않아 같은 치수로 직접 그린다. */
export function SuggestDonePill({ agentId, theme }: PluginComposerPillItemProps) {
  const suggest = useSuggestDone(useSession(agentId));
  if (!suggest) return null;
  const color = toneColor(theme, "success");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="완료할까요? 커밋을 모두 푸시했고 남은 부탁이 없습니다. 누르면 카드를 「완료」로 옮기고 세션을 보관합니다"
      onPress={() => void suggest.run()}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE[2],
        minHeight: 32,
        paddingHorizontal: SPACE[3],
        borderRadius: 16,
        borderWidth: 1,
        borderColor: translucent(color, 0.4, theme.colors.border),
        backgroundColor: pressed || hovered ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <Icon name="CircleCheckBig" size={14} color={color} />
      <Text numberOfLines={1} style={{ color, fontSize: font(theme).meta }}>{suggest.label}</Text>
    </Pressable>
  );
}

/** 보드 카드 아래 줄의 단추. */
export function SuggestDoneButton({ session, title, theme, compact }: { session: SessionInfo | null; title: string; theme: PluginTheme; compact: boolean }) {
  const suggest = useSuggestDone(session);
  if (!suggest) return null;
  return <Button theme={theme} compact={compact} size="sm" variant="outline" tone="success" icon="CircleCheckBig" label={suggest.label} accessibilityLabel={`${title}, 작업 완료`} onPress={() => void suggest.run()} />;
}
