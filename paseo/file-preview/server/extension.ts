import type { PluginServerContext } from "@getpaseo/plugin/server";

/** 서버 확장. 본체와 같은 context 로 RPC·훅을 더하고, 정리할 것이 있으면 함수를 돌려준다. */
export type Extension = (server: PluginServerContext) => void | (() => void);
