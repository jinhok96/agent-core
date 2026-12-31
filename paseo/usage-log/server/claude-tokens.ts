import { open, readdir, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { rename } from "./core/system";
import { cacheDir } from "./paths";
import { localDay } from "./day";

/*
 * Claude Code 대화 기록(~/.claude/projects/**\/*.jsonl)의 assistant 응답 usage 를 일별·모델별로 더한다.
 * 기록은 덧붙이기만 하므로 파일마다 읽은 바이트 위치를 캐시에 두고 다음에는 늘어난 부분만 읽는다.
 * Claude Code 가 오래된 기록을 지워도 캐시에 남은 합계는 지우지 않아 추이가 이어진다.
 * 포크·재개는 앞 대화를 같은 message.id·usage 로 새 파일에 복사하므로, 센 id 를 모든 파일에 걸쳐 기억해 다시 세지 않는다.
 */

const ROOT = join(homedir(), ".claude", "projects");
const cacheFile = () => join(cacheDir, "claude-tokens.json");
const CHUNK = 4 * 1024 * 1024;

export type TokenTotals = { input: number; cacheWrite: number; cacheRead: number; output: number; messages: number };
type DayModel = Record<string, Record<string, TokenTotals>>;
type FileEntry = { offset: number; days: DayModel };
/** seen: 센 응답 message.id 의 뒤 12자(무작위 부분이라 겹칠 일이 없다). 저장할 때만 배열로 바꾼다. */
type Cache = { version: 2; files: Record<string, FileEntry>; seen: Set<string> };
/** v1 은 파일 안에서만 중복을 걸러 포크·재개로 복사된 응답을 다시 셌다(약 16% 과대). */
type CacheV1 = { version: 1; files: Record<string, FileEntry> };

let cache: Cache | CacheV1 | null = null;
let running: Promise<void> | null = null;

const emptyCache = (): Cache => ({ version: 2, files: {}, seen: new Set() });

async function loadCache(): Promise<Cache | CacheV1> {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(await readFile(cacheFile(), "utf8")) as { version: number; files: Record<string, FileEntry>; seen?: string[] };
    if (parsed.version === 2) cache = { version: 2, files: parsed.files, seen: new Set(parsed.seen) };
    else if (parsed.version === 1) cache = { version: 1, files: parsed.files };
    else cache = emptyCache();
  } catch {
    cache = emptyCache();
  }
  return cache;
}

async function listFiles(dir: string, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) await listFiles(path, out);
    else if (e.name.endsWith(".jsonl")) out.push(path);
  }
  return out;
}

function add(days: DayModel, day: string, model: string, usage: Record<string, unknown>) {
  const byModel = (days[day] ??= {});
  const t = (byModel[model] ??= { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, messages: 0 });
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  t.input += n(usage.input_tokens);
  t.cacheWrite += n(usage.cache_creation_input_tokens);
  t.cacheRead += n(usage.cache_read_input_tokens);
  t.output += n(usage.output_tokens);
  t.messages += 1;
}

/** 파일의 entry.offset 뒤 늘어난 완성된 줄만 읽어 더한다. 마지막 줄이 아직 쓰이는 중이면 다음에 읽는다. */
async function scanFile(path: string, entry: FileEntry, size: number, seen: Set<string>) {
  const handle = await open(path, "r");
  try {
    let rest = Buffer.alloc(0);
    let position = entry.offset;
    while (position < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - position));
      const { bytesRead } = await handle.read(buf, 0, buf.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const data = rest.length ? Buffer.concat([rest, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const end = data.lastIndexOf(10);
      if (end < 0) {
        rest = data;
        continue;
      }
      for (const line of data.subarray(0, end).toString("utf8").split("\n")) {
        // 같은 응답이 내용 블록마다 한 줄씩, 포크·재개 파일에도 같은 message.id·usage 로 적히므로 센 id 는 건너뛴다.
        if (!line.includes('"type":"assistant"') || !line.includes('"usage"')) continue;
        let e: { timestamp?: string; message?: { id?: string; model?: string; usage?: Record<string, unknown> } };
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        const m = e.message;
        if (!m?.usage || !m.model || m.model === "<synthetic>" || !e.timestamp) continue;
        if (m.id) {
          const key = m.id.slice(-12);
          if (seen.has(key)) continue;
          seen.add(key);
        }
        add(entry.days, localDay(Date.parse(e.timestamp)), m.model, m.usage);
      }
      rest = data.subarray(end + 1);
      entry.offset = position - rest.length;
    }
  } finally {
    await handle.close();
  }
}

async function refresh() {
  const loaded = await loadCache();
  // v1 캐시면 v2 를 처음부터 새로 센다(7.8GB 기준 약 20초). 그동안 화면은 v1 합계를 보이고, 다 세면 바꾼다.
  // 원본이 이미 지워진 파일은 다시 셀 수 없어 v1 합계를 그대로 옮긴다.
  let c: Cache;
  let changed = false;
  if (loaded.version === 2) c = loaded;
  else {
    c = emptyCache();
    changed = true;
    for (const [path, entry] of Object.entries(loaded.files)) {
      if (!(await stat(path).catch(() => null))) c.files[path] = { offset: entry.offset, days: entry.days };
    }
  }
  const found: { path: string; size: number; born: number }[] = [];
  for (const path of await listFiles(ROOT)) {
    try {
      const st = await stat(path);
      found.push({ path, size: st.size, born: st.birthtimeMs });
    } catch {
      continue;
    }
  }
  // 원래 대화(먼저 만든 파일)가 응답을 먼저 차지하게 만든 순서로 읽는다.
  found.sort((a, b) => a.born - b.born);
  for (const { path, size } of found) {
    let entry: FileEntry | undefined = c.files[path];
    // 파일이 줄었으면(다시 쓰임) 처음부터 다시 읽는다. 이미 센 응답은 seen 이 걸러 새 응답만 더한다.
    if (entry && size < entry.offset) entry.offset = 0;
    if (!entry) changed = true;
    entry ??= { offset: 0, days: {} };
    c.files[path] = entry;
    if (size > entry.offset) {
      changed = true;
      await scanFile(path, entry, size, c.seen).catch(() => undefined);
    }
  }
  cache = c;
  // 늘어난 기록이 없으면 수 MB 캐시를 다시 쓰지 않는다(화면을 열거나 기간을 바꿀 때마다 불린다).
  if (!changed) return;
  // 저장 실패(디스크 가득 참 등)로 메모리에 있는 합계까지 통계 조회 실패가 되지 않게 한다.
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(`${cacheFile()}.tmp`, JSON.stringify({ version: 2, files: c.files, seen: [...c.seen] }));
    await rename(`${cacheFile()}.tmp`, cacheFile());
  } catch (error) {
    console.error("[usage-log] Claude 토큰 캐시 저장 실패", error instanceof Error ? error.message : error);
  }
}

/** 늘어난 기록을 읽어 캐시를 맞춘다. 이미 도는 중이면 그 결과를 같이 기다린다. */
export function refreshClaudeTokens(): Promise<void> {
  running ??= refresh().finally(() => {
    running = null;
  });
  return running;
}

/** from~to(YYYY-MM-DD, 양 끝 포함) 사이 일별·모델별 합계. */
export async function claudeTokens(from: string, to: string): Promise<DayModel> {
  const refreshing = refreshClaudeTokens();
  // v1 에서 넘어가며 처음부터 다시 세는 중이면 기다리지 않고 v1 합계를 보인다.
  if ((await loadCache()).version === 2) await refreshing;
  else refreshing.catch(() => undefined);
  const out: DayModel = {};
  for (const entry of Object.values((await loadCache()).files)) {
    for (const [day, byModel] of Object.entries(entry.days)) {
      if (day < from || day > to) continue;
      for (const [model, t] of Object.entries(byModel)) {
        const o = ((out[day] ??= {})[model] ??= { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, messages: 0 });
        o.input += t.input;
        o.cacheWrite += t.cacheWrite;
        o.cacheRead += t.cacheRead;
        o.output += t.output;
        o.messages += t.messages;
      }
    }
  }
  return out;
}

/** 캐시에 있는 가장 이른 날. */
export async function claudeFirstDay(): Promise<string | undefined> {
  let first: string | undefined;
  for (const entry of Object.values((await loadCache()).files)) for (const day of Object.keys(entry.days)) if (!first || day < first) first = day;
  return first;
}
