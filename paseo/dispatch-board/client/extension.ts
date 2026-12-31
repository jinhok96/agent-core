import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import type { BoardCard, PrInfo } from "../shared/contracts";

/** 화면 하나와 그 화면을 여는 헤더 항목. */
export interface ExtensionScreen {
  /** 화면과 헤더 항목의 id. */
  id: string;
  /** 화면 제목. */
  title: string;
  /** 헤더 항목과 휴대폰 타일의 이름. */
  label: string;
  /** Lucide 아이콘 이름. */
  icon: string;
  Screen: ComponentType<PluginScreenProps>;
  Item: ComponentType<PluginSidebarItemProps>;
  /** 휴대폰 타일에 붙는 숫자·상태. */
  Badge?: ComponentType<{ theme: PluginTheme }>;
  /** 휴대폰 타일로 열 때 화면에 넘길 값. */
  params?(): Record<string, string>;
  /** 이 id 의 헤더 항목 바로 뒤에 둔다. 없으면 「Paseo 사용 리뷰」 뒤에 둔다. */
  after?: string;
}

/** PR 번호 옆에 함께 보일, 세션에 이어진 것(이슈 등). 넓은 화면의 단추는 server/extension.ts 의 linked 가 읽은 값을, 좁은 화면의 알약과 펼친 내용은 useData 를 쓴다. */
export interface Linked {
  /** PR 이 없을 때 단추에 쓰는 아이콘. */
  icon: string;
  keyOf(labels: Record<string, string>): string | null;
  /** 지금 상태를 읽는 훅. key 가 null 이면 읽지 않고 null 을 준다. */
  useData(agentId: string | null | undefined, key: string | null): unknown;
  /** 단추 글(short)과 말풍선(title). late 를 주면 short 대신 그 글을 맨 앞에 둔다. reached: PR 주소 → 어디까지 나갔는지. */
  text(key: string, data: unknown, prs: readonly PrInfo[], reached: (url: string) => string | undefined): { short: string; title: string; late: string | null };
  /** 단추를 누르면 PR 위에 보이는 내용. */
  Block: ComponentType<{
    theme: PluginTheme;
    compact: boolean;
    linkKey: string;
    data: unknown;
    prs: readonly PrInfo[];
    reached: (url: string) => string | undefined;
    agentId: string | undefined;
    close(): void;
  }>;
}

/** 화면 확장. 쓰는 것만 적는다. */
export interface Extension {
  /** 플러그인이 뜰 때 한 번 부른다. 정리할 것이 있으면 함수를 돌려준다. */
  start?(client: PluginClientContext): void | (() => void);
  screens?: readonly ExtensionScreen[];
  /** PR 단추와 알약의 배지. 확장을 통틀어 하나만 둔다. */
  linked?: Linked;
  /** 작업 보드 카드의 PR·세션 표시 옆에 붙는 배지. 보일 것이 없는 카드에는 null 을 그린다. */
  CardBadge?: ComponentType<{ theme: PluginTheme; card: BoardCard }>;
}
