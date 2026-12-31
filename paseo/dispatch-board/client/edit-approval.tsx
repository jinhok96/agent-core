import { useAgent, useRpc, type PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { HtmlFrame, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { useAgents } from "./core/hosts";
import { getEditApprovals, respondEditApproval, type EditApprovalItem } from "../shared/edit-approval";
import { pathWithin } from "../shared/paths";
import { PaneBar, PaneHead, type PaneProps } from "./ask-dock";
import { useAskState } from "./ask-state";
import { pendingRequestsOf } from "../shared/ask-dock";
import { useFileChanges } from "./data";
import { diffStats, EDIT_DIFF_CSP, editDiffDoc, lineDiff, splitLines } from "./edit-diff-frame";
import { Button, font, Icon, PLAIN_MONO, RADIUS, SPACE } from "./ui";
import { reportUse } from "./web";

/*
 * 도구 승인 요청. 웹·데스크톱은 답할 판의 ApprovalPane 이, 휴대폰 앱은 채팅 하단의 비교 카드(EditApprovalFooter, Paseo 승인 카드 바로 위)가 그린다.
 * 계약은 shared/edit-approval.ts. 대기 요청이 생기거나 풀리면 서버가 attention(세션 id) 를 푸시해 다시 읽는다.
 */

const QUERY_KEY = ["edit-approval"];
const FRAME = { min: 60, max: 560 };

function shortPath(path: string, cwd: string | null) {
  return (cwd && pathWithin(path, cwd)) || path;
}

function useDiff(item: EditApprovalItem, theme: PluginTheme) {
  return useMemo(
    () => ({
      html: editDiffDoc({ filePath: item.filePath, before: item.before, after: item.after, theme }),
      stats: diffStats(lineDiff(splitLines(item.before), splitLines(item.after))),
    }),
    [item, theme],
  );
}

function useCwd(agentId: string) {
  const refs = useAgents({ where: (a) => a.id === agentId });
  return useAgent(refs[0] ?? "", (a) => a.cwd);
}

/** 답할 판의 도구 승인: 파일 수정은 좌우 비교, 그 밖의 도구는 실행할 내용. 거부할 때 이유를 함께 보낼 수 있다. */
export function ApprovalPane({ id, agentId, theme, compact, tools, item }: PaneProps & { item: EditApprovalItem }) {
  const respond = useRpc(respondEditApproval);
  const [state, patch] = useAskState(id);
  const { height } = useWindowDimensions();
  const { html, stats } = useDiff(item, theme);
  const cwd = useCwd(agentId);
  const reason = state.texts[0] ?? "";
  const deny = item.actions.filter((action) => action.behavior === "deny");
  const allow = item.actions.filter((action) => action.behavior === "allow");

  const answer = (action: EditApprovalItem["actions"][number]) => {
    patch({ sent: true, error: null });
    reportUse("dispatch-board", `ask-${action.behavior}`);
    respond({ agentId, requestId: item.requestId, actionId: action.id, behavior: action.behavior, reason }).catch((e: unknown) =>
      patch({ sent: false, error: e instanceof Error ? e.message : String(e) }),
    );
  };
  return (
    <>
      <PaneHead
        theme={theme}
        icon={item.text === null ? "FileDiff" : "Terminal"}
        title={item.text === null ? `${shortPath(item.filePath, cwd)} 을 고칠까요?` : `${item.tool} 을 실행할까요?`}
        meta={
          item.text === null ? (
            <Text style={{ color: theme.colors.statusSuccess, fontSize: font(theme).meta }}>
              +{stats.added} <Text style={{ color: theme.colors.statusDanger }}>−{stats.removed}</Text>
            </Text>
          ) : null
        }
        tools={tools}
      />
      {item.error ? <Text style={{ color: theme.colors.statusWarning, fontSize: font(theme).meta }}>{item.error} 요청에 든 문자열만 비교합니다.</Text> : null}
      <View style={{ flexShrink: 1, minHeight: 0, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" }}>
        {item.text === null ? (
          <HtmlFrame html={html} csp={EDIT_DIFF_CSP} autoHeight={{ min: FRAME.min, max: Math.max(160, Math.round(height * 0.62) - 190) }} scrollEnabled />
        ) : (
          <ScrollView style={{ maxHeight: 240 }} contentContainerStyle={{ padding: SPACE[3] }}>
            <Text selectable style={{ color: theme.colors.foreground, fontFamily: PLAIN_MONO, fontSize: font(theme).meta + 1, lineHeight: 20 }}>
              {item.text}
            </Text>
          </ScrollView>
        )}
      </View>
      {/* 쓴 글은 거부 이유일 수도, 허용하며 할 말일 수도 있어 Enter 로 정하지 않고 단추로 고른다. */}
      <PaneBar
        theme={theme}
        compact={compact}
        value={reason}
        placeholder="거부 이유나 함께 전할 말"
        onChange={(text) => patch({ texts: { 0: text }, error: null })}
        error={state.error}
      >
        {deny.map((action) => (
          <Button key={action.id} theme={theme} compact={compact} variant={reason.trim() ? "secondary" : "ghost"} label={reason.trim() ? "이유와 함께 거부" : action.label} onPress={() => answer(action)} />
        ))}
        {allow.map((action, i) => (
          <Button key={action.id} theme={theme} compact={compact} variant={i === allow.length - 1 && !reason.trim() ? "default" : "secondary"} label={reason.trim() ? `${action.label}하고 말 보내기` : action.label} onPress={() => answer(action)} />
        ))}
      </PaneBar>
    </>
  );
}

function EditCard({ agentId, item, theme }: { agentId: string; item: EditApprovalItem; theme: PluginTheme }) {
  const respond = useRpc(respondEditApproval);
  const cwd = useCwd(agentId);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { html, stats } = useDiff(item, theme);
  const muted = theme.colors.foregroundMuted;

  const answer = (action: EditApprovalItem["actions"][number]) => {
    if (busy) return;
    setBusy(action.id);
    setError(null);
    respond({ agentId, requestId: item.requestId, actionId: action.id, behavior: action.behavior })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };

  return (
    <View style={{ marginTop: SPACE[2], padding: SPACE[3], gap: SPACE[2], borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Icon name="FileDiff" size={16} color={muted} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: "600" }}>
          {item.tool} · {shortPath(item.filePath, cwd)}
        </Text>
        <Text style={{ color: theme.colors.statusSuccess, fontSize: font(theme).meta }}>+{stats.added}</Text>
        <Text style={{ color: theme.colors.statusDanger, fontSize: font(theme).meta }}>−{stats.removed}</Text>
      </View>
      {item.error ? <Text style={{ color: theme.colors.statusWarning, fontSize: font(theme).meta }}>{item.error} 요청에 든 문자열만 비교합니다.</Text> : null}
      <View style={{ borderRadius: RADIUS.md, borderWidth: 1, borderColor: theme.colors.border, overflow: "hidden" }}>
        <HtmlFrame html={html} csp={EDIT_DIFF_CSP} autoHeight={FRAME} scrollEnabled />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2] }}>
        <Text style={{ flex: 1, color: error ? theme.colors.statusDanger : muted, fontSize: font(theme).meta }}>{error ?? "빨간 줄이 빠지고 초록 줄이 들어갑니다."}</Text>
        {item.actions.map((action) => (
          <View key={action.id} pointerEvents={busy ? "none" : "auto"} style={{ opacity: busy && busy !== action.id ? 0.5 : 1 }}>
            <Button
              theme={theme}
              variant={action.behavior === "allow" ? "default" : "secondary"}
              icon={action.behavior === "allow" ? "Check" : "X"}
              label={busy === action.id ? "보내는 중…" : action.label}
              onPress={() => answer(action)}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

export function EditApprovalFooter({ agentId, theme }: PluginChatFooterItemProps) {
  const refs = useAgents({ where: (a) => a.id === agentId });
  const pending = pendingRequestsOf(useAgent(refs[0] ?? "", (a) => ({ pendingPermissions: a.pendingPermissions })));
  const waitingTool = pending.some((p) => p.kind === "tool");
  const get = useRpc(getEditApprovals);
  useFileChanges("attention", QUERY_KEY);
  const query = useQuery({ queryKey: [...QUERY_KEY, agentId, pending.map((p) => p.requestId).join()], queryFn: () => get({ agentId }), enabled: waitingTool });
  if (!waitingTool) return null;
  return (
    <>
      {query.data?.items.filter((item) => item.text === null).map((item) => (
        <EditCard key={item.requestId} agentId={agentId} item={item} theme={theme} />
      ))}
    </>
  );
}
