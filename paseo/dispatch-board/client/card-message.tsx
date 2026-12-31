import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginClientContext, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { z } from "zod";
import { formatSize, Thumb, useAttachmentUri } from "./attachments";
import { CopyFooter, MyBubble } from "./my-bubble";
import { font, RADIUS, SPACE } from "./ui";

/*
 * 카드로 시작한 세션의 첫 메시지 말풍선을 글과 첨부 썸네일로 다시 그린다.
 * Paseo 채팅 기록은 사용자 메시지에 글만 남겨서, 서버에서 보낸 이미지는 원래 말풍선에 보이지 않는다.
 * 데몬이 첨부를 「Uploaded file / Path / MIME / Size」 글로 붙이므로(server/sessions.ts 가 이미지도 경로로 보낸다),
 * 그 경로가 카드 첨부 폴더를 가리키는 메시지만 바꾼다. 기록에서 매번 다시 만들므로 Paseo 를 재시작해도 남는다.
 * 플러그인 항목으로 바꾸면 원래 말풍선의 되감기 버튼은 없다. 복사 버튼은 직접 단다.
 */

const KIND = "card-message";
const BLOCK = /\n*Uploaded file: ([^\n]*)\nPath: ([^\n]*)\nMIME: ([^\n]*)\nSize: (\d+) bytes\n*/g;
const CARD_PATH = /[\\/]board-attachments[\\/]([^\\/\n]+)[\\/]([0-9a-f]{8})-[^/\n]+$/;

const schema = z.object({
  text: z.string(),
  attachments: z.array(z.object({ cardId: z.string(), id: z.string(), name: z.string(), mimeType: z.string(), size: z.number() })),
});
type Data = z.infer<typeof schema>;
type Attachment = Data["attachments"][number];

function parse(text: string): Data | undefined {
  const attachments: Attachment[] = [];
  const rest = text.replace(BLOCK, (block, name: string, path: string, mimeType: string, size: string) => {
    const match = CARD_PATH.exec(path);
    if (!match) return block;
    attachments.push({ cardId: match[1], id: match[2], name, mimeType, size: Number(size) });
    return "\n\n";
  });
  return attachments.length ? { text: rest.trim(), attachments } : undefined;
}

function Preview({ attachment, theme, onClose }: { attachment: Attachment; theme: PluginTheme; onClose(): void }) {
  const uri = useAttachmentUri(attachment.cardId, attachment);
  return (
    <Modal title={attachment.name} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        {uri ? (
          <Image source={{ uri }} resizeMode="contain" style={{ width: "100%", height: 520 }} />
        ) : (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body }}>이미지를 읽지 못했습니다</Text>
        )}
      </Modal.Content>
    </Modal>
  );
}

function CardMessage({ item, theme, timestamp }: PluginTimelineItemProps<Data>) {
  const [preview, setPreview] = useState<Attachment | null>(null);
  const { text, attachments } = item.data;
  const images = attachments.filter((a) => a.mimeType.startsWith("image/"));
  const files = attachments.filter((a) => !a.mimeType.startsWith("image/"));
  const muted = theme.colors.foregroundMuted;

  return (
    <>
      <MyBubble
        theme={theme}
        footer={<CopyFooter theme={theme} timestamp={timestamp} text={text} />}
      >
        {images.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
            {images.map((a) => (
              <Pressable key={a.id} accessibilityRole="button" accessibilityLabel={`${a.name} 크게 보기`} onPress={() => setPreview(a)}>
                <Thumb cardId={a.cardId} attachment={a} theme={theme} size={120} />
              </Pressable>
            ))}
          </View>
        ) : null}
        {text ? (
          <Text selectable style={{ color: theme.colors.foreground, fontSize: font(theme).body, lineHeight: Math.round(1.4 * font(theme).body) }}>
            {text}
          </Text>
        ) : null}
        {files.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] }}>
            {files.map((a) => (
              <View
                key={a.id}
                style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingRight: SPACE[3], borderRadius: RADIUS.md, backgroundColor: theme.colors.surface1 }}
              >
                <Thumb cardId={a.cardId} attachment={a} theme={theme} size={32} />
                <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font(theme).meta }}>
                  {a.name}
                </Text>
                <Text style={{ color: muted, fontSize: font(theme).meta }}>{formatSize(a.size)}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </MyBubble>
      {preview ? <Preview attachment={preview} theme={theme} onClose={() => setPreview(null)} /> : null}
    </>
  );
}

export function registerCardMessage(client: PluginClientContext) {
  const removeTransformer = client.addTimelineTransformer({
    id: KIND,
    query: { itemType: "user_message" },
    transform: ({ item }) => {
      const data = parse(item.text);
      return data ? { items: [{ type: "plugin", kind: KIND, version: 1, data }] } : undefined;
    },
  });
  const removeRenderer = client.addTimelineRenderer({ kind: KIND, version: 1, schema, Component: CardMessage });
  return () => {
    void removeTransformer();
    void removeRenderer();
  };
}
