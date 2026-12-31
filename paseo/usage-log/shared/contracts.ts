import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** 앱이 모아 둔 이벤트 묶음을 데몬에 넘겨 파일에 덧붙인다. 이벤트 모양은 client/web.ts 가 정한다. */
export const appendEvents = defineRpc({
  name: "usage-log.append",
  input: z.object({ events: z.array(z.record(z.string(), z.unknown())).max(500) }),
  output: z.object({ ok: z.boolean() }),
});

export type Tokens = { input: number; cacheWrite: number; cacheRead: number; output: number };

/** 사용 통계 화면의 집계. 일별 배열은 모두 `days` 와 같은 순서·길이다. */
export type UsageStats = {
  days: string[];
  /** 사용 기록 파일의 첫날. 그 전 날의 앱·세션 값은 0 이 아니라 기록이 없는 것이다. */
  logFrom: string | null;
  /** 사용 기록 폴더(화면 안내에 그대로 쓴다). */
  logDir: string;
  /** 화면별 활동 시간(30초 활동 이벤트 수 × 0.5분)과 들어간 횟수. 활동 시간 큰 순. */
  screens: { label: string; activeMin: number; visits: number }[];
  errors: {
    daily: { app: number; console: number; turnLimit: number; turnOther: number; longtask: number }[];
    /** 같은 꼴 메시지끼리 묶은 상위 목록. */
    top: { source: string; message: string; count: number; last: number }[];
  };
  sessions: {
    daily: { top: number; sub: number; turns: number }[];
    /** 생성부터 닫기·보관까지 걸린 시간 분포. 아직 열린 세션은 open 에만 센다. */
    length: { bucket: string; top: number; sub: number }[];
    open: number;
    medianMin: number | null;
    turnLength: { bucket: string; count: number }[];
    turnMedianSec: number | null;
    turnP90Sec: number | null;
  };
  claude: {
    /** 모델 이름. 색은 계열(opus·sonnet·haiku·fable·그 외)로 고정한다. */
    models: string[];
    daily: Record<string, Tokens>[];
    /** claude-usage-labels 가 남긴 사용률(%) 변화. */
    rate: { t: number; fiveHour: number | null; weekly: number | null }[];
  };
};

export const usageStats = defineRpc({
  name: "usage-log.stats",
  /** 0 이면 기록이 있는 첫날부터. */
  input: z.object({ days: z.number().int().min(0).max(3650) }),
  output: z.custom<UsageStats>(),
});
