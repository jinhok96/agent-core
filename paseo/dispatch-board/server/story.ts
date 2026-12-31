import { open } from "node:fs/promises";
import { isRoutineLabels } from "../shared/contracts";
import { isMilestone, type StoryItem } from "../shared/story";
import { findTranscript } from "./activity";
import { agentRecord } from "./agent-store";
import { anchorIndex, newStory, readLine, type Story, type Who } from "./story-lines";

/*
 * 지나온 일(shared/story.ts)의 서버 쪽. 대화 기록 파일을 처음에는 다 읽고, 그 뒤로는 늘어난 만큼만 읽는다.
 */

const CHUNK = 4 * 1024 * 1024;
/** 다시 열 때 처음부터 읽지 않게 기억해 두는 세션 수. */
const KEEP = 30;
/** 이 글이 없는 줄(API 요청 기록 등)은 풀어 보지 않는다. */
const WANTED = ['"type":"assistant"', '"type":"user"', '"type":"queued_command"'].map((s) => Buffer.from(s));

interface Kept {
  who: Who;
  path: string;
  offset: number;
  story: Story;
  reading: Promise<void> | null;
}
const kept = new Map<string, Kept>();

async function readMore(one: Kept) {
  const file = await open(one.path, "r");
  try {
    let rest: Buffer = Buffer.alloc(0);
    for (;;) {
      const chunk = Buffer.allocUnsafe(CHUNK);
      const { bytesRead } = await file.read(chunk, 0, CHUNK, one.offset + rest.length);
      if (bytesRead === 0) return;
      const buffer = rest.length > 0 ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      let from = 0;
      for (let end = buffer.indexOf(10, rest.length); end >= 0; end = buffer.indexOf(10, from)) {
        const line = buffer.subarray(from, end);
        if (WANTED.some((w) => line.includes(w))) readLine(one.story, line.toString("utf8"), one.who);
        from = end + 1;
      }
      // 쓰는 중인 줄은 다음에 읽는다.
      one.offset += from;
      rest = buffer.subarray(from);
    }
  } finally {
    await file.close();
  }
}

async function storyOf(agentId: string): Promise<Story | null> {
  let one = kept.get(agentId);
  if (!one) {
    const path = await findTranscript(agentId);
    if (!path) return null;
    const labels = agentRecord(agentId)?.labels ?? {};
    const who = { id: agentId, parentId: labels["paseo.parent-agent-id"] ?? null, routine: isRoutineLabels(labels) };
    one = kept.get(agentId) ?? { who, path, offset: 0, story: newStory(), reading: null };
  }
  kept.delete(agentId);
  kept.set(agentId, one);
  for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - KEEP))) kept.delete(old);
  const mine = one;
  mine.reading ??= readMore(mine).finally(() => {
    mine.reading = null;
  });
  await mine.reading;
  return mine.story;
}

/** 확장이 이 세션의 도구 결과에서 알아 둔 것(StoryTool). 기록이 없으면 null. */
export const factsOf = async (agentId: string) => (await storyOf(agentId))?.facts ?? null;
/** 지금 읽어 둔 모든 세션에서 알아 둔 것. */
export const keptFacts = () => [...kept.values()].map(({ story }) => story.facts);

/** 이 세션이 한 커밋의 제목. */
export async function commitsOf(agentId: string) {
  return ((await storyOf(agentId))?.entries ?? []).filter((e) => e.kind === "commit").map((e) => e.text);
}

export async function storyGlance({ agentId }: { agentId: string }) {
  const entries = (await storyOf(agentId))?.entries ?? [];
  const from = anchorIndex(entries);
  return { since: entries[from]?.at ?? null, count: from < 0 ? 0 : entries.slice(from).filter((e) => isMilestone(e.kind)).length };
}

export async function readStory({ agentId, all }: { agentId: string; all: boolean }) {
  const entries = (await storyOf(agentId))?.entries ?? [];
  const from = all ? 0 : Math.max(0, anchorIndex(entries));
  return { items: entries.slice(from).map(({ body: _, ...item }): StoryItem => item), earlier: from > 0 };
}

const WORK_NAME: Partial<Record<StoryItem["kind"], string>> = { commit: "커밋", pr: "PR", report: "하위 세션 보고", done: "답변" };
/** 부탁이 끝났는지 볼 수 있는 일. */
export const workOf = (entries: Story["entries"]) => entries.flatMap(({ at, kind, text }) => (WORK_NAME[kind] ? [{ at, text: `${WORK_NAME[kind]}: ${text}` }] : []));

/** 내가 이 세션에 한 말(질문에 답한 것은 뺌)과, 세션이 지금까지 한 일의 수. 도는 중에 끼어든 말과 첨부로 붙인 글까지 들어 있다. */
export async function saidOf(agentId: string) {
  const entries = (await storyOf(agentId))?.entries ?? [];
  const mine = entries.filter((e) => e.kind === "me");
  return { said: mine.filter((e) => !e.text.startsWith("답: ")).map((e) => ({ at: e.at, text: e.body ?? e.text })), work: workOf(entries), mine: mine.length, all: entries.length };
}

export async function storyBody({ agentId, id }: { agentId: string; id: number }) {
  return { body: (await storyOf(agentId))?.entries.find((e) => e.id === id)?.body ?? "" };
}
