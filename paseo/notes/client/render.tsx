import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Markdown } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useMemo, useState } from "react";
import { Image, Pressable, Text, View, type TextStyle } from "react-native";
import { HTML_RESOURCE_DOMAINS, htmlBaseStyle, isHtmlBlock } from "../shared/html-block";
import type { Block } from "./markdown";
import { font, MONO } from "./ui";

/*
 * 읽기 화면. 블록마다 Paseo 채팅과 같은 렌더러(@getpaseo/plugin 의 Markdown)로 그려 모양·테마·글꼴 설정이 채팅과 같다.
 * 아래 TYPE 은 블록을 눌러 고치는 입력 칸 글자 크기다(Paseo 기본 설정의 채팅 값).
 */

export const TYPE: Record<"title" | "h1" | "h2" | "h3" | "h4" | "h5" | "body" | "code", TextStyle> = {
  title: { fontSize: 36, lineHeight: 44, fontWeight: "700" },
  h1: { fontSize: 24, lineHeight: 31, fontWeight: "700" },
  h2: { fontSize: 21, lineHeight: 27, fontWeight: "700" },
  h3: { fontSize: 18, lineHeight: 23, fontWeight: "700" },
  h4: { fontSize: 17, lineHeight: 21, fontWeight: "700" },
  h5: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
  body: { fontSize: 15, lineHeight: 21 },
  code: { fontSize: 12, lineHeight: 21, fontFamily: MONO },
};

export function headingType(level: number) {
  return level === 1 ? TYPE.h1 : level === 2 ? TYPE.h2 : level === 3 ? TYPE.h3 : level === 4 ? TYPE.h4 : TYPE.h5;
}

/** 블록마다 위아래로 두는 여백(편집기 행의 paddingVertical). blockGap 은 이것을 빼고 센다. */
const ROW_PADDING = 3;

/** 블록 위 여백. Paseo 채팅처럼 블록 사이 16px, 이어진 목록 항목 사이 4px. */
export function blockGap(block: Block | null, prev: Block | null = null) {
  if (block?.type === "list" && prev?.type === "list") return Math.max(0, 4 - ROW_PADDING * 2);
  return 16 - ROW_PADDING * 2;
}

export type RenderContext = {
  theme: PluginTheme;
  /** 할 일 체크를 뒤집는다(블록 첫 줄 번호). */
  onToggleTask(line: number): void;
};

/** 문단 전체가 그림 하나면 그림으로 그린다. 크기는 원본 비율을 따르고 칸 너비를 넘지 않는다. */
/** 그림 블록 판별식. 데스크톱 편집기는 그림을 `![대체글|배율](주소 "설명")` 처럼 저장한다(배율·설명은 없을 수 있다). */
export const IMAGE_LINE = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)$/;

/** 대체글 뒤에 붙은 배율(`|1.50`, 대체글이 없으면 `1.00`)을 떼어 대체글과 배율로 나눈다. 배율은 데스크톱에서 조절한 크기. */
export function imageAlt(raw: string) {
  if (/^\d+(\.\d+)?$/.test(raw)) return { alt: "", scale: Number(raw) || 1 };
  const m = /^(.*)\|(\d+(?:\.\d+)?)$/.exec(raw);
  return m ? { alt: m[1], scale: Number(m[2]) || 1 } : { alt: raw, scale: 1 };
}

/**
 * 그림 블록. 데스크톱 편집기와 같은 크기로 그린다: 원래 크기와 칸 폭 중 작은 쪽에 배율을 곱하고, 칸 폭을 넘지 않는다.
 * 비율은 불러온 그림이 알려 주는 실제 크기를 쓴다(Android 는 data URL 크기를 미리 재지 못할 수 있다).
 */
function BlockImage({ src: raw, alt, scale, theme }: { src: string; alt: string; scale: number; theme: PluginTheme }) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [box, setBox] = useState(0);
  const [failed, setFailed] = useState(false);
  // 정렬은 주소 끝 조각(#align=left|right)으로 저장된다. 그림을 받을 때는 떼어 낸다(Android 는 data URL 뒤 조각을 못 읽는다).
  const align = /#align=(left|right)$/.exec(raw)?.[1];
  const src = raw.replace(/#align=(left|right|center)$/, "");
  const source = useMemo(() => ({ uri: src }), [src]);
  useEffect(() => {
    Image.getSize(
      src,
      (width, height) => setNatural((prev) => prev ?? { width, height }),
      () => {},
    );
  }, [src]);
  if (failed) return <Text style={[TYPE.body, { color: theme.colors.foregroundMuted }]}>{`🖼 ${alt || "그림을 불러오지 못했습니다"}`}</Text>;
  const width = box > 0 ? Math.min(box, (natural ? Math.min(natural.width, box) : box) * scale) : 0;
  const height = natural ? (width * natural.height) / natural.width : width * 0.56;
  return (
    <View
      onLayout={(event) => setBox(event.nativeEvent.layout.width)}
      style={{ width: "100%", marginVertical: 8, alignItems: align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center" }}
    >
      {width > 0 ? (
        <Image
          source={source}
          accessibilityLabel={alt}
          resizeMode="contain"
          onLoad={(event) => {
            const loaded = (event.nativeEvent as { source?: { width?: number; height?: number } }).source;
            if (loaded?.width && loaded.height) setNatural({ width: loaded.width, height: loaded.height });
          }}
          onError={() => setFailed(true)}
          style={{ width, height, borderRadius: 8, backgroundColor: natural ? "transparent" : theme.colors.surface1 }}
        />
      ) : null}
    </View>
  );
}

/** 블록을 마크다운 원문으로 되돌린다. 목록 항목은 하나씩 그리므로 들여쓰기는 빼고 번호는 실제 번호를 쓴다. */
function blockSource(block: Block, number?: number): string {
  switch (block.type) {
    case "heading":
      return `${"#".repeat(block.level)} ${block.text}`;
    case "paragraph":
      return block.text;
    case "list": {
      const marker = block.ordered ? `${number ?? block.number}.` : "-";
      const task = block.task === null ? "" : block.task ? "[x] " : "[ ] ";
      return `${marker} ${task}${block.text}`;
    }
    case "quote": {
      const lines = [...(block.callout ? [`[!${block.callout.toUpperCase()}]`] : []), ...block.text.split("\n")];
      return lines.map((line) => `> ${line}`).join("\n");
    }
    case "code": {
      const longest = Math.max(2, ...(block.code.match(/`+/g) ?? []).map((run) => run.length));
      const fence = "`".repeat(longest + 1);
      return `${fence}${block.lang}\n${block.code}\n${fence}`;
    }
    case "hr":
      return "---";
    case "table": {
      const row = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
      const align = block.align.map((a) => (a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---"));
      return [row(block.header), `| ${align.join(" | ")} |`, ...block.rows.map(row)].join("\n");
    }
  }
}

/** Paseo 채팅 목록 들여쓰기(list.marginLeft)와 기호·글 사이(list.gapWidth). 하나씩 그리는 하위 목록 항목을 이만큼 들인다. */
const LIST_INDENT = 20;
const LIST_GAP = 7;
const BULLET_SIZE = 5;

/**
 * 글머리 기호. 목록 항목을 하나씩 그리면 채팅 렌더러는 모두 맨 바깥 기호(●)로 그리므로, 블록의 깊이로 직접 그린다.
 * 모양은 채팅 렌더러와 같은 규칙: 깊이 0 은 ●, 1 은 ○, 2 이상은 ■(react-native-enriched-markdown UnorderedListSpan·브라우저 기본 목록).
 */
function Bullet({ depth, color }: { depth: number; color: string }) {
  const shape = depth === 0 ? { borderRadius: BULLET_SIZE / 2, backgroundColor: color } : depth === 1 ? { borderRadius: BULLET_SIZE / 2, borderWidth: 1, borderColor: color } : { backgroundColor: color };
  return (
    <View style={{ width: LIST_INDENT, height: TYPE.body.lineHeight, alignItems: "flex-end", justifyContent: "center", paddingRight: LIST_GAP }}>
      <View style={{ width: BULLET_SIZE, height: BULLET_SIZE, ...shape }} />
    </View>
  );
}

type BlockProps = {
  block: Block;
  ctx: RenderContext;
  /** 번호 목록의 실제 번호(앞 항목에 이어서 센 값). */
  number?: number;
};

/** 글자를 칠 때마다 블록을 다시 나누므로, 내용이 같은 블록은 다시 그리지 않는다. */
function sameBlock(a: BlockProps, b: BlockProps) {
  if (a.ctx !== b.ctx || a.number !== b.number) return false;
  const x = a.block;
  const y = b.block;
  if (x.type !== y.type || x.start !== y.start || x.end !== y.end) return false;
  // 필드끼리 비교한다. JSON 으로 바꿔 비교하면 붙여 넣은 그림(수 MB base64)이 든 문서에서 글자마다 렉이 걸렸다.
  switch (x.type) {
    case "heading":
      return y.type === "heading" && x.level === y.level && x.text === y.text;
    case "paragraph":
      return y.type === "paragraph" && x.text === y.text;
    case "list":
      return y.type === "list" && x.text === y.text && x.task === y.task && x.indent === y.indent && x.ordered === y.ordered && x.number === y.number;
    case "quote":
      return y.type === "quote" && x.text === y.text && x.callout === y.callout;
    case "code":
      return y.type === "code" && x.code === y.code && x.lang === y.lang;
    case "hr":
      return true;
    case "table":
      return y.type === "table" && JSON.stringify([x.header, x.align, x.rows]) === JSON.stringify([y.header, y.align, y.rows]);
  }
}

const HTML_CSP = { resourceDomains: HTML_RESOURCE_DOMAINS };
/** Paseo 0.20 전 앱은 HtmlFrame 을 내보내지 않는다(undefined). */
const HAS_HTML_FRAME = (HtmlFrame as typeof HtmlFrame | undefined) !== undefined;

/**
 * ```html 블록은 HtmlFrame 으로 실제로 그린다(높이 자동, 네트워크 차단, shared/html-block.ts 의 CDN 만 허용).
 * 틀 안을 누르면 페이지가 받으므로, 아래 안내 줄을 누르면 바깥 블록 누름이 받아 코드 편집으로 바뀐다.
 * HtmlFrame 이 없는 옛 앱에서는 코드로 보인다.
 */
function HtmlBlock({ code, theme }: { code: string; theme: PluginTheme }) {
  const html = useMemo(() => htmlBaseStyle(theme.colors) + code, [code, theme.colors]);
  return (
    <View style={{ gap: 4 }}>
      <HtmlFrame html={html} csp={HTML_CSP} />
      <Text style={{ fontSize: font(theme).meta, lineHeight: font(theme).meta + 6, color: theme.colors.foregroundMuted }}>HTML · 눌러서 코드 고치기</Text>
    </View>
  );
}

export const BlockView = memo(function BlockView({ block, ctx, number }: BlockProps) {
  if (block.type === "code" && isHtmlBlock(block.lang) && HAS_HTML_FRAME) return <HtmlBlock code={block.code} theme={ctx.theme} />;
  if (block.type === "paragraph") {
    const image = IMAGE_LINE.exec(block.text.trim());
    if (image && /^https?:|^data:image\//.test(image[2])) {
      const { alt, scale } = imageAlt(image[1]);
      return <BlockImage src={image[2]} alt={alt} scale={scale} theme={ctx.theme} />;
    }
  }
  if (block.type === "list" && !block.ordered && block.task === null) {
    return (
      <View style={{ flexDirection: "row", marginLeft: block.indent * LIST_INDENT }}>
        <Bullet depth={block.indent} color={ctx.theme.colors.foregroundMuted} />
        <View style={{ flex: 1 }}>
          <Markdown>{block.text || " "}</Markdown>
        </View>
      </View>
    );
  }
  const markdown = <Markdown>{blockSource(block, number)}</Markdown>;
  if (block.type !== "list") return markdown;
  return (
    <View style={{ marginLeft: block.indent * LIST_INDENT }}>
      {markdown}
      {block.task !== null ? (
        // 채팅 렌더러의 체크 칸은 누를 수 없으므로 그 자리에 누름 영역을 겹쳐 체크를 뒤집는다.
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: block.task }}
          hitSlop={6}
          onPress={() => ctx.onToggleTask(block.start)}
          style={{ position: "absolute", left: 0, top: 0, width: 24, height: TYPE.body.lineHeight }}
        />
      ) : null}
    </View>
  );
}, sameBlock);
