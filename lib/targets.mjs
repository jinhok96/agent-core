import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig } from "./accounts.mjs";
import { agentGuide, composePlugins } from "./paseo.mjs";
import { WINDOWS } from "./platform.mjs";
import { compose, mergeSettings, readFiles, scheduledJobs } from "./profile.mjs";

/** 서비스와 무관하게 이 기기에 설치하는 것(플러그인, gh 래퍼, Windows 의 도우미)의 자리. */
export const SHARE = ".local/share/agent-core";

export const loadAdapter = (coreDir, provider) => import(pathToFileURL(join(coreDir, "adapters", provider, "index.mjs")));

/** core 와 프로필을 합쳐 설치할 [폴더, 파일들] 목록. 첫째가 서비스 설정 폴더, 둘째가 SHARE 다. repo 는 고칠 원본이 있는 core 레포. */
export async function buildTargets({ repo, coreDir, profile, home }) {
  const adapter = await loadAdapter(coreDir, profile.provider);
  const paseo = mergeSettings(profile.paseo ?? {}, readConfig(home).paseo ?? {});
  const share = new Map([...composePlugins(coreDir, profile, paseo)].map(([path, file]) => [`paseo/${path}`, file]));
  const guide = agentGuide(coreDir, profile);
  if (guide) share.set("paseo/AGENT-GUIDE.md", guide);
  for (const [dir, names] of [["bin", WINDOWS ? ["shim.rs", "win-procs.rs", "agent-task.rs"] : ["gh"]], ["lib", ["gh.mjs", "accounts.mjs"]]])
    for (const [name, file] of readFiles(join(coreDir, dir), "core")) if (names.includes(name)) share.set(`${dir}/${name}`, file);
  const main = join(home, adapter.defaultTarget);
  for (const [path, file] of scheduledJobs(coreDir, profile, { home, target: main })) share.set(path, file);
  const rendered = adapter.render(compose(coreDir, profile), { coreDir, profileDir: profile.dir, repo, paseoData: paseo.data ?? {} });
  return { adapter, targets: [[main, rendered], [join(home, SHARE), share]] };
}
