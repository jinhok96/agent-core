import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Image, Platform, Pressable, Text, View } from "react-native";
import { attachFile, detachFile, readAttachment, type Board, type CardAttachment } from "../shared/contracts";
import { putBoard } from "./data";
import { Button, FieldLabel, font, RADIUS, RUNNING_ICON, SPACE } from "./ui";

/*
 * 카드 첨부. 웹·데스크톱에서만 붙일 수 있다(플러그인 API 에 파일 선택 창이 없어 DOM 을 직접 쓴다).
 * 카드 내용이 보이는 동안 붙여넣기(⌘V)와 끌어 놓기를 받는다. 글자만 붙여넣으면 입력칸이 그대로 받는다.
 */

// 이 모듈이 쓰는 DOM 전역만 선언한다(플러그인은 DOM 라이브러리 없이 타입 검사한다).
interface DomFile {
  name: string;
  type: string;
}
interface DomFileList {
  length: number;
  [index: number]: DomFile;
}
interface DomEvent {
  preventDefault(): void;
  stopPropagation(): void;
  clipboardData?: { files: DomFileList; types: ArrayLike<string> } | null;
  target?: { closest?(selector: string): unknown } | null;
  dataTransfer?: { files: DomFileList; types: ArrayLike<string> } | null;
}
interface DomBox {
  checkVisibility(options: { visibilityProperty: boolean }): boolean;
}
interface DomInput {
  type: string;
  multiple: boolean;
  files: DomFileList | null;
  onchange: (() => void) | null;
  click(): void;
}
declare const document: {
  createElement(tag: "input"): DomInput;
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
};
declare const FileReader: new () => {
  result: string | null;
  error: unknown;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  readAsDataURL(file: DomFile): void;
};

const WEB = Platform.OS === "web";

function readBase64(file: DomFile) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function list(files: DomFileList | null | undefined) {
  return files ? Array.from({ length: files.length }, (_, i) => files[i]) : [];
}

function hasFiles(event: DomEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** 이미지 첨부의 data URI. 이미지가 아니거나 아직 못 읽었으면 null. */
export function useAttachmentUri(cardId: string, attachment: CardAttachment) {
  const read = useRpc(readAttachment);
  const image = attachment.mimeType.startsWith("image/");
  const query = useQuery({
    queryKey: ["attachment", cardId, attachment.id],
    queryFn: () => read({ cardId, attachmentId: attachment.id }),
    enabled: image,
    staleTime: Infinity,
    retry: false,
  });
  return image && query.data ? `data:${attachment.mimeType};base64,${query.data.data}` : null;
}

export function Thumb({
  cardId,
  attachment,
  theme,
  size = 40,
}: {
  cardId: string;
  attachment: CardAttachment;
  theme: PluginTheme;
  size?: number;
}) {
  const uri = useAttachmentUri(cardId, attachment);
  const box = { width: size, height: size, borderRadius: RADIUS.md, backgroundColor: theme.colors.surface2 };
  if (uri) return <Image source={{ uri }} resizeMode="cover" style={box} />;
  return (
    <View style={{ ...box, alignItems: "center", justifyContent: "center" }}>
      <Icon name={attachment.mimeType.startsWith("image/") ? "Image" : "File"} size={16} color={theme.colors.foregroundMuted} />
    </View>
  );
}

/** 첨부하는 중인 카드를 알아보는 mutation 이름. */
export const ATTACHING = "board-attach";

export function CardAttachments({
  cardId,
  attachments,
  picked,
  theme,
  compact,
}: {
  cardId: string;
  attachments: readonly CardAttachment[];
  /** 사용자가 직접 연 카드인지. 저절로 골라 둔 카드에는 붙여넣기·끌어 놓기를 받지 않는다. */
  picked: boolean;
  theme: PluginTheme;
  compact: boolean;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const attach = useRpc(attachFile);
  const detach = useRpc(detachFile);
  const fail = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));
  const settle = { onSuccess: (board: Board) => putBoard(client, board), onError: fail };
  const adding = useMutation({
    mutationKey: [ATTACHING, cardId],
    mutationFn: async (file: DomFile) => attach({ cardId, name: file.name || "file", mimeType: file.type, data: await readBase64(file) }),
    ...settle,
  });
  const removing = useMutation({ mutationFn: detach, ...settle });
  const add = useRef(adding.mutate);
  add.current = adding.mutate;
  const root = useRef<View>(null);
  const receives = useRef(picked);
  receives.current = picked;

  useEffect(() => {
    if (!WEB) return;
    // 카드 내용은 보드가 떠 있는 내내 열려 있다. 다른 화면을 보는 동안(보드가 숨은 채 남음) 붙여넣은 파일은 건드리지 않는다.
    const hidden = () => !receives.current || !(root.current as unknown as DomBox | null)?.checkVisibility({ visibilityProperty: true });
    const onPaste = (event: DomEvent) => {
      // 위에 뜬 대화상자(메시지 보내기 등)에 붙여넣는 파일은 그 대화상자 것이다.
      if (hidden() || event.target?.closest?.("[role=dialog]")) return;
      const files = list(event.clipboardData?.files);
      if (!files.length) return;
      // 입력칸에 글과 함께 온 파일(표 프로그램의 셀 복사는 그림도 같이 담는다)은 글 붙여넣기로 둔다.
      const text = Array.from(event.clipboardData?.types ?? []).includes("text/plain");
      if (text && event.target?.closest?.("input, textarea, [contenteditable='true']")) return;
      event.preventDefault();
      event.stopPropagation();
      files.forEach((file) => add.current(file));
    };
    // 파일을 놓으면 브라우저가 그 파일로 이동하지 않게 dragover 도 막는다.
    const onDragOver = (event: DomEvent) => {
      if (hasFiles(event) && !hidden()) event.preventDefault();
    };
    const onDrop = (event: DomEvent) => {
      if (!hasFiles(event) || hidden()) return;
      event.preventDefault();
      event.stopPropagation();
      list(event.dataTransfer?.files).forEach((file) => add.current(file));
    };
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("dragover", onDragOver, true);
    document.addEventListener("drop", onDrop, true);
    return () => {
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("dragover", onDragOver, true);
      document.removeEventListener("drop", onDrop, true);
    };
  }, []);

  const pick = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => list(input.files).forEach((file) => adding.mutate(file));
    input.click();
  };

  return (
    <View ref={root} style={{ gap: SPACE[1.5] }}>
      <FieldLabel theme={theme} icon="Paperclip" text="첨부" />
      {attachments.length ? (
        <View style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, overflow: "hidden" }}>
          {attachments.map((a, i) => (
            <View
              key={a.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE[3],
                paddingHorizontal: SPACE[3],
                paddingVertical: SPACE[2],
                borderTopWidth: i === 0 ? 0 : 1,
                borderColor: theme.colors.border,
              }}
            >
              <Thumb cardId={cardId} attachment={a} theme={theme} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
                  {a.name}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{formatSize(a.size)}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${a.name} 첨부 빼기`}
                onPress={() => removing.mutate({ cardId, attachmentId: a.id })}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ padding: SPACE[1.5], borderRadius: RADIUS.full, backgroundColor: hovered ? theme.colors.surface2 : "transparent" })}
              >
                <Icon name="X" size={16} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {WEB ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3] }}>
          <Button
            theme={theme}
            compact={compact}
            size="sm"
            variant="outline"
            icon={adding.isPending ? RUNNING_ICON : "Paperclip"}
            label={adding.isPending ? "올리는 중..." : "파일 첨부"}
            onPress={pick}
          />
          <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>붙여넣기나 끌어 놓기로도 붙입니다</Text>
        </View>
      ) : attachments.length ? null : (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>첨부는 데스크톱·웹에서 붙일 수 있습니다</Text>
      )}
    </View>
  );
}
