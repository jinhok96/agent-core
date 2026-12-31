import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { UsageStats } from "../shared/contracts";
import type { SessionRow } from "../shared/session-cost";
import { sessionStats } from "./sessions";
import { buildStats } from "./stats";

/** 사용 통계 화면의 두 탭(세션 비용·앱 사용)을 에이전트가 글로 읽는 도구. */

const TOP = 10;
const KIND: Record<SessionRow["kind"], string> = { top: "상위", child: "하위", auto: "자동", outside: "Paseo 밖" };

const usd = (value: number) => `$${value.toFixed(2)}`;
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const add = (map: Map<string, number>, key: string, value: number) => map.set(key, (map.get(key) ?? 0) + value);
/** 큰 것부터 「이름 값」 으로 이은 한 줄. */
const ranked = (map: Map<string, number>, show: (value: number) => string) =>
  [...map].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([name, value]) => `${name} ${show(value)}`).join(", ") || "없음";

export function costText({ days, sessions, unpriced }: Awaited<ReturnType<typeof sessionStats>>) {
  const byDay = new Map(days.map((day) => [day, 0]));
  const byProject = new Map<string, number>();
  const byModel = new Map<string, number>();
  const rows = sessions.map((session) => {
    const used = Object.values(session.byDay);
    const cost = sum(used.map((d) => d.cost));
    for (const [day, d] of Object.entries(session.byDay)) add(byDay, day, d.cost);
    for (const [model, value] of Object.entries(session.byModel)) add(byModel, model, value);
    add(byProject, session.project, cost);
    return { session, used, cost };
  });
  const total = (pick: (day: SessionRow["byDay"][string]) => number) => sum(rows.flatMap((row) => row.used.map(pick)));
  const top = [...rows].sort((a, b) => b.cost - a.cost).slice(0, TOP);
  return [
    `Claude 세션 비용(API 환산) ${days[0]} ~ ${days.at(-1)}: ${usd(total((d) => d.cost))}, 세션 ${sessions.length}개, 호출 ${total((d) => d.calls)}회`,
    `그중 컨텍스트 250k 를 넘긴 호출 ${usd(total((d) => d.over250Cost))}, 캐시 유지 핑 ${usd(total((d) => d.keeperCost))}`,
    `날짜별: ${[...byDay].map(([day, cost]) => `${day.slice(5)} ${usd(cost)}`).join(", ")}`,
    `프로젝트별: ${ranked(byProject, usd)}`,
    `모델별: ${ranked(byModel, usd)}`,
    ...(unpriced.length ? [`단가를 몰라 비용에서 빠진 모델: ${unpriced.join(", ")}`] : []),
    "비용이 큰 세션:",
    ...top.map(({ session, used, cost }) => {
      const peak = Math.round(Math.max(...used.map((d) => d.peak)) / 1000);
      const id = session.agentId ? `세션: ${session.agentId}` : `대화 기록: ${session.id}`;
      return `- ${usd(cost)} ${session.title} (${session.project}, ${KIND[session.kind]}, 최대 컨텍스트 ${peak}k, compact ${session.compacts.length}번, ${id})`;
    }),
  ].join("\n");
}

export function appText({ days, logFrom, screens, errors, sessions, claude }: UsageStats) {
  const count = (key: keyof UsageStats["errors"]["daily"][number]) => sum(errors.daily.map((d) => d[key]));
  const output = new Map<string, number>();
  for (const day of claude.daily) for (const [model, tokens] of Object.entries(day)) add(output, model, tokens.output);
  const rate = claude.rate.findLast((r) => r.fiveHour !== null || r.weekly !== null);
  const orNone = (value: number | null, unit: string) => (value === null ? "기록 없음" : `${value}${unit}`);
  return [
    `앱 사용 ${days[0]} ~ ${days.at(-1)}${logFrom && logFrom > days[0] ? ` (앱 기록은 ${logFrom} 부터)` : ""}`,
    `화면별 활동 시간: ${screens.filter((s) => s.activeMin >= 1).slice(0, TOP).map((s) => `${s.label} ${Math.round(s.activeMin)}분(${s.visits}번)`).join(", ") || "없음"}`,
    `세션: 새 작업 세션 ${sum(sessions.daily.map((d) => d.top))}개, 하위 세션 ${sum(sessions.daily.map((d) => d.sub))}개, 턴 ${sum(sessions.daily.map((d) => d.turns))}번`,
    `길이: 세션 중앙값 ${orNone(sessions.medianMin, "분")}, 턴 중앙값 ${orNone(sessions.turnMedianSec, "초")}, 턴 상위 10% ${orNone(sessions.turnP90Sec, "초 이상")}`,
    `Claude 출력 토큰: ${ranked(output, (value) => value.toLocaleString("en-US"))}`,
    ...(rate ? [`마지막 Claude 사용률: 5시간 ${orNone(rate.fiveHour, "%")}, 주간 ${orNone(rate.weekly, "%")}`] : []),
    `오류: 앱 ${count("app")}, 콘솔 ${count("console")}, 한도로 끝난 턴 ${count("turnLimit")}, 그 밖에 실패한 턴 ${count("turnOther")}, 화면 멈춤 ${count("longtask")}`,
    ...errors.top.map((e) => `- ${e.count}번 [${e.source}] ${e.message}`),
  ].join("\n");
}

export const usageStatsTool = defineAgentTool({
  name: "usage_stats",
  title: "사용 통계",
  description: [
    "「사용 통계」 화면의 집계를 글로 돌려준다. view cost: Claude 세션 비용(API 환산)을 날짜·프로젝트·모델별로 나누고 비용이 큰 세션을 보여 준다.",
    "view app: 화면별 활동 시간, 세션·턴 수와 길이, 토큰, 오류. 처음 읽을 때는 대화 기록을 훑어 몇 초 걸린다.",
  ].join(" "),
  input: z.object({
    view: z.enum(["cost", "app"]).default("cost"),
    days: z.number().int().min(1).max(30).default(7).describe("오늘까지 며칠"),
  }),
  async execute({ view, days }) {
    return { text: view === "cost" ? costText(await sessionStats(days)) : appText(await buildStats(days)) };
  },
});
