import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { listTrashRpc, parentOf, restoreTrashRpc, titleOf, type TrashItem } from "../shared/contracts";
import { Button, errorText, font, SPACE } from "./ui";

type PressState = { pressed: boolean; hovered?: boolean };

function when(at: string) {
  if (!at) return "";
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 사이드바 아래 「휴지통」 행과 목록 창. 지운 페이지·폴더와 세션이 통째로 바꾸기 전 내용을 되살린다. */
export function Trash({ theme, compact, onRestored }: { theme: PluginTheme; compact: boolean; onRestored(path: string, kind: TrashItem["kind"]): void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const list = useRpc(listTrashRpc);
  const restore = useRpc(restoreTrashRpc);
  const items = useQuery({ queryKey: ["notes", "trash"], queryFn: () => list({}), enabled: open });

  const onRestore = async (item: TrashItem) => {
    setBusy(item.name);
    try {
      const { path } = await restore({ name: item.name });
      toast.show(`「${titleOf(path)}」 을(를) 되살렸습니다`);
      void items.refetch();
      onRestored(path, item.kind);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="휴지통"
        onPress={() => setOpen(true)}
        style={({ hovered, pressed }: PressState) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE[1.5],
          paddingHorizontal: SPACE[4],
          minHeight: compact ? 40 : 32,
          backgroundColor: hovered || pressed ? theme.colors.surface2 : "transparent",
        })}
      >
        <Icon name="Trash2" size={13} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>휴지통</Text>
      </Pressable>
      <Modal title="휴지통" open={open} onOpenChange={setOpen}>
        <Modal.Content>
          {items.isLoading ? (
            <Loading />
          ) : (items.data?.items.length ?? 0) === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>비어 있습니다.</Text>
          ) : (
            <View style={{ gap: SPACE[1] }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
                지운 페이지·폴더와, 세션이 통째로 바꾸기 전 내용입니다. 되살리면 원래 폴더에 놓고, 같은 이름이 있으면 뒤에 번호를 붙입니다.
              </Text>
              {items.data?.items.map((item) => (
                <View key={item.name} style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingVertical: SPACE[1.5] }}>
                  <Icon name={item.kind === "folder" ? "Folder" : "FileText"} size={16} color={theme.colors.foregroundMuted} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
                      {titleOf(item.original)}
                    </Text>
                    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
                      {[item.reason === "backup" ? "세션이 바꾸기 전" : "지움", parentOf(item.original) || "맨 위", when(item.at)].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                  <Button theme={theme} compact={compact} label="되살리기" disabled={busy !== null} onPress={() => void onRestore(item)} />
                </View>
              ))}
            </View>
          )}
        </Modal.Content>
      </Modal>
    </>
  );
}
