import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { getDeployChanges, type ChangePr } from "../shared/deploy-status";
import { DetailBlock } from "./list-detail";
import { Button, font, RADIUS, SPACE, WEIGHT } from "./ui";

/*
 * 빌드·배포 실행 하나를 누가 시작했고 어떤 PR·커밋이 담겼는지. 실행 상세와 앱 상세가 함께 쓴다.
 */

const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", default: "Menlo" });
/** 처음에 보일 커밋 수. 나머지는 「더 보기」를 눌러야 나온다. */
const FIRST_COMMITS = 8;

/** 「사람 · 어떻게」. push 의 actor 는 머지하거나 푸시한 사람이다. */
export function startedBy(run: { actor: string | null; event: string }) {
  const how = run.event === "workflow_dispatch" ? "직접 실행" : run.event === "push" ? "머지·푸시로 자동 시작" : "자동 시작";
  return [run.actor ?? "누군지 모름", how].join(" · ");
}

/** 두 줄짜리 줄: 제목과 흐린 설명. 줄 전체를 누르면 GitHub 가 열린다. */
export function LinkRow({ theme, title, meta, action, url, strong, inset }: { theme: PluginTheme; title: string; meta: readonly { text: string; mono?: boolean; color?: string }[]; action: string; url: string; strong?: boolean; inset?: boolean }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${action}`}
      onPress={() => void openExternalUrl(url)}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => ({
        gap: SPACE[0.5],
        marginHorizontal: -SPACE[3],
        paddingRight: SPACE[3],
        paddingLeft: inset ? SPACE[8] : SPACE[3],
        paddingVertical: SPACE[1.5],
        borderRadius: RADIUS.lg,
        backgroundColor: hovered || pressed ? theme.colors.surface1 : "transparent",
      })}
    >
      <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 6, fontWeight: strong ? WEIGHT.medium : WEIGHT.normal }}>
        {title}
      </Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
        {meta.map(({ text, mono, color }, i) => (
          <Text key={text} style={{ ...(mono ? { fontFamily: MONO } : {}), ...(color ? { color } : {}) }}>
            {i ? ` · ${text}` : text}
          </Text>
        ))}
      </Text>
    </Pressable>
  );
}

const PR_STATE: Record<ChangePr["state"], string | null> = { OPEN: "아직 열려 있음", CLOSED: "머지 없이 닫힘", MERGED: null };

/** 실행이 직전 성공 실행보다 새로 담은 PR 과 커밋. foldedIn(어느 배포인지)을 주면 제목에 쓰고 커밋은 단추를 눌러야 보인다. */
export function DeployChangesView({ theme, compact, workflow, runId, foldedIn }: { theme: PluginTheme; compact: boolean; workflow: string; runId: number; foldedIn?: string }) {
  const get = useRpc(getDeployChanges);
  const { data, error, isFetching, refetch } = useQuery({ queryKey: ["deploy-changes", workflow, runId], queryFn: () => get({ workflow, runId }), staleTime: 10 * 60_000 });
  const [limit, setLimit] = useState(foldedIn ? 0 : FIRST_COMMITS);
  const contained = foldedIn ? `${foldedIn}에 담긴` : "담긴";
  const note = (text: string) => <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>{text}</Text>;
  if (!data) {
    return (
      <DetailBlock theme={theme} title={`${contained} PR`} right={error && !isFetching ? <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="RefreshCw" label="다시 읽기" onPress={() => void refetch()} /> : null}>
        {note(error && !isFetching ? `담긴 PR 을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}` : "GitHub 에서 읽는 중...")}
      </DetailBlock>
    );
  }
  const { base, prs, commits, omitted, compareUrl } = data;
  const rest = commits.length - limit;
  const compare = compareUrl ? <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="GitCompare" label="바뀐 코드 전체" onPress={() => void openExternalUrl(compareUrl)} /> : null;
  return (
    <>
      <DetailBlock theme={theme} title={`${contained} PR ${prs.length}${base ? ` · 직전 성공(${base}) 뒤로 들어온 것` : " · 직전 성공 실행을 찾지 못해 이 커밋만 봅니다"}`}>
        {prs.length ? (
          <View>
            {/* 릴리스 PR 바로 아래에 그 안의 PR 이 이어진다. */}
            {prs
              .filter((pr) => pr.via === null)
              .flatMap((pr) => [pr, ...prs.filter((inner) => inner.via === pr.number)])
              .map((pr) => {
                const state = PR_STATE[pr.state];
                return (
                  <LinkRow
                    key={pr.number}
                    theme={theme}
                    strong={pr.via === null}
                    inset={pr.via !== null}
                    title={pr.title}
                    meta={[{ text: `#${pr.number}` }, ...(pr.author ? [{ text: pr.author }] : []), ...(state ? [{ text: state, color: theme.colors.statusWarning }] : [])]}
                    action={`PR #${pr.number} 열기`}
                    url={pr.url}
                  />
                );
              })}
          </View>
        ) : (
          note(commits.length ? "PR 없이 바로 들어온 커밋뿐입니다" : "직전 성공 실행 뒤로 새로 담긴 것이 없습니다")
        )}
        {commits.length && !limit ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
            <Button theme={theme} compact={compact} size="sm" variant="secondary" icon="ChevronDown" label={`커밋 ${commits.length}개 보기`} onPress={() => setLimit(commits.length)} />
            {compare}
          </View>
        ) : null}
      </DetailBlock>
      {commits.length && limit ? (
        <DetailBlock
          theme={theme}
          title={`${contained} 커밋 ${commits.length + omitted}`}
          right={
            <>
              {compare}
              {foldedIn ? <Button theme={theme} compact={compact} size="sm" variant="ghost" icon="ChevronUp" label="접기" onPress={() => setLimit(0)} /> : null}
            </>
          }
        >
          <View>
            {commits.slice(0, limit).map((commit) => (
              <LinkRow
                key={commit.sha}
                theme={theme}
                // squash 커밋 제목 끝의 「(#123)」은 아랫줄에 있어 뺀다.
                title={commit.title.replace(/\s*\(#\d+\)$/, "")}
                meta={[{ text: commit.sha, mono: true }, ...(commit.author ? [{ text: commit.author }] : []), ...(commit.pr ? [{ text: `#${commit.pr}` }] : [])]}
                action={`커밋 ${commit.sha} 열기`}
                url={commit.url}
              />
            ))}
          </View>
          {rest > 0 ? (
            <View style={{ flexDirection: "row" }}>
              <Button theme={theme} compact={compact} size="sm" variant="secondary" icon="ChevronDown" label={`커밋 ${rest}개 더 보기`} onPress={() => setLimit(commits.length)} />
            </View>
          ) : omitted ? (
            note(`오래된 커밋 ${omitted}개는 「바뀐 코드 전체」에서 봅니다`)
          ) : null}
        </DetailBlock>
      ) : null}
    </>
  );
}
