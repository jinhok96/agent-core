import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Paseo 사이드바 항목 줄 한 칸(`sidebarNavItems`·`sidebarFooterItems` 원소). */
const navPreference = z.object({ key: z.string(), visible: z.boolean() });

/**
 * 사이드바 배치. Paseo 는 이것을 데몬이 아니라 기기마다 앱 로컬 저장소에 두므로, 이 호스트에 붙는 웹·데스크톱 앱이
 * 같은 배치를 쓰도록 호스트에 한 벌 둔다. 값은 Paseo 가 로컬 저장소에 쓰는 모양 그대로다.
 */
export const sidebarLayout = z.object({
  navItems: z.array(navPreference),
  footerItems: z.array(navPreference),
  order: z.object({
    projectOrder: z.array(z.string()),
    pinnedWorkspaceOrder: z.array(z.string()),
    workspaceOrderByProject: z.record(z.string(), z.array(z.string())),
  }),
});
export type SidebarLayout = z.infer<typeof sidebarLayout>;

export const getSidebarLayout = defineRpc({
  name: "sidebar-layout.get",
  input: z.object({}),
  output: z.object({ layout: sidebarLayout.nullable() }),
});

export const setSidebarLayout = defineRpc({
  name: "sidebar-layout.set",
  input: sidebarLayout,
  output: z.object({ ok: z.literal(true) }),
});
