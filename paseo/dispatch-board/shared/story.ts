import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 지나온 일: 내가 마지막으로 말한 뒤 세션이 한 일(커밋·PR·하위 세션 보고·답변)을 시간 순으로 보인다.
 * 서버(server/story.ts)가 대화 기록 파일에서 읽고 작성창 위 알약(client/story.tsx)이 보인다. 모델은 쓰지 않는다.
 */

/** me: 내가 한 말(질문에 답한 것 포함). told: 다른 세션의 지시. step: 일하는 중에 한 말. */
export const STORY_KINDS = ["me", "told", "commit", "pr", "issue", "child", "report", "done", "step"] as const;
export type StoryKind = (typeof STORY_KINDS)[number];

const storyItem = z.object({
  id: z.number(),
  at: z.number(),
  kind: z.enum(STORY_KINDS),
  text: z.string(),
  /** 하위 세션 이름(report)이나 주소(pr·issue). */
  from: z.string().optional(),
  /** 눌러서 펼칠 전문이 있다. */
  more: z.boolean().optional(),
});
export type StoryItem = z.infer<typeof storyItem>;

/** 새 지시로 보는 것. 이 뒤로 한 일을 센다. */
export const isAnchor = (kind: StoryKind) => kind === "me" || kind === "told";
/** 한 일로 세는 것. 하위 세션을 띄운 것은 줄로만 보인다. */
export const isMilestone = (kind: StoryKind) => kind === "commit" || kind === "pr" || kind === "issue" || kind === "report" || kind === "done";

/** 마지막 지시와 그 뒤로 한 일의 수. 기록이 없으면 null. */
export const getStoryGlance = defineRpc({
  name: "story.glance",
  input: z.object({ agentId: z.string() }),
  output: z.object({ since: z.number().nullable(), count: z.number() }),
});

/** 마지막 지시부터(all 이면 처음부터) 한 일. 오래된 것부터. */
export const getStory = defineRpc({
  name: "story.get",
  input: z.object({ agentId: z.string(), all: z.boolean() }),
  output: z.object({ items: z.array(storyItem), earlier: z.boolean() }),
});

export const getStoryBody = defineRpc({
  name: "story.body",
  input: z.object({ agentId: z.string(), id: z.number() }),
  output: z.object({ body: z.string() }),
});
