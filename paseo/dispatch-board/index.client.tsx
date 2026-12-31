import { openExternalUrl, type PluginButtonRegistration, type PluginClientContext } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { Platform } from "react-native";
import { AutoResumePill } from "./client/auto-resume";
import { AutomationsScreen } from "./client/automations";
import { BrowserPanel, browserIdentity, browserParams, requestBrowserLaunch } from "./client/browser";
import { registerAnswerMessage } from "./client/answer-message";
import { registerCardMessage } from "./client/card-message";
import { addHeaderItem } from "./client/compact-nav";
import { whileShown } from "./client/core/pinned-host";
import { orderHeaderButtons } from "./client/header-buttons";
import { registerHostSwitch } from "./client/host-switch";
import { startCompactNav } from "./client/nav-tiles";
import { ChatFooter } from "./client/chat-footer";
import { registerQuestionAnswers } from "./client/question-answer";
import { startQuestionKeys } from "./client/question-keys";
import { registerUiDiff } from "./client/ui-diff";
import { registerHtmlFile } from "./client/html-file";
import { registerDesignPick } from "./client/design-pick";
import { registerAskForm } from "./client/ask-form";
import { registerPlayground } from "./client/playground";
import { EditApprovalFooter } from "./client/edit-approval";
import { MenuPill } from "./client/composer-menu";
import { SuggestDonePill } from "./client/suggest-done";
import { KeepGoingPill, registerKeepGoingLine } from "./client/keep-going";
import { registerAskDock, registerLeftPill } from "./client/ask-dock";
import { registerParentChat } from "./client/parent-chat";
import { startActivity, startFileChanges, subscribeKept } from "./client/data";
import { startAttentionSound, startSeenReport } from "./client/attention-sound";
import { startImageNav } from "./client/image-nav";
import { DeskCount, DeskItem, registerDesk } from "./client/desk";
import { registerNextTurn } from "./client/next-turn";
import { AsksPill } from "./client/asks";
import { FinishPill, registerFinish } from "./client/finish";
import { startImageBlobKeep } from "./client/image-blob-keep";
import { DeployMark, DeployStatusItem, DeployStatusScreen } from "./client/deploy-status";
import { extensions } from "./client/extensions";
import { usageReviewScreen } from "./client/review";
import { startRemoteProbe } from "./client/loopback";
import { PrPill, registerPrButtons, setLinked } from "./client/pr-header";
import { setScreenOpener } from "./client/screens";
import { startSidebarSync } from "./client/sidebar-sync";
import { AutomationsItem, ProjectsItem, RoutineBoardItem, WorkBoardItem, WorkspaceBadges } from "./client/sidebar";
import { ProjectsScreen } from "./client/projects";
import { RoutineBoard } from "./client/routine-board";
import { WorkSidebar } from "./client/work-sidebar";
import { NavMoreItem, NewSessionItem } from "./client/nav-launch";
import { DOCK_PREFIX, isMacWeb, onAppServersRequest, reportUse, startBaseTransitions, startDeskFill, startQueueFlush, startQuoteButton, startQuestionFormFocusInset, startSidebarHeaderCap, startTerminalToExplorer } from "./client/web";
import { copyText } from "@getpaseo/plugin/client/ui";
import { addQuote } from "./client/quote-dock";
import { focusDock } from "./client/ask-place";
import { quoteIntoAsk } from "./client/ask-state";
import { ComposerMarker, composerByKey } from "./client/composer-marker";
import { bindBrowserClient, openInAbBrowser } from "./client/session";
import { SessionAttachWatch } from "./client/session-attach";
import { StoryPill } from "./client/story";
import { startLoopbackLinks } from "./client/web-links";
import { setCardBadges, WorkBoard } from "./client/work-board";
import { addCard, archiveSession, browserOpenRequests, completeWork, quoteSource, sessionSource } from "./shared/contracts";
import { bindSessionAttach } from "./client/card-menu";

/** 「브라우저 열기」 창(앱 서버 켜기·바로가기)을 띄운다. */
function launchBrowser(client: PluginClientContext, workspaceId: string) {
  requestBrowserLaunch(workspaceId);
  client.workspaceLayout(workspaceId).open({ panelId: "browser" });
}

/** 워크스페이스마다 헤더에 「브라우저」 버튼을 단다. 헤더 버튼은 워크스페이스 단위로만 등록된다. */
function registerBrowserButtons(client: PluginClientContext) {
  const buttons = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();
  const register = (workspaceId: string) => {
    if (lifetime.signal.aborted || buttons.has(workspaceId)) return;
    buttons.set(
      workspaceId,
      client.addHeaderButton({
        id: "browser",
        workspaceId,
        button: {
          title: "브라우저 열기",
          icon: "Globe",
          label: "브라우저",
          behavior: {
            kind: "action",
            onPress: () => launchBrowser(client, workspaceId),
          },
        },
      }),
    );
  };
  void client.paseo.workspaces
    .list({ subscribe: {} })
    .then(({ entries, subscription }) => {
      for (const ws of entries) register(ws.id);
      if (lifetime.signal.aborted) {
        void subscription.release();
        return undefined;
      }
      lifetime.signal.addEventListener("abort", () => void subscription.release());
      subscription.subscribe({
        snapshot: (snapshot) => snapshot.entries.forEach((ws) => register(ws.id)),
        update: (message) => {
          if (message.type === "workspace_update" && message.payload.kind === "upsert") {
            register(message.payload.workspace.id);
          }
        },
      });
      return undefined;
    })
    .catch((error) => {
      if (!lifetime.signal.aborted) console.error("[dispatch-board] 워크스페이스 구독 실패", error);
    });
  return () => {
    lifetime.abort();
    for (const button of buttons.values()) button.remove();
    buttons.clear();
  };
}

/** 휴대폰 앱에는 주소가 없어 사용 기록(usage-log)이 이동을 모른다. 화면을 열 때 알린다. */
function visited(client: PluginClientContext): PluginClientContext["addScreen"] {
  if (Platform.OS === "web") return (screen) => client.addScreen(screen);
  return ({ Component, ...screen }) =>
    client.addScreen({
      ...screen,
      Component: (props) => {
        useEffect(() => (globalThis as { __paseoUsage?: { visit(path: string): () => void } }).__paseoUsage?.visit(`/h/-/plugin/dispatch-board/surface/${screen.id}`), []);
        return <Component {...props} />;
      },
    });
}

export default function contribute(client: PluginClientContext) {
  const removeHostSwitch = registerHostSwitch(client);
  const stop = whileShown(client, start);
  return () => {
    void stop();
    void removeHostSwitch();
  };
}

function start(client: PluginClientContext) {
  const [linked, ...others] = extensions.flatMap((extension) => extension.linked ?? []);
  if (others.length) throw new Error("세션에 이어진 것(linked)을 두는 확장이 둘 이상입니다");
  setLinked(linked);
  setCardBadges(extensions.flatMap((extension) => extension.CardBadge ?? []));
  const added = extensions.flatMap((extension) => extension.screens ?? []);
  const addScreen = visited(client);
  setScreenOpener((input) => client.openScreen(input));

  addScreen({ id: "work", title: "작업 보드", Component: WorkBoard });
  addScreen({ id: "automations", title: "자동 작업", Component: AutomationsScreen });
  addScreen({ id: "routines", title: "루틴 보드", Component: RoutineBoard });
  addScreen({ id: "projects", title: "프로젝트", Component: ProjectsScreen });
  addScreen({ id: "deploy", title: "배포 상태", Component: DeployStatusScreen });
  addScreen({ id: "usage-review", title: "Paseo 사용 리뷰", Component: usageReviewScreen.Screen });
  for (const { id, title, Screen } of added) addScreen({ id, title, Component: Screen });
  const open = (screenId: string) => () => client.openScreen({ screenId });
  const removeDesk = registerDesk(client, addScreen);
  // 등록한 순서가 사이드바의 기본 순서다. 확장의 항목은 after 로 정한 항목 뒤에 끼운다.
  type HeaderItem = [item: Parameters<typeof addHeaderItem>[1], nav?: Parameters<typeof addHeaderItem>[2]];
  const headerItems: HeaderItem[] = [
    [{ id: "desk", title: "내 차례", Component: DeskItem }, { label: "내 차례", icon: "Columns3", onPress: open("desk"), Badge: DeskCount }],
    // 「boards」 는 예전에 작업 보드·분배 보드를 함께 담던 항목 id 다. 사이드바 설정의 자리·켜짐을 이어받도록 작업 보드에 남긴다.
    [{ id: "boards", title: "작업 보드", Component: WorkBoardItem }, { label: "작업 보드", icon: "SquareKanban", onPress: open("work") }],
    [{ id: "routines", title: "루틴 보드", Component: RoutineBoardItem }, { label: "루틴 보드", icon: "CalendarClock", onPress: open("routines") }],
    [{ id: "automations", title: "자동 작업", Component: AutomationsItem }, { label: "자동 작업", icon: "Timer", onPress: open("automations") }],
    [{ id: "projects", title: "프로젝트", Component: ProjectsItem }, { label: "프로젝트", icon: "FolderKanban", onPress: open("projects") }],
    [{ id: "deploy", title: "배포", Component: DeployStatusItem }, { label: "배포", icon: "Rocket", onPress: open("deploy"), Badge: DeployMark }],
    [{ id: "usage-review", title: "Paseo 사용 리뷰", Component: usageReviewScreen.SidebarItem }, { label: "Paseo 사용 리뷰", icon: "MousePointerClick", onPress: open("usage-review") }],
    // 아래 두 항목은 작업 사이드바를 쓰는 동안에만 보인다(헤더 항목을 타일 한 줄로 접는다, web.ts launchCss).
    [{ id: "new-session", title: "새 세션", Component: NewSessionItem }],
    [{ id: "nav-more", title: "더보기", Component: NavMoreItem }],
  ];
  const placed = new Map<string, number>(); // after 마다 끼운 수. 같은 자리의 항목은 적은 차례로 놓는다.
  for (const { id, title, label, icon, Item, Badge, params, after = "usage-review" } of added) {
    const at = headerItems.findIndex(([item]) => item.id === after);
    if (at < 0) throw new Error(`확장 화면 ${id} 의 after(${after}) 헤더 항목이 없습니다`);
    const count = placed.get(after) ?? 0;
    placed.set(after, count + 1);
    headerItems.splice(at + 1 + count, 0, [{ id, title, Component: Item }, { label, icon, onPress: () => client.openScreen({ screenId: id, params: params?.() }), Badge }]);
  }
  const removeHeaderItems = headerItems.map(([item, nav]) => addHeaderItem(client, item, nav));
  client.addSidebarView({
    id: "dispatch",
    title: "작업 사이드바",
    description: "내 차례인 세션을 맨 위에 모으고, 줄을 펼쳐 그 자리에서 읽고 답합니다. 아래에는 최근 오간 세션이 고정됩니다.",
    Component: WorkSidebar,
  });
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    client.addWorkspaceRowBadgeItem({ id: "dispatch", title: "분배·dev 서버", icon: "ListChecks", Component: WorkspaceBadges });
  }
  client.addWorkspacePanel({ id: "browser", title: "브라우저 열기", icon: "Globe", params: browserParams, identity: browserIdentity, Component: BrowserPanel });
  const header = orderHeaderButtons(client);
  const removeButtons = registerBrowserButtons(header.client);
  const removePrButtons = registerPrButtons(header.client);
  registerLeftPill(client);
  client.addComposerPillItem({ id: "card-menu", title: "메뉴", Component: MenuPill });
  client.addComposerPillItem({ id: "asks", title: "부탁 목록", Component: AsksPill });
  client.addComposerPillItem({ id: "story", title: "지나온 일", Component: StoryPill });
  client.addComposerPillItem({ id: "pr", title: "PR", Component: PrPill });
  registerFinish(client);
  client.addComposerPillItem({ id: "finish", title: "마무리", Component: FinishPill });
  client.addComposerPillItem({ id: "suggest-done", title: "완료 제안", Component: SuggestDonePill });
  client.addComposerPillItem({ id: "keep-going", title: "정한 시각까지 계속", Component: KeepGoingPill });
  client.addComposerPillItem({ id: "auto-resume", title: "자동 이어하기", Component: AutoResumePill });
  client.addComposerPillItem({ id: "session-attach", title: "다른 세션 첨부", Component: SessionAttachWatch });
  const removeNextTurn = registerNextTurn(client);
  // 0.20.3 미만 앱에는 addChatFooterItem 이 없다.
  const removeChatFooter = client.addChatFooterItem ? client.addChatFooterItem({ id: "session-summary", Component: ChatFooter }) : () => {};
  // 하단 항목은 등록 순서대로 Paseo 승인 카드 위에 놓이므로, 좌우 비교 카드를 나중에 등록해 승인 카드 바로 위에 둔다.
  // 웹·데스크톱은 답할 판(ask-dock.tsx)이 승인 카드를 대신한다.
  const removeEditApproval = Platform.OS !== "web" && client.addChatFooterItem ? client.addChatFooterItem({ id: "edit-approval", Component: EditApprovalFooter }) : () => {};
  const stopQueueFlush = startQueueFlush();
  // 외부 기기에서 이 데몬 컴퓨터의 localhost 링크를 누르면 브라우저 패널로 연다(앱 안 브라우저는 호스트를 거쳐 localhost 그대로).
  const stopRemoteProbe = startRemoteProbe(client);
  const stopFileChanges = startFileChanges(client);
  const stopActivity = startActivity(client);
  // 브라우저로 여는 곳(바로가기·포트 버튼·대시보드·채팅 localhost 링크)은 ab-browser 탭으로 연다.
  const unbindBrowserClient = bindBrowserClient(client);
  // 지금 보고 있는 세션이 질문·권한 요청을 띄우면 알림음을 낸다(다른 화면이면 Paseo 알림이 소리를 낸다).
  const stopAttentionSound = startAttentionSound(client);
  const stopSeenReport = startSeenReport(client);
  const stopLoopbackLinks = startLoopbackLinks(({ url, remoteUrl, workspaceId }) => {
    if (!workspaceId) return void openExternalUrl(remoteUrl);
    // ab-browser 탭으로 연다(AGENTS.md: 내장 브라우저 탭은 쓰지 않음). 안 되면 앱 안 브라우저 탭.
    if (!openInAbBrowser({ url, workspaceId })) client.workspaceLayout(workspaceId).open({ panelId: "browser", params: { url } });
  });
  const stopAppServersRequest = onAppServersRequest((workspaceId) => {
    reportUse("dispatch-board", "app-servers-from-tab");
    launchBrowser(client, workspaceId);
  });
  // preview-sync 훅이 미리보기 서버를 띄우면 분배 세션 워크스페이스 오른쪽 칸에 연다(맥 앱만, 휴대폰은 알림만).
  const stopBrowserRequests = isMacWeb()
    ? subscribeKept(
        (onClosed) =>
          client.subscribe(
            browserOpenRequests,
            {},
            ({ url, workspaceId }) => {
              if (openInAbBrowser({ url, workspaceId })) return;
              try {
                client.workspaceLayout(workspaceId).open({ panelId: "browser", params: { url } });
              } catch (error) {
                console.warn("[dispatch-board] 미리보기 탭 열기 실패", error instanceof Error ? error.message : error);
              }
            },
            { onClosed },
          ),
        "브라우저 열기 요청",
      )
    : null;
  // 화면 전체 색·투명도 변화에 150ms 기본 전환을 건다.
  const stopTransitions = startBaseTransitions();
  // 사이드바 헤더 항목 줄은 사이드바 높이의 30% 까지만 차지하고 넘치면 스크롤한다.
  const stopSidebarHeaderCap = startSidebarHeaderCap();
  // 질문 폼 본문의 포커스 링이 잘리지 않게 안쪽으로 그린다.
  const stopQuestionFormFocus = startQuestionFormFocusInset();
  const stopDeskFill = startDeskFill();
  // 채팅 이미지 blob URL 이 쓰이는 중에 폐기돼 썸네일·확대 화면이 깨지는 앱 버그를 막는다.
  const stopImageBlobKeep = startImageBlobKeep();
  // 사이드바 배치를 이 호스트에 붙는 웹·데스크톱 앱끼리 맞춘다.
  const stopSidebarSync = startSidebarSync(client);
  // 휴대폰에서는 작업 사이드바가 헤더 항목을 타일로 대신 그린다.
  const stopCompactNav = startCompactNav(client);

  // 고른 글을 그 칸 작성창에 인용 첨부로 쌓는다(quote-dock.tsx). 답할 판을 펴 둔 세션이면 판의 답 칸에 적는다.
  client.addAttachmentSource(quoteSource);
  // 다른 세션을 id 로 적지 않고 골라 붙인다(작성창 + 메뉴, 사이드바 세션 메뉴의 「보던 대화에 붙이기」).
  client.addAttachmentSource(sessionSource);
  bindSessionAttach(client);
  // 분할 화면에서 포커스되지 않은 칸도 자기 칸 작성창을 쓰도록 작성창마다 표식을 넣는다.
  const stopComposerMarker = client.addComposerItem({ id: "composer-marker", Component: ComposerMarker });
  const stopQuote = startQuoteButton({
    onQuote: (text, { agentId, composerKey, dockAgentId }) => {
      if (dockAgentId && quoteIntoAsk(dockAgentId, text)) return focusDock(DOCK_PREFIX + dockAgentId);
      const composer =
        (agentId ? client.composers({ agentId })[0] : composerKey ? composerByKey(composerKey) : undefined) ?? client.composers({ focused: true })[0];
      if (composer) addQuote(composer, text);
    },
    onCopy: (text) => void copyText(text),
  });

  client.addCommandCenterItem({
    id: "open-work",
    title: "작업 보드 열기",
    icon: "SquareKanban",
    keywords: ["board", "kanban", "칸반", "보드", "대시보드"],
    context: "global",
    onSelect: ({ openScreen }) => openScreen({ screenId: "work" }),
  });
  // 0.21 미만 앱에는 sidebarView 가 없다.
  if (client.sidebarView) {
    client.addCommandCenterItem({
      id: "toggle-work-sidebar",
      title: "작업 사이드바 켜기/끄기",
      icon: "PanelLeft",
      keywords: ["sidebar", "사이드바", "상황판", "dispatch"],
      context: "global",
      onSelect: () => client.sidebarView.toggle("dispatch"),
    });
  }
  client.addCommandCenterItem({
    id: "open-projects",
    title: "프로젝트 관리 열기",
    icon: "FolderKanban",
    keywords: ["project", "프로젝트", "레포"],
    context: "global",
    onSelect: ({ openScreen }) => openScreen({ screenId: "projects" }),
  });
  client.addCommandCenterItem({
    id: "open-browser",
    title: "브라우저 열기",
    icon: "Globe",
    keywords: ["browser", "브라우저", "localhost"],
    context: "workspace",
    onSelect: ({ workspaceLayout, workspace }) => {
      requestBrowserLaunch(workspace.id);
      workspaceLayout.open({ panelId: "browser" });
    },
  });
  client.addCommandCenterItem({
    id: "archive-session",
    title: "세션 보관",
    icon: "Archive",
    keywords: ["archive", "보관"],
    context: "agent",
    // 탭 닫기 보관은 플러그인이 되살린다. 정말 보관할 때는 이 명령을 쓴다.
    onSelect: async ({ agent, rpc }) => {
      await rpc(archiveSession, { agentId: agent.id });
    },
  });
  client.addCommandCenterItem({
    id: "complete-work",
    title: "작업 완료하기",
    icon: "CircleCheckBig",
    keywords: ["complete", "done", "완료", "끝내기"],
    context: "agent",
    // 남은 변경이 있으면 멈춘다(그때는 카드 ⋯ 메뉴에서 확인 후 완료).
    onSelect: async ({ agent, rpc }) => {
      const result = await rpc(completeWork, { agentId: agent.id });
      if (result.needsConfirm) throw new Error(`${result.needsConfirm}. 작업 보드 카드 ⋯ 「작업 완료하기」에서 확인 후 완료하세요.`);
    },
  });
  client.addSlashCommand({
    name: "todo",
    description: "작업 보드 백로그에 카드 추가 (에이전트에게 보내지 않음)",
    argumentHint: "<할 일>",
    context: "workspace",
    async onSubmit({ args, rpc }) {
      reportUse("dispatch-board", "slash-todo");
      if (!args) throw new Error("추가할 내용을 /todo 뒤에 쓰세요.");
      await rpc(addCard, { title: args, column: "backlog" });
    },
  });
  client.addSlashCommand({
    name: "browser",
    description: "이 워크스페이스의 브라우저 바로가기 열기",
    argumentHint: "",
    context: "workspace",
    onSubmit: ({ workspaceLayout, workspace }) => {
      reportUse("dispatch-board", "slash-browser");
      requestBrowserLaunch(workspace.id);
      workspaceLayout.open({ panelId: "browser" });
    },
  });

  const removeCardMessage = registerCardMessage(client);
  const removeKeepGoingLine = registerKeepGoingLine(client);
  const removeAnswerMessage = registerAnswerMessage(client);
  const removeQuestionAnswers = registerQuestionAnswers(client);
  // 질문·승인·시안·폼에 작성창 자리에서 답한다.
  const removeAskDock = registerAskDock(client);
  const stopQuestionKeys = startQuestionKeys();
  const stopImageNav = startImageNav();
  const removeUiDiff = registerUiDiff(client);
  const removeHtmlFile = registerHtmlFile(client);
  const removeDesignPick = registerDesignPick(client);
  const removeAskForm = registerAskForm(client);
  const removePlayground = registerPlayground(client);
  const removeParentChat = registerParentChat(header.client);
  const stopTerminalToExplorer = startTerminalToExplorer();

  const stopExtensions = extensions.map((extension) => extension.start?.(client));

  return () => {
    for (const stop of stopExtensions) stop?.();
    stopAppServersRequest();
    stopActivity();
    stopFileChanges();
    unbindBrowserClient();
    stopAttentionSound();
    stopSeenReport();
    removeCardMessage();
    removeKeepGoingLine();
    removeQuestionAnswers();
    removeAnswerMessage();
    removeAskDock();
    stopQuestionKeys();
    stopImageNav();
    removeNextTurn();
    removeDesk();
    removeUiDiff();
    removeHtmlFile();
    removeDesignPick();
    removeAskForm();
    removePlayground();
    removeParentChat();
    stopTerminalToExplorer();
    removeButtons();
    removePrButtons();
    header.dispose();
    stopQueueFlush();
    stopRemoteProbe();
    stopLoopbackLinks();
    stopBrowserRequests?.();
    stopQuote();
    stopComposerMarker();
    stopTransitions();
    stopSidebarHeaderCap();
    stopQuestionFormFocus();
    stopDeskFill();
    stopImageBlobKeep();
    stopSidebarSync();
    stopCompactNav();
    for (const remove of removeHeaderItems) void remove();
    removeChatFooter();
    removeEditApproval();
  };
}
