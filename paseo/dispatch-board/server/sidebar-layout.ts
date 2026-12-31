import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sidebarLayout, type SidebarLayout } from "../shared/sidebar-layout";
import { dataFile } from "./paths";

/** 기기들이 맞춰 쓰는 사이드바 배치. 마지막으로 바꾼 기기의 것이 남는다. */
const layoutPath = () => dataFile("sidebar-layout.json");

export function readSidebarLayout(): { layout: SidebarLayout | null } {
  try {
    const parsed = sidebarLayout.safeParse(JSON.parse(readFileSync(layoutPath(), "utf8")));
    return { layout: parsed.success ? parsed.data : null };
  } catch {
    return { layout: null };
  }
}

export function writeSidebarLayout(layout: SidebarLayout): { ok: true } {
  mkdirSync(dirname(layoutPath()), { recursive: true });
  writeFileSync(`${layoutPath()}.tmp`, JSON.stringify(layout));
  renameSync(`${layoutPath()}.tmp`, layoutPath());
  return { ok: true };
}
