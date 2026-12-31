import { readFile } from "node:fs/promises";
import { dataFile } from "./paths";

/** CLI 별칭(opus·sonnet·haiku·fable)이 가리키는 실제 ID 를 적어 둔 파일(`{"models": {"opus": "…"}}`). 플러그인 밖의 스크립트가 쓰고, 없으면 모델을 바꾸지 않는다. */
const statePath = () => dataFile("claude-models.json", "~/.claude/state/claude-models.json");

/**
 * 새 세션이 쓸 모델 ID. 버전이 적힌 Claude ID 와 별칭을 같은 계열의 최신 ID 로 바꾼다.
 * 앱은 기기마다 마지막에 고른 ID 를 기억해, 그대로 두면 새 모델이 나와도 옛 버전으로 열린다.
 * 별칭 그대로 두지 않고 ID 로 적어, 나중에 이어 할 때 대화 도중 모델이 바뀌지 않게 한다.
 */
export function latestModel(model: string, models: Record<string, string>) {
  const family = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-\d+)*(?:\[1m\])?$/.exec(model)?.[1];
  return (family && models[family]) || model;
}

export async function loadLatestModels(): Promise<Record<string, string>> {
  const text = await readFile(statePath(), "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  return text === null ? {} : (JSON.parse(text) as { models: Record<string, string> }).models;
}
