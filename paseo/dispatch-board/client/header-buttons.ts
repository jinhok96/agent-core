import type { PluginButtonRegistration, PluginClientContext, PluginText } from "@getpaseo/plugin/client";

/** 워크스페이스 헤더에 놓이는 차례. 세션을 눌러 옮겨 다닐 때 늘 나오던 순서다. */
const ORDER = ["browser", "pr", "parent-chat"];

/**
 * 헤더 버튼의 차례를 ORDER 로 고정한 client 를 준다.
 * Paseo 는 순서 값 없이 등록된 차례대로 그리는데, 버튼마다 기다리는 것(워크스페이스 목록·세션 화면·PR 조회)이 달라 먼저 오는 쪽이 바뀐다.
 * 그래서 뒤 버튼이 먼저 오면 앞 버튼 자리를 숨긴 채 잡아 두고, 뺀 버튼도 자리는 남겨 다시 나올 때 같은 곳에 둔다.
 */
export function orderHeaderButtons(client: PluginClientContext): { client: PluginClientContext; dispose(): void } {
  /** 워크스페이스 id → 버튼 id → 잡아 둔 자리. */
  const slots = new Map<string, Map<string, PluginButtonRegistration<PluginText>>>();
  const addHeaderButton: PluginClientContext["addHeaderButton"] = ({ id, workspaceId, button }) => {
    let row = slots.get(workspaceId);
    if (!row) slots.set(workspaceId, (row = new Map()));
    for (const before of ORDER.slice(0, ORDER.indexOf(id))) {
      if (!row.has(before)) row.set(before, client.addHeaderButton({ id: before, workspaceId, button: { ...button, visible: false } }));
    }
    let slot = row.get(id);
    if (slot) slot.update({ ...button, visible: true });
    else row.set(id, (slot = client.addHeaderButton({ id, workspaceId, button })));
    return { update: slot.update, remove: () => slot.update({ visible: false }) };
  };
  return {
    client: { ...client, addHeaderButton },
    dispose: () => {
      for (const row of slots.values()) for (const slot of row.values()) slot.remove();
      slots.clear();
    },
  };
}
