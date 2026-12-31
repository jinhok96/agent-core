import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const appServer = z.object({
  /** paseo.json 서비스 이름이나 package.json 스크립트 이름. 켜고 끌 때 쓴다. */
  name: z.string(),
  label: z.string(),
  state: z.enum(["off", "starting", "on"]),
  port: z.number().nullable(),
  /** 세션이 직접 띄운 서버라 여기서 끄지 않는다. */
  outside: z.boolean(),
  /** 브라우저 탭이 앱마다 쓰던 프로필을 고르는 이름. 레포마다 뜻이 다른 dev·storybook 은 null. */
  profile: z.string().nullable(),
});
export type AppServer = z.infer<typeof appServer>;

const target = z.object({ workspaceId: z.string(), name: z.string() });

/** 이 워크스페이스에서 켤 수 있는 앱 서버. paseo.json 서비스가 없는 레포는 package.json 의 dev·storybook 이다. */
export const listAppServers = defineRpc({
  name: "app-servers.list",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ apps: z.array(appServer) }),
});

/** 꺼져 있으면 켜고, 열 수 있을 때까지 기다린다. 한 번에 다 못 기다리면 port 가 null 이고, 다시 부르면 이어서 기다린다. 켜지다 꺼졌으면 failed 에 마지막 출력이 온다. */
export const startAppServer = defineRpc({
  name: "app-servers.start",
  input: target,
  output: z.object({ port: z.number().nullable(), failed: z.string().nullable() }),
});

export const stopAppServer = defineRpc({ name: "app-servers.stop", input: target, output: z.object({}) });
