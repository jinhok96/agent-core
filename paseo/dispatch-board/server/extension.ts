import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo-api";
import type { Board, BoardCard } from "../shared/contracts";
import type { StoryTool } from "./story-lines";

/** 세션에 이어진 것(이슈 등). 화면은 client/extension.ts 의 linked 가 그린다. */
export interface Linked {
  /** 세션 라벨에서 읽은 이름. 이어진 것이 없으면 null. */
  keyOf(labels: Record<string, string>): string | null;
  /** 화면에 넘길 지금 상태. JSON 으로 옮길 수 있는 값이고, 모르면 null. */
  read(agentId: string, key: string): Promise<unknown>;
}

/** 서버 확장. 쓰는 것만 적는다. */
export interface Extension {
  /**
   * 플러그인이 뜰 때 한 번 부른다. RPC 와 훅을 등록하고, 정리할 것이 있으면 함수를 돌려준다.
   * PR·배포 변경은 여기서 file-changes.ts 의 onFileChange 로 듣는다(kind 가 prs·deploy).
   * deploy 는 다시 읽을 때마다 오므로 내용이 그대로일 수 있다.
   */
  start?(server: PluginServerContext): void | (() => void);
  /** 대화형 세션에 넣는 도구. */
  tools?: readonly AgentToolDefinition[];
  /** 그 도구를 언제 쓰는지 적은 줄(「- 상황: 도구」). 세션 시스템 프롬프트의 도구 목록에 들어간다. */
  prompt?: readonly string[];
  /** 세션 카드가 다른 칸에서 「완료」로 옮겨졌을 때(자동·직접 모두). board 는 옮긴 뒤의 보드다. */
  onCardsDone?(paseo: PaseoApi, cards: BoardCard[], board: Board): void | Promise<void>;
  /** 세션에 이어진 것. 확장을 통틀어 하나만 둔다. */
  linked?: Linked;
  /** 지나온 일이 대화 기록에서 결과를 읽을 도구. */
  storyTool?: StoryTool;
}
