import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** 환경변수 이름으로 그대로 쓰므로 셸 변수 규칙을 따른다. */
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 평문 값을 뺀 시크릿 정보. scope 가 null 이면 전역, 아니면 프로젝트(원본 레포) 경로. */
export const secretInfo = z.object({
  id: z.string(),
  name: z.string(),
  scope: z.string().nullable(),
  description: z.string(),
  updatedAt: z.string(),
});
export type SecretInfo = z.infer<typeof secretInfo>;

export const listSecrets = defineRpc({
  name: "secrets.list",
  input: z.object({}),
  output: z.object({ secrets: z.array(secretInfo), projects: z.array(z.string()), vaultDir: z.string(), windows: z.boolean() }),
});

/** 사용자 화면에서만 부른다. 에이전트 도구는 이 RPC 를 쓰지 않는다. */
export const revealSecret = defineRpc({
  name: "secrets.reveal",
  input: z.object({ id: z.string() }),
  output: z.object({ value: z.string() }),
});

export const saveSecret = defineRpc({
  name: "secrets.save",
  input: z.object({
    id: z.string().optional(),
    name: z.string().regex(SECRET_NAME),
    scope: z.string().nullable(),
    description: z.string(),
    /** 수정할 때 비우면 기존 값을 유지한다. */
    value: z.string().optional(),
  }),
  output: z.object({ id: z.string() }),
});

export const removeSecret = defineRpc({
  name: "secrets.remove",
  input: z.object({ id: z.string() }),
  output: z.object({}),
});
