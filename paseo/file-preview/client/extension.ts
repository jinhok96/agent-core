import type { PluginClientContext } from "@getpaseo/plugin/client";

/** 화면 확장. 본체와 같은 context 로 화면을 더하고, 정리할 것이 있으면 함수를 돌려준다. */
export type Extension = (client: PluginClientContext) => void | (() => void);
