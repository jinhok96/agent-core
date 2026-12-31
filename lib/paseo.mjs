import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./platform.mjs";
import { readFiles } from "./profile.mjs";

const EXTENSION_FILE = /^(client|server|shared)\/ext\/([a-z0-9][a-z0-9-]*)\/./;
const GENERATED = "// agent-core 가 만든 파일입니다. 여기를 고치지 않습니다.\n";

const pluginDirs = (root) =>
  existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
const generated = (text) => ({ source: "생성", content: Buffer.from(GENERATED + text), mode: 0o644 });

/**
 * core 와 프로필의 Paseo 플러그인을 `<id>/<파일>` 한 벌로 합친다.
 * Paseo 컴파일러는 client/·server/·shared/ 와 index.* 밖의 코드를 거절하므로 확장과 생성 파일도 그 안에 둔다.
 * options 는 { data, settings }: 데이터 위치와 플러그인별 설정(프로필과 기기 설정을 합친 값).
 */
export function composePlugins(coreDir, profile, options) {
  const coreRoot = join(coreDir, "paseo");
  const profileRoot = join(profile.dir, "paseo");
  const isPlugin = (root, id) => existsSync(join(root, id, "paseo-plugin.json"));
  const coreIds = pluginDirs(coreRoot).filter((id) => isPlugin(coreRoot, id));
  const profileIds = pluginDirs(profileRoot);
  const out = new Map();

  for (const id of [...new Set([...coreIds, ...profileIds])].sort()) {
    const inCore = coreIds.includes(id);
    if (!inCore && !isPlugin(profileRoot, id)) throw new Error(`paseo/${id} 가 core 에 없는 플러그인인데 paseo-plugin.json 이 없습니다`);
    const files = inCore ? readFiles(join(coreRoot, id), "core") : new Map();
    for (const [path, file] of profileIds.includes(id) ? readFiles(join(profileRoot, id), profile.name) : []) {
      if (inCore && !(EXTENSION_FILE.test(path) && !files.has(path)) && !profile.overrides.includes(`paseo/${id}/${path}`))
        throw new Error(
          `paseo/${id}/${path}: core 플러그인에는 {client,server,shared}/ext/<이름>/ 아래만 더할 수 있습니다. 일부러 바꾸는 것이면 profile.json 의 overrides 에 적습니다`,
        );
      files.set(path, file);
    }

    const add = (path, file) => {
      if (files.has(path)) throw new Error(`paseo/${id}/${path} 는 agent-core 가 만드는 자리라 플러그인에 둘 수 없습니다`);
      files.set(path, file);
    };
    for (const runtime of ["client", "server"]) {
      const list = extensionList(id, runtime, files);
      if (list) add(`${runtime}/extensions.ts`, generated(list));
    }
    // shared/ext 는 화면·서버 확장이 같이 쓰는 코드의 자리이기도 해서, 값을 받겠다고 한 플러그인만 목록을 만든다.
    if (files.has("shared/extension.ts")) add("shared/extensions.ts", generated(extensionList(id, "shared", files)));
    if (files.has("index.client.ts") || files.has("index.client.tsx"))
      for (const [path, file] of readFiles(join(coreRoot, "_shared/client"), "core")) add(`client/core/${path}`, file);
    if (files.has("index.server.ts") || files.has("index.server.tsx")) {
      for (const dir of [join(coreRoot, "_shared/server"), join(coreDir, "adapters", profile.provider, "paseo")])
        for (const [path, file] of readFiles(dir, "core")) add(`server/core/${path}`, file);
      add("server/core/config.ts", generated(configModule(id, profile, options)));
    }
    const tsconfig = join(coreRoot, "tsconfig.json");
    if (!files.has("tsconfig.json") && existsSync(tsconfig)) add("tsconfig.json", { source: "core", content: readFileSync(tsconfig), mode: 0o644 });
    for (const [path, file] of files) out.set(`${id}/${path}`, file);
  }
  return out;
}

/** 세션 에이전트용 안내. 프로필의 paseo/AGENT-GUIDE.md 를 core 의 것 뒤에 붙인다. 둘 다 없으면 null. */
export function agentGuide(coreDir, profile) {
  const parts = [coreDir, profile.dir].map((dir) => join(dir, "paseo/AGENT-GUIDE.md")).filter(existsSync).map((path) => readFileSync(path, "utf8").trimEnd());
  return parts.length ? { source: "core", content: Buffer.from(parts.join("\n\n") + "\n"), mode: 0o644 } : null;
}

/** 확장 목록 모듈. 확장을 받는 플러그인은 `<runtime>/extension.ts` 에 확장의 타입 `Extension` 을 둔다. */
function extensionList(id, runtime, files) {
  const names = [...new Set([...files.keys()].map((p) => EXTENSION_FILE.exec(p)).filter((m) => m?.[1] === runtime).map((m) => m[2]))].sort();
  if (!files.has(`${runtime}/extension.ts`)) {
    if (names.length) throw new Error(`paseo/${id} 는 ${runtime} 확장을 받지 않습니다(${runtime}/extension.ts 가 없음): ${names.join(", ")}`);
    return null;
  }
  for (const name of names)
    if (!files.has(`${runtime}/ext/${name}/index.ts`) && !files.has(`${runtime}/ext/${name}/index.tsx`))
      throw new Error(`paseo/${id}/${runtime}/ext/${name} 에 index.ts 또는 index.tsx 가 없습니다`);
  return [
    `import type { Extension } from "./extension";`,
    ...names.map((name, i) => `import ext${i} from "./ext/${name}/index";`),
    "",
    `export const extensions: Extension[] = [${names.map((_, i) => `ext${i}`).join(", ")}];`,
    "",
  ].join("\n");
}

const configModule = (id, profile, { data = {}, settings = {} }) => `
/** 작은 모델의 이름. profile.json 의 models.small. */
export const SMALL_MODEL: string = ${JSON.stringify(profile.models.small)};
/** 기본 자리가 아닌 곳에 둔 데이터. 이름은 <플러그인 id>/<파일이나 폴더>. */
export const DATA: Record<string, string> = ${JSON.stringify(data, null, 2)};
/** 이 플러그인의 설정(paseo.settings.${id}). 플러그인이 zod 로 읽는다. */
export const SETTINGS: unknown = ${JSON.stringify(settings[id] ?? {}, null, 2)};
`;

/** paseo-plugin.json 의 build. Paseo 는 폴더로 등록한 플러그인의 build 를 돌리지 않아 설치한 쪽이 돌린다. */
export async function buildPlugin(dir) {
  const { build = [] } = JSON.parse(readFileSync(join(dir, "paseo-plugin.json"), "utf8"));
  for (const [command, ...rest] of build) {
    const [file, args, options] = launch(command, rest);
    const [status, signal] = await once(spawn(file, args, { cwd: dir, stdio: ["ignore", "inherit", "inherit"], ...options }), "close");
    if (status !== 0) throw new Error(`${dir} 의 빌드가 실패했습니다(${signal ?? `종료 코드 ${status}`}): ${[command, ...rest].join(" ")}`);
  }
}
