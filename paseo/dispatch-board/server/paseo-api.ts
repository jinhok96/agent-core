import type { PluginServerContext } from "@getpaseo/plugin/server";

/** 데몬 API. @getpaseo/client 는 설치 위치에 없어 타입만 가져와도 컴파일되지 않으므로 SDK 에서 꺼낸다. */
export type PaseoApi = PluginServerContext["paseo"];
