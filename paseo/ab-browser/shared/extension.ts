import type { Preset } from "./icons";

/** 디자인 시스템이 대신할 수 있는 요소의 종류. 고르는 선택자는 made.ts 에 있다. */
export type ElementKind = "button" | "checkbox" | "switch" | "radio" | "select" | "tabs" | "textarea" | "input" | "table";

/**
 * 디자인 시스템 확장. 화면을 디자인 시스템으로 그렸는지 판정하고 후보 컴포넌트를 알려 주는 데 쓴다.
 * 여럿이면 이름 순서로 첫 것만 쓰고, 없으면 그 판정만 빠진다.
 */
export type Extension = {
  /** 화면과 요청 글에 보일 이름. */
  name: string;
  /** 컴포넌트 이름 앞에 붙는 글자(영문자). 이 글자로 시작하는 React 컴포넌트를 디자인 시스템으로 본다. */
  prefix: string;
  /** 직접 그린 요소를 바꿀 후보 컴포넌트. 적지 않은 종류는 판정하지 않는다. */
  components: Partial<Record<ElementKind, string>>;
  /** 뷰포트 메뉴에 더할 반응형 기준. */
  viewports: Preset[];
};
