import type { UsageReport } from "@getpaseo/plugin/server/usage";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { daemonConfigFile } from "./paths.js";

/*
 * 로컬 데몬에 웹소켓으로 붙어 사용량 보고서를 읽고, 바뀌었다는 푸시를 받는다. 끊기면 다시 붙는다.
 * SDK 의 DaemonClient 를 import 하면 메시지 검증 코드가 서버 번들에 통째로 들어가 메모리를 많이 써서 타입만 가져온다
 * (session-keeper/server/attention.ts 와 같은 방식). 메시지 모양은 @getpaseo/protocol 의 messages
 * (hello·session.events.set_subscription·usage.list_reports)를, 제한 시간과 재연결 간격은 DaemonClient 의 기본값을 따른다.
 */
const CONNECT_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 60_000;
const RECONNECT_BASE_MS = 1_500;
const RECONNECT_MAX_MS = 30_000;

/** SDK 의 usage.list_reports 항목 중 쓰는 것. 설치본에는 @getpaseo/client 가 없어 타입도 가져오지 못한다. */
export interface ReportEntry {
  id: string;
  sourceId: string;
  account: { label?: string | null };
  report: UsageReport;
  lastSuccessful?: { report: UsageReport } | null;
}

interface DaemonMessage {
  type?: string;
  message?: {
    type?: string;
    payload?: { status?: string; requestId?: string; error?: string | null; report?: ReportEntry };
  };
}

export interface DaemonLink {
  readonly connected: boolean;
  listUsageReports(options?: { reportIds?: string[]; forceRefresh?: boolean }): Promise<ReportEntry[]>;
  close(): void;
}

// 데몬 주소는 PASEO_HOME 의 config.json 의 daemon.listen(기본 127.0.0.1:6767).
async function daemonUrl(): Promise<string> {
  try {
    const config = JSON.parse(await readFile(daemonConfigFile, "utf8")) as {
      daemon?: { listen?: string };
    };
    const listen = config.daemon?.listen;
    if (listen && /^[\w.-]+:\d+$/.test(listen)) return `ws://${listen}/ws`;
  } catch {
    // 설정을 못 읽으면 기본 주소.
  }
  return "ws://127.0.0.1:6767/ws";
}

/** onConnect 는 (다시) 붙을 때마다, onReport 는 데몬이 보고서를 스스로 바꿨을 때마다 부른다. */
export function linkDaemon(onConnect: () => void, onReport: (report: ReportEntry) => void): DaemonLink {
  interface Waiting {
    reports: ReportEntry[];
    resolve: (reports: ReportEntry[]) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
  const waiting = new Map<string, Waiting>();
  let socket: WebSocket | undefined;
  let connected = false;
  let closed = false;
  let attempt = 0;
  // 붙는 중이면 연결 제한, 끊겨 있으면 다음 시도까지의 타이머.
  let timer: ReturnType<typeof setTimeout> | undefined;

  const request = (message: { type: string } & Record<string, unknown>) =>
    new Promise<ReportEntry[]>((resolve, reject) => {
      if (!connected || !socket) return reject(new Error("Not connected to the daemon"));
      const requestId = randomUUID();
      const timeout = setTimeout(() => {
        waiting.delete(requestId);
        reject(new Error(`${message.type} timed out`));
      }, REQUEST_TIMEOUT_MS);
      waiting.set(requestId, { reports: [], resolve, reject, timer: timeout });
      socket.send(JSON.stringify({ type: "session", message: { ...message, requestId } }));
    });

  const disconnect = (reason: string) => {
    clearTimeout(timer);
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close();
      socket = undefined;
    }
    connected = false;
    for (const wait of waiting.values()) {
      clearTimeout(wait.timer);
      wait.reject(new Error(reason));
    }
    waiting.clear();
  };

  const retry = (reason: string) => {
    disconnect(reason);
    timer = setTimeout(() => void connect(), Math.min(RECONNECT_BASE_MS * 2 ** attempt++, RECONNECT_MAX_MS));
  };

  const receive = (data: unknown) => {
    if (typeof data !== "string") return;
    const { type, message } = JSON.parse(data) as DaemonMessage;
    const payload = message?.payload;
    if (type !== "session" || !payload) return;
    if (message.type === "status") {
      // 데몬은 hello 를 받아들이면 server_info 를 먼저 보낸다. 그 뒤에 요청을 받는다. 연결 중에 다시 올 수도 있다.
      if (payload.status === "server_info" && !connected) {
        clearTimeout(timer);
        connected = true;
        attempt = 0;
        request({ type: "session.events.set_subscription.request", events: ["status.usage_report_changed"] }).catch((err) =>
          console.warn({ err }, "Failed to subscribe to usage reports"),
        );
        onConnect();
      } else if (payload.status === "usage_report_changed" && payload.report) onReport(payload.report);
      return;
    }
    const wait = waiting.get(payload.requestId ?? "");
    if (!wait) return;
    if (message.type === "usage.list_reports.update") {
      if (payload.report) wait.reports.push(payload.report);
      return;
    }
    waiting.delete(payload.requestId!);
    clearTimeout(wait.timer);
    if (payload.error) wait.reject(new Error(payload.error));
    else wait.resolve(wait.reports);
  };

  const connect = async () => {
    const url = await daemonUrl();
    if (closed) return;
    timer = setTimeout(() => retry("Connection timed out"), CONNECT_TIMEOUT_MS);
    socket = new WebSocket(url);
    // owned_subscriptions 를 밝혀야 데몬이 구독한 이벤트만 보낸다. 밝히지 않으면 세션 이벤트가 모두 온다.
    const capabilities = { owned_subscriptions: true, explicit_event_subscriptions: true, all_providers: true };
    socket.onopen = () =>
      socket?.send(JSON.stringify({ type: "hello", clientId: "claude-usage-labels", clientType: "cli", protocolVersion: 1, capabilities }));
    socket.onmessage = ({ data }) => receive(data);
    // 붙지 못했을 때도 error 뒤에 close 가 온다.
    socket.onclose = ({ code }) => retry(`Daemon connection closed (${code})`);
  };
  void connect();

  return {
    get connected() {
      return connected;
    },
    listUsageReports: (options) => request({ type: "usage.list_reports.request", ...options }),
    close: () => {
      closed = true;
      disconnect("Daemon link closed");
    },
  };
}
