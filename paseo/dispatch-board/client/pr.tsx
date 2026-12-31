import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { PrInfo } from "../shared/contracts";
import { usePr } from "./data";
import { font, RADIUS, SPACE, StatusBadge, toneColor, type Tone } from "./ui";

export interface PrPart {
  label: string;
  tone: Tone;
  icon: string;
}

/** PR 상태를 상태·CI·리뷰·충돌 조각으로 나눈다. CI·리뷰·충돌은 초안이 아닌 열린 PR 에만 붙는다(초안은 그냥 초안). */
export function prParts(pr: PrInfo): PrPart[] {
  const n = `#${pr.number}`;
  if (pr.state === "MERGED") return [{ label: `${n} 머지됨`, tone: "merged", icon: "GitMerge" }];
  if (pr.state === "CLOSED") return [{ label: `${n} 닫힘`, tone: "muted", icon: "GitPullRequestClosed" }];
  if (pr.draft) return [{ label: `${n} 초안`, tone: "muted", icon: "GitPullRequestDraft" }];
  const parts: PrPart[] = [{ label: `${n} 열림`, tone: "accent", icon: "GitPullRequest" }];
  const c = pr.checkCounts;
  if (pr.checks === "fail") parts.push({ label: `CI 실패 ${c.failed}/${c.total}`, tone: "danger", icon: "CircleX" });
  else if (pr.checks === "pending") parts.push({ label: `CI 도는 중 ${c.passed}/${c.total}`, tone: "warning", icon: "Clock" });
  else if (pr.checks === "pass") parts.push({ label: "CI 통과", tone: "success", icon: "CircleCheck" });
  if (pr.review === "approved") parts.push({ label: "승인됨", tone: "success", icon: "UserCheck" });
  else if (pr.review === "changes") parts.push({ label: "수정 요청", tone: "danger", icon: "UserX" });
  else if (pr.review === "required") parts.push({ label: "리뷰 대기", tone: "warning", icon: "Eye" });
  if (pr.mergeable === "CONFLICTING") parts.push({ label: "충돌", tone: "danger", icon: "TriangleAlert" });
  return parts;
}

const SEVERITY: Tone[] = ["danger", "warning", "success", "accent", "merged", "muted"];

/** 한 칸에 하나만 보일 때 쓸 대표 조각: 열린 PR 은 CI·리뷰·충돌 중 가장 급한 것, 없으면 상태. */
export function prOverall(pr: PrInfo): PrPart {
  const [state, ...rest] = prParts(pr);
  if (rest.length === 0) return state;
  return [...rest].sort((a, b) => SEVERITY.indexOf(a.tone) - SEVERITY.indexOf(b.tone))[0];
}

/** 열린 PR → 초안 → 머지됨 → 닫힘 순. 같은 상태끼리는 원래(라벨) 순서를 지킨다. */
function prRank(pr: PrInfo): number {
  if (pr.state === "OPEN") return pr.draft ? 1 : 0;
  return pr.state === "MERGED" ? 2 : 3;
}

/** 좁은 한 줄에 PR 을 모두 나열하되, 3개를 넘으면 앞 2개만 보이고 나머지는 「외 N」으로 줄인다. 끝난 PR 에 열린 PR 이 가리지 않게 열린 것부터 둔다. */
export function shownPrs(prs: readonly PrInfo[]): { shown: PrInfo[]; rest: number } {
  const sorted = [...prs].sort((a, b) => prRank(a) - prRank(b));
  const shown = sorted.length > 3 ? sorted.slice(0, 2) : sorted;
  return { shown, rest: sorted.length - shown.length };
}

/** PR 여럿 중 가장 급한 대표 조각(헤더 버튼 아이콘처럼 하나만 칠할 때). */
export function prsOverall(prs: readonly PrInfo[]): PrPart | null {
  const tops = prs.map(prOverall);
  return tops.sort((a, b) => SEVERITY.indexOf(a.tone) - SEVERITY.indexOf(b.tone))[0] ?? null;
}

/** 한 줄 요약: `#12 열림 · CI 실패 1/5 · 리뷰 대기`. */
export function prSummary(pr: PrInfo): string {
  return prParts(pr)
    .map((p) => p.label)
    .join(" · ");
}

/** 손봐야 할 것(CI 실패·수정 요청·충돌)만 문구로. 나머지 상태는 아이콘과 색으로 충분하다. */
export function prAlert(pr: PrInfo): string {
  return prParts(pr)
    .slice(1)
    .filter((p) => p.tone === "danger")
    .map((p) => p.label)
    .join(" · ");
}

/**
 * 좁은 자리용: `#12`. 초안이면 `#12 초안`, 손봐야 할 게 있으면 `#12 CI 실패 1/5` 처럼 붙인다.
 * 나머지 상태는 prOverall 의 아이콘·색으로 나타낸다(초안은 초안 아이콘·회색).
 */
export function prCompactLabel(pr: PrInfo, reach?: string): string {
  const parts = [`#${pr.number}`];
  // 어디까지 나갔는지는 잘리지 않게 번호 바로 뒤에 둔다.
  if (reach) parts.push(reach);
  if (pr.state === "OPEN" && pr.draft) parts.push("초안");
  const alert = prAlert(pr);
  if (alert) parts.push(alert);
  return parts.join(" ");
}

export function PrChips({ pr, theme }: { pr: PrInfo; theme: PluginTheme }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[1] }}>
      {prParts(pr).map((p) => (
        <StatusBadge key={p.label} theme={theme} {...p} />
      ))}
    </View>
  );
}

/** PR 제목 한 줄과 상태 배지. 누르면 GitHub PR 을 연다. 카드 누르는 영역 밖(형제)에 두어야 웹에서 클릭이 카드로 넘어가지 않는다. */
export function PrBlock({ url, theme }: { url: string | null | undefined; theme: PluginTheme }) {
  const pr = usePr(url).data;
  if (!pr || !url) return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`PR ${prSummary(pr)}, ${pr.title}. 누르면 GitHub 에서 열기`}
      onPress={() => void openExternalUrl(url)}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
        gap: SPACE[1.5],
        marginHorizontal: -SPACE[1.5],
        padding: SPACE[1.5],
        borderRadius: RADIUS.md,
        backgroundColor: hovered ? theme.colors.surface1 : "transparent",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1] }}>
        <Icon name="GitPullRequest" size={12} color={toneColor(theme, prOverall(pr).tone)} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
          #{pr.number} {pr.title}
        </Text>
      </View>
      <PrChips pr={pr} theme={theme} />
    </Pressable>
  );
}
