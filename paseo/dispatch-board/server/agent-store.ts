import { DatabaseSync } from "node:sqlite";
import { paseoFile } from "./paths";

/*
 * 데몬이 저장해 둔 세션 기록. 플러그인 API 의 스냅샷에는 Claude 세션 id(persistence)가 없고 목록은 보관된 세션을 여러 번 나눠 받아야 해,
 * 데몬 저장소(Paseo 0.23 부터 ~/.paseo/paseo.db, 그 전에는 agents/*.json)를 읽기 전용으로 직접 읽는다.
 */
const dbPath = () => paseoFile("paseo.db");

export interface AgentRecord {
  id: string;
  title?: string | null;
  cwd?: string;
  persistence?: { sessionId?: unknown } | null;
  labels?: Record<string, string>;
}

/** 읽을 때마다 새로 연다. 데몬이 파일을 바꿔도(이전 버전으로 되돌리기 등) 옛 파일을 붙들지 않는다. */
function query(sql: string, ...params: string[]): AgentRecord[] {
  const db = new DatabaseSync(dbPath(), { readOnly: true });
  try {
    return db.prepare(sql).all(...params).map((row) => JSON.parse(String(row.record)) as AgentRecord);
  } finally {
    db.close();
  }
}

/** 세션 하나의 기록. 없으면 null. 못 읽으면 로그를 남기고 null. */
export function agentRecord(agentId: string): AgentRecord | null {
  try {
    return query("SELECT record_json AS record FROM agents WHERE id = ?", agentId)[0] ?? null;
  } catch (error) {
    console.error("[dispatch-board] 세션 기록 읽기 실패", error instanceof Error ? error.message : error);
    return null;
  }
}

/** 보관된 것까지 모든 세션의 제목·폴더·라벨. */
export function allAgentRecords(): AgentRecord[] {
  return query(
    "SELECT json_object('id', id, 'title', title, 'cwd', cwd, 'labels', json_extract(record_json, '$.labels')) AS record FROM agents",
  );
}

/** 이 호스트 세션끼리의 구독을 [구독한 세션, 대상 세션] 으로. */
export function subscriptionRows(): [string, string][] {
  const db = new DatabaseSync(dbPath(), { readOnly: true });
  try {
    const rows = db.prepare("SELECT subscriber_agent_id AS subscriber, target_agent_id AS target FROM agent_subscriptions WHERE target_server_id IS NULL").all();
    return rows.map((row) => [String(row.subscriber), String(row.target)]);
  } finally {
    db.close();
  }
}

export function claudeSessionId(agentId: string): string | null {
  const sid = agentRecord(agentId)?.persistence?.sessionId;
  return typeof sid === "string" ? sid : null;
}
