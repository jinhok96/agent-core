import * as paseo from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { getPinnedHost, subscribePinnedHost } from "./pinned-host";

/*
 * 여러 호스트의 것을 함께 주는 Paseo 의 목록 훅을, 사이드바를 한 호스트로 고정한 동안에는 그 호스트의 것만 주게 감싼다.
 * 여러 호스트의 것을 읽을 수 있는 화면은 Paseo 의 훅 대신 이것을 쓴다.
 */
type Query = { hosts?: readonly string[] } | undefined;

function scoped<Hook>(hook: Hook): Hook {
  const useScoped = (query: Query) => {
    const host = useSyncExternalStore(subscribePinnedHost, getPinnedHost, getPinnedHost);
    return (hook as (query: Query) => unknown)(host && !query?.hosts ? { ...query, hosts: [host] } : query);
  };
  return useScoped as Hook;
}

export const useAgents = scoped(paseo.useAgents);
export const useWorkspaces = scoped(paseo.useWorkspaces);
export const useProjects = scoped(paseo.useProjects);
export const useTerminals = scoped(paseo.useTerminals);
