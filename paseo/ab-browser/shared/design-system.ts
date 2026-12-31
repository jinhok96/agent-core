import type { Extension } from "./extension";
import { extensions } from "./extensions";

/** 이 설치가 쓰는 디자인 시스템. 확장이 없으면 undefined. */
export const SYSTEM: Extension | undefined = extensions[0];
/** 화면과 글에 쓸 이름. 디자인 시스템이 없으면 이 이름이 든 글은 나오지 않는다. */
export const SYSTEM_NAME = SYSTEM?.name ?? "디자인 시스템";
/** 페이지 코드의 정규식에 넣는 컴포넌트 앞글자. 디자인 시스템이 없으면 아무 이름과도 맞지 않는다. */
export const SYSTEM_PREFIX = SYSTEM?.prefix ?? "(?!)";
