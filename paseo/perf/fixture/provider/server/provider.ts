import {
  negotiateProviderCapabilities,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderInput,
  type ProviderRegistration,
  type ProviderTimelineItem,
} from "@getpaseo/plugin/server/provider";

/*
 * 성능 시험용 가짜 공급자. 모델을 부르지 않고 정해진 내용만 낸다.
 * 프롬프트가 `perf:` 로 시작하면 뒤의 JSON 을 그대로 따른다(Directive). 그 밖의 프롬프트에는 짧은 답 하나를 낸다.
 * 대화 기록은 persistence 에 적힌 턴 수만큼 다시 만들어 낸다(같은 턴 수면 늘 같은 내용).
 */

type Directive =
  /** 턴을 시작해 두고 ms 뒤에 끝낸다(세션 상태 변화). */
  | { do: "hold"; ms: number }
  /** ms 동안 intervalMs 마다 글을 이어 붙인다(답변 스트리밍). */
  | { do: "stream"; ms: number; intervalMs: number }
  /** 진짜 에이전트처럼 Paseo MCP 서버로 도구를 부른다(플러그인 카드는 그 플러그인만 낼 수 있다). */
  | { do: "tool"; name: string; args: Record<string, unknown> }
  /** 정한 글을 답변으로 낸다(화면 확인용). */
  | { do: "say"; text: string }
  /** AskUserQuestion 처럼 질문 폼을 띄우고, 받은 답을 JSON 답변으로 낸다(화면 확인용). */
  | { do: "ask"; questions: Record<string, string | boolean | Record<string, string>[]>[] }
  /** Edit·Bash 처럼 도구 승인을 기다리고, 받은 응답을 JSON 답변으로 낸다(화면 확인용). */
  | { do: "approve"; name: string; input: Record<string, string>; suggestions?: Record<string, string>[] }
  /** 셸 도구를 돌린 것처럼 출력을 남긴다(출력으로 그리는 「화면 비교」 카드용). */
  | { do: "shell"; command: string; output: string };

type McpServer = Extract<ProviderInput, { type: "session.open" }>["config"]["mcpServers"][string];

interface Session {
  cwd: string;
  paseo: McpServer | undefined;
  turns: number;
  prompts: number;
  active: { turnId: string; timers: Set<ReturnType<typeof setTimeout>> } | null;
  /** 띄워 둔 질문의 답을 받는다. */
  answer?: (response: unknown) => void;
}

const CAPABILITIES = ["permission", "prompt.message", "session.persistence", "session.archive", "session.unarchive", "timeline.plugin"] as const;

export function createFixtureProvider(): ProviderRegistration {
  return {
    id: "perf-fixture",
    label: "Perf fixture",
    async connect(request) {
      return createConnection(negotiateProviderCapabilities(request.capabilities, CAPABILITIES));
    },
  };
}

const PROSE =
  "사이드바에서 세션을 누르면 해당 워크스페이스로 이동하고, 목록은 마지막 활동 순서로 다시 정렬됩니다. `agent-index` 가 묶음을 만들고 행은 자기 몫만 구독합니다. ";
const CODE = "```ts\nexport function pick(items: readonly string[], index: number) {\n  const value = items[index];\n  if (!value) throw new Error(`없는 항목: ${index}`);\n  return value;\n}\n```\n";

/** 실제 세션과 비슷한 한 턴: 질문, 도구 호출 여러 개, 표·코드가 든 답. 한 턴에 13행이라 10턴이면 실제 세션의 평균 행 수(약 130)와 같다. */
function turnItems(turn: number): ProviderTimelineItem[] {
  const id = (name: string) => `t${turn}-${name}`;
  const items: ProviderTimelineItem[] = [{ type: "user_message", id: id("user"), text: `${turn}번째 요청입니다. ${PROSE}` }];
  for (let i = 0; i < 5; i++) {
    items.push({ type: "assistant_message", id: id(`say${i}`), text: `${i + 1}단계를 확인합니다. ${PROSE}` });
    items.push(
      i % 2
        ? {
            type: "tool_call",
            id: id(`tool${i}`),
            callId: id(`call${i}`),
            name: "Edit",
            status: "completed",
            error: null,
            detail: { type: "edit", filePath: `src/file-${i}.ts`, oldString: CODE, newString: CODE.replace("index", "at") },
          }
        : {
            type: "tool_call",
            id: id(`tool${i}`),
            callId: id(`call${i}`),
            name: "Bash",
            status: "completed",
            error: null,
            detail: { type: "shell", command: `rg -n "pattern-${turn}-${i}" src`, output: "src/a.ts:12: match\n".repeat(30), exitCode: 0 },
          },
    );
  }
  items.push({ type: "reasoning", id: id("think"), text: PROSE.repeat(3) });
  items.push({
    type: "assistant_message",
    id: id("answer"),
    text: `## 결과 ${turn}\n\n${PROSE.repeat(3)}\n\n${CODE}\n| 항목 | 값 | 비고 |\n| --- | --- | --- |\n${Array.from({ length: 6 }, (_, i) => `| 지표 ${i} | ${i * 13} | ${PROSE.slice(0, 30)} |`).join("\n")}\n`,
  });
  return items;
}

async function callTool(server: McpServer | undefined, name: string, args: Record<string, unknown>) {
  if (server?.type !== "http") throw new Error("Paseo MCP 서버를 받지 못했습니다");
  let session: string | null = null;
  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(server.url, {
      method: "POST",
      headers: { ...server.headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
    });
    session ??= response.headers.get("mcp-session-id");
    const text = await response.text();
    if (!response.ok) throw new Error(`MCP ${response.status}`);
    const json = text.startsWith("{") ? text : (/^data: (\{.*)$/m.exec(text)?.[1] ?? "{}");
    return JSON.parse(json) as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: { message: string } };
  };
  await post({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "perf-fixture", version: "1" } } });
  await post({ method: "notifications/initialized" });
  const { result, error } = await post({ id: 2, method: "tools/call", params: { name, arguments: args } });
  const text = result?.content?.map((part) => part.text ?? "").join("\n") ?? error?.message ?? "";
  if (error || result?.isError) throw new Error(text);
  return text;
}

function createConnection(capabilities: readonly string[]): ProviderConnection {
  const listeners = new Set<(event: ProviderEvent) => void>();
  const sessions = new Map<string, Session>();
  const emit = (event: ProviderEvent) => listeners.forEach((listener) => listener(event));
  const persistence = (s: Session) => ({ version: 1, data: { turns: s.turns } });

  const open = (input: Extract<ProviderInput, { type: "session.open" }>) => {
    const { sessionId, requestId, config } = input;
    const saved = input.persistence?.data as { turns?: number } | undefined;
    const session: Session = { cwd: config.cwd, paseo: config.mcpServers.paseo, turns: saved?.turns ?? 0, prompts: 0, active: null };
    sessions.set(sessionId, session);
    emit({ type: "session.opened", requestId, sessionId, capabilities, restoration: "core", persistence: persistence(session), title: config.title, cwd: config.cwd });
    emit({
      type: "session.config",
      sessionId,
      config: { model: "fixture-1", mode: "build", models: [{ id: "fixture-1", label: "Fixture 1" }], modes: [{ id: "build", label: "Build" }], thinkingOptions: [], controls: [], providerOptions: {} },
    });
    if (input.history === "replay") {
      for (let t = 0; t < session.turns; t++) for (const item of turnItems(t)) emit({ type: "timeline.item", sessionId, item });
    }
    emit({ type: "session.ready", requestId, sessionId });
  };

  const prompt = (input: Extract<ProviderInput, { type: "session.prompt" }>) => {
    const { sessionId } = input;
    const session = sessions.get(sessionId);
    if (!session) return;
    const content = input.prompt.input;
    const text = content.type === "message" ? content.content.map((part) => (part.type === "text" ? part.text : "")).join("") : "";
    const directive: Directive | null = text.startsWith("perf:") ? (JSON.parse(text.slice(5)) as Directive) : null;
    const turnId = `p-${sessionId}-${++session.prompts}-${Date.now()}`;
    const active = { turnId, timers: new Set<ReturnType<typeof setTimeout>>() };
    session.active = active;
    const item = (value: ProviderTimelineItem) => emit({ type: "timeline.item", sessionId, item: value });
    const end = () => {
      if (session.active !== active) return;
      session.active = null;
      active.timers.forEach(clearTimeout);
      emit({ type: "session.persistence", sessionId, persistence: persistence(session) });
      emit({ type: "session.turn", sessionId, turnId, state: "completed" });
    };
    const after = (ms: number, run: () => void) => active.timers.add(setTimeout(run, ms));

    item({ type: "user_message", id: `${turnId}-user`, text: directive ? `시험 지시: ${directive.do}` : text, clientMessageId: input.prompt.clientMessageId });
    emit({ type: "session.prompt_result", sessionId, clientMessageId: input.prompt.clientMessageId, result: { type: "turn", turnId } });
    emit({ type: "session.turn", sessionId, turnId, state: "started" });

    if (directive?.do === "hold") return void after(directive.ms, end);
    if (directive?.do === "say") {
      item({ type: "assistant_message", id: `${turnId}-say`, text: directive.text });
      return end();
    }
    if (directive?.do === "shell") {
      const { command, output } = directive;
      item({ type: "tool_call", id: `${turnId}-shell`, callId: `${turnId}-shell`, name: "Bash", status: "completed", error: null, detail: { type: "shell", command, output, exitCode: 0 } });
      return end();
    }
    if (directive?.do === "ask" || directive?.do === "approve") {
      const permissionId = `${turnId}-ask`;
      session.answer = (response) => {
        session.answer = undefined;
        emit({ type: "session.permission_resolved", sessionId, permissionId });
        item({ type: "assistant_message", id: `${turnId}-reply`, text: `받은 답: ${JSON.stringify(response)}` });
        end();
      };
      const request =
        directive.do === "ask"
          ? { name: "AskUserQuestion", kind: "question" as const, input: { questions: directive.questions } }
          : { name: directive.name, kind: "tool" as const, input: directive.input, suggestions: directive.suggestions };
      return emit({ type: "session.permission", sessionId, request: { id: permissionId, ...request } });
    }
    if (directive?.do === "tool") {
      return void callTool(session.paseo, directive.name, directive.args)
        .catch((error: unknown) => `도구 실패: ${error instanceof Error ? error.message : String(error)}`)
        .then((reply) => {
          item({ type: "assistant_message", id: `${turnId}-reply`, text: reply });
          end();
        });
    }
    if (directive?.do === "stream") {
      const { ms, intervalMs } = directive;
      const source = `${PROSE.repeat(4)}\n\n${CODE}\n`;
      const startedAt = Date.now();
      let written = "";
      const tick = () => {
        // 밀려도 시간에 맞는 분량까지 따라잡는다(글자 수가 실행마다 같게).
        const target = Math.floor((Date.now() - startedAt) / intervalMs) * 12;
        while (written.length < target) written += source.slice(written.length % source.length, (written.length % source.length) + 12);
        item({ type: "assistant_message", id: `${turnId}-stream`, text: written });
        if (Date.now() - startedAt >= ms) end();
        else after(intervalMs, tick);
      };
      return tick();
    }
    item({ type: "assistant_message", id: `${turnId}-reply`, text: "확인했습니다." });
    end();
  };

  const handle = (input: ProviderInput) => {
    switch (input.type) {
      case "catalog":
        return emit({
          type: "catalog",
          requestId: input.requestId,
          catalog: { models: [{ id: "fixture-1", label: "Fixture 1" }], modes: [{ id: "build", label: "Build" }], defaultModel: "fixture-1", defaultMode: "build" },
        });
      case "session.open":
        return open(input);
      case "session.prompt":
        return prompt(input);
      case "session.permission":
        return sessions.get(input.sessionId)?.answer?.(input.response);
      case "session.interrupt": {
        const session = sessions.get(input.sessionId);
        if (session?.active) {
          const { turnId, timers } = session.active;
          timers.forEach(clearTimeout);
          session.active = null;
          emit({ type: "session.turn", sessionId: input.sessionId, turnId, state: "canceled" });
        }
        return emit({ type: "request.completed", requestId: input.requestId });
      }
      case "session.close":
        sessions.get(input.sessionId)?.active?.timers.forEach(clearTimeout);
        sessions.delete(input.sessionId);
        emit({ type: "session.closed", sessionId: input.sessionId });
        return emit({ type: "request.completed", requestId: input.requestId });
      default:
        if ("requestId" in input) emit({ type: "request.completed", requestId: input.requestId });
    }
  };

  return {
    version: 1,
    capabilities,
    async send(input) {
      queueMicrotask(() => handle(input));
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      sessions.forEach((s) => s.active?.timers.forEach(clearTimeout));
      sessions.clear();
      listeners.clear();
    },
  };
}
