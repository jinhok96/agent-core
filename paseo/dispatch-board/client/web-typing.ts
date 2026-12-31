import { Platform } from "react-native";
import type { PluginClientContext } from "@getpaseo/plugin/client";

/*
 * 줄을 눌러 세션을 여는 동안 친 글을 그 세션의 작성창에 넣는다(웹·데스크톱 전용).
 * Paseo 는 작성창을 그린 다음 프레임에야 포커스를 옮긴다. 처음 여는 세션은 누른 뒤 200~320ms 라 그동안 친 글이 누른 줄(버튼)로 가서 사라진다.
 * 그 사이에는 보이지 않는 입력칸이 포커스를 받아 둔다. 키를 가로채지 않고 진짜 입력칸을 쓰므로 단축키는 그대로 동작하고 한글도 조합된다.
 * 작성창이 포커스를 요청하면 모인 글을 작성창에 보이고, 한글 조합이 이어지는 동안에는 포커스만 늦게 넘긴다.
 */

/** 이 안에 작성창이 포커스를 요청하지 않으면 모은 글을 버리고 끝낸다. */
const WAIT_MS = 3_000;
/** 조합이 끝난 뒤 다음 글자의 조합이 이어지는지 보는 시간. */
const NEXT_SYLLABLE_MS = 50;
/** 조합을 마치지 않고 멈춘 것으로 보는 시간. */
const PAUSE_MS = 500;
/** 화면이 계속 바빠도 이보다 오래 기다리지 않는다. */
const IDLE_MS = 300;

interface Field {
  isConnected: boolean;
  value: string;
  selectionStart: number;
  selectionEnd: number;
  matches(selector: string): boolean;
  focus(options?: { preventScroll?: boolean }): void;
  setSelectionRange(start: number, end: number): void;
}
interface BoxEvent {
  inputType?: string;
  preventDefault(): void;
}
interface TypingBox extends Field {
  style: { cssText: string };
  setAttribute(name: string, value: string): void;
  remove(): void;
  addEventListener(type: string, listener: (event: BoxEvent) => void): void;
}
declare const document: { activeElement?: Field | null; body: { appendChild(node: unknown): void }; createElement(tag: "textarea"): TypingBox };
declare const HTMLElement: { prototype: Field };
declare const requestIdleCallback: (callback: () => void, options: { timeout: number }) => void;

let composers: PluginClientContext["composers"] | null = null;
/** 지금 글을 받아 두는 세션. */
let holding: string | null = null;
/** 앞서 누른 줄이 걸어 둔 것을 푼다. */
let releaseLast = () => {};

export function bindTyping(client: PluginClientContext): () => void {
  composers = client.composers;
  return () => {
    composers = null;
  };
}

/**
 * 작성창의 포커스 요청을 take 가 대신 받는다(false 면 그대로 포커스한다). 돌려주는 함수로 그만 받는다. Paseo 는 포커스가 옮겨 갈 때까지 1.5초 동안 거듭 요청해
 * 그사이 사용자가 누른 입력칸에서 포커스를 빼앗는다. 요청한 자리에서만 작성창이 포커스를 가진 것으로 보이게 해 한 번으로 끝낸다.
 */
function catchComposerFocus(take: (input: Field) => boolean): () => void {
  const proto = HTMLElement.prototype;
  const focus = proto.focus;
  let on = true;
  function caught(this: Field, options?: { preventScroll?: boolean }) {
    if (!on || !this.matches("[data-composer-input]") || !take(this)) return focus.call(this, options);
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => this });
    queueMicrotask(() => {
      delete document.activeElement;
    });
  }
  proto.focus = caught;
  return () => {
    on = false;
    if (proto.focus === caught) proto.focus = focus;
  };
}

/**
 * 누른 세션의 작성창이 포커스를 받을 때까지 치는 글을 받아 둔다. 받아 두기 시작했으면 true 이고, 부른 쪽은 mousedown 이 포커스를 줄로 옮기지 않게 막는다.
 * 다른 입력칸이나 다른 줄을 누르면 거기서 끝나고, 그때까지 친 글은 이 세션의 초안에 남는다.
 * opened: 이미 열려 있는 세션인지. 포커스가 작성창으로 옮겨 오지 않으므로 받아 두지 않는다(두 번 눌러 이미 받고 있으면 이어 받는다).
 */
export function holdTyping(agentId: string, opened: boolean): boolean {
  // Safari 에는 requestIdleCallback 이 없다.
  if (Platform.OS !== "web" || typeof requestIdleCallback === "undefined") return false;
  if (holding === agentId) return true;
  if (opened) return false;
  const find = composers;
  const composer = find?.({ agentId })[0];
  if (!find || !composer) return false;

  const box = document.createElement("textarea");
  box.setAttribute("aria-label", "여는 세션에 쓸 글");
  box.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none";

  let ended = false;
  /** 포커스를 요청한 작성창. */
  let input: Field | null = null;
  /** 작성창이 글을 받을 준비가 됐는지. */
  let ready = false;
  let composing: ReturnType<typeof setTimeout> | undefined;
  /** 작성창에 원래 있던 글의 커서 앞과 뒤. */
  let around: [string, string] | null = null;

  const end = () => {
    ended = true;
    holding = null;
    clearTimeout(composing);
    box.remove();
  };
  // 저장된 초안은 작성창이 뜬 직후에 다시 채워지며 그사이 넣은 글을 덮는다. 그 일이 밀려 있는 동안에는 한가해지지 않는다.
  const afterDraft = (run: () => void) => requestIdleCallback(run, { timeout: IDLE_MS });
  /** 넘기지 못하고 떠난 글을 초안에 넣는다. */
  const leave = () => {
    if (box.value) afterDraft(() => composer.insertText(box.value));
  };
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(limit);
    stopCatching();
    if (ended && !input) leave();
  };
  const limit = setTimeout(() => {
    release();
    if (!ended) end();
  }, WAIT_MS);

  /** 받은 글을 작성창의 커서 자리에 보인다. 조합 중인 글자까지 보이고, 다시 부르면 고친 글로 바꾼다. */
  const show = (target: Field) => {
    if (!around) {
      if (!box.value) return;
      const draft = (find({ agentId })[0] ?? composer).prompt;
      const mine = target.value === draft;
      around = [draft.slice(0, mine ? target.selectionStart : draft.length), draft.slice(mine ? target.selectionEnd : draft.length)];
    }
    composer.setPrompt(around[0] + box.value + around[1]);
    const caret = around[0].length + box.selectionEnd;
    if (target.value === around[0] + box.value + around[1]) target.setSelectionRange(caret, caret);
  };
  const handOver = () => {
    if (ended || !input || !ready) return;
    show(input);
    // 조합 중에 포커스가 옮겨 가면 글자가 쪼개진다(「하」+「ㄴ」).
    if (composing !== undefined) return;
    release();
    input.focus();
    // 그사이 화면에서 사라진 작성창이면 포커스가 옮겨 가지 않는다.
    if (!ended) end();
  };
  const composeFor = (ms: number) => {
    if (ended) return;
    clearTimeout(composing);
    composing = setTimeout(() => {
      composing = undefined;
      handOver();
    }, ms);
  };
  box.addEventListener("compositionstart", () => composeFor(PAUSE_MS));
  box.addEventListener("compositionupdate", () => composeFor(PAUSE_MS));
  box.addEventListener("compositionend", () => composeFor(NEXT_SYLLABLE_MS));
  // Enter 로 줄이 바뀌거나 전송되지 않게 한다.
  box.addEventListener("beforeinput", (event) => {
    if (event.inputType === "insertLineBreak") event.preventDefault();
  });
  box.addEventListener("input", () => {
    if (!ended && input && ready) show(input);
  });
  box.addEventListener("blur", () => {
    // 창이 포커스를 잃은 것이면 돌아왔을 때 이어 받는다.
    if (ended || document.activeElement === box) return;
    end();
    if (input) {
      release();
      if (ready) show(input);
      else leave();
    } else if (released) leave();
  });

  releaseLast();
  document.body.appendChild(box);
  box.focus({ preventScroll: true });
  holding = agentId;
  const stopCatching = catchComposerFocus((target) => {
    if (ended) {
      // 그사이 옮겨 간 입력칸에서 치고 있으면 새로 뜬 작성창이 포커스를 가져가지 않게 한 번 막는다.
      release();
      return document.activeElement?.matches("input, textarea, [contenteditable]") ?? false;
    }
    // 글을 받는 동안 다른 세션으로 옮겨 갔으면 그 작성창이 포커스를 가져가고 여기서 끝난다.
    if (input?.isConnected && input !== target) return false;
    if (!input) {
      clearTimeout(limit);
      afterDraft(() => {
        ready = true;
        handOver();
      });
    }
    input = target;
    return true;
  });
  releaseLast = release;
  return true;
}
