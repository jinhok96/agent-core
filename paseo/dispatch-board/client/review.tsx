import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { FileChangeKind } from "../shared/contracts";
import {
  REVIEW_DECISIONS,
  type Review,
  type ReviewRpcs,
  usageReviewRpcs,
  type ReviewComment,
  type ReviewDecision,
  type ReviewItem,
} from "../shared/review";
import { byDecision, CardLink, DECISION_TONE, PlanBlock, RowMarks, weekSpan } from "./decision";
import { Cell, DetailBlock, DetailHead, GroupHead, ListDetail, ListRow, StateText, useSelection } from "./list-detail";
import { Button, Empty, FieldInput, font, Segmented, ShowMore, SPACE, WEIGHT } from "./ui";
import { useFileChanges } from "./data";

/*
 * 리뷰 화면: 주간 리뷰 루틴의 항목(ledger)·코멘트 기록(comments.jsonl)을 보여 주고, 결정을 바꾸거나 코멘트를 남긴다.
 * Paseo 사용 리뷰와 확장이 만드는 리뷰가 설정만 달리해 쓴다.
 */

interface ReviewScreenConfig {
  screenId: string;
  title: string;
  icon: string;
  rpcs: ReviewRpcs;
  fileKind: FileChangeKind;
  /** 추적 지표 칸이 있는 문서 이름(「보고서」) */
  metricSource: string;
  emptyText: string;
}

/** 항목을 처음 그리는 수. 나머지는 「더 보기」로 늘린다. */
const ITEM_PAGE = 50;

/** 설정 하나로 화면과 사이드바 항목을 만든다. 모듈을 읽을 때 한 번만 부른다(컴포넌트 정체성이 바뀌지 않게). */
export function reviewScreen(cfg: ReviewScreenConfig) {
  function ReviewSidebarItem({ currentScreen, openScreen: open }: PluginSidebarItemProps) {
    return (
      <SidebarRow
        icon={cfg.icon}
        label={cfg.title}
        active={currentScreen?.screenId === cfg.screenId}
        onPress={() => open({ screenId: cfg.screenId })}
      />
    );
  }

  const REVIEW_KEY = [cfg.screenId];

  /** 리뷰 루틴이 ledger·코멘트를 쓰면 서버 푸시(fileKind)로 다시 읽는다. */
  function useReview() {
    const get = useRpc(cfg.rpcs.getReview);
    useFileChanges(cfg.fileKind, REVIEW_KEY);
    return useQuery({ queryKey: REVIEW_KEY, queryFn: () => get({}) });
  }

  function Label({ theme, text }: { theme: PluginTheme; text: string }) {
    return <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta, fontWeight: WEIGHT.medium }}>{text}</Text>;
  }

  /** 한 줄: 「11-30 10:12 · 2026-W48 · 진행 · 질문」 + 원문. */
  function CommentLine({ theme, comment, showItem }: { theme: PluginTheme; comment: ReviewComment; showItem?: boolean }) {
    const meta = [
      comment.at.slice(5, 16).replace("T", " "),
      comment.week,
      showItem ? (comment.itemId ?? "전체") : null,
      comment.decision ? `결정 ${comment.decision}` : null,
      comment.source,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <View style={{ gap: SPACE[0.5] }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{meta}</Text>
        {comment.text ? (
          <Text selectable style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: font(theme).body + 7 }}>
            {comment.text}
          </Text>
        ) : null}
      </View>
    );
  }

  function CommentBox({ theme, compact, itemId }: { theme: PluginTheme; compact: boolean; itemId: string | null }) {
    const save = useRpc(cfg.rpcs.addReviewComment);
    const client = useQueryClient();
    const toast = useToast();
    const [text, setText] = useState("");
    const mutation = useMutation({
      mutationFn: () => save({ itemId, text }),
      onSuccess: (review) => {
        client.setQueryData(REVIEW_KEY, review);
        setText("");
        toast.show("코멘트를 기록했습니다.");
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
    });
    return (
      <View style={{ gap: SPACE[2] }}>
        <Label theme={theme} text={itemId ? "코멘트 남기기" : "전체 코멘트 남기기(항목에 묶이지 않는 방향·우선순위)"} />
        <FieldInput theme={theme} compact={compact} multiline value={text} onChangeText={setText} placeholder="이유·조건·사실을 적으면 다음 리뷰에서 참고합니다" />
        <View style={{ flexDirection: "row" }}>
          <Button
            theme={theme}
            size="sm"
            variant="default"
            icon="Save"
            label={mutation.isPending ? "기록 중…" : "기록"}
            onPress={() => {
              if (text.trim() && !mutation.isPending) mutation.mutate();
            }}
          />
        </View>
      </View>
    );
  }

  function DecisionControl({ theme, compact, item }: { theme: PluginTheme; compact: boolean; item: ReviewItem }) {
    const decide = useRpc(cfg.rpcs.setReviewDecision);
    const client = useQueryClient();
    const toast = useToast();
    const mutation = useMutation({
      mutationFn: (decision: ReviewDecision) => decide({ itemId: item.id, decision }),
      onSuccess: (result, decision) => {
        client.setQueryData(REVIEW_KEY, result.review);
        if (result.board) client.setQueryData(["board"], result.board);
        if (decision === "진행" && result.board) toast.show(`「할 일」에 카드를 넣었습니다: ${item.title}`);
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
    });
    return (
      <View style={{ gap: SPACE[1] }}>
        <Label theme={theme} text={`결정${item.decidedAt ? ` · ${item.decidedAt}` : ""}`} />
        <Segmented
          theme={theme}
          compact={compact}
          value={(REVIEW_DECISIONS as readonly string[]).includes(item.decision) ? (item.decision as ReviewDecision) : null}
          options={REVIEW_DECISIONS.map((d) => ({ value: d, label: d }))}
          onChange={(d) => {
            if (d !== item.decision && !mutation.isPending) mutation.mutate(d);
          }}
        />
      </View>
    );
  }

  /** 지표의 기준값과 가장 최근 값. 아직 한 번도 재지 않았으면 null. */
  function metricChange(item: ReviewItem): { from: string; to: string } | null {
    const m = item.metric;
    const last = m?.history.at(-1);
    return m?.baseline && last ? { from: m.baseline.value, to: last.value } : null;
  }

  function MetricView({ theme, item }: { theme: PluginTheme; item: ReviewItem }) {
    const m = item.metric;
    if (!m) return null;
    const change = metricChange(item);
    const muted = { color: theme.colors.foregroundMuted, fontSize: font(theme).meta, lineHeight: font(theme).meta + 6 };
    return (
      <DetailBlock theme={theme} title={`추적 지표 · ${m.label}${m.better ? ` (${m.better === "up" ? "클수록 좋음" : "작을수록 좋음"})` : ""}`}>
        {change ? (
          <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).title, lineHeight: font(theme).title + 10 }}>
            {`${change.from}에서 `}
            <Text style={{ color: theme.colors.foreground, fontSize: font(theme).title + 4, fontWeight: WEIGHT.medium }}>{change.to}</Text>
          </Text>
        ) : null}
        <Text selectable style={muted}>
          {[m.baseline ? `기준 ${m.baseline.value} (${m.baseline.week})` : "기준 없음", m.since ? `추적 시작 ${m.since}` : "PR 머지 전"].join(" · ")}
        </Text>
        {m.history.length ? (
          <View style={{ gap: SPACE[1] }}>
            {m.history.map((p) => (
              <View key={p.week} style={{ flexDirection: "row", gap: SPACE[4] }}>
                <Text style={{ width: 80, color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>{p.week}</Text>
                <Text selectable style={{ flex: 1, color: theme.colors.foreground, fontSize: font(theme).body }}>
                  {p.value}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <Text selectable style={muted}>{`${cfg.metricSource} 「${m.section}」 ${m.row} / ${m.column}`}</Text>
      </DetailBlock>
    );
  }

  function ItemRow({ theme, tight, item, noted, selected, onPress }: { theme: PluginTheme; tight: boolean; item: ReviewItem; noted: boolean; selected: boolean; onPress(): void }) {
    const change = metricChange(item);
    return (
      <ListRow theme={theme} selected={selected} label={`${item.title}, ${item.decision}`} onPress={onPress}>
        <Cell theme={theme} lines={tight ? 2 : 1} text={item.title} />
        <RowMarks theme={theme} tight={tight} note={noted} card={Boolean(item.cardId)} />
        {tight ? null : (
          <>
            <Cell theme={theme} width={96} muted text={item.area} />
            <Text numberOfLines={1} style={{ width: 150, color: theme.colors.foreground, fontSize: font(theme).meta }}>
              {change ? (
                <>
                  <Text style={{ color: theme.colors.foregroundMuted }}>{`${change.from}에서 `}</Text>
                  {change.to}
                </>
              ) : null}
            </Text>
          </>
        )}
        <Cell theme={theme} width={52} muted text={`${item.weeks.length}주째`} />
      </ListRow>
    );
  }

  function ReviewScreen({ theme, layout }: PluginScreenProps) {
    const query = useReview();
    const compact = layout.compact;
    const [view, setView] = useState<"items" | "log">("items");
    const [open, setOpen] = useState(false);
    const [limit, setLimit] = useState(ITEM_PAGE);
    const data = query.data;
    // 항목마다 모든 코멘트를 다시 훑지 않게 항목별로 한 번 묶는다.
    const commentsOf = useMemo(() => {
      const map = new Map<string, Review["comments"]>();
      for (const c of data?.comments ?? []) if (c.itemId) map.set(c.itemId, [...(map.get(c.itemId) ?? []), c]);
      return map;
    }, [data?.comments]);
    const groups = useMemo(() => byDecision([...(data?.items ?? [])].sort((a, b) => (b.weeks.at(-1) ?? "").localeCompare(a.weeks.at(-1) ?? ""))), [data?.items]);
    const total = data?.items.length ?? 0;
    // 직접 고르기 전에는 첫 항목(미결정이 있으면 미결정)을 골라 둔다.
    const [pickedId, setPicked] = useSelection(groups[0]?.[1][0]?.id ?? null, (id) => Boolean(data?.items.some((i) => i.id === id)));
    const item = data?.items.find((i) => i.id === pickedId);
    const pick = (id: string) => (setPicked(id), setView("items"), setOpen(true));

    const items = (tight: boolean) => {
      let left = limit;
      return (
        <>
          {groups.map(([decision, rows], i) => {
            const shown = rows.slice(0, Math.max(0, left));
            left -= shown.length;
            if (!shown.length) return null;
            return (
              <View key={decision}>
                <GroupHead theme={theme} first={i === 0} title={decision} count={rows.length} />
                {shown.map((r) => (
                  <ItemRow key={r.id} theme={theme} tight={tight} item={r} noted={Boolean(commentsOf.get(r.id)?.some((c) => c.text))} selected={r.id === item?.id} onPress={() => pick(r.id)} />
                ))}
              </View>
            );
          })}
          {total > limit ? <ShowMore theme={theme} rest={total - limit} onPress={() => setLimit((n) => n + ITEM_PAGE)} /> : null}
        </>
      );
    };

    /** 코멘트 기록. 항목에 달린 줄을 누르면 그 항목으로 간다. */
    const log = (review: Review) => {
      const titles = new Map(review.items.map((i) => [i.id, i.title]));
      if (!review.comments.length) return <Empty theme={theme} text="아직 기록이 없습니다." />;
      return [...review.comments].reverse().map((c, i) => {
        const itemId = c.itemId && titles.has(c.itemId) ? c.itemId : null;
        const body = (
          <View style={{ flex: 1, gap: SPACE[1], paddingVertical: SPACE[1] }}>
            {c.itemId ? <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body, fontWeight: WEIGHT.medium }}>{titles.get(c.itemId) ?? c.itemId}</Text> : null}
            <CommentLine theme={theme} comment={c} showItem={!c.itemId} />
          </View>
        );
        return itemId ? (
          <ListRow key={`${c.at}-${i}`} theme={theme} selected={false} label={`${titles.get(itemId)}, 항목 보기`} onPress={() => pick(itemId)}>
            {body}
          </ListRow>
        ) : (
          <View key={`${c.at}-${i}`} style={{ paddingHorizontal: SPACE[3] }}>
            {body}
          </View>
        );
      });
    };

    const list = (tight: boolean) => {
      if (query.isLoading) return <Empty theme={theme} text="불러오는 중입니다…" />;
      if (query.error) return <Empty theme={theme} text={query.error instanceof Error ? query.error.message : String(query.error)} />;
      if (!data) return null;
      if (view === "log") return log(data);
      return total ? items(tight) : <Empty theme={theme} text={cfg.emptyText} />;
    };

    const detail = () => {
      if (!data) return null;
      if (view === "log") return <CommentBox theme={theme} compact={compact} itemId={null} />;
      if (!item) return null;
      const comments = commentsOf.get(item.id) ?? [];
      return (
        <>
          <DetailHead
            theme={theme}
            eyebrow={
              <>
                <StateText flush theme={theme} tone={DECISION_TONE[item.decision] ?? "muted"} label={item.decision} />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{[item.area, item.app, weekSpan(item.weeks)].filter(Boolean).join(" · ")}</Text>
              </>
            }
            title={item.title}
          />
          <DecisionControl theme={theme} compact={compact} item={item} />
          <CardLink theme={theme} cardId={item.cardId} />
          <MetricView theme={theme} item={item} />
          <PlanBlock theme={theme} plan={item.plan} />
          {comments.length ? (
            <DetailBlock theme={theme} title="기록">
              {comments.map((c, i) => (
                <CommentLine key={`${c.at}-${i}`} theme={theme} comment={c} />
              ))}
            </DetailBlock>
          ) : null}
          <CommentBox key={item.id} theme={theme} compact={compact} itemId={item.id} />
          <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            {item.id}
          </Text>
        </>
      );
    };

    return (
      <ListDetail
        theme={theme}
        compact={compact}
        toolbar={(narrow) => (
          <>
            <Segmented
              theme={theme}
              compact={compact}
              value={view}
              options={[
                { value: "items", label: "항목", icon: "ListChecks" },
                { value: "log", label: "코멘트 기록", icon: "History" },
              ]}
              onChange={(v) => (setView(v === "log" ? "log" : "items"), setOpen(false))}
            />
            {data?.weeks.length ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{`${data.weeks[0]}까지 ${data.weeks.length}주 리뷰함`}</Text>
            ) : null}
            {narrow && view === "log" ? <Button theme={theme} compact={compact} icon="MessageSquarePlus" label="전체 코멘트" onPress={() => setOpen(true)} /> : null}
          </>
        )}
        list={list}
        detail={detail()}
        detailKey={view === "log" ? "log" : (item?.id ?? null)}
        open={open}
        onBack={() => setOpen(false)}
      />
    );
  }

  return { Screen: ReviewScreen, SidebarItem: ReviewSidebarItem };
}

export const usageReviewScreen = reviewScreen({
  screenId: "usage-review",
  title: "Paseo 사용 리뷰",
  icon: "MousePointerClick",
  rpcs: usageReviewRpcs,
  fileKind: "usage-review",
  metricSource: "주간 집계",
  emptyText: "아직 항목이 없습니다. 사용 기록이 쌓이면 주간 리뷰 루틴이 항목을 만들고 결정을 묻습니다.",
});
