import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { composePlugins } from "../lib/paseo.mjs";
import { readProfile } from "../lib/profile.mjs";
import { FAKE_BIN, REPO, script as fake } from "./fakes.mjs";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-core-paseo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = join(dir, "profile");
  cpSync(join(REPO, "examples/profile"), profile, { recursive: true });
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const compose = (options = {}) => composePlugins(REPO, readProfile(profile), options);
  const { AGENT_CORE_CONFIG, CARGO_TARGET_DIR, ...rest } = process.env;
  const env = { ...rest, PATH: [...FAKE_BIN, rest.PATH ?? rest.Path].join(delimiter) };
  const apply = () => spawnSync("node", [join(REPO, "bin/agent-core.mjs"), "apply", "--profile", profile, "--home", dir, "--dev"], { encoding: "utf8", env });
  return { dir, profile, put, compose, apply, share: join(dir, ".local/share/agent-core") };
}
const text = (files, path) => files.get(path)?.content.toString();

test("프로필 확장은 core 플러그인에 합치고, 없으면 빈 목록을 만든다", (t) => {
  const { profile, compose } = setup(t);
  const files = compose();
  assert.match(text(files, "file-preview/server/extensions.ts"), /import ext0 from "\.\/ext\/acme\/index";[\s\S]*= \[ext0\];/);
  assert.match(text(files, "file-preview/client/extensions.ts"), /= \[ext0\];/);
  assert.ok(files.has("file-preview/server/core/small-model.ts"));
  assert.ok(files.has("file-preview/tsconfig.json"));
  assert.ok(files.has("acme-hello/index.server.ts"), "프로필에만 있는 플러그인도 넣는다");

  rmSync(join(profile, "paseo"), { recursive: true });
  const bare = compose();
  assert.match(text(bare, "file-preview/server/extensions.ts"), /= \[\];/);
  assert.match(text(bare, "file-preview/client/extensions.ts"), /= \[\];/);
  assert.equal([...bare.keys()].some((path) => path.includes("acme")), false);
});

test("확장 자리 밖의 파일, 진입점이 없는 확장, 매니페스트가 없는 플러그인은 거절한다", (t) => {
  const { dir, profile, put, compose } = setup(t);
  const plugin = "profile/paseo/file-preview";
  put(`${plugin}/client/web.ts`, "");
  assert.throws(compose, /paseo\/file-preview\/client\/web\.ts: core 플러그인에는/);
  const config = JSON.parse(readFileSync(join(profile, "profile.json"), "utf8"));
  put("profile/profile.json", JSON.stringify({ ...config, overrides: ["paseo/file-preview/client/web.ts"] }));
  assert.equal(text(compose(), "file-preview/client/web.ts"), "");
  rmSync(join(dir, plugin, "client/web.ts"));

  put(`${plugin}/server/ext/beta/other.ts`, "");
  assert.throws(compose, /server\/ext\/beta 에 index\.ts/);
  rmSync(join(dir, plugin, "server/ext/beta"), { recursive: true });

  put(`${plugin}/server/core/config.ts`, "");
  assert.throws(compose, /core 플러그인에는/);
  rmSync(join(dir, plugin, "server/core"), { recursive: true });

  put("profile/paseo/typo/client/ext/a/index.ts", "");
  assert.throws(compose, /paseo\/typo 가 core 에 없는 플러그인/);
});

test("shared 확장은 값을 받는 플러그인만 목록으로 만들고, 나머지에서는 같이 쓰는 코드로 둔다", (t) => {
  const { profile, put, compose } = setup(t);
  const files = compose();
  assert.match(text(files, "ab-browser/shared/extensions.ts"), /import ext0 from "\.\/ext\/acme\/index";[\s\S]*= \[ext0\];/);
  assert.ok(files.has("file-preview/shared/ext/acme/contracts.ts"));
  assert.ok(!files.has("file-preview/shared/extensions.ts"));

  put("profile/paseo/ab-browser/shared/ext/beta/other.ts", "");
  assert.throws(compose, /shared\/ext\/beta 에 index\.ts/);
  rmSync(join(profile, "paseo/ab-browser"), { recursive: true });
  assert.match(text(compose(), "ab-browser/shared/extensions.ts"), /= \[\];/);
});

test("데이터 위치와 플러그인 설정은 프로필 위에 기기 설정을 얹어 넣는다", async (t) => {
  const { dir, profile, put, apply, share } = setup(t);
  const config = JSON.parse(readFileSync(join(profile, "profile.json"), "utf8"));
  put("profile/profile.json", JSON.stringify({ ...config, paseo: { data: { "a/b": "~/old", "a/c": "/c" }, settings: { "file-preview": { remoteHost: "p" }, other: { secret: 1 } } } }));
  put(".config/agent-core/config.json", JSON.stringify({ paseo: { data: { "a/b": "~/new" }, settings: { "file-preview": { remoteHost: "device" } } } }));
  const result = apply();
  assert.equal(result.status, 0, result.stderr);
  const { DATA, SETTINGS, SMALL_MODEL } = await import(pathToFileURL(join(share, "paseo/file-preview/server/core/config.ts")));
  assert.deepEqual([DATA, SETTINGS, SMALL_MODEL], [{ "a/b": "~/new", "a/c": "/c" }, { remoteHost: "device" }, "haiku"]);
  assert.ok(existsSync(join(dir, ".claude/settings.json")));
});

test("세션 안내는 core 의 것 뒤에 프로필의 것을 붙여 플러그인 폴더 옆에 설치한다", (t) => {
  const { put, apply, share } = setup(t);
  const core = readFileSync(join(REPO, "paseo/AGENT-GUIDE.md"), "utf8");
  assert.equal(apply().status, 0);
  assert.equal(readFileSync(join(share, "paseo/AGENT-GUIDE.md"), "utf8"), core);
  put("profile/paseo/AGENT-GUIDE.md", "## Acme 화면\n");
  assert.equal(apply().status, 0);
  assert.equal(readFileSync(join(share, "paseo/AGENT-GUIDE.md"), "utf8"), `${core.trimEnd()}\n\n## Acme 화면\n`);
});

test("build 는 바뀐 플러그인만 돌리고, 실패하면 다음 apply 가 다시 돌린다", (t) => {
  const { put, apply, share } = setup(t);
  const built = join(share, "paseo/acme-hello/built.txt");
  const manifest = (script) => put("profile/paseo/acme-hello/paseo-plugin.json", JSON.stringify({ id: "acme-hello", build: [["node", "-e", script]] }));
  manifest(`require("fs").appendFileSync("built.txt", "1"); if (!require("fs").existsSync("../ok")) process.exit(3)`);
  assert.equal(apply().status, 1);
  writeFileSync(join(share, "paseo/ok"), "");
  assert.equal(apply().status, 0);
  assert.equal(readFileSync(built, "utf8"), "11");
  assert.equal(apply().status, 0);
  assert.equal(readFileSync(built, "utf8"), "11", "바뀐 것이 없으면 돌리지 않는다");
});

test("설치가 도중에 멈춰도 다음 apply 가 이미 쓴 플러그인을 빌드한다", (t) => {
  const { put, apply, share } = setup(t);
  put("profile/paseo/acme-hello/paseo-plugin.json", JSON.stringify({ id: "acme-hello", build: [["node", "-e", `require("fs").writeFileSync("built.txt", "")`]] }));
  mkdirSync(join(share, "paseo"), { recursive: true });
  writeFileSync(join(share, "paseo/file-preview"), "폴더 자리를 막은 파일");
  assert.equal(apply().status, 1);
  assert.ok(existsSync(join(share, "paseo/acme-hello/index.server.ts")));
  rmSync(join(share, "paseo/file-preview"));
  assert.equal(apply().status, 0);
  assert.ok(existsSync(join(share, "paseo/acme-hello/built.txt")));
});

test("작은 모델이 입력을 읽지 않고 끝나도 프로세스가 죽지 않고 거절된다", (t) => {
  const { dir, put } = setup(t);
  mkdirSync(join(dir, "bin"));
  fake(join(dir, "bin/claude"), "#!/bin/sh\nexit 1\n");
  put("m/config.ts", 'export const SMALL_MODEL = "small";');
  put("m/small-model.ts", readFileSync(join(REPO, "adapters/claude/paseo/small-model.ts"), "utf8").replace('"./config"', '"./config.ts"'));
  const script = `import("./small-model.ts").then((m) => m.askSmallModel("", {}, "가".repeat(300000))).catch(() => console.log("거절"))`;
  const result = spawnSync("node", ["-e", script], { cwd: join(dir, "m"), encoding: "utf8", env: { ...process.env, PATH: [join(dir, "bin"), process.env.PATH].join(delimiter) } });
  assert.deepEqual([result.stdout.trim(), result.status], ["거절", 0], result.stderr);
});
