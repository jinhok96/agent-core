import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { BROWSER_PROMPT, browserTool } from "./server/agent-tool";
import { SETTINGS } from "./server/core/config";
import { dataPath, paseoHome } from "./server/core/data-path";
import { HOME, WINDOWS } from "./server/core/system";
import { nativeAvailable, startNative, UPSTREAM, type Native } from "./server/native";
import { screenEdited } from "./server/edited";
import { pageIcons } from "./server/icons";
import { componentOptions } from "./server/options";
import { portOpen } from "./server/port";
import { createLooks } from "./server/looks";
import { writePageJs } from "./server/page-js";
import { phonePick, phoneShot } from "./server/shot";
import { startRecording, stopRecording } from "./server/record";
import { startViewerServer, type ViewerServer } from "./server/viewer-server";
import { componentOptions as componentOptionsRpc, type ElementItem, elementItemOf, elementSource, getRemoteHost, type LookEvent, nativeAttached, nativeDevice, nativeDevtools, nativeInfo, nativeMedia, pageIcons as pageIconsRpc, phonePick as phonePickRpc, phoneSend, phoneShot as phoneShotRpc, pickLook, recordElement, recordMotion, reportRoute, screenEdited as screenEditedRpc, searchElements, setTabView, showRequests, type TabView, viewerUrl, waitPort, workspaceSession } from "./shared/contracts";

/** 이 데몬을 다른 기기의 앱에서도 쓸 때, 이 컴퓨터의 127.0.0.1 로 이어지는 주소(VPN 등). */
const settings = z.object({ remoteHost: z.string().optional() }).parse(SETTINGS);

export default function contribute(server: PluginServerContext) {
  // agent-browser 설정·토큰·시안과 페이지에서 돌릴 코드. 셸 스크립트가 정해진 자리에서 읽는다.
  const dir = dataPath(server, "ab-browser/state", "~/.agent-browser/paseo");
  // 뷰어 서버는 처음 쓸 때 띄운다.
  let viewer: Promise<ViewerServer> | null = null;
  server.handle(viewerUrl, async ({ workspaceId, url }) => {
    const session = workspaceSession(workspaceId);
    return { url: (await (viewer ??= startViewerServer())).urlFor(session, url), session };
  });

  // 앱(클라이언트)마다 구독해 두고, 에이전트가 브라우저를 쓰면 그 워크스페이스에 탭을 띄우게 한다.
  type Show = { workspaceId: string; blankUrl?: string; reload?: "normal" | "ignoreCache"; page?: { url: string; at: number }; view?: TabView; look?: LookEvent; archived?: boolean };
  // 앱이 이 데몬과 다른 기기에서 도는지 가리도록 데몬 id 를 함께 보낸다.
  const serverId = readFileSync(join(paseoHome(server), "server-id"), "utf8").trim();
  server.handle(getRemoteHost, () => ({ serverId, address: settings.remoteHost ?? null }));
  const listeners = new Set<(event: Show) => void>();
  // 탭의 테마·뷰포트는 데몬이 갖고, 어느 기기에서 바꿔도 모든 앱에 알린다. 새로 붙은 앱에는 지금 값을 먼저 보낸다.
  const viewsFile = join(dir, "views.json");
  let views: Record<string, TabView> = {};
  try {
    views = JSON.parse(readFileSync(viewsFile, "utf8")) as Record<string, TabView>;
  } catch {}
  server.handle(showRequests, (_input, { push }) => {
    const listener = (event: Show) => void push({ serverId, ...event }).catch(() => {});
    listeners.add(listener);
    for (const [workspaceId, view] of Object.entries(views)) listener({ workspaceId, view });
    for (const [workspaceId, look] of looks.all()) listener({ workspaceId, look: { now: look } });
    return () => {
      listeners.delete(listener);
    };
  });
  const show = (event: Show) => listeners.forEach((l) => l(event));
  server.handle(setTabView, ({ workspaceId, view }) => {
    views[workspaceId] = { ...views[workspaceId], ...view };
    mkdirSync(dir, { recursive: true });
    writeFileSync(viewsFile, JSON.stringify(views));
    show({ workspaceId, view: views[workspaceId] });
    return { ok: true };
  });

  server.handle(reportRoute, (report) => {
    console.log(`다른 기기의 탭 ${JSON.stringify(report)}`);
    return { ok: true };
  });

  // 에이전트가 마지막으로 옮긴 주소. 다른 기기의 앱이 따라간다. 리다이렉트처럼 잇따른 이동은 마지막 것만 보낸다.
  const pages = new Map<string, { url: string; at: number }>();
  const pageTimers = new Map<string, NodeJS.Timeout>();
  const onNavigate = (workspaceId: string, url: string) => {
    clearTimeout(pageTimers.get(workspaceId));
    const page = { url, at: Date.now() };
    pages.set(workspaceId, page);
    pageTimers.set(workspaceId, setTimeout(() => show({ workspaceId, page }), 300));
  };

  // 네이티브 탭 프록시도 처음 쓸 때 띄운다.
  let native: Promise<Native> | null = null;
  const getNative = () =>
    (native ??= startNative(
      dir,
      (workspaceId, blankUrl) => show({ workspaceId, blankUrl }),
      (workspaceId, ignoreCache) => {
        if (!listeners.size) return false;
        show({ workspaceId, reload: ignoreCache ? "ignoreCache" : "normal" });
        return true;
      },
      onNavigate,
    ).catch((error: unknown) => {
      // 기동 실패(포트 점유 등)를 붙들고 있지 않고 다음 호출에서 다시 띄운다.
      native = null;
      throw error;
    }));
  /** Paseo 앱이 디버깅 포트로 떠 있으면 그 워크스페이스의 agent-browser 설정(AGENT_BROWSER_CONFIG)을 돌려준다. */
  const nativeEnv = async (workspaceId: string): Promise<Record<string, string> | undefined> => {
    if (!(await nativeAvailable())) return undefined;
    try {
      return { AGENT_BROWSER_CONFIG: (await getNative()).configFor(workspaceId, workspaceSession(workspaceId)) };
    } catch (error) {
      // 프록시를 못 띄워도 세션 열기는 막지 않는다(스트림 뷰어로 돌아간다).
      console.error("[ab-browser] 네이티브 탭 프록시를 띄우지 못했습니다", error instanceof Error ? error.message : error);
      return undefined;
    }
  };

  server.handle(waitPort, async ({ port }) => {
    const until = Date.now() + 20_000;
    while (!(await portOpen(port))) {
      if (Date.now() > until) return { open: false };
      await new Promise((r) => setTimeout(r, 500));
    }
    return { open: true };
  });

  server.handle(nativeInfo, async ({ workspaceId }) => {
    if (!(await nativeAvailable())) return { available: false, needsPort: WINDOWS || undefined, page: pages.get(workspaceId) };
    const n = await getNative();
    return { available: true, blankUrl: n.blankUrl, page: pages.get(workspaceId), tab: await n.pageOf(workspaceId) };
  });
  server.handle(nativeDevtools, async ({ workspaceId }) => {
    const n = await getNative();
    return { url: n.devtoolsUrl(await n.targetFor(workspaceId)) };
  });
  server.handle(nativeAttached, async (report) => ({ target: await (await getNative()).attached(report) }));
  server.handle(componentOptionsRpc, async ({ workspaceId, names }, { paseo }) => {
    const dir = (await paseo.workspaces.ref(workspaceId).refresh())?.workspaceDirectory;
    // 한 컴포넌트에 0.4초쯤 걸려 동시에 읽고, 안쪽 컴포넌트부터 고른다.
    const found = await Promise.all((dir ? names : []).map(async (name) => ({ name, options: await componentOptions(join(paseoHome(server), "config.json"), dir!, name) })));
    return found.find((c) => c.options.some((o) => o.values.length)) ?? { options: [] };
  });
  server.handle(pageIconsRpc, async ({ workspaceId }, { paseo }) => {
    const dir = (await paseo.workspaces.ref(workspaceId).refresh())?.workspaceDirectory;
    return { icons: dir ? await pageIcons(dir) : [] };
  });
  server.handle(screenEditedRpc, async ({ workspaceId, since, url }, { paseo }) => {
    const dir = (await paseo.workspaces.ref(workspaceId).refresh())?.workspaceDirectory;
    return { edited: !!dir && (await screenEdited(dir, since, url)) };
  });
  // 휴대폰 앱의 브라우저 탭: 화면을 그림으로 보고, 누른 요소에 대한 요청을 세션에 보낸다.
  // 휴대폰 화면은 이 오류를 맥 이야기로 바꿔 보이므로 Windows 에서는 여기서 먼저 바꾼다.
  const fromPhone = <T>(work: Promise<T>) =>
    WINDOWS ? work.catch((e: unknown) => Promise.reject(e instanceof Error && e.message.startsWith("CDP 연결") ? new Error("컴퓨터의 브라우저 탭에 닿지 못했습니다. 컴퓨터에서 Paseo 앱이 켜져 있는지 봐 주세요.") : e)) : work;
  const pageUrl = async (workspaceId: string) => {
    if (WINDOWS && !(await nativeAvailable())) throw new Error("컴퓨터의 Paseo 앱이 디버깅 포트 없이 떠 있습니다. 컴퓨터에서 이 탭을 열면 포트를 여는 방법이 나옵니다.");
    return `ws://${UPSTREAM}/devtools/page/${await (await getNative()).targetFor(workspaceId)}`;
  };
  server.handle(phoneShotRpc, async ({ workspaceId, width, reload }) => fromPhone(phoneShot(workspaceId, await pageUrl(workspaceId), width, reload)));
  server.handle(phonePickRpc, async ({ workspaceId, ...at }) => ({ picked: await fromPhone(phonePick(workspaceId, await pageUrl(workspaceId), at)) }));
  server.handle(phoneSend, async ({ agentId, detail, note }, { paseo }) => {
    if (!detail) return await paseo.agents.ref(agentId).send(note, { activeTurnBehavior: "queue" }), { ok: true };
    const item = elementItemOf(detail, note, 1);
    await paseo.agents.ref(agentId).send(note, {
      activeTurnBehavior: "queue",
      attachments: [{ type: "text", mimeType: "text/plain", title: `${item.identifier} ${item.title}`, text: item.text, externalResource: { provider: "ab-browser", providerLabel: elementSource.title, resourceType: item.resourceType, id: item.id, identifier: item.identifier, title: item.title, url: item.url } }],
    });
    return { ok: true };
  });
  server.handle(recordMotion, async ({ workspaceId, run }) => {
    if (run === "stop") return { frames: stopRecording(workspaceId) };
    await startRecording(workspaceId, await (await getNative()).targetFor(workspaceId));
    return { frames: [] };
  });
  server.handle(nativeMedia, async ({ workspaceId, scheme, page }) => {
    await (await getNative()).setMedia(workspaceId, scheme, page);
    return { ok: true };
  });
  server.handle(nativeDevice, async ({ workspaceId, device, page }) => {
    await (await getNative()).setDevice(workspaceId, device, page);
    return { ok: true };
  });

  // 요소 선택으로 고른 요소를 최근 20개까지 기억해 작성창 첨부 메뉴에서 다시 고르게 한다(재시작하면 비워진다).
  const recent: ElementItem[] = [];
  server.handle(recordElement, ({ item }) => {
    recent.unshift(item);
    recent.splice(20);
    return { ok: true };
  });
  server.handle(searchElements, ({ query }) => {
    const q = query.trim().toLowerCase();
    return { items: recent.filter((i) => !q || i.text.toLowerCase().includes(q)) };
  });

  writePageJs(join(dir, "page-js"));
  // 사용자 탭과 따로 띄울 때 --config 로 주는 파일. 없으면 agent-browser 가 실패하는데, Windows 에는 이 파일을 만드는 곳이 없다.
  const config = join(HOME, ".agent-browser", "config.json");
  if (WINDOWS && !existsSync(config)) {
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, "{}\n");
  }
  const tool = browserTool((workspaceId) => show({ workspaceId }), nativeEnv);
  const looks = createLooks(join(dir, "looks"), (workspaceId, now) => show({ workspaceId, look: { now } }), (workspaceId) => show({ workspaceId }), nativeEnv);
  server.handle(pickLook, async ({ workspaceId, id, index, note }, { paseo }) => {
    if (index === null) looks.end(workspaceId, id);
    else await looks.pick(paseo, workspaceId, id, index, note);
    return { ok: true };
  });
  server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
    await looks.onTurn(paseo, agent.workspaceId, agent.id, turnId, Date.now()).catch((error: unknown) => console.error("[ab-browser] 시안 걷기 실패", error instanceof Error ? error.message : error));
  });

  // 워크스페이스가 있는 세션은 agent-browser 기본 세션을 워크스페이스 세션으로 잡아, Bash 의 agent-browser(하위 에이전트 포함)도
  // 사용자가 보는 탭과 같은 브라우저를 쓰게 한다. 네이티브 탭이면 설정 파일로 프록시에 붙게 한다.
  server.addHook("agent.open.before", async ({ request }) => {
    if (!request.workspaceId || request.purpose === "history") return undefined;
    return {
      ...request,
      env: { ...request.env, AGENT_BROWSER_SESSION: workspaceSession(request.workspaceId), ...(await nativeEnv(request.workspaceId)) },
      tools: [...request.tools, tool, looks.tool],
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), BROWSER_PROMPT],
    };
  });
  // 보관된 워크스페이스의 숨은 webview 를 없앤다. 앱은 보관된 워크스페이스의 탭을 읽을 수 없어 여기서 알린다.
  server.addHook("workspace.archive.after", async ({ workspace }) => show({ workspaceId: workspace.id, archived: true }));
  return () => {
    for (const timer of pageTimers.values()) clearTimeout(timer);
    void viewer?.then((v) => v.close(), () => {});
    void native?.then((n) => n.close(), () => {});
  };
}
