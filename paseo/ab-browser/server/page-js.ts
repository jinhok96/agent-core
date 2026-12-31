import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_JS, WALK_LINES_JS } from "../shared/audit";
import { WATCH_END_JS, WATCH_JS } from "../shared/watch";

/** 셸 스크립트(~/.claude/scripts/ab-probe.mjs·ab-look.mjs)도 같은 점검을 하도록 페이지에서 돌릴 코드를 내보내는 폴더. */
export function writePageJs(dir: string) {
  mkdirSync(dir, { recursive: true });
  for (const [name, js] of Object.entries({ audit: AUDIT_JS, walk: WALK_LINES_JS, watch: WATCH_JS, "watch-end": WATCH_END_JS })) {
    const file = join(dir, `${name}.js`);
    if (!existsSync(file) || readFileSync(file, "utf8") !== js) writeFileSync(file, js);
  }
}
