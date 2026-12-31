import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { Platform } from "react-native";
import { addHeaderItem } from "./client/compact-nav";
import { NotesScreen } from "./client/notes-screen";
import { noteSource } from "./shared/contracts";

function NotesItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon="NotebookPen" label="메모장" active={currentScreen?.screenId === "notes"} onPress={() => openScreen({ screenId: "notes" })} />;
}

/** 휴대폰 앱에는 주소가 없어 사용 기록(usage-log)에 화면을 연 것을 알린다. */
function VisitedNotes(props: PluginScreenProps) {
  useEffect(() => (globalThis as { __paseoUsage?: { visit(path: string): () => void } }).__paseoUsage?.visit("/h/-/plugin/notes/surface/notes"), []);
  return <NotesScreen {...props} />;
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "notes", title: "메모장", Component: Platform.OS === "web" ? NotesScreen : VisitedNotes });
  const removeHeaderItem = addHeaderItem(client, { id: "notes", title: "메모장", Component: NotesItem }, { label: "메모장", icon: "NotebookPen", onPress: () => client.openScreen({ screenId: "notes" }) });
  // 프롬프트 입력칸의 첨부 메뉴에서 메모를 골라 세션에 붙인다.
  client.addAttachmentSource(noteSource);
  return removeHeaderItem;
}
