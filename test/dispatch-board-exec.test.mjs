import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("gh 는 설치된 래퍼로 부르고, 레포를 주면 GH_REPO 로 넘긴다", { todo: process.platform === "win32" && "플러그인이 아직 Windows 의 PATH 를 만들지 않는다" }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "dispatch-board-exec-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, ".local/share/agent-core/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), '#!/bin/sh\necho "wrapper ${GH_REPO:-none} $*"\n', { mode: 0o755 });
  delete process.env.GH_REPO;
  process.env.HOME = home;
  const { cli } = await import("../paseo/dispatch-board/server/exec.ts");
  assert.equal(await cli("gh", ["api", "graphql"], { repo: "octo/r" }), "wrapper octo/r api graphql\n");
  assert.equal(await cli("gh", ["pr", "list"]), "wrapper none pr list\n");
});

test("소유자별로 나누고 순서를 지킨다", async () => {
  const { groupByOwner } = await import("../paseo/dispatch-board/server/exec.ts");
  assert.deepEqual(groupByOwner(["acme/a", "octo/b", "Acme/c"], (slug) => slug.split("/")[0]), [["acme/a", "Acme/c"], ["octo/b"]]);
});
