import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const summary = defineRpc({
  name: "file-preview.acme.summary",
  input: z.object({ path: z.string() }),
  output: z.object({ summary: z.string() }),
});
