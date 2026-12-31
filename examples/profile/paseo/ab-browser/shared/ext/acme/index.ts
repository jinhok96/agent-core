import type { Extension } from "../../extension";

/** 디자인 시스템 확장의 예. 이름이 Ac 로 시작하는 React 컴포넌트를 Acme UI 로 보고, 직접 그린 단추·입력칸에 후보를 알려 준다. */
export default {
  name: "Acme UI",
  prefix: "Ac",
  components: { button: "AcButton", input: "AcInput" },
  viewports: [{ value: "640x900", label: "sm 640", icon: "phone" }],
} satisfies Extension;
