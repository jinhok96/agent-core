declare module "*.css";

// katex-lazy.ts 가 build.mjs 의 katex 바꾸기를 피해 직접 부르는 ESM 배포본. 타입은 katex 와 같다.
declare module "katex/dist/katex.mjs" {
  import katex from "katex";
  export default katex;
}
