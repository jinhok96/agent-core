#!/usr/bin/env node
// 주간 회고용 세션 마찰 신호 추출. 같은 입력이면 같은 출력을 낸다(시각·난수를 쓰지 않는다).
//
// 사용법:
//   node ~/.claude/scripts/weekly-retro/signals.mjs <시작 YYYY-MM-DD> <끝 YYYY-MM-DD> <출력 폴더>
//
// 세션은 첫 기록의 timestamp(UTC)가 [시작, 끝) 에 드는 것만 센다(token-audit.py 와 같은 기준).
// 서브에이전트 기록(<세션>/subagents/*.jsonl)은 부모 세션에 합산하되 sub_ 접두어로 따로 센다.
//
// 출력:
//   signals.json     세션별 신호와 전체 집계
//   summary.md       사람이 읽는 요약(카테고리별 상위 세션, 반복 검증 명령 후보)
//   excerpts/<id>.md 세션별 사건 발췌(정정 발화·에러·중단 앞뒤). 모델은 이것만 읽는다.
//
// 예약 루틴 세션(첫 사람 메시지에 scheduled-tasks/<이름>/SKILL.md)은 사건이 없어도 발췌를 쓰고,
// 최종 보고·도구 호출 순서·서브에이전트 모델을 싣는다. summary.md 「루틴 실행」 표에 모은다.
//
// /private/tmp 아래 프로젝트(-private-tmp-*: compact 평가용 세션 복사본·플러그인 시험 공간)는 남의 기록을 복사하거나
// 시험 프롬프트만 있어 세지 않고, summary.md 첫머리에 제외한 수만 적는다.
//
// 거부는 CLI 가 찍는 toolDenialKind 로 센다(interrupted·cancelled 는 거부가 아니다). 훅은 기록에 남은 실행의
// durationMs 로 센다 — 출력 없이 성공한 실행은 기록에 남지 않으므로 횟수는 하한이다.
import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [start, end, outDir] = process.argv.slice(2);
if (!start || !end || !outDir) {
  console.error('사용법: signals.mjs <시작> <끝> <출력 폴더>');
  process.exit(1);
}
const ROOT = path.join(homedir(), '.claude/projects');
// 시험 공간의 기록 폴더는 이것으로 시작한다. Windows 는 Git Bash 의 /tmp 도 사용자 임시 폴더다.
const TMP_PROJECT = process.platform === 'win32' ? `${tmpdir().replace(/[^a-zA-Z0-9]/g, '-')}-` : '-private-tmp-';
const startMs = Date.parse(start);
const CAP_EVENTS = 40; // 세션당 발췌 사건 수 상한
const clip = (s, n) => {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

// 정정·불만 발화 표지. 사용자가 직접 친 메시지에만 적용한다.
const CORRECTION = /(아니[야요]?\b|아냐|그게 아니|다시 해|다시 봐|틀렸|잘못|왜 .{0,20}(했|안|못)|말했잖|하지 말|하지 마|안 ?돼|여전히|그대로(네|야|잖)|아직도|또 |원래대로|되돌려|롤백)/;
// 검증 성격의 명령. 반복 검증 자동화 후보를 고른다.
const VERIFY = /(verify\.sh|check-types|\blint\b|\btest\b|vitest|\bbuild\b|tsc\b|biome|ui-diff|deploy-watch|gh (pr checks|run (view|watch|list))|curl |playwright|lighthouse|token-audit)/;

// 사용자 역할로 기록되지만 사람이 친 말이 아닌 메시지(스킬 본문·서브에이전트 보고·다른 세션 메시지·압축 요약).
const ROUTINE = /scheduled-tasks\/([\w-]+)\/SKILL\.md/; // token-audit.py 와 같은 기준
// Paseo 는 다른 에이전트가 보낸 것(종료·권한 알림, 분배 세션 브리프, 하위 세션 보고)과 시험 프롬프트도 사람 입력과 같은 user 메시지로 남긴다.
const NOT_HUMAN = /^\s*(Base directory for this skill|Another Claude session sent a message|This session is being continued from a previous conversation|Caveat: |(Task|Background) \(from the session that started this one\)|Agent [0-9a-f-]{36} \(|당신은 \/dispatch 계획|이 세션은 분배 에이전트|P\d+[a-z]? (push |막힘|중간 알림)|S\d+-\d+\b|시험용 세션입니다|Paseo change request update for|\d+ \((사용자 피드백|분배 지시)|F\d+ (추가 피드백|확인 답)|새 피드백 \d+|사용자 (결정|추가 코멘트|피드백 \d+)|재개 지시|ui-diff 보고 확인했습니다|도구 이름만 쉼표로)/;
// 이 프로필에서만 오가는 자동 메시지(릴리스 알림 등)의 정규식 목록. profile.json 의 scripts.notHuman
const configPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../config.json');
const extra = ((fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')).notHuman : undefined) ?? []).map((source) => new RegExp(source));
const notHuman = (txt) => NOT_HUMAN.test(txt) || extra.some((re) => re.test(txt));

// 에이전트가 다른 세션에 보낸 문장도 받는 쪽에는 사람 입력처럼 남고 메타데이터로 가를 수 없다. 보낸 쪽 기록의 도구 입력과 대조한다.
// 키는 공백을 접은 앞 80자(20자 미만은 사람 말과 겹칠 수 있어 대조하지 않는다). `paseo send` CLI 로 보낸 것은 대조하지 않는다.
const SEND_TOOLS = /^mcp__paseo__(send_agent_prompt|create_agent)$/;
const sentKey = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
const sent = new Map(); // 키 -> [{at, from}]
function collectSent(records, from) {
  for (const r of records) {
    if (r.type !== 'assistant' || r.forkedFrom || !Array.isArray(r.message?.content)) continue;
    for (const b of r.message.content) {
      if (b.type !== 'tool_use' || !SEND_TOOLS.test(b.name)) continue;
      const key = sentKey(b.input?.prompt ?? b.input?.initialPrompt ?? b.input?.message);
      if (key.length < 20) continue;
      if (!sent.has(key)) sent.set(key, []);
      sent.get(key).push({ at: Date.parse(r.timestamp), from });
    }
  }
}
// 보낸 때가 받은 때보다 앞서고 하루 안일 때만 에이전트가 보낸 것으로 본다(사람이 친 말을 에이전트가 뒤에 옮긴 경우는 남는다).
const sentByAgent = (txt, at, self) => {
  const got = Date.parse(at);
  return (sent.get(sentKey(txt)) ?? []).some((m) => m.from !== self && got >= m.at - 5000 && got - m.at < 86400000);
};

const ERR_KINDS = [
  // no verdict 는 분류기 응답 누락(일시 실패)이고, 거부는 분류기가 위험하다고 판정한 것이다. 섞어 세지 않는다.
  ['auto_mode_no_verdict', /^The server-side auto mode classifier gave no verdict/],
  ['auto_mode_denied', /^Permission for this .* denied by the Claude Code auto mode classifier|^The server-side auto mode classifier judged/],
  ['permission_denied', /^(Permission for this .* denied|The user doesn't want to proceed)/],
  ['hook_block', /^(PreToolUse|PostToolUse):\w+ hook error/],
  ['file_not_read', /File has not been read yet/],
  ['edit_mismatch', /String to replace not found|Found \d+ matches of the string/],
  ['not_found', /File does not exist|no such file or directory|no matches found/],
  ['interrupted', /^\[Tool call interrupted/],
  ['tool_misuse', /^<tool_use_error>|^Pass \{|InputValidationError/],
  ['browser', /preview|Preview tab|javascript_tool failed|dev server/i],
  ['exit_code', /^Exit code/],
];
const errKind = (t) => (ERR_KINDS.find(([, re]) => re.test(t)) ?? ['other'])[0];

// 모든 세션에 걸친 집계(analyze 가 채운다)
const denyAgg = {}; // 도구(Bash 는 명령+첫 하위 명령) -> {n, kinds}
const hookAgg = {}; // hookName -> {ms: [], 종류별 수}
const usage = { skill: {}, slash: {}, mcp: {} };
const bump = (o, k, n = 1) => (o[k] = (o[k] ?? 0) + n);
const NOT_DENIAL = new Set(['interrupted', 'cancelled']);
const denyKey = (tu) => {
  if (!tu) return '?';
  if (tu.name !== 'Bash') return tu.name;
  const [a = '', b = ''] = normCmd(tu.input?.command ?? '').split(/\s+/);
  return /^[\w.-]+$/.test(b) ? `${a} ${b}` : a;
};

const textOf = (c) =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b.text ?? (typeof b.content === 'string' ? b.content : '')).join(' ') : '';

function normCmd(cmd) {
  return clip(
    String(cmd)
      .replace(/^cd [^&;]+(&&|;)\s*/, '')
      .replace(/\b[0-9a-f]{7,40}\b/g, '<sha>')
      .replace(/\/private\/tmp\/\S+|\/tmp\/\S+/g, '<tmp>')
      .replace(/\.claude\/worktrees\/[^/\s]+/g, '.claude/worktrees/<wt>'),
    160,
  );
}

function readJsonl(fp) {
  const out = [];
  for (const ln of fs.readFileSync(fp, 'utf8').split('\n')) {
    if (!ln) continue;
    try {
      out.push(JSON.parse(ln));
    } catch {}
  }
  return out;
}

function analyze(records, s, prefix) {
  const toolUses = new Map(); // id -> {name, input}
  let lastAssistantText = '';
  for (const r of records) {
    if (r.isSidechain && !prefix) continue;
    if (r.forkedFrom && !prefix) {
      // fork 세션이 부모 기록을 복사한 줄: 부모 세션이 이미 센 것이라 다시 세지 않는다
      s.c.fork_copy = (s.c.fork_copy ?? 0) + 1;
      continue;
    }
    if (r.type === 'custom-title' && !prefix) s.title = r.customTitle;
    if (r.timestamp) {
      if (!s.first || r.timestamp < s.first) s.first = r.timestamp;
      if (!s.last || r.timestamp > s.last) s.last = r.timestamp;
    }
    if (r.cwd && !s.cwd && !prefix) s.cwd = r.cwd;
    if (r.gitBranch && !s.branch && !prefix) s.branch = r.gitBranch;
    if (r.type === 'attachment') {
      const a = r.attachment ?? {};
      if (a.hookName && typeof a.durationMs === 'number') {
        const h = (hookAgg[a.hookName] ??= { ms: [] });
        h.ms.push(a.durationMs);
        bump(h, a.type === 'hook_cancelled' && a.timedOut ? 'timed_out' : a.type);
      }
      continue;
    }
    if (r.type === 'system') {
      if (r.subtype === 'compact_boundary') s.c[`${prefix}compact`] = (s.c[`${prefix}compact`] ?? 0) + 1;
      if (r.subtype === 'api_error') s.c[`${prefix}api_error`] = (s.c[`${prefix}api_error`] ?? 0) + 1;
      continue;
    }
    const content = r.message?.content;
    if (r.type === 'assistant' && Array.isArray(content)) {
      if (prefix && r.message?.model && !s.subMsgIds.has(r.message.id)) {
        s.subMsgIds.add(r.message.id);
        s.subModels[r.message.model] = (s.subModels[r.message.model] ?? 0) + 1;
      }
      for (const b of content) {
        if (b.type === 'text' && b.text.trim()) lastAssistantText = b.text;
        if (b.type !== 'tool_use') continue;
        toolUses.set(b.id, { name: b.name, input: b.input ?? {} });
        if (b.name === 'Skill' && b.input?.skill) bump(usage.skill, b.input.skill);
        if (b.name.startsWith('mcp__')) bump(usage.mcp, b.name.split('__')[1]);
        if (s.routine && !prefix)
          s.steps.push(`${b.name}${b.input?.command ? ` \`${clip(b.input.command, 120)}\`` : b.input?.file_path ? ` ${b.input.file_path}` : ''}`);
        const k = `${prefix}tool:${b.name.startsWith('mcp__Claude_Browser__') ? 'browser' : b.name}`;
        s.tools[k] = (s.tools[k] ?? 0) + 1;
        if (b.name === 'Bash' && b.input?.command) {
          const n = normCmd(b.input.command);
          s.cmds[n] = (s.cmds[n] ?? 0) + 1;
          if (VERIFY.test(b.input.command)) {
            // `pnpm --filter <패키지> <스크립트>` 는 감싼 셸(log=$(mktemp) 등)을 벗겨 같은 검증으로 묶는다
            const pnpm = [...b.input.command.matchAll(/pnpm (?:--filter|-F) (\S+) (check-types|lint|test|build)\b/g)];
            if (pnpm.length) for (const m of pnpm) s.verify.push(`${m[1].replace(/['"]/g, '')} ${m[2]}`);
            else s.verify.push(n);
          }
        }
        if (b.name === 'Agent') {
          const t = b.input?.subagent_type ?? '(기본)';
          s.agents[t] = (s.agents[t] ?? 0) + 1;
        }
      }
    }
    if (r.type === 'assistant' && !prefix) s.final = lastAssistantText;
    if (r.type !== 'user') continue;
    if (r.toolDenialKind && !NOT_DENIAL.has(r.toolDenialKind) && Array.isArray(content)) {
      const tr = content.find((b) => b.type === 'tool_result');
      const k = denyKey(toolUses.get(tr?.tool_use_id));
      bump(s.c, `${prefix}deny:${r.toolDenialKind}`);
      const d = (denyAgg[k] ??= { n: 0, kinds: {} });
      d.n++;
      bump(d.kinds, r.toolDenialKind);
    }
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b.type !== 'tool_result' || !b.is_error) continue;
        const t = textOf(b.content);
        const kind = errKind(t);
        s.c[`${prefix}err:${kind}`] = (s.c[`${prefix}err:${kind}`] ?? 0) + 1;
        const tu = toolUses.get(b.tool_use_id);
        if (!prefix && s.routine && /routine-gate\/gate\.sh/.test(tu?.input?.command ?? '')) s.c.gate_deferred = (s.c.gate_deferred ?? 0) + 1;
        s.events.push({
          at: r.timestamp ?? '',
          kind: `${prefix}err:${kind}`,
          tool: tu?.name ?? '?',
          input: clip(tu?.input?.command ?? tu?.input?.file_path ?? JSON.stringify(tu?.input ?? {}), 300),
          result: clip(t, 400),
        });
      }
    }
    if (prefix) continue; // 서브에이전트의 '사용자' 메시지는 메인 세션 지시문이다
    const txt = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
    if (!txt) continue;
    for (const m of txt.matchAll(/<command-name>\/?([^<\s]+)<\/command-name>/g)) bump(usage.slash, m[1]);
    if (txt.startsWith('[Request interrupted by user')) {
      s.c.interrupt = (s.c.interrupt ?? 0) + 1;
      s.events.push({ at: r.timestamp ?? '', kind: 'interrupt', before: clip(lastAssistantText, 500) });
      continue;
    }
    if (/^\s*[<[]/.test(txt)) continue; // 알림·시스템 주입·이미지 표지
    if (r.isMeta || r.isCompactSummary || notHuman(txt)) continue;
    if (sentByAgent(txt, r.timestamp, s.id)) {
      s.c.agent_sent = (s.c.agent_sent ?? 0) + 1;
      continue;
    }
    if (s.routine === null) {
      s.routine = txt.match(ROUTINE)?.[1] ?? '';
      if (s.routine) continue; // 루틴 프롬프트는 사람 메시지로 세지 않는다
    }
    s.c.user_msg = (s.c.user_msg ?? 0) + 1;
    if (CORRECTION.test(txt)) {
      s.c.correction = (s.c.correction ?? 0) + 1;
      s.events.push({ at: r.timestamp ?? '', kind: 'correction', before: clip(lastAssistantText, 500), user: clip(txt, 500) });
    }
  }
}

let skippedTmp = 0;
function listSessions() {
  const out = [];
  for (const p of fs.readdirSync(ROOT).sort()) {
    const dir = path.join(ROOT, p);
    if (!fs.statSync(dir).isDirectory()) continue;
    if (p.startsWith(TMP_PROJECT)) {
      skippedTmp += fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl') && fs.statSync(path.join(dir, f)).mtimeMs >= startMs).length;
      continue;
    }
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.endsWith('.jsonl')) continue;
      const fp = path.join(dir, f);
      if (fs.statSync(fp).mtimeMs < startMs) continue; // 구간 전에 끝난 기록은 열지 않는다
      out.push({ project: p, id: f.slice(0, -6), fp, subDir: path.join(dir, f.slice(0, -6), 'subagents') });
    }
  }
  return out;
}

const sessions = [];
const listed = listSessions();
for (const { id, fp, subDir } of listed) {
  collectSent(readJsonl(fp), id);
  if (!fs.existsSync(subDir)) continue;
  for (const f of fs.readdirSync(subDir)) if (f.endsWith('.jsonl')) collectSent(readJsonl(path.join(subDir, f)), id);
}
for (const { project, id, fp, subDir } of listed) {
  const records = readJsonl(fp);
  const firstTs = records.find((r) => r.timestamp)?.timestamp;
  if (!firstTs || firstTs < start || firstTs >= end) continue;
  const s = { id, project, title: '', cwd: '', branch: '', first: '', last: '', routine: null, final: '', steps: [], subModels: {}, subMsgIds: new Set(), c: {}, tools: {}, agents: {}, cmds: {}, verify: [], events: [] };
  analyze(records, s, '');
  if (fs.existsSync(subDir)) {
    for (const f of fs.readdirSync(subDir).sort()) if (f.endsWith('.jsonl')) analyze(readJsonl(path.join(subDir, f)), s, 'sub_');
  }
  s.events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  s.repeated = Object.entries(s.cmds)
    .filter(([, n]) => n >= 3)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([cmd, n]) => ({ cmd, n }));
  s.routine ||= '';
  s.minutes = s.first && s.last ? Math.round((Date.parse(s.last) - Date.parse(s.first)) / 60000) : 0;
  sessions.push(s);
}
sessions.sort((a, b) => (a.first < b.first ? -1 : 1));

// 전체 집계
const totals = {};
const verifyAgg = {}; // 정규화 명령 -> {runs, sessions}
const seqAgg = {}; // 세션의 검증 명령 집합 -> 세션 수
const agentAgg = {};
for (const s of sessions) {
  for (const [k, v] of Object.entries({ ...s.c, ...s.tools })) totals[k] = (totals[k] ?? 0) + v;
  totals.verify_runs = (totals.verify_runs ?? 0) + s.verify.length;
  for (const [k, v] of Object.entries(s.agents)) agentAgg[k] = (agentAgg[k] ?? 0) + v;
  const seen = new Set();
  for (const v of s.verify) {
    verifyAgg[v] ??= { runs: 0, sessions: 0 };
    verifyAgg[v].runs++;
    if (!seen.has(v)) verifyAgg[v].sessions++, seen.add(v);
  }
  if (seen.size >= 2) {
    const key = [...seen].sort().join(' ⏎ ');
    seqAgg[key] = (seqAgg[key] ?? 0) + 1;
  }
}
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
const verifyTop = Object.entries(verifyAgg)
  .filter(([, v]) => v.runs >= 3)
  .sort((a, b) => b[1].runs - a[1].runs || (a[0] < b[0] ? -1 : 1))
  .slice(0, 40)
  .map(([cmd, v]) => ({ cmd, ...v }));
const seqTop = Object.entries(seqAgg)
  .filter(([, n]) => n >= 2)
  .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  .slice(0, 15)
  .map(([set, n]) => ({ set: set.split(' ⏎ '), sessions: n }));

const denyTop = Object.entries(denyAgg)
  .sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
  .slice(0, 20)
  .map(([key, d]) => ({ key, n: d.n, kinds: sortObj(d.kinds) }));
// 매 도구 호출·프롬프트마다 루프를 막는 이벤트는 2초, 세션 시작·종료는 10초를 느림 기준으로 본다.
const PER_CALL = /^(PreToolUse|PostToolUse|UserPromptSubmit)/;
const hooks = Object.entries(hookAgg)
  .map(([name, h]) => {
    const ms = [...h.ms].sort((a, b) => a - b);
    const p50 = ms[ms.length >> 1];
    const { ms: _, ...kinds } = h;
    return { name, runs: ms.length, p50, max: ms.at(-1), kinds: sortObj(kinds), slow: p50 > (PER_CALL.test(name) ? 2000 : 10000) || (h.timed_out ?? 0) > 0 };
  })
  .sort((a, b) => b.runs - a.runs || (a.name < b.name ? -1 : 1));
const usageOut = Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, sortObj(v)]));

fs.mkdirSync(path.join(outDir, 'excerpts'), { recursive: true });
const json = {
  range: { start, end },
  sessionCount: sessions.length,
  skippedTmp,
  totals: sortObj(totals),
  agents: sortObj(agentAgg),
  verifyTop,
  verifySets: seqTop,
  denyTop,
  hooks,
  usage: usageOut,
  sessions: sessions.map(({ cmds, verify, events, final, steps, subMsgIds, ...rest }) => ({ ...rest, c: sortObj(rest.c), tools: sortObj(rest.tools), agents: sortObj(rest.agents), eventCount: events.length })),
};
fs.writeFileSync(path.join(outDir, 'signals.json'), `${JSON.stringify(json, null, 1)}\n`);

// 마찰 점수: 사용자 개입이 가장 비싸므로 가중치를 크게 둔다.
const W = { correction: 5, interrupt: 4, 'err:auto_mode_denied': 2, 'err:permission_denied': 2, 'err:hook_block': 2, compact: 3 };
const score = (s) =>
  Object.entries(s.c).reduce((acc, [k, v]) => acc + (W[k] ?? (k.includes('err:') ? 1 : 0)) * v, 0) + s.repeated.reduce((a, r) => a + r.n - 2, 0);
for (const s of sessions) s.score = score(s);

const L = [];
L.push(`# 세션 신호 ${start} ~ ${end}`, '', `세션 ${sessions.length}개 (/private/tmp 시험 공간 ${skippedTmp}개 제외)`, '', '## 전체 합계', '');
for (const [k, v] of Object.entries(json.totals)) L.push(`- ${k}: ${v}`);
const routines = sessions.filter((s) => s.routine).sort((a, b) => (a.routine < b.routine ? -1 : a.routine > b.routine ? 1 : a.first < b.first ? -1 : 1));
L.push('', '## 루틴 실행', '', '비용은 token-audit.txt 「루틴」. 발췌는 excerpts/<id>.md(최종 보고·도구 순서 포함).', '');
L.push('| 루틴 | id | 시작(UTC) | 분 | 도구 호출 | 에러 | 보류 | 서브 모델(응답 수) |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const s of routines) {
  const calls = Object.entries(s.tools).filter(([k]) => !k.startsWith('sub_')).reduce((a, [, v]) => a + v, 0);
  const errs = Object.entries(s.c).filter(([k]) => k.includes('err:')).reduce((a, [, v]) => a + v, 0);
  const subs = Object.entries(s.subModels).sort().map(([m, n]) => `${m.replace('claude-', '')} ${n}`).join(', ');
  L.push(`| ${s.routine} | ${s.id.slice(0, 8)} | ${s.first.slice(0, 16)} | ${s.minutes} | ${calls} | ${errs} | ${s.c.gate_deferred ?? 0} | ${subs} |`);
}
L.push('', '## 에이전트 위임', '');
for (const [k, v] of Object.entries(json.agents)) L.push(`- ${k}: ${v}`);
L.push('', '## 확장 사용(Skill 호출·슬래시 명령·MCP 서버별 도구 호출)', '');
for (const [k, v] of Object.entries(usageOut)) L.push(`- ${k}: ${Object.entries(v).map(([n, c]) => `${n} ${c}`).join(', ') || '없음'}`);
L.push('', '## 거부 상위(toolDenialKind)', '', '| 수 | 도구·명령 | 종류 |', '| --- | --- | --- |');
for (const d of denyTop) L.push(`| ${d.n} | \`${d.key.replace(/\|/g, '\\|')}\` | ${Object.entries(d.kinds).map(([k, v]) => `${k} ${v}`).join(', ')} |`);
L.push('', '## 훅 소요(기록된 실행만)', '', '| 훅 | 실행 | p50 ms | 최대 ms | 결과 | 느림 |', '| --- | --- | --- | --- | --- | --- |');
for (const h of hooks) L.push(`| ${h.name} | ${h.runs} | ${h.p50} | ${h.max} | ${Object.entries(h.kinds).map(([k, v]) => `${k} ${v}`).join(', ')} | ${h.slow ? '예' : ''} |`);
L.push('', '## 마찰 점수 상위 세션', '', '| 점수 | id | 시작(UTC) | 분 | 제목 | 주요 신호 |', '| --- | --- | --- | --- | --- | --- |');
for (const s of [...sessions].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, 25)) {
  const top = Object.entries(s.c)
    .filter(([k]) => !['user_msg', 'agent_sent', 'fork_copy'].includes(k))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 4)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  L.push(`| ${s.score} | ${s.id.slice(0, 8)} | ${s.first.slice(0, 16)} | ${s.minutes} | ${clip(s.title, 30)} | ${top} |`);
}
L.push('', '## 반복 검증 명령(3회 이상)', '', '| 실행 | 세션 | 명령 |', '| --- | --- | --- |');
for (const v of verifyTop) L.push(`| ${v.runs} | ${v.sessions} | \`${v.cmd.replace(/\|/g, '\\|')}\` |`);
L.push('', '## 여러 세션에서 반복된 검증 묶음', '');
for (const q of seqTop) L.push(`- ${q.sessions}개 세션: ${q.set.map((c) => `\`${c}\``).join(' / ')}`);
L.push('', '## 세션 안에서 3회 이상 반복된 명령', '');
for (const s of sessions) if (s.repeated.length) L.push(`- ${s.id.slice(0, 8)} ${clip(s.title, 30)}: ${s.repeated.slice(0, 5).map((r) => `${r.n}× \`${r.cmd}\``).join(', ')}`);
fs.writeFileSync(path.join(outDir, 'summary.md'), `${L.join('\n')}\n`);

for (const s of sessions) {
  if (!s.events.length && !s.repeated.length && !s.routine) continue;
  const E = [`# ${s.id} ${s.title}`, '', ...(s.routine ? [`- 루틴: ${s.routine}`] : []), `- 프로젝트: ${s.project}`, `- 브랜치: ${s.branch}`, `- 구간: ${s.first} ~ ${s.last} (${s.minutes}분)`, `- 신호: ${JSON.stringify(sortObj(s.c))}`, ''];
  const evs = s.events.length > CAP_EVENTS ? [...s.events.filter((e) => e.kind === 'correction' || e.kind === 'interrupt'), ...s.events.filter((e) => e.kind.includes('err:'))].slice(0, CAP_EVENTS) : s.events;
  if (evs.length < s.events.length) E.push(`(사건 ${s.events.length}건 중 ${evs.length}건만 실음 — 정정·중단 우선)`, '');
  for (const e of evs) {
    E.push(`## ${e.at.slice(0, 19)} ${e.kind}`);
    if (e.before) E.push(`- 직전 답변: ${e.before}`);
    if (e.user) E.push(`- 사용자: ${e.user}`);
    if (e.tool) E.push(`- 도구: ${e.tool} \`${e.input}\``, `- 결과: ${e.result}`);
    E.push('');
  }
  if (s.routine) {
    E.push(`## 서브에이전트 모델(응답 수)`, '', JSON.stringify(sortObj(s.subModels)), '');
    E.push(`## 도구 호출 순서(${s.steps.length}건)`, '', ...s.steps.slice(0, 60).map((t, i) => `${i + 1}. ${t}`));
    if (s.steps.length > 60) E.push(`… ${s.steps.length - 60}건 생략`);
    E.push('', '## 최종 보고', '', clip(s.final, 2000), '');
  }
  fs.writeFileSync(path.join(outDir, 'excerpts', `${s.id}.md`), `${E.join('\n')}\n`);
}
console.log(`세션 ${sessions.length}개, 출력: ${outDir}`);
