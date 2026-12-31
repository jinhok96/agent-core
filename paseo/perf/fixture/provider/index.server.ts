import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createFixtureProvider } from "./server/provider";

export default function contribute(server: PluginServerContext) {
  server.registerProvider(createFixtureProvider());
  return () => {};
}
