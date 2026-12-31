import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  initialValue,
  PLAYGROUND_KIND,
  playgroundCard,
  readPlayground,
  sendPlayground,
  type PlaygroundCard,
  type PlaygroundControl,
  type PlaygroundValues,
} from "../shared/playground";
import { fileName } from "../shared/paths";
import { decodeUtf8 } from "./bytes";
import { ChatCard } from "./chat-card";
import { PaneButton } from "./ask-dock";
import { FieldInput, font, RADIUS, Segmented, SPACE } from "./ui";

/*
 * 컴포넌트 플레이그라운드 카드(행은 component_playground 도구가 붙인다, server/playground.ts).
 * 서버가 묶은 번들을 HtmlFrame 에 싣고, 페이지가 준비되면(ready) 컨트롤 값이 바뀔 때마다 props 를 postMessage 로 보내 다시 그린다.
 * compare 가 있으면 안마다 칸을 나눠 그리고, 칸이나 아래 단추로 하나를 고른다. 컨트롤 값은 모든 안에 함께 들어간다.
 * 「이 조합으로」를 누르면 서버가 세션에 「[플레이그라운드] …」 메시지를 보낸다. 보낸 뒤에도 카드는 계속 쓸 수 있다.
 */

const FRAME = { min: 120, max: 720 };

/** 번들이 `</script>` 글을 품어도 인라인 스크립트가 끊기지 않게 한다(JS 문자열·정규식 안에서 `<\/` 는 `</` 와 같다). */
const inline = (js: string) => js.replace(/<\/(script)/gi, "<\\/$1");

function frameDocument(js: string, css: string) {
  return `<style>html,body{margin:0;background:#fff}#root{padding:16px}
.pg-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));grid-auto-rows:1fr;gap:12px}
/* 넷이 한 줄에 못 들어가면 3+1 대신 2×2 */
@media (min-width:444px) and (max-width:867px){.pg-row:has(>:nth-child(4):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}}
.pg-cell{min-width:0;box-sizing:border-box;padding:12px;border-radius:10px;box-shadow:inset 0 0 0 1px #dfe2e6;cursor:pointer;transition:box-shadow .15s}
.pg-cell:hover{box-shadow:inset 0 0 0 1px #9aa1ab}
.pg-cell[data-on="1"]{box-shadow:inset 0 0 0 2px #2f6fed}
.pg-label{margin-bottom:12px;font:500 12px/16px system-ui,sans-serif;color:#5c6470}</style>
<style>${css.replace(/<\/(style)/gi, "<\\/$1")}</style>
<div id="root"></div>
<script>${inline(js)}</script>
<script>
(function () {
  var root = document.getElementById("root");
  var renders = [], cells = [], single = null;
  function compare(items, picked) {
    if (!cells.length) {
      root.className = "pg-row";
      items.forEach(function (item, i) {
        var cell = document.createElement("div"), label = document.createElement("div"), slot = document.createElement("div");
        cell.className = "pg-cell"; label.className = "pg-label"; label.textContent = item.label;
        cell.append(label, slot); root.append(cell); cells.push(cell);
        // 컴포넌트가 클릭 전파를 막아도 칸이 골라지게 캡처로 받는다.
        cell.addEventListener("click", function () { window.parent.postMessage({ playground: "pick", index: i }, "*"); }, true);
        renders.push(window.__playground(slot));
      });
    }
    items.forEach(function (item, i) { renders[i](item.props); cells[i].dataset.on = i === picked ? "1" : "0"; });
  }
  window.addEventListener("message", function (e) {
    var m = e.data;
    if (m && typeof m === "object" && m.playground === "props") (single = single || window.__playground(root))(m.props || {});
    if (m && typeof m === "object" && m.playground === "compare") compare(m.items, m.picked);
  });
  window.parent.postMessage({ playground: "ready" }, "*");
})();
</script>`;
}

function NumberField({ theme, value, control, onChange }: { theme: PluginTheme; value: number; control: Extract<PlaygroundControl, { type: "number" }>; onChange(value: number): void }) {
  const [text, setText] = useState(String(value));
  return (
    <FieldInput
      theme={theme}
      compact
      value={text}
      inputMode="decimal"
      placeholder={[control.min, control.max].some((v) => v !== undefined) ? `${control.min ?? ""}~${control.max ?? ""}` : undefined}
      onChangeText={(next) => {
        setText(next);
        const n = Number(next);
        if (next.trim() !== "" && Number.isFinite(n)) onChange(n);
      }}
      // 비우거나 숫자가 아닌 채 떠나면 실제로 쓰는 값을 다시 보인다(보이는 글과 보낼 값이 어긋나지 않게).
      onBlur={() => setText(String(value))}
      style={{ width: 120 }}
    />
  );
}

function Control({ theme, control, value, onChange }: { theme: PluginTheme; control: PlaygroundControl; value: string | number | boolean; onChange(value: string | number | boolean): void }) {
  if (control.type === "select") {
    // 선택지는 글·숫자를 섞을 수 있어 칸 값은 글로 두고, 고르면 원래 값을 넘긴다(size 40 이 "40" 이 되지 않게).
    const options = control.options.map((o) => ({ value: String(o), label: String(o) }));
    return (
      // 선택지가 많으면(색 10개 등) 카드 폭에서 줄을 바꾸게 폭을 준다.
      <View style={{ flex: 1, minWidth: 0 }}>
        <Segmented theme={theme} compact value={String(value)} options={options} onChange={(v) => onChange(control.options.find((o) => String(o) === v) ?? v)} />
      </View>
    );
  }
  if (control.type === "toggle") {
    return (
      <Segmented
        theme={theme}
        compact
        value={value ? "on" : "off"}
        options={[
          { value: "off", label: "끔" },
          { value: "on", label: "켬" },
        ]}
        onChange={(v) => onChange(v === "on")}
      />
    );
  }
  if (control.type === "number") return <NumberField theme={theme} value={Number(value)} control={control} onChange={onChange} />;
  return <FieldInput theme={theme} compact value={String(value)} onChangeText={onChange} style={{ flex: 1 }} />;
}

function PlaygroundView({ item, theme, agentId }: PluginTimelineItemProps<PlaygroundCard>) {
  const card = item.data;
  const compare = card.compare;
  // 안이 정하는 props 는 컨트롤로 바꾸지 않는다.
  const controls = card.controls.filter((c) => !compare?.some((v) => c.name in v.props));
  const read = useRpc(readPlayground);
  const send = useRpc(sendPlayground);
  const query = useQuery({ queryKey: ["playground", card.id], queryFn: async () => JSON.parse(decodeUtf8(await read({ id: card.id }))) as { js: string; css: string }, staleTime: Infinity, retry: false });
  const frame = useRef<HtmlFrameHandle>(null);
  const [ready, setReady] = useState(false);
  const [values, setValues] = useState<PlaygroundValues>(() => Object.fromEntries(controls.map((c) => [c.name, card.sent?.[c.name] ?? initialValue(c)])));
  const [picked, setPicked] = useState<number | null>(() => {
    const sent = card.sent;
    const index = sent && compare ? compare.findIndex((v) => Object.entries(v.props).every(([k, value]) => sent[k] === value)) : -1;
    return index < 0 ? null : index;
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const muted = theme.colors.foregroundMuted;
  const html = useMemo(() => (query.data ? frameDocument(query.data.js, query.data.css) : null), [query.data]);

  useEffect(() => {
    if (!ready) return;
    if (compare) frame.current?.postMessage({ playground: "compare", picked, items: compare.map((v) => ({ label: v.label, props: { ...values, ...v.props } })) });
    else frame.current?.postMessage({ playground: "props", props: values });
  }, [ready, values, picked, compare]);

  const chosen = compare && picked !== null ? compare[picked] : undefined;
  const result = { ...values, ...chosen?.props };
  const pick = (index: number) => {
    setError(null);
    setPicked(index);
  };

  const change = (name: string, value: string | number | boolean) => {
    setError(null);
    setValues((prev) => ({ ...prev, [name]: value }));
  };
  const submit = () => {
    if (sending || (compare && !chosen)) return;
    setSending(true);
    setError(null);
    send({ agentId, card, values: result, picked: chosen?.label })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSending(false));
  };
  const sentSame = card.sent !== null && (!compare || chosen !== undefined) && JSON.stringify(card.sent) === JSON.stringify(result);

  return (
    <ChatCard
      theme={theme}
      icon="Component"
      title={card.title}
      right={`${fileName(card.entry)} · ${card.exportName}`}
      note={sentSame ? "이 조합을 보냈습니다." : compare ? "마음에 드는 안을 눌러 고르세요." : "값을 바꾸면 위 화면이 바로 바뀝니다."}
      error={error}
      actions={<PaneButton theme={theme} variant="default" disabled={sending || (compare !== undefined && !chosen)} label={sending ? "보내는 중…" : chosen ? `「${chosen.label}」로` : compare ? "안을 고르세요" : "이 조합으로"} onPress={submit} />}
    >
      <View style={{ borderRadius: RADIUS.md, overflow: "hidden", backgroundColor: "#fff" }}>
        {html ? (
          <HtmlFrame
            ref={frame}
            html={html}
            autoHeight={FRAME}
            onMessage={(m) => {
              const message = m as { playground?: string; index?: number } | null;
              if (message?.playground === "ready") setReady(true);
              if (message?.playground === "pick" && typeof message.index === "number" && compare?.[message.index]) pick(message.index);
            }}
            onError={(e) => e.type === "script" && setError(`컴포넌트 오류: ${e.message}`)}
          />
        ) : (
          <Text style={{ color: query.error ? theme.colors.statusDanger : "#666", fontSize: font(theme).meta, padding: SPACE[3] }}>
            {query.error ? (query.error as Error).message : "번들을 읽는 중…"}
          </Text>
        )}
      </View>
      <View style={{ gap: SPACE[2] }}>
        {compare ? (
          <Segmented theme={theme} compact value={picked === null ? "" : String(picked)} options={compare.map((v, i) => ({ value: String(i), label: v.label }))} onChange={(v) => pick(Number(v))} />
        ) : null}
        {controls.map((control) => (
          <View key={control.name} style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3] }}>
            <Text style={{ width: 120, color: muted, fontSize: font(theme).meta }} numberOfLines={1}>
              {control.label ?? control.name}
            </Text>
            <Control theme={theme} control={control} value={values[control.name] ?? initialValue(control)} onChange={(v) => change(control.name, v)} />
          </View>
        ))}
      </View>
    </ChatCard>
  );
}

export function registerPlayground(client: PluginClientContext) {
  const removeRenderer = client.addTimelineRenderer({ kind: PLAYGROUND_KIND, version: 1, schema: playgroundCard, Component: PlaygroundView });
  return () => void removeRenderer();
}
