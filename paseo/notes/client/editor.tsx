import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentRef, type ReactNode, type Ref } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
  type TextInputSelectionChangeEventData,
  type TextStyle,
} from "react-native";
import { parentOf, PAGE_EXT, titleOf } from "../shared/contracts";
import { isEmptyListItem, listPrefixLength, nextListPrefix, parseBlocks, stripMarker, toggleTaskLine, type Block } from "./markdown";
import { BlockView, blockGap, headingType, IMAGE_LINE, TYPE, type RenderContext } from "./render";
import { useDoc, useStore } from "./store";
import { Button, errorText, font, IconButton, MONO, RADIUS, SPACE } from "./ui";

/*
 * 간단 편집기: 휴대폰과, 데스크톱 편집기(iframe)를 띄우지 못할 때(원격 데몬 등) 쓴다.
 * 노션처럼 읽는 화면에서 블록을 누르면 그 블록만 원문 마크다운 입력칸으로 바뀐다. 나머지는 그대로 그려 둔다.
 * 웹에서 대체 편집기로 쓸 때는 Enter 로 다음 블록(목록이면 다음 항목)을 만들고, 맨 앞 Backspace 로 표시를 떼거나 앞 블록과 합치고,
 * 위·아래 화살표로 블록 사이를 오간다. Shift+Enter 는 블록 안 줄바꿈이다. 「원문」 은 문서 전체를 한 칸에서 고친다.
 */

type Editing = { start: number; count: number };
type Selection = { start: number; end: number };
type KeyEvent = NativeSyntheticEvent<TextInputKeyPressEventData & { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number }>;

const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/;

/** 번호 목록은 앞 항목에 이어서 센다(마크다운 원문의 번호와 달라도 순서대로 보이게). */
function numbering(blocks: Block[]) {
  const out = new Map<number, number>();
  let stack: number[] = [];
  let prev: Block | null = null;
  for (const b of blocks) {
    if (b.type !== "list") {
      stack = [];
    } else {
      if (!prev || prev.type !== "list" || prev.end !== b.start) stack = [];
      if (b.ordered) {
        const n = stack[b.indent] !== undefined ? stack[b.indent] + 1 : b.number;
        stack[b.indent] = n;
        stack.length = b.indent + 1;
        out.set(b.start, n);
      } else stack.length = b.indent;
    }
    prev = b;
  }
  return out;
}

/** 편집 칸 글자 모양. 고치는 블록의 읽기 모양과 크기를 맞춘다. */
function editStyle(firstLine: string, theme: PluginTheme): TextStyle {
  const heading = /^(#{1,6})\s/.exec(firstLine);
  if (heading) return headingType(heading[1].length);
  if (FENCE_LINE.test(firstLine)) return { ...TYPE.code, backgroundColor: theme.colors.surface1, borderRadius: RADIUS.lg, padding: 14 };
  return TYPE.body;
}

/** 입력칸 높이를 내용에 맞춘다. 같은 글자를 숨긴 Text 로 재고 그 위에 입력칸을 겹친다. */
function AutoSizeInput({
  value,
  style,
  inputRef,
  ...props
}: {
  value: string;
  style: TextStyle;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
} & Omit<ComponentProps<typeof TextInput>, "style" | "value" | "multiline">) {
  // Android 입력칸(EditText)은 기본 안쪽 여백·글꼴 위아래 여백·밑줄이 있어, 숨긴 Text 와 줄이 어긋나고 글이 잘린다. 모두 없앤다.
  const native: TextStyle = Platform.OS === "android" ? { includeFontPadding: false } : {};
  const reset: TextStyle = { paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0 };
  return (
    <View>
      <Text aria-hidden style={[reset, style, native, { color: "transparent" }]}>
        {`${value}​`}
      </Text>
      <TextInput
        ref={inputRef}
        underlineColorAndroid="transparent"
        {...props}
        value={value}
        multiline
        scrollEnabled={false}
        style={[reset, style, native, StyleSheet.absoluteFill, { outlineWidth: 0, textAlignVertical: "top" } as TextStyle]}
      />
    </View>
  );
}

export function resolveNoteLink(from: string, href: string) {
  const target = decodeURI(href.split("#")[0]);
  const parts = (target.startsWith("/") ? [] : parentOf(from).split("/").filter(Boolean)) as string[];
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const path = parts.join("/");
  return path.endsWith(PAGE_EXT) ? path : path + PAGE_EXT;
}

export function PageEditor({
  path,
  theme,
  compact,
  onClose,
}: {
  path: string;
  theme: PluginTheme;
  compact: boolean;
  onClose(): void;
}) {
  const store = useStore();
  const doc = useDoc(path);
  const toast = useToast();
  const titleInput = useRef<ComponentRef<typeof TextInput>>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [pendingSel, setPendingSel] = useState<Selection | undefined>(undefined);
  const [source, setSource] = useState(false);
  const sel = useRef<Selection>({ start: 0, end: 0 });
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  /** 블록을 옮겨 가는 동안 생기는 blur 로 편집이 끝나지 않게 한다. */
  const switching = useRef(false);
  const [title, setTitle] = useState(titleOf(path));
  useEffect(() => setTitle(titleOf(path)), [path]);
  // 새로 만든 페이지는 제목을 골라 둔 채 커서를 둔다(바로 덮어 쓰게).
  const [selectTitle, setSelectTitle] = useState(false);
  useEffect(() => {
    if (store.focusTitle !== path || doc.status !== "ready") return;
    store.focusTitle = null;
    setSelectTitle(true);
    requestAnimationFrame(() => titleInput.current?.focus());
  }, [store, path, doc.status]);

  // 고치는 동안에는 에이전트가 같은 페이지를 써도 본문을 갈아 끼우지 않는다(끝나면 다시 읽는다).
  const isEditing = editing !== null || source;
  useEffect(() => {
    if (!isEditing) return;
    store.beginEdit(path);
    return () => store.endEdit(path);
  }, [store, path, isEditing]);

  // 바깥 내용(세션·충돌)으로 본문이 갈아 끼워지면 고치던 블록을 닫는다. 줄 범위가 새 본문과 맞지 않기 때문이다.
  const reloads = doc.status === "ready" ? (doc.reloads ?? 0) : 0;
  useEffect(() => setEditing(null), [reloads]);

  // 탭을 바꾸면 편집을 끝낸다. 이름만 바뀐 것(새 페이지 제목 입력 등)이면 이어 고친다.
  const prevPath = useRef(path);
  useEffect(() => {
    if (store.resolve(prevPath.current) !== path) {
      setEditing(null);
      setSource(false);
    }
    prevPath.current = path;
  }, [store, path]);

  const text = doc.status === "ready" ? doc.text : "";
  const lines = useMemo(() => text.split("\n"), [text]);
  // 블록 나누기는 문서·편집 범위가 바뀔 때만 한다(커서 이동마다 문서 전체를 다시 나누지 않게).
  const editStart = editing?.start ?? -1;
  const editCount = editing?.count ?? 0;
  const parsed = useMemo(
    () =>
      editStart < 0
        ? { before: parseBlocks(lines), after: [] }
        : { before: parseBlocks(lines.slice(0, editStart)), after: parseBlocks(lines.slice(editStart + editCount), editStart + editCount) },
    [lines, editStart, editCount],
  );

  const ctx: RenderContext = useMemo(
    () => ({
      theme,
      onToggleTask(line) {
        const current = store.getDoc(path);
        if (current.status !== "ready") return;
        const next = current.text.split("\n");
        next[line] = toggleTaskLine(next[line] ?? "");
        store.edit(path, next.join("\n"));
      },
    }),
    [theme, store, path],
  );

  if (doc.status === "loading") return <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }} />;
  if (doc.status === "missing") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: SPACE[3], padding: SPACE[6], backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).body, textAlign: "center" }}>
          이 페이지를 찾지 못했습니다. 다른 곳에서 지우거나 옮겼을 수 있습니다.
        </Text>
        <Button theme={theme} compact={compact} label="탭 닫기" onPress={onClose} />
      </View>
    );
  }

  const edit = editing;
  const { before, after } = parsed;
  const value = edit ? lines.slice(edit.start, edit.start + edit.count).join("\n") : "";
  const numbers = numbering([...before, ...after]);

  const startEdit = (next: Editing, cursor: number) => {
    setEditing(next);
    setPendingSel({ start: cursor, end: cursor });
    sel.current = { start: cursor, end: cursor };
    switching.current = true;
    requestAnimationFrame(() => {
      input.current?.focus();
      switching.current = false;
    });
  };
  const editBlock = (b: Block, cursorAtStart = false) => {
    const blockText = lines.slice(b.start, b.end).join("\n");
    startEdit({ start: b.start, count: b.end - b.start }, cursorAtStart ? 0 : blockText.length);
  };
  /** 끝에 빈 블록을 하나 만들어 고친다. 끝의 빈 줄은 다시 쓴다. */
  const appendBlock = () => {
    const content = text.replace(/\s+$/, "");
    if (!content) {
      store.edit(path, "");
      startEdit({ start: 0, count: 1 }, 0);
      return;
    }
    const count = content.split("\n").length;
    store.edit(path, `${content}\n\n`);
    startEdit({ start: count + 1, count: 1 }, 0);
  };
  /** 문서의 [from, to) 줄을 newLines 로 바꾸고 next 블록을 cursor 위치에서 이어 고친다. */
  const replace = (from: number, to: number, newLines: string[], next: Editing, cursor: number) => {
    store.edit(path, [...lines.slice(0, from), ...newLines, ...lines.slice(to)].join("\n"));
    startEdit(next, cursor);
  };

  const onChangeText = (v: string) => {
    if (!edit) return;
    const newLines = v.split("\n");
    store.edit(path, [...lines.slice(0, edit.start), ...newLines, ...lines.slice(edit.start + edit.count)].join("\n"));
    if (newLines.length !== edit.count) setEditing({ start: edit.start, count: newLines.length });
  };

  const onKeyPress = (e: KeyEvent) => {
    // 모바일 입력기는 키를 막을 수 없어 Enter 는 줄바꿈, Backspace 는 글자 지우기로 둔다.
    if (!edit || Platform.OS !== "web") return;
    const ev = e.nativeEvent;
    // 한글 조합 중의 Enter·Backspace 는 입력기 것이다.
    if (ev.isComposing || ev.keyCode === 229) return;
    const prevent = () => (e as unknown as { preventDefault(): void }).preventDefault();
    // 커서는 키를 누른 그 순간의 DOM 값을 쓴다(선택 변경 이벤트가 늦을 수 있다).
    const target = (ev as { target?: { selectionStart?: unknown; selectionEnd?: unknown } }).target;
    const cur = typeof target?.selectionStart === "number" ? target.selectionStart : sel.current.start;
    const end = typeof target?.selectionEnd === "number" ? target.selectionEnd : sel.current.end;
    const editLines = value.split("\n");
    const first = editLines[0] ?? "";
    const isCode = FENCE_LINE.test(first);
    const isTable = first.includes("|") && editLines.length > 1;
    const prevBlock = before[before.length - 1] ?? null;

    if (ev.key === "Escape") {
      input.current?.blur();
      return;
    }
    if (ev.key === "Enter" && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey && cur === end && !isCode && !isTable) {
      prevent();
      const lineStart = value.lastIndexOf("\n", cur - 1) + 1;
      const lineEnd = value.indexOf("\n", cur) === -1 ? value.length : value.indexOf("\n", cur);
      const line = value.slice(lineStart, lineEnd);
      const head = value.slice(0, cur);
      const tail = value.slice(cur);
      const headLines = head.split("\n");
      // 빈 목록 항목에서 Enter 는 목록을 끝내고 문단으로 바꾼다.
      if (isEmptyListItem(line) && editLines.length === 1) {
        replace(edit.start, edit.start + edit.count, [""], { start: edit.start, count: 1 }, 0);
        return;
      }
      const prefix = nextListPrefix(line);
      const markerLength = listPrefixLength(line);
      // 항목 표시 앞이나 안에서 Enter 는 위에 빈 항목을 끼우고 커서는 지금 항목에 둔다.
      if (markerLength !== null && cur - lineStart <= markerLength && line.length > markerLength) {
        const lineIndex = headLines.length - 1;
        const empty = line.slice(0, markerLength).replace(/\[[xX]\]/, "[ ]");
        replace(edit.start + lineIndex, edit.start + lineIndex, [empty], { start: edit.start + lineIndex + 1, count: editLines.length - lineIndex }, markerLength);
        return;
      }
      if (prefix !== null) {
        const nextText = prefix + tail.replace(/^\s+/, "");
        const nextLines = nextText.split("\n");
        replace(edit.start, edit.start + edit.count, [...headLines, ...nextLines], { start: edit.start + headLines.length, count: nextLines.length }, prefix.length);
        return;
      }
      const tailLines = tail.split("\n");
      replace(edit.start, edit.start + edit.count, [...headLines, "", ...tailLines], { start: edit.start + headLines.length + 1, count: tailLines.length }, 0);
      return;
    }
    if (ev.key === "Backspace" && cur === 0 && end === 0) {
      const stripped = isCode ? null : stripMarker(first);
      if (stripped !== null) {
        prevent();
        replace(edit.start, edit.start + edit.count, [stripped, ...editLines.slice(1)], edit, 0);
        return;
      }
      if (!prevBlock) return;
      const prevText = lines.slice(prevBlock.start, prevBlock.end).join("\n");
      const prevEdit = { start: prevBlock.start, count: prevBlock.end - prevBlock.start };
      if (value === "") {
        prevent();
        // 빈 블록과 그 앞 빈 줄을 지운다. 뒤 블록과 붙어 버리지 않게 빈 줄 하나는 남긴다.
        const next = lines[edit.start + edit.count];
        const gap = next !== undefined && next.trim() !== "" && prevBlock.type !== "list" ? [""] : [];
        replace(prevBlock.end, edit.start + edit.count, gap, prevEdit, prevText.length);
        return;
      }
      // 글 블록끼리만 합친다. 코드·표·구분선은 합치면 구조가 깨진다.
      const textual = (t: Block["type"] | undefined) => t === "paragraph" || t === "heading" || t === "list" || t === "quote";
      if (textual(prevBlock.type) && textual(parseBlocks(editLines)[0]?.type)) {
        prevent();
        const merged = (prevText + value).split("\n");
        replace(prevBlock.start, edit.start + edit.count, merged, { start: prevBlock.start, count: merged.length }, prevText.length);
      }
      return;
    }
    // 블록 이동은 수정키 없이 맨 앞·맨 끝에서만 한다(감긴 긴 줄 안의 위아래 이동과 Shift 선택은 그대로 둔다).
    const plain = !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey && cur === end;
    if (ev.key === "ArrowUp" && plain && cur === 0 && prevBlock) {
      prevent();
      editBlock(prevBlock);
      return;
    }
    if (ev.key === "ArrowDown" && plain && cur === value.length && after[0]) {
      prevent();
      editBlock(after[0], true);
    }
  };

  const blockRow = (b: Block, i: number, list: Block[]): ReactNode => {
    // 그림 블록은 눌러도 원문으로 바꾸지 않는다(붙여 넣은 그림은 수 MB 글자라 입력칸에 넣으면 멈춘다). 길게 누르면 고친다.
    const image = b.type === "paragraph" && IMAGE_LINE.test(b.text.trim());
    return (
      <Pressable
        key={`L${b.start}`}
        accessibilityRole="button"
        accessibilityLabel={image ? "그림 블록" : "블록 고치기"}
        accessibilityHint={image ? "길게 누르면 그림 원문을 고칠 수 있습니다" : "누르면 이 블록을 고칠 수 있습니다"}
        onPress={image ? undefined : () => editBlock(b)}
        onLongPress={image ? () => editBlock(b) : undefined}
        style={{ marginTop: i === 0 && list === before ? 0 : blockGap(b, list[i - 1] ?? null), paddingVertical: 3 }}
      >
        <BlockView block={b} ctx={ctx} number={numbers.get(b.start)} />
      </Pressable>
    );
  };

  const editorRow = edit ? (
    <View key="editor" style={{ marginTop: before.length === 0 ? 0 : blockGap(parseBlocks(value.split("\n"))[0] ?? null), paddingVertical: 3 }}>
      <AutoSizeInput
        inputRef={input}
        value={value}
        style={{ ...editStyle(value.split("\n")[0] ?? "", theme), color: theme.colors.foreground }}
        placeholder="내용 입력 · 마크다운(#, -, [ ], >, ```, ---)"
        placeholderTextColor={theme.colors.foregroundMuted}
        autoFocus
        // 커서 자리 지정은 웹에서만 한다. Android 는 글자 수와 어긋난 selection 을 받으면 오류가 나 입력이 멎을 수 있다.
        selection={Platform.OS === "web" ? pendingSel : undefined}
        onSelectionChange={(e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
          sel.current = e.nativeEvent.selection;
          if (pendingSel) setPendingSel(undefined);
        }}
        onChangeText={onChangeText}
        onKeyPress={onKeyPress}
        onBlur={() => {
          if (!switching.current) setEditing(null);
        }}
      />
    </View>
  ) : null;

  const folder = parentOf(path);
  const status = doc.error ? doc.error : doc.saving || doc.dirty ? "저장 중…" : "저장됨";

  const commitTitle = () => {
    const name = title.trim();
    if (!name || name === titleOf(path)) {
      setTitle(titleOf(path));
      return;
    }
    store.rename(path, name).catch((error: unknown) => {
      toast.error(errorText(error));
      setTitle(titleOf(path));
    });
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ flexGrow: 1, alignItems: "center", paddingHorizontal: compact ? 20 : 48, paddingTop: compact ? 16 : 28 }}
      keyboardShouldPersistTaps="handled"
      // 휴대폰에서 블록을 고칠 때 키보드가 입력칸을 가리지 않게 한다(iOS).
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
    >
      <View style={{ width: "100%", maxWidth: 760, flexGrow: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], marginBottom: SPACE[6] }}>
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>
            {folder ? folder.split("/").join("  /  ") : "메모장"}
          </Text>
          <Text style={{ color: doc.error ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: font(theme).meta }}>{status}</Text>
          <IconButton
            theme={theme}
            compact={compact}
            icon={source ? "Eye" : "Code"}
            label={source ? "보기로 돌아가기" : "원문 마크다운으로 고치기"}
            onPress={() => {
              setEditing(null);
              setSource((s) => !s);
            }}
          />
        </View>
        <TextInput
          ref={titleInput}
          underlineColorAndroid="transparent"
          value={title}
          onChangeText={setTitle}
          selectTextOnFocus={selectTitle}
          onBlur={() => {
            setSelectTitle(false);
            commitTitle();
          }}
          onSubmitEditing={() => {
            // 이름 바꾸기는 blur 에서 한 번만 한다.
            if (!source && !text.trim()) appendBlock();
            else titleInput.current?.blur();
          }}
          placeholder="제목 없음"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={{ ...TYPE.title, color: theme.colors.foreground, padding: 0, marginBottom: SPACE[4], outlineWidth: 0 } as TextStyle}
        />
        {source ? (
          <AutoSizeInput
            value={text}
            style={{ ...TYPE.code, fontFamily: MONO, color: theme.colors.foreground, minHeight: 240 }}
            onChangeText={(v) => store.edit(path, v)}
            placeholder="마크다운으로 입력하세요"
            placeholderTextColor={theme.colors.foregroundMuted}
          />
        ) : (
          <>
            {before.map((b, i) => blockRow(b, i, before))}
            {editorRow}
            {after.map((b, i) => blockRow(b, i, after))}
            {!edit && before.length === 0 ? (
              <Pressable accessibilityRole="button" accessibilityLabel="쓰기 시작" onPress={appendBlock} style={{ paddingVertical: 3 }}>
                <Text style={[TYPE.body, { color: theme.colors.foregroundMuted }]}>눌러서 쓰기 시작 · 마크다운(#, -, [ ], &gt;, ```, ---)을 쓸 수 있습니다</Text>
              </Pressable>
            ) : null}
            {/* 본문 아래 빈 곳을 누르면 끝에 새 블록을 만든다. */}
            <Pressable accessibilityLabel="끝에 블록 추가" onPress={appendBlock} style={{ flexGrow: 1, minHeight: 160 }} />
          </>
        )}
      </View>
    </ScrollView>
  );
}
