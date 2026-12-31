import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** 이 패널로 여는 파일 확장자. 상대경로로 다른 파일을 불러오는 형식만 넣는다. */
export const PREVIEW_EXTENSIONS = ["html", "htm", "xhtml", "svg"] as const;

export const previewUrl = defineRpc({
  name: "file-preview.url",
  /** path 는 데몬 컴퓨터의 절대 경로. */
  input: z.object({ path: z.string() }),
  /** url 은 그 파일을 서빙하는 127.0.0.1 주소. root 는 그 서버가 읽어 주는 폴더. remoteHost 는 다른 기기에서 127.0.0.1 대신 쓸 주소. */
  output: z.object({ url: z.string(), root: z.string(), remoteHost: z.string().optional() }),
});
