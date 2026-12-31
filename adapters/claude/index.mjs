import { join } from "node:path";
import { mergeSettings, readSettings } from "../../lib/profile.mjs";

export const defaultTarget = ".claude";

/** 공통 한 벌을 Claude Code 가 읽는 파일로 바꾼다. */
export function render({ files, instructions, models }, { coreDir, profileDir }) {
  const out = new Map();
  if (instructions.length) out.set("CLAUDE.md", { content: Buffer.from(`${instructions.join("\n\n")}\n`), mode: 0o644 });
  for (const [path, file] of files) {
    // 에이전트의 model 칸은 역할 이름(main·small·review)이다. 실제 모델은 프로필이 정한다.
    const content = path.startsWith("agents/")
      ? Buffer.from(file.content.toString().replace(/^model: *(main|small|review) *$/m, (_, role) => `model: ${models[role]}`))
      : file.content;
    out.set(path, { content, mode: file.mode });
  }
  const settings = mergeSettings(
    { ...readSettings(join(coreDir, "adapters/claude/settings.json")), model: models.main },
    readSettings(join(profileDir, "providers/claude/settings.json")),
  );
  out.set("settings.json", { content: Buffer.from(`${JSON.stringify(settings, null, 2)}\n`), mode: 0o644 });
  return out;
}
