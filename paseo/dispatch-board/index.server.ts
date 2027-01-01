import type { PluginServerContext } from "@getpaseo/plugin/server";
import { mkdirSync, watch } from "node:fs";
import { wantsTools } from "./server/core/assistant";
import type { PaseoApi } from "./server/paseo-api";
import { addCard, addSessionCard, setCardsDoneListener, attachFile, detachFile, moveCard, slimBoard, viewBoard, PARENT_METADATA_KEY, readAttachment, removeCard, setCardProject, setScheduledStart, updateCard } from "./server/board";
import { editRepoList, ensureOtherDir, listRepos, loadProjects, otherProject, resolveProject, saveProjects, withProjectPrompt } from "./server/projects";
import { forgetRead, markRead, noteTurnEnd, noteTurnStart, passQuietTurn } from "./server/compact-attention";
import { approveUiDiff, listUiDiffRuns, readUiDiff, readUiDiffImage, readUiDiffReport } from "./server/ui-diff";
import { approveUiDiff as approveUiDiffRpc, listUiDiffRuns as listUiDiffRunsRpc, readUiDiff as readUiDiffRpc, readUiDiffImage as readUiDiffImageRpc, readUiDiffReport as readUiDiffReportRpc } from "./shared/ui-diff";
import { appendHtmlCards, readHtmlFile } from "./server/html-file";
import { readHtmlFile as readHtmlFileRpc } from "./shared/html-file";
import { readDesign, submitDesignPick } from "./server/design-pick";
import { readDesign as readDesignRpc, submitDesignPick as submitDesignPickRpc } from "./shared/design-pick";
import { submitAskForm } from "./server/ask-form";
import { submitAskForm as submitAskFormRpc } from "./shared/ask-form";
import { readPlayground, sendPlayground } from "./server/playground";
import { readPlayground as readPlaygroundRpc, sendPlayground as sendPlaygroundRpc } from "./shared/playground";
import { answerQuestion, closeAskCard, dropAskCardOnUserTurn, getAskCard, keepLostQuestion, noteQuestion, noteQuestionClosed, openAskCard } from "./server/ask-dock";
import { answerQuestion as answerQuestionRpc, getAskCard as getAskCardRpc, setAskCardOpen } from "./shared/ask-dock";
import { getEditApprovals, respondEditApproval } from "./server/edit-approval";
import { asksGrew, asksTurnStart, finishAsks, judgeAsks, judgeRunning, listAsks, markAsk, stopAsks } from "./server/asks";
import { finishAsks as finishAsksRpc, listAsks as listAsksRpc, markAsk as markAskRpc } from "./shared/asks";
import { readStory, storyBody, storyGlance } from "./server/story";
import { setStoryTools } from "./server/story-lines";
import { getStory, getStoryBody, getStoryGlance } from "./shared/story";
import { getPrReach } from "./server/reach";
import { getPrReach as getPrReachRpc } from "./shared/reach";
import { finishSettings, getFinish } from "./shared/finish";
import { listAppServers, startAppServer, stopAppServer } from "./shared/app-servers";
import { getEditApprovals as getEditApprovalsRpc, respondEditApproval as respondEditApprovalRpc } from "./shared/edit-approval";
import { resumeOfflineSessions } from "./server/offline-resume";
import { budgetStopDir, resumeLimitedSessions, stopAutoResume, type ListedEntries } from "./server/auto-resume";
import { archiveWarnings, completeWork } from "./server/complete";
import { listAllAgents } from "./server/list-all";
import { turnItems, type TurnItem } from "./server/turn-rows";
import { listPlans } from "./server/plans";
import { listAutomations } from "./server/automations";
import { listRunCalendar } from "./server/run-calendar";
import { controlSchedule, inspectSchedule, listSchedules, readTranscript, updateSchedule, watchSchedules } from "./server/schedules";
import { agentPrompt, agentTools } from "./server/agent-tools";
import { extensions } from "./server/extensions";
import { agentGuide, openPaths } from "./server/paths";
import { usageReview } from "./server/review";
import { settings } from "./server/settings";
import { readSidebarLayout, writeSidebarLayout } from "./server/sidebar-layout";
import { getSidebarLayout, setSidebarLayout } from "./shared/sidebar-layout";
import { usageReviewRpcs } from "./shared/review";
import { stopLeftoverServers } from "./server/leftover-servers";
import { watchDisk } from "./server/disk";
import { removeLeftoverWorktrees } from "./server/leftover-worktrees";
import { getFinishInfo } from "./server/finish";
import { getAppServers, startApp, stopApp } from "./server/app-servers";
import { listDevServers } from "./server/ports";
import { serveTailscale, tailscaleStatus, unserveTailscale } from "./server/tailscale";
import { linkCreatedPrs, unlinkPr } from "./server/pr-link";
import {
  blockMirroredQuestion,
  flushInboxLater,
  notifyChildQuestion,
  notifySilentTurn,
  relayChildResolution,
  reportUserMessages,
} from "./server/child-relay";
import { adoptRoutine } from "./server/routine-adopt";
import { judgeLeftRoutines, judgeRoutine } from "./server/routine-result";
import { archiveOldRoutines, keepScheduleRunsOpen } from "./server/routine-retention";
import { onPaseoPr, onPollNeeded, onWebhookPr, pollOpenPrs, prStatusRpc, refetchRepo, workspacePrs } from "./server/prs";
import { forwardRepos, startPrWebhooks } from "./server/pr-webhook";
import { getDeployStatus, onDeployRepoChange, onDeployWorkflowRun, startDeployStatus } from "./server/deploy-status";
import { getDeployChanges } from "./server/deploy-changes";
import { getDeployChanges as getDeployChangesRpc, getDeployStatus as getDeployStatusRpc } from "./shared/deploy-status";
import { noteAttachingFrom, searchSessions } from "./server/session-ref";
import { archiveSession, forgetArchivedFill, listArchivedIds, listArchivedSessions, listBaseOptions, openSession, startCardSession, startDueCards, unarchiveSession } from "./server/sessions";
import { ARCHIVE_GRACE_MS, lightSyncTrusted, restoreIfTabClosed, syncBoard } from "./server/watch";
import { syncSecurityPrs } from "./server/security-prs";
import { notifyAgent, setNotifications } from "./server/notify";
import { ensureBoardWatch, notifyChange, onFileChange, watchBoardFiles } from "./server/file-changes";
import { watchLive } from "./server/live";
import { watchSubagents } from "./server/subagents";
import { getActivity, watchActivity } from "./server/activity";
import { getSubagents, watchSubagentRows } from "./server/subagent-rows";
import { listActivity } from "./shared/activity";
import { nextDueAt } from "./server/due";
import { onBrowserOpen, watchNotifyInbox } from "./server/notify-inbox";
import { worktreeSandbox } from "./server/sandbox";
import { fiveHourReset } from "./server/usage-reset";
import { queueSessionMessage, resumeScheduledSessions, setScheduledResume } from "./server/scheduled-resume";
import { keepGoingTurnEnd, keepGoingTurnStart, setKeepGoing, tendKeepGoing } from "./server/keep-going";
import { latestModel, loadLatestModels } from "./server/latest-model";
import { setKeepGoingRpc } from "./shared/keep-going";
import { suggestDone } from "./server/suggest-done";
import { finishTurnWait, startTurnWait, writeProgress } from "./server/progress";
import {
  addCard as addCardRpc,
  archiveSession as archiveSessionRpc,
  clearAttention as clearAttentionRpc,
  markSeen as markSeenRpc,
  attachFile as attachFileRpc,
  detachFile as detachFileRpc,
  readAttachment as readAttachmentRpc,
  completeWork as completeWorkRpc,
  fileChanges,
  browserOpenRequests,
  unarchiveSession as unarchiveSessionRpc,
  browserSettings,
  getBoard as getBoardRpc,
  getPrStatus,
  isRoutineLabels,
  listArchivedSessions as listArchivedSessionsRpc,
  listArchivedIds as listArchivedIdsRpc,
  openSession as openSessionRpc,
  listBaseOptions as listBaseOptionsRpc,
  startCardSession as startCardSessionRpc,
  scheduleCardStart,
  getUsageReset,
  queueMessage,
  scheduleResume,
  listDevServers as listDevServersRpc,
  getTailscaleStatus,
  serveTailscale as serveTailscaleRpc,
  unserveTailscale as unserveTailscaleRpc,
  listPlans as listPlansRpc,
  listWorkspacePrs,
  unlinkPr as unlinkPrRpc,
  moveCard as moveCardRpc,
  listAutomations as listAutomationsRpc,
  listRunCalendar as listRunCalendarRpc,
  listSchedules as listSchedulesRpc,
  inspectSchedule as inspectScheduleRpc,
  updateSchedule as updateScheduleRpc,
  controlSchedule as controlScheduleRpc,
  readTranscript as readTranscriptRpc,
  getRemoteHost,
  removeCard as removeCardRpc,
  listUserProjects,
  openRepoProject,
  editRepoList as editRepoListRpc,
  prepareOtherDir,
  saveUserProjects,
  setCardProject as setCardProjectRpc,
  searchQuotes,
  attachingFrom,
  searchSessions as searchSessionsRpc,
  stopAutoResume as stopAutoResumeRpc,
  updateCard as updateCardRpc,
} from "./shared/contracts";

/** 가벼운 동기화를 믿는 동안에도 이만큼마다는 전체 동기화(보관 기록 포함)를 해 빠진 것을 맞추고 가벼운 경로를 계속 견준다. */
const FULL_SYNC_MS = 30 * 60_000;
/** 지난 동기화 때 가벼운 경로를 믿었는지(바뀔 때만 로그를 남긴다). */
let lastTrusted: boolean | null = null;
/** 세션 업데이트가 연달아 올 때 카드 동기화를 묶는 시간. */
const LIVE_SYNC_DEBOUNCE_MS = 500;
/** 세션 업데이트 구독에 실패했을 때 다시 걸기까지 기다리는 시간. */
const LIVE_RETRY_MS = 30_000;
/** 다음 예약 시각이 멀어도 이 시간 안에 한 번은 다시 계산한다(잠자기로 타이머가 밀리는 것 대비). */
const MAX_DUE_WAIT_MS = 30 * 60_000;
/**
 * 보안 패치 PR 을 다시 찾기까지의 간격. 새 Dependabot PR 은 웹훅 전달기가 없는 레포에서는 알림이 없어, 화면이 보드를 읽을 때
 * 마지막으로 찾은 지 이만큼 지났으면 찾는다(보는 사람이 없을 때는 묻지 않는다). 전달기가 붙은 레포는 PR 이 열릴 때 바로 찾는다.
 */
const SECURITY_PR_MS = 60 * 60_000;
/**
 * 웹훅 전달기가 붙지 않은 레포에서 Paseo 가 추적하지 않는 열린 PR 의 상태(머지·체크·리뷰) 점검 주기. GraphQL 한 번(요율 1점 안팎)으로
 * 묶어 읽어 시간당 약 720점으로 GitHub 한도(5,000점)에 여유가 있다. 그런 PR 이 없으면 묻지 않는다.
 */
const PR_POLL_MS = 5_000;

export default function contribute(server: PluginServerContext) {
  // 데이터 자리는 여기서 정해진다. 다른 것보다 먼저 부른다.
  openPaths(server);
  const [link, ...others] = extensions.flatMap((extension) => extension.linked ?? []);
  if (others.length) throw new Error("세션에 이어진 것(linked)을 두는 확장이 둘 이상입니다");
  setStoryTools(extensions.flatMap((extension) => extension.storyTool ?? []));
  const tools = agentTools(extensions.flatMap((extension) => extension.tools ?? []));
  const prompt = agentGuide().then((guide) => agentPrompt(extensions.flatMap((extension) => extension.prompt ?? []), guide));
  setNotifications(server.notifications);
  // 배경 작업이 쓰는 API. RPC 컨텍스트의 paseo 는 그 RPC 가 끝나면 못 쓰므로 server.paseo 를 쓴다.
  // 데몬이 뜨는 중에 세션 목록을 읽지 않게, 첫 훅·RPC 가 올 때(attach) 채운다.
  let api: PaseoApi | null = null;
  setCardsDoneListener((cards, board) => {
    const paseo = api;
    if (!paseo) return;
    // 확장이 바로 던져도 카드를 저장한 쪽과 다른 확장은 그대로 간다.
    for (const extension of extensions)
      void (async () => extension.onCardsDone?.(paseo, cards, board))().catch((error) => console.error("[dispatch-board] 확장의 카드 완료 처리 실패", error));
  });
  let stopLive: (() => void) | null = null;
  let stopSubagents: (() => void) | null = null;
  let stopActivity: (() => void) | null = null;
  /** 플러그인이 내려간 뒤에는 남은 비동기 작업이 타이머를 다시 걸지 않게 한다. */
  let disposed = false;
  let liveRetry: ReturnType<typeof setTimeout> | null = null;
  // 세션·워크스페이스 업데이트 스트림으로 화면 갱신과 카드 동기화를 이끈다(주기 점검 대신). 구독에 실패하면 잠시 뒤 다시 건다.
  const startLive = (paseo: PaseoApi) => {
    watchLive(paseo, (change) => {
      if (change.sessions) notifyChange("sessions");
      if (change.board) syncSoon();
      if (change.due) void checkDue();
    }, (event) => {
      // Paseo 가 알려 준 PR 변화로 다시 읽고, 머지·닫힘일 수 있어 카드도 맞춘다.
      void onPaseoPr(event)
        .then((refetched) => refetched && syncSoon())
        .catch((error) => console.error("[dispatch-board] PR 다시 읽기 실패", error instanceof Error ? error.message : error));
    }, markRead)
      .then((stop) => {
        if (disposed) return stop();
        stopLive = stop;
        // 구독이 걸리기 전의 변화는 알림이 오지 않으므로, 그 사이 화면이 읽은 것을 한 번 다시 읽게 한다.
        notifyChange("sessions");
      })
      .catch((error) => {
        console.error("[dispatch-board] 세션 업데이트 구독 실패, 다시 시도", error instanceof Error ? error.message : error);
        forgetArchivedFill();
        if (!disposed) liveRetry = setTimeout(() => startLive(paseo), LIVE_RETRY_MS);
      });
  };
  const attach = () => {
    if (api) return;
    const paseo = (api = server.paseo);
    startLive(paseo);
    const stopCount = watchSubagents(paseo);
    const stopRows = watchSubagentRows(paseo);
    stopSubagents = () => {
      stopCount();
      stopRows();
    };
    stopActivity = watchActivity(paseo, (id, turnId) => asksGrew(paseo, id, turnId));
    syncCards();
    void checkDue();
    void judgeLeftRoutines(paseo).then(() => notifyChange("sessions")).catch(logRoutine);
    stopLeftoversSoon(); // 플러그인이 내려간 사이 보관된 세션의 서버·워크트리.
  };
  let syncing = false;
  let syncAgain = false;
  /** 마지막 전체 동기화 시각. 0 이면 아직 없다(첫 동기화는 전체). */
  let lastFullSyncAt = 0;
  const syncCards = () => {
    if (!api || disposed) return;
    if (syncing) {
      syncAgain = true; // 도는 중에 생긴 변경은 끝난 뒤 한 번 더 맞춘다.
      return;
    }
    syncing = true;
    const paseo = api;
    // 기동 뒤 첫 동기화와 FULL_SYNC_MS 마다는 전체 동기화(그림자 비교 포함), 그 사이는 가벼운 경로를 믿을 수 있을 때만 가볍게 한다.
    const due = Date.now() - lastFullSyncAt >= FULL_SYNC_MS;
    lightSyncTrusted()
      .catch(() => false)
      .then((trusted) => {
        const light = trusted && !due;
        if (trusted !== lastTrusted) console.log(`[dispatch-board] 카드 동기화: ${trusted ? "가벼운 경로(30분마다 전체)" : "전체 경로"}`);
        lastTrusted = trusted;
        return syncBoard(paseo, light).then(() => {
          if (!light) lastFullSyncAt = Date.now();
        });
      })
      .catch((error) => console.error("[dispatch-board] 카드 동기화 실패", error instanceof Error ? error.message : error))
      .finally(() => {
        syncing = false;
        if (syncAgain) {
          syncAgain = false;
          syncCards();
        }
      });
  };
  /** 스트리밍처럼 연달아 오는 업데이트를 한 번의 카드 동기화로 묶는다. */
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  const syncSoon = () => {
    if (disposed) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncCards();
    }, LIVE_SYNC_DEBOUNCE_MS);
  };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** 보관된 세션이 남긴 서버를 끄고 하위 세션의 워크트리를 치운다. 여러 세션이 잇달아 보관되면 마지막 보관 뒤 한 번만 돈다. */
  let leftoverTimer: ReturnType<typeof setTimeout> | null = null;
  const stopLeftoversSoon = () => {
    if (disposed) return;
    if (leftoverTimer) clearTimeout(leftoverTimer);
    leftoverTimer = setTimeout(() => {
      leftoverTimer = null;
      const paseo = api;
      if (!paseo) return;
      // 남은 서버가 워크트리를 쓰고 있으면 치우지 못하므로 서버를 먼저 끈다.
      stopLeftoverServers(paseo)
        .catch((error) => console.error("[dispatch-board] 남은 서버 정리 실패", error instanceof Error ? error.message : error))
        .then(() => removeLeftoverWorktrees(paseo))
        .catch((error) => console.error("[dispatch-board] 남은 워크트리 정리 실패", error instanceof Error ? error.message : error));
    }, ARCHIVE_GRACE_MS + 5_000);
  };

  server.registerSettings(browserSettings);
  server.registerSettings(finishSettings);
  server.handle(listPlansRpc, () => {
    attach();
    ensureBoardWatch();
    return listPlans();
  });
  server.handle(getPrStatus, prStatusRpc);
  server.handle(listWorkspacePrs, (_input, { paseo }) => workspacePrs(paseo, link));
  server.handle(unlinkPrRpc, (input, { paseo }) => unlinkPr(paseo, input));
  server.handle(listDevServersRpc, listDevServers);
  server.handle(getFinish, ({ workspaceId }, { paseo }) => getFinishInfo(paseo, workspaceId));
  server.handle(listAppServers, ({ workspaceId }, { paseo }) => getAppServers(paseo, workspaceId));
  server.handle(startAppServer, (input, { paseo }) => startApp(paseo, input));
  server.handle(stopAppServer, (input, { paseo }) => stopApp(paseo, input));
  server.handle(getTailscaleStatus, tailscaleStatus);
  server.handle(serveTailscaleRpc, serveTailscale);
  server.handle(unserveTailscaleRpc, unserveTailscale);
  server.handle(getRemoteHost, () => ({ serverId: server.host.id, address: settings.remoteHost ?? null }));
  server.handle(usageReviewRpcs.getReview, () => usageReview.getReview());
  server.handle(usageReviewRpcs.setReviewDecision, (input, { paseo }) => usageReview.setReviewDecision(paseo, input));
  server.handle(usageReviewRpcs.addReviewComment, (input) => usageReview.addReviewComment(input));
  server.handle(listAutomationsRpc, () => listAutomations());
  server.handle(listRunCalendarRpc, (input, { paseo }) => listRunCalendar(paseo, input));
  server.handle(getSidebarLayout, () => readSidebarLayout());
  server.handle(setSidebarLayout, (input) => writeSidebarLayout(input));
  server.handle(getDeployStatusRpc, (input) => getDeployStatus(input));
  server.handle(getDeployChangesRpc, (input) => getDeployChanges(input));
  server.handle(listSchedulesRpc, (input, { paseo }) => listSchedules(paseo, input));
  server.handle(readTranscriptRpc, (input, { paseo }) => readTranscript(paseo, input));
  server.handle(inspectScheduleRpc, (input) => inspectSchedule(input));
  server.handle(updateScheduleRpc, (input, { paseo }) => updateSchedule(paseo, input));
  server.handle(controlScheduleRpc, (input) => controlSchedule(input));
  const stopFileWatch = watchBoardFiles();
  server.handle(fileChanges, async (_input, { push, signal }) => {
    const off = onFileChange((kind, keys) => void push({ kind, keys }).catch(() => {}));
    void push({ kind: "all" }).catch(() => {});
    // 핸들러가 끝나면 구독이 닫히므로 화면이 떠날 때까지 기다린다.
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    off();
  });
  server.handle(browserOpenRequests, async (_input, { push, signal }) => {
    const off = onBrowserOpen((request) => void push(request).catch(() => {}));
    if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    off();
  });
  const inbox = watchNotifyInbox().catch((error) => {
    console.error("[dispatch-board] 알림 폴더 감시 실패", error instanceof Error ? error.message : error);
    return () => {};
  });
  server.handle(getBoardRpc, async (input, { paseo }) => {
    attach();
    ensureBoardWatch();
    if (Date.now() - securityAt >= SECURITY_PR_MS) securityPrs();
    const board = await viewBoard(paseo);
    return input.full ? board : slimBoard(board);
  });
  server.handle(addCardRpc, (input, { paseo }) => addCard(paseo, input));
  server.handle(updateCardRpc, (input, { paseo }) => updateCard(paseo, input));
  server.handle(moveCardRpc, (input, { paseo }) => moveCard(paseo, input));
  server.handle(removeCardRpc, (input, { paseo }) => removeCard(paseo, input));
  server.handle(attachFileRpc, (input, { paseo }) => attachFile(paseo, input));
  server.handle(detachFileRpc, (input, { paseo }) => detachFile(paseo, input));
  server.handle(readAttachmentRpc, (input) => readAttachment(input));
  server.handle(readUiDiffRpc, (input) => readUiDiff(input));
  server.handle(readUiDiffImageRpc, (input) => readUiDiffImage(input));
  server.handle(readUiDiffReportRpc, (input) => readUiDiffReport(input));
  server.handle(approveUiDiffRpc, (input, { paseo }) => approveUiDiff(paseo, input));
  server.handle(readHtmlFileRpc, (input) => readHtmlFile(input));
  server.handle(readDesignRpc, (input) => readDesign(input));
  server.handle(submitDesignPickRpc, (input, { paseo }) => submitDesignPick(paseo, input));
  server.handle(submitAskFormRpc, (input, { paseo }) => submitAskForm(paseo, input));
  server.handle(readPlaygroundRpc, (input) => readPlayground(input));
  server.handle(sendPlaygroundRpc, (input, { paseo }) => sendPlayground(paseo, input));
  server.handle(getEditApprovalsRpc, (input, { paseo }) => getEditApprovals(paseo, input));
  server.handle(respondEditApprovalRpc, (input, { paseo }) => respondEditApproval(paseo, input));
  server.handle(answerQuestionRpc, (input, { paseo }) => answerQuestion(paseo, input));
  server.handle(getAskCardRpc, (input) => getAskCard(input));
  server.handle(getPrReachRpc, (input) => getPrReach(input));
  server.handle(getStoryGlance, (input) => storyGlance(input));
  server.handle(getStory, (input) => readStory(input));
  server.handle(getStoryBody, (input) => storyBody(input));
  server.handle(listAsksRpc, (input) => listAsks(input));
  server.handle(markAskRpc, (input) => markAsk(input));
  server.handle(finishAsksRpc, (input, { paseo }) => finishAsks(paseo, input));
  server.handle(setAskCardOpen, async ({ agentId, card, open }, { paseo }) => {
    await (open ? openAskCard(paseo, agentId, card) : closeAskCard(paseo, agentId, card.card.id));
    return { ok: true };
  });
  server.handle(listUiDiffRunsRpc, () => listUiDiffRuns());
  server.handle(listArchivedSessionsRpc, (_input, { paseo }) => listArchivedSessions(paseo));
  server.handle(listArchivedIdsRpc, (input, { paseo }) => {
    attach(); // 그 사이 보관된 세션을 세션 업데이트 구독으로 받아 적는다.
    return listArchivedIds(paseo, input);
  });
  server.handle(openSessionRpc, (input) => openSession(input));
  server.handle(startCardSessionRpc, (input, { paseo }) => startCardSession(paseo, input));
  server.handle(scheduleCardStart, (input, { paseo }) => {
    attach();
    return setScheduledStart(paseo, input);
  });
  server.handle(getUsageReset, () => fiveHourReset());
  server.handle(scheduleResume, (input, { paseo }) => {
    attach();
    return setScheduledResume(paseo, input);
  });
  server.handle(queueMessage, (input, { paseo }) => {
    attach();
    return queueSessionMessage(paseo, input);
  });
  server.handle(searchQuotes, () => ({ items: [] }));
  server.handle(searchSessionsRpc, (input, { paseo }) => searchSessions(paseo, input));
  server.handle(attachingFrom, noteAttachingFrom);
  server.handle(listBaseOptionsRpc, listBaseOptions);
  server.handle(completeWorkRpc, (input, { paseo }) => completeWork(paseo, input));
  server.handle(archiveSessionRpc, (input, { paseo }) => archiveSession(paseo, input));
  server.handle(unarchiveSessionRpc, (input, { paseo }) => unarchiveSession(paseo, input));
  server.handle(clearAttentionRpc, async ({ agentId }, { paseo }) => {
    await paseo.agents.ref(agentId).clearAttention();
    return { ok: true as const };
  });
  server.handle(markSeenRpc, ({ agentId }) => {
    markRead(agentId);
    return { ok: true as const };
  });
  server.handle(setKeepGoingRpc, (input, { paseo }) => (attach(), setKeepGoing(paseo, input)));
  server.handle(stopAutoResumeRpc, (input, { paseo }) => stopAutoResume(paseo, input));
  server.handle(listActivity, async () => ({ items: getActivity(), subagents: getSubagents() }));
  server.handle(listUserProjects, async (_input, { paseo }) => ({ projects: await loadProjects(), ...(await listRepos(paseo)), other: settings.otherProjectName, otherDir: otherProject().main }));
  server.handle(editRepoListRpc, async (input, { paseo }) => {
    await editRepoList(input);
    notifyChange("projects");
    return listRepos(paseo);
  });
  server.handle(openRepoProject, async (input, { paseo }) => ({ workspaceId: (await paseo.workspaces.open(input.path)).id }));
  server.handle(prepareOtherDir, async () => ({ path: await ensureOtherDir() }));
  server.handle(saveUserProjects, async (input) => {
    attach();
    const saved = await saveProjects(input.projects);
    syncCards(); // 세션 카드의 자동 프로젝트를 새 정의로 다시 맞춘다.
    return saved;
  });
  server.handle(setCardProjectRpc, async (input, { paseo }) => {
    attach();
    const board = await setCardProject(paseo, input);
    if (input.auto) syncCards();
    return board;
  });
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const next =
      (await withProjectPrompt(paseo, request).catch((error) => {
        console.error("[dispatch-board] 프로젝트 안내 추가 실패", error instanceof Error ? error.message : error);
        return undefined;
      })) ?? request;
    // 루틴·백그라운드 세션은 데이터 파일을 직접 다루는 자기 절차가 있으므로 화면 도구를 넣지 않는다.
    const withTools =
      !wantsTools(request)
        ? next
        : { ...next, tools: [...next.tools, ...tools], appendSystemPrompt: [...(next.appendSystemPrompt ?? []), await prompt] };
    const sandbox = await worktreeSandbox(withTools).catch(() => null);
    if (!sandbox) return withTools === request ? undefined : withTools;
    console.log(`[dispatch-board] 워크트리 샌드박스로 띄움: ${request.agentId} ${request.cwd}`);
    return { ...withTools, wrap: sandbox.wrap, appendSystemPrompt: [...(withTools.appendSystemPrompt ?? []), sandbox.prompt] };
  });

  // 앱·CLI·예약 작업·다른 세션 어디서 만들든 새 Claude 세션은 최신 모델로 연다. 이어 하는 세션은 이 훅을 거치지 않는다.
  const removeModel = server.addHook("agent.create.before", async ({ request }) => {
    const { config } = request;
    if (config.provider !== "claude" || !config.model) return;
    const model = latestModel(
      config.model,
      await loadLatestModels().catch((error) => {
        console.error("[dispatch-board] 최신 모델 읽기 실패", error instanceof Error ? error.message : error);
        return {};
      }),
    );
    if (model === config.model) return;
    console.log(`[dispatch-board] 새 세션 모델: ${config.model} → ${model}`);
    // 최신 Opus·Sonnet 은 Thinking 「Off」를 받지 않아 그대로 넘기면 세션이 열리지 않는다. 그 모델의 기본값으로 연다(Haiku 는 받는다).
    const dropOff = config.thinkingOptionId === "off" && !model.startsWith("claude-haiku-");
    const thinkingOptionId = dropOff ? undefined : config.thinkingOptionId;
    return { ...request, config: { ...config, model, thinkingOptionId } };
  });

  const removeCreate = server.addHook("workspace.create.after", async () => attach());
  const removeArchiveCheck = server.addHook("workspace.archive.before", async ({ workspace }, { paseo }) => ({
    warnings: await archiveWarnings(paseo, workspace.id).catch((error) => {
      console.error("[dispatch-board] 보관 전 카드 확인 실패", error instanceof Error ? error.message : error);
      return [];
    }),
  }));
  const removeAgent = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    if (agent.parentAgentId) {
      await paseo.agents
        .ref(agent.id)
        .setMetadata({ [PARENT_METADATA_KEY]: agent.parentAgentId })
        .catch((error) => console.error("[dispatch-board] 상위 세션 기록 실패", error instanceof Error ? error.message : error));
    }
    // 루틴 세션은 카드로 만들지 않는다. 훅 정보에는 라벨이 없어 한 번 읽어 본다.
    const labels = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent.labels;
    if (isRoutineLabels(labels)) return;
    const project = await loadProjects()
      .then((projects) => resolveProject(projects, agent.cwd))
      .catch(() => null);
    await addSessionCard(paseo, agent, project).catch((error) => console.error("[dispatch-board] 세션 카드 추가 실패", error));
  });
  const logRelay = (error: unknown) =>
    console.error("[dispatch-board] 하위 세션 중계 실패", error instanceof Error ? error.message : error);
  const logRoutine = (error: unknown) =>
    console.error("[dispatch-board] 루틴 결과 판정 실패", error instanceof Error ? error.message : error);
  const logProgress = (error: unknown) =>
    console.error("[dispatch-board] 진행 한 줄 쓰기 실패", error instanceof Error ? error.message : error);
  const logTurnWait = (error: unknown) =>
    console.error("[dispatch-board] 턴 끝 판정 쓰기 실패", error instanceof Error ? error.message : error);
  /** 사용자가 말을 건 루틴 세션을 작업 세션으로 바꾸고 카드를 만든다. */
  const adopt = (paseo: PaseoApi, agentId: string, turnId: string | null) =>
    adoptRoutine(paseo, agentId, turnId)
      .then((adopted) => {
        if (!adopted) return;
        notifyChange("sessions");
        syncCards();
      })
      .catch((error) => console.error("[dispatch-board] 루틴 세션을 작업 세션으로 바꾸기 실패", error instanceof Error ? error.message : error));
  const removeTurnStart = server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
    const startedAt = Date.now();
    noteTurnStart(paseo, agent.id, turnId);
    asksTurnStart(agent, turnId);
    void adopt(paseo, agent.id, turnId);
    // 바로 실패한 턴의 끝이 앞질러 오지 않게 기다리는 일보다 먼저 줄을 세운다.
    const kept = keepGoingTurnStart(paseo, agent, turnId).catch(logTurnWait);
    // 턴이 끝나 쉬는 순간의 카드 동기화가 판정 전에 「완료」로 옮기지 않게, 다른 일보다 먼저 적는다.
    await startTurnWait(paseo, agent, turnId).catch(logTurnWait);
    await kept;
    await reportUserMessages(paseo, agent, turnId, "start").catch(logRelay);
    await dropAskCardOnUserTurn(paseo, agent.id, turnId, startedAt).then(() => keepLostQuestion(paseo, agent.id, turnId, startedAt)).catch((error) => console.error("[dispatch-board] 답할 판 내리기 실패", error instanceof Error ? error.message : error));
  });
  const removePermission = server.addHook("agent.permission.after", async ({ agent, requestId, resolution }, { paseo }) => {
    notifyChange("sessions");
    notifyChange("attention", agent.id);
    noteQuestionClosed(agent.id, requestId, resolution);
    await relayChildResolution(paseo, agent, requestId, resolution).catch(logRelay);
  });
  const removeMirrorBlock = server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    // Paseo 는 이 훅의 결정을 기다렸다가 요청을 대기 목록에 올린다. 이 플러그인은 필수라 30초를 넘기거나 던지면 질문이 거부되므로,
    // 결정에 필요한 것만 짧게 기다린다.
    const mirrored = await blockMirroredQuestion(paseo, agent, request).catch((error) => (logRelay(error), undefined));
    if (mirrored) return mirrored;
    notifyChange("sessions");
    notifyChange("attention", agent.id);
    notifyChildQuestion(agent, request);
    if (request.name === "AskUserQuestion") {
      void noteQuestion(paseo, agent.id, request.id, request.input as Record<string, unknown> | undefined).catch((error) => console.error("[dispatch-board] 질문 기억 실패", error instanceof Error ? error.message : error));
      const questions = ((request.input as { questions?: { question?: string }[] } | undefined)?.questions ?? []).map((q) => q.question ?? "");
      // 답을 오래 기다릴 수 있으니 그때까지 끝낸 것을 목록에 적는다.
      judgeRunning(server.paseo, agent.id);
      // haiku 호출(2초 안팎)이 다른 훅 처리를 붙잡지 않게 기다리지 않는다.
      void writeProgress(paseo, agent, null, questions.join(" / ")).catch(logProgress);
    }
    return undefined;
  });
  const removeTurn = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    attach();
    asksTurnStart(agent, null);
    // 루틴 세션은 백그라운드로 돌아 실패해도 눈에 띄지 않으므로 따로 알린다.
    // 턴이 끝나면 답하지 않은 대기 요청도 사라진다.
    notifyChange("sessions");
    // compact 가 끝나 붙은 「확인 필요」 표시는 지운다(못 본 보고가 있으면 남긴다).
    void noteTurnEnd(paseo, agent.id, turnId, outcome.kind === "completed")
      .then((reported) => reported && notifyChange("turn-end", agent.id))
      .catch((error) => console.error("[dispatch-board] compact 표시 지우기 실패", error instanceof Error ? error.message : error));
    // 도는 중에 끼어든 말은 여기서 본다. 아래 루틴 판정·진행 한 줄·부탁 목록보다 먼저 정한다.
    await adopt(paseo, agent.id, turnId);
    if (outcome.kind === "failed") {
      const labels = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent.labels;
      if (isRoutineLabels(labels)) notifyAgent(agent.id, `루틴 실패: ${agent.title ?? agent.id}`, outcome.error.message, `routine-failed:${agent.id}`);
    }
    // 실행 중인 턴에 끼어든 메시지는 turn.before 가 못 본다.
    await reportUserMessages(paseo, agent, turnId, "end").catch(logRelay);
    flushInboxLater(paseo, agent, timers);
    // 이 턴의 기록은 긴 턴에서 크므로 한 번 읽어 HTML 카드와 PR 연결이 나눠 쓴다. 읽지 못했으면 PR 연결 때 다시 읽는다.
    const readItems = async () => (turnId ? turnItems(paseo, agent.id, turnId) : []);
    let items: TurnItem[] | null = null;
    // 답변에 적은 HTML 파일을 채팅 안 카드로 붙인다.
    await readItems().then((read) => appendHtmlCards(paseo, agent.id, (items = read))).catch((error) => console.error("[dispatch-board] HTML 카드 추가 실패", error instanceof Error ? error.message : error));
    await notifySilentTurn(paseo, agent, turnId, outcome).catch(logRelay);
    // 이 턴에 연 PR 이 라벨에 붙기 전에 판정 대기를 지우면, 앞서 머지된 PR 만 보고 「완료」로 옮겨 보관한다. 붙인 뒤에 지운다.
    const linking = Promise.resolve(items ?? readItems()).then((read) => linkCreatedPrs(paseo, agent.id, read)).catch((error) => {
      console.error("[dispatch-board] PR 라벨 연결 실패", error instanceof Error ? error.message : error);
      return false;
    });
    void (outcome.kind === "completed" ? writeProgress(paseo, agent, turnId) : Promise.resolve(null))
      .catch((error) => (logProgress(error), null))
      .then(async (verdict) => {
        await keepGoingTurnEnd(paseo, agent, turnId, outcome, verdict).catch(logTurnWait);
        await linking;
        // 사용자가 멈춘 세션은 스스로 이어 가지 않으므로 앞 판정의 「기다리는 중」을 지우되, 일이 끝난 것은 아니라 자동 「완료」는 미룬다.
        await finishTurnWait(paseo, agent, turnId, outcome.kind === "canceled" ? "stopped" : verdict);
        if (verdict?.quiet) await passQuietTurn(paseo, agent.id, turnId);
      })
      .catch(logTurnWait)
      // 턴 끝에 haiku 를 한꺼번에 띄우면 그때 뜨는 카드가 늦어져 앞 판정 뒤에 부른다.
      .then(() => judgeAsks(server.paseo, agent, turnId, outcome.kind === "completed" ? "end" : "stopped"))
      .catch((error) => console.error("[dispatch-board] 부탁 목록 쓰기 실패", error instanceof Error ? error.message : error))
      .then(() => suggestDone(server.paseo, agent))
      .catch((error) => console.error("[dispatch-board] 완료 제안 실패", error instanceof Error ? error.message : error));
    // 볼 것이 없는 루틴 결과는 「확인 필요」로 남기지 않는다.
    if (outcome.kind === "completed") void judgeRoutine(paseo, agent.id, turnId).then((judged) => judged && notifyChange("sessions")).catch(logRoutine);
    const linked = await linking;
    // PR 을 열었으면 다음 주기를 기다리지 않고 헤더 배지를 그리고 카드를 「검토」로 옮긴다.
    if (linked) {
      notifyChange("prs");
      syncCards();
    } else {
      // 이 턴에 확장이 세션에 이은 것(이슈 등)이 바뀌었을 수 있다.
      const labels = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent.labels;
      if (link?.keyOf(labels ?? {})) notifyChange("prs");
    }
  });
  const removeArchive = server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    attach();
    forgetRead(agent.id);
    notifyChange("sessions");
    await restoreIfTabClosed(paseo, agent).catch((error) =>
      console.error("[dispatch-board] 보관 되살리기 실패", error instanceof Error ? error.message : error),
    );
    syncCards();
    // 막 보관된 세션은 유예(ARCHIVE_GRACE_MS)가 지나야 「보관됨」으로 보므로 그때 한 번 더 맞춘다.
    const later = setTimeout(() => {
      timers.delete(later);
      syncCards();
    }, ARCHIVE_GRACE_MS + 5_000);
    timers.add(later);
    stopLeftoversSoon();
  });
  const removeWorkspaceArchive = server.addHook("workspace.archive.after", async () => {
    attach();
    stopLeftoversSoon();
  });
  // 예약 작업이 생기거나 바뀌면(파일 감시) 실행 뒤 자동 보관을 끈다. 14일 지난 루틴 세션 보관은 다음 할 일 시각 타이머(checkDue)가 맡는다.
  watchSchedules();
  let keepingRuns = false;
  let keepRunsAgain = false;
  const keepRuns = () => {
    if (keepingRuns) {
      keepRunsAgain = true;
      return;
    }
    keepingRuns = true;
    void keepScheduleRunsOpen().finally(() => {
      keepingRuns = false;
      if (keepRunsAgain && !disposed) {
        keepRunsAgain = false;
        keepRuns();
      }
    });
  };
  keepRuns();
  const offRoutines = onFileChange((kind) => kind === "routines" && keepRuns());
  // 열린 PR 의 레포는 GitHub 웹훅(gh webhook forward)으로 받아 바로 다시 읽고, 머지·닫힘이면 카드를 옮긴다.
  const logPr = (error: unknown) => console.error("[dispatch-board] PR 웹훅 처리 실패", error instanceof Error ? error.message : error);
  const stopWebhooks = startPrWebhooks({
    onPr: (url) => void onWebhookPr(url).then((moved) => moved && syncSoon()).catch(logPr),
    onConnect: (repo) => {
      void refetchRepo(repo).then((moved) => moved && syncSoon()).catch(logPr);
      // 끊긴 사이 놓친 배포 실행도 다시 읽는다.
      onDeployRepoChange(repo);
    },
    onDisconnect: () => pollPrs(),
    onDependabotPr: () => securityPrs(),
    onWorkflowRun: onDeployWorkflowRun,
  });
  // 배포 상태: 실행은 위 웹훅으로, 실제 버전은 배포 직후 자주·평소엔 가끔 읽는다.
  const stopDeployStatus = startDeployStatus();
  forwardRepos(settings.webhookRepos);
  // 이벤트로 받지 못하는 열린 PR(전달기가 없거나 끊긴 레포에서 Paseo 도 추적하지 않는 PR)이 있을 때만 주기적으로 묶어 읽는다.
  // 새 PR 이 보이거나 Paseo 추적이 풀리거나 전달기가 끊기면 다시 시작한다.
  let polling = false;
  let pollAgain = false;
  let prTimer: ReturnType<typeof setTimeout> | null = null;
  const pollPrs = () => {
    if (disposed) return;
    if (polling) {
      pollAgain = true;
      return;
    }
    if (prTimer) clearTimeout(prTimer);
    prTimer = null;
    polling = true;
    let pending = 1;
    pollOpenPrs()
      .then((result) => {
        pending = result.pending;
        // 머지·닫힘이 보이면 다음 주기를 기다리지 않고 카드를 옮긴다.
        if (result.changed > 0) void syncCards();
      })
      .catch((error) => console.error("[dispatch-board] PR 상태 점검 실패", error instanceof Error ? error.message : error))
      .finally(() => {
        polling = false;
        if (disposed) return;
        if (pollAgain) {
          pollAgain = false;
          pollPrs();
          // gh 가 실패한 계정은 pollOpenPrs 가 간격을 늘려 쉰다.
        } else if (pending > 0) prTimer = setTimeout(pollPrs, PR_POLL_MS);
      });
  };
  // 처음 화면을 열 때처럼 새 PR 이 한꺼번에 보이면 잠깐 모아 한 번만 점검한다.
  let pollSoon: ReturnType<typeof setTimeout> | null = null;
  onPollNeeded(() => {
    pollSoon ??= setTimeout(() => {
      pollSoon = null;
      pollPrs();
    }, 1_000);
  });
  // 카드 예약 시작·세션 작업 예약·자동 이어하기는 다음 할 일 시각에 맞춘 타이머로 돈다(분마다 점검하지 않는다).
  // 보드·세션이 바뀌면 일정이 바뀌었을 수 있어 다시 계산한다.
  let dueTimer: ReturnType<typeof setTimeout> | null = null;
  let checkingDue = false;
  let dueAgain = false;
  const logDue = (label: string) => (error: unknown) => console.error(`[dispatch-board] ${label} 실패`, error instanceof Error ? error.message : error);
  const checkDue = async () => {
    if (!api || disposed) return;
    if (checkingDue) {
      dueAgain = true;
      return;
    }
    checkingDue = true;
    const paseo = api;
    try {
      // 상태가 바뀔 때마다 돌므로 세션 목록은 한 번만 읽어 이어 쓴다. 앞 단계가 다룬 일이 있거나 실패했으면 다시 읽는다.
      let entries: ListedEntries | null = null;
      const listed = async () => (entries ??= (await listAllAgents(paseo)).entries);
      const touched = (label: string, work: Promise<boolean>) =>
        work.catch((error) => (logDue(label)(error), true)).then((changed) => {
          if (changed) entries = null;
        });
      await touched("자동 이어하기 점검", listed().then((list) => resumeLimitedSessions(paseo, list)));
      await touched("연결 복구 점검", listed().then((list) => resumeOfflineSessions(paseo, list)));
      await touched("예약 시작 점검", startDueCards(paseo));
      await touched("작업 예약 점검", listed().then((list) => resumeScheduledSessions(paseo, list)));
      await touched("정한 시각까지 계속 점검", listed().then((list) => tendKeepGoing(paseo, list)));
      const at = await listed()
        .then((list) => archiveOldRoutines(paseo, list))
        .then((left) => nextDueAt(left))
        .catch((error) => (logDue("루틴 보관·다음 예약 시각 계산")(error), Date.now() + MAX_DUE_WAIT_MS));
      if (dueTimer) clearTimeout(dueTimer);
      if (disposed) return;
      // 잠자기 등으로 타이머가 밀릴 수 있어 아무리 멀어도 MAX_DUE_WAIT_MS 안에 한 번은 다시 계산한다.
      dueTimer = at === null ? null : setTimeout(() => void checkDue(), Math.min(Math.max(at - Date.now(), 0), MAX_DUE_WAIT_MS));
    } finally {
      checkingDue = false;
      if (dueAgain) {
        dueAgain = false;
        void checkDue();
      }
    }
  };
  // 도구나 다른 창이 프로젝트를 고쳐도 세션 카드의 자동 프로젝트를 다시 맞춘다.
  const offProjects = onFileChange((kind) => kind === "projects" && syncSoon());
  const offBoardDue = onFileChange((kind) => kind === "board" && void checkDue());
  // 평일 주간 한도 훅이 세션을 멈추면 바로 자동 이어하기 예정으로 옮긴다.
  mkdirSync(budgetStopDir(), { recursive: true });
  const budgetStopWatch = watch(budgetStopDir(), () => void checkDue());
  // 폴더가 지워지거나 파일 핸들이 모자라 감시가 실패해도 데몬 예외로 번지지 않게 한다.
  budgetStopWatch.on("error", (error) => {
    console.error("[dispatch-board] 한도 멈춤 폴더 감시 실패", error.message);
    budgetStopWatch.close();
  });
  const stopDisk = watchDisk();
  let checkingSecurity = false;
  let securityAt = 0;
  const securityPrs = () => {
    if (!api || checkingSecurity) return;
    checkingSecurity = true;
    securityAt = Date.now();
    syncSecurityPrs(api)
      .catch((error) => console.error("[dispatch-board] 보안 패치 PR 점검 실패", error instanceof Error ? error.message : error))
      .finally(() => {
        checkingSecurity = false;
      });
  };

  const stopExtensions = extensions.map((extension) => extension.start?.(server));

  return () => {
    disposed = true;
    for (const stop of stopExtensions) stop?.();
    if (liveRetry) clearTimeout(liveRetry);
    stopLive?.();
    stopSubagents?.();
    stopActivity?.();
    stopAsks();
    setNotifications(null);
    setCardsDoneListener(null);
    stopFileWatch();
    void inbox.then((stop) => stop());
    offRoutines();
    if (syncTimer) clearTimeout(syncTimer);
    if (prTimer) clearTimeout(prTimer);
    if (pollSoon) clearTimeout(pollSoon);
    onPollNeeded(() => {});
    stopWebhooks();
    stopDeployStatus();
    if (dueTimer) clearTimeout(dueTimer);
    offProjects();
    offBoardDue();
    budgetStopWatch.close();
    removeArchive();
    removeWorkspaceArchive();
    stopDisk();
    if (leftoverTimer) clearTimeout(leftoverTimer);
    timers.forEach(clearTimeout);
    removeModel();
    removeCreate();
    removeArchiveCheck();
    removeAgent();
    removeTurn();
    removeOpen();
    removeTurnStart();
    removePermission();
    removeMirrorBlock();
  };
}
