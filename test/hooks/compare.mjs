// 훅 바이너리 둘에 같은 입력을 넣어 판정을 견준다. 옮기거나 고친 훅이 전과 같은지 볼 때 쓴다.
// node test/hooks/compare.mjs --old <바이너리> --new <바이너리> --profile <폴더> [--transcripts <폴더>] [--files <수>] [--limit <수>] [--out <파일>]
//
// 입력은 시크릿을 여는 명령과 폴더를 옮겨 커밋하는 명령을 조합한 것과, --transcripts 아래 Claude Code 세션 기록(*.jsonl)의 도구 호출·사용자 입력·턴 끝이다.
// 임시 HOME 에서 돌려 실제 상태를 건드리지 않는다. 기록에는 사적인 내용이 있으므로 화면에는 수만 내고, 다른 것은 --out 에 쓴다.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { old: { type: "string" }, new: { type: "string" }, profile: { type: "string" }, transcripts: { type: "string" }, files: { type: "string", default: "400" }, limit: { type: "string", default: "8000" }, out: { type: "string" } },
});
const hooks = JSON.parse(readFileSync(join(values.profile, "profile.json"), "utf8")).hooks ?? {};
const SECRETS = [".env", "/a/.env.local", "apps/x/.env.production", "~/.aws/credentials", "~/.ssh/id_ed25519", "/a/privkey.pem", "'.env'", '"/a b/.env"', ".env.example", "id_rsa.pub", "cert.pem", ".envrc", "src/env.ts", ".ENV", "/a/.Env.Local", "~/.AWS/credentials", "/a/PrivKey.pem", ".env.EXAMPLE", ".ENV.example"];
const READERS = ["cat F", "/bin/cat F", "head -5 F", "tail -n 3 F", "less F", "bat F", "xxd F", "nl F", "strings F", "grep KEY F", "grep -n KEY F", "grep -o '^K=' F", "grep -c . F", "rg -n KEY F", "rg F src", "sed -n 1,5p F", "sed 's/=.*//' F", "awk -F= '{print $1}' F", "awk '{print}' F", "cp F /tmp/x", "source F", "node --env-file=F x.mjs", "ls -la F", "wc -l F", "cat a F", "cat F b"];
const SHAPES = ["C", "cd /a && C", "C | cut -d= -f2", "C > /tmp/o", "C 2>/dev/null", "C 2>&1", "C >&2", "(C)", "echo $(C)", "ls; C", "C &", "true || C", "cat <<EOF\nx\nEOF\nC", "cat <<'EOF' > n.md\nC\nEOF", "FOO=1 C", "echo 'C'", "x \\\n&& C"];

const FOLDERS = ["D", "'D'", '"D"', "D/sub", '"D/sub"'].flatMap((form) => ["~/.claude", "$HOME/.claude", `${homedir()}/.claude`, "/a\\ b", "~/repos/x", ...(hooks.sharedTrees ?? [])].map((dir) => form.replace("D", () => dir)));
const COMMITS = ["cd D && git commit -m x", 'cd D; git commit -m "x" -- a', "git -C D commit -m x", "git -C D commit -am x -- a", "git -C D commit --no-verify -m x -- a", "git -C D push -f", "git -C D log", "(cd D && git commit -m x)"];

/** 세션마다 순서를 지켜야 하는 입력 묶음. */
const groups = [];
const secret = [];
for (const file of SECRETS) {
  for (const tool of ["Read", "Grep"]) secret.push(["pre-tool-use", { tool_name: tool, tool_input: tool === "Read" ? { file_path: file } : { pattern: "x", path: file } }]);
  for (const reader of READERS) for (const shape of SHAPES) secret.push(["pre-tool-use", { tool_name: "Bash", tool_input: { command: shape.replace("C", () => reader.replace("F", () => file)) } }]);
}
for (let i = 0; i < secret.length; i += 100) groups.push({ kind: "시크릿 조합", items: secret.slice(i, i + 100) });

const commits = ["/", `${homedir()}/.claude`].flatMap((cwd) => FOLDERS.flatMap((dir) => COMMITS.map((c) => ["pre-tool-use", { cwd, tool_name: "Bash", tool_input: { command: c.replace("D", () => dir) } }])));
for (let i = 0; i < commits.length; i += 100) groups.push({ kind: "커밋 조합", items: commits.slice(i, i + 100) });

if (values.transcripts) {
  const seen = new Set();
  // 20MB 를 넘는 기록은 읽는 데 오래 걸려 빼고, 나머지에서 고르게 고른다.
  const all = globSync("**/*.jsonl", { cwd: values.transcripts }).sort().filter((name) => statSync(join(values.transcripts, name)).size < 20e6);
  const files = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / Number(values.files))) === 0);
  // 큰 기록 몇 개에 몰리지 않게 파일마다 같은 몫만 쓴다. 시크릿처럼 보이는 호출은 몫과 상관없이 넣는다.
  const share = Math.ceil(Number(values.limit) / files.length) * 3;
  for (const name of files) {
    const path = join(values.transcripts, name);
    const items = [];
    let last;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const content = m.message?.content;
      const base = { cwd: m.cwd ?? "/", ...(m.isSidechain ? { agent_id: "sub" } : {}) };
      const add = (sub, input) => {
        const key = JSON.stringify([sub, input]);
        if (seen.has(key) || (items.length >= share && !/\.env|\.pem|id_rsa|id_ed25519|credentials/.test(key))) return;
        seen.add(key);
        items.push([sub, input]);
      };
      if (m.type === "assistant" && Array.isArray(content))
        for (const part of content) {
          if (part.type === "tool_use") add("pre-tool-use", { ...base, tool_name: part.name, tool_input: part.input });
          if (part.type === "text") last = part.text;
        }
      else if (m.type === "user" && typeof content === "string") {
        add("user-prompt-submit", { ...base, prompt: content });
        if (last) add("stop", { ...base, last_assistant_message: last });
        last = undefined;
      }
    }
    if (last) items.push(["stop", { cwd: "/", transcript_path: path }]);
    if (items.length) groups.push({ kind: "세션 기록", items });
  }
}

const real = homedir();
const repos = new Set(JSON.stringify(groups).matchAll(/\/repos\/([A-Za-z0-9][\w.-]*)/g).map((m) => m[1]));
const root = mkdtempSync(join(tmpdir(), "hooks-compare-"));
const homes = { old: join(root, "a"), new: join(root, "b") };
mkdirSync(join(homes.old, ".claude/hooks"), { recursive: true });
mkdirSync(join(homes.old, ".claude/state/dispatch"), { recursive: true });
mkdirSync(join(homes.old, ".local/bin"), { recursive: true });
writeFileSync(join(homes.old, ".claude/hooks/config.json"), JSON.stringify(hooks));
writeFileSync(join(homes.old, ".local/bin/paseo"), `#!/bin/sh\n[ "$1" = ls ] && printf '[{"id":"%s","labels":{}}]' "$PASEO_AGENT_ID"\n`);
chmodSync(join(homes.old, ".local/bin/paseo"), 0o755);
execFileSync("git", ["init", "-q", join(root, "empty")]);
for (const name of repos) cpSync(join(root, "empty"), join(homes.old, "repos", name), { recursive: true });
// 다섯 묶음에 하나는 분배 세션으로 본다.
for (let i = 0; i < groups.length; i += 5) if (groups[i].kind === "세션 기록") writeFileSync(join(homes.old, `.claude/state/dispatch/s${i}`), "");
cpSync(homes.old, homes.new, { recursive: true });

/** JSON 의 칸 순서와 도구 힌트의 줄 순서는 달라도 같은 것으로 본다. */
function canonical(out) {
  try {
    const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v);
    return JSON.stringify(sort(JSON.parse(out)));
  } catch {
    return out.split("\n").sort().join("\n");
  }
}

function judge(which, sub, input, id) {
  const home = homes[which];
  const text = JSON.stringify({ session_id: id, ...input });
  return new Promise((done, fail) => {
    const child = spawn(values[which], [sub], { env: { PATH: process.env.PATH, HOME: home, PASEO_AGENT_ID: id }, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", fail);
    child.on("close", (code) => {
      done(`${code} ${canonical(out.replaceAll(home, "~"))}`);
    });
    child.stdin.on("error", () => {});
    // 기록 파일(transcript_path)의 경로는 그대로 둔다.
    child.stdin.end(input.transcript_path ? text : text.replaceAll(real, home));
  });
}

const denied = (out) => /"(?:deny|block)"/.test(out);
const count = new Map();
const different = [];
const queue = groups.map((group, i) => ({ ...group, id: `s${i}` }));
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let group; (group = queue.shift()); )
      for (const [sub, input] of group.items) {
        const [before, after] = await Promise.all([judge("old", sub, input, group.id), judge("new", sub, input, group.id)]);
        const guard = /\[([a-z]+-[a-z]+)\]/.exec(before)?.[1] ?? (denied(before) ? "그 밖의 거부" : "통과");
        const key = `${group.kind} ${sub} ${guard}`;
        const row = count.get(key) ?? [0, 0];
        row[0]++;
        if (before !== after) {
          row[1]++;
          different.push({ sub, input, before, after });
        }
        count.set(key, row);
      }
  }),
);
rmSync(root, { recursive: true, force: true });
for (const [key, [all, diff]] of [...count].sort()) console.log(`${key}: ${all}건, 다름 ${diff}건`);
if (values.out) writeFileSync(values.out, JSON.stringify(different, null, 2));
console.log(`모두 ${[...count.values()].reduce((sum, [all]) => sum + all, 0)}건, 다름 ${different.length}건`);
const turned = (from, to) => different.filter((d) => denied(d.before) === from && denied(d.after) === to).length;
console.log(`통과에서 거부로 ${turned(false, true)}건, 거부에서 통과로 ${turned(true, false)}건`);
process.exitCode = different.length ? 1 : 0;
