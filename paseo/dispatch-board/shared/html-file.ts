import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/*
 * 세션 답변에 나온 HTML 파일(보고서·차트·시안)을 채팅 안 HtmlFrame 카드로 보여 준다.
 * 턴이 끝나면 서버가 그 턴 답변의 `.html` 절대경로를 찾아 카드 행을 타임라인 끝에 붙이고,
 * 카드는 서버가 상대경로 자산을 실어 보낸 HTML 을 그린다.
 */

export const HTML_FILE_KIND = "html-file";

// at: 카드를 붙인 시각. 같은 경로를 고쳐 다시 말하면 바뀌어 카드가 파일을 새로 읽는다.
export const htmlFileCard = z.object({ path: z.string(), at: z.number().optional() });
export type HtmlFileCard = z.infer<typeof htmlFileCard>;

/** HTML 파일을 상대경로 이미지·CSS·JS 를 실어 HtmlFrame 에서 그대로 돌게 고친 것. `missing` 은 싣지 못한 상대경로 수. */
export const readHtmlFile = defineRpc({
  name: "html-file.read",
  input: z.object({ path: z.string() }),
  output: z.object({ html: z.string(), missing: z.number() }),
});

/** 절대경로(`/…`, `~/…`, Windows 의 `C:\…`)로 적힌 .html·.htm 파일. 인라인 코드·링크·맨 글 어디에 있든 찾는다. */
const HTML_PATH = /(?:^|[\s`'"(<[])((?:~[\\/]|[A-Za-z]:[\\/]|\/)[^\s`'"()<>[\]]*?\.html?)(?=$|[\s`'")>\].,:;!?#])/gim;

export function htmlPathsIn(text: string) {
  return [...new Set([...text.matchAll(HTML_PATH)].map((m) => m[1]))];
}
