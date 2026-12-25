import {
  t as tr,
  getLanguage,
  bindText,
  bindAttribute,
  textNode,
  onLanguageChange,
  translateKnown,
} from './i18n.js';
import { browserOperationErrorKey } from './browser-operation-error.js';
import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import { createConversationRenderer } from './conversation.js';
import { findLatestResumableId } from './response-status.js';
import { createContextDetails } from './context-details.js';
import { HISTORY_FIRST_PAGE_SIZE, historyPageUrl, fetchRecentHistory, prependHistoryPage } from './history-pages.js';
import { drawnScale } from './conversation-window.js';
import { reasoningMode } from './reasoning.js';
import { createModelAutosave, customFieldError } from './model-autosave.js';
import { createPresetCards, createPresetEditor } from './presets.js';
import { createSkillPicker, setupSkillsField, skillsLabel } from './skill-picker.js';
import { createSubagentSettings, paintThinking } from './subagent-settings.js';
import { createRemoteAccessSettings } from './remote-access.js';
import { createSettings } from './settings.js';
import { positionMenu } from './sidebar-menu.js';
import { categoryDrop, setupTagMenu, tagSettings } from './tags.js';
import { createLiveMessages, requestId } from './live-messages.js';
import { createGoalUI, renderGoalNotice } from './goal.js';
import { goalCommand } from './goal-command.js';
import { attachmentMessage, createImageComposer, renderImages } from './images.js';
import { createMcpSettings } from './mcp.js';
import { createProviderSettings } from './providers.js';
import { setupState, createSetupGate } from './setup-gate.js';
import { createBootstrapGuard } from './bootstrap-sequence.js';
import { installNavigationGuard } from './navigation-guard.js';
import { createNavigationHistory } from './navigation-history.js';
import { createCommands } from './commands.js';
import {
  composerText,
  setComposerText,
  leadingCommand,
  leadingMentions,
  setLeadingCommand,
  selectComposerCommand,
  insertComposerReference,
  createComposer,
  setComposerSending,
} from './composer.js';
import { renderFooterQuotas, refreshFooterQuotas } from './quota.js';
import { createInspector, renderComposerGauge } from './inspector.js';
import { fileLinkRenderer, bindFileLinks, createReferenceChecker } from './file-links.js';
import { fetchFilePreviewSettings, onAllowOutsidePreviewChange } from './file-preview-settings.js';
import { createSessionActivity } from './session-activity.js';
import { parseAgentEnvelope } from './agent-messages.js';
import { parseSkillBlocks, readableCopyText } from './skill-blocks.js';
import { applyRuntimeStatus, noteActivity } from './runtime-status.js';
import { enhanceCodeBlocks } from './code-highlight.js';
import { createProjectSorting } from './project-sorting.js';
import { createSessionSorting } from './session-sorting.js';
import { createSessionWheel } from './session-wheel.js';
import {
  createProjectNavigation,
  conversationActivity,
  hasPendingQuestion,
  projectFolderColor,
  sessionOriginDevice,
} from './project-navigation.js';
import { createKnowledgeBrowser } from './knowledge.js';
import { createPerformance } from './performance.js';
import { installConversationFind } from './conversation-find.js';
import { createMediaPanel } from './media-panel.js';
import { createChatMedia } from './media-chat.js';
import { voteButtons } from './votes.js';
import { createProjectArchives } from './project-archives.js';
import { createWorktreesUI } from './worktrees.js';
import { createRoadmap } from './roadmap.js';
import { createDocking } from './docking.js';
import { createCanvas, withCanvas } from './canvas.js';
import { createExplorer } from './explorer.js';
import { clonePanelScope } from './panel-scope.js';
import { createToolViews, captureToolTarget, freeSession, isFreeBrowser, resolveToolTarget, sameToolContext } from './tool-views.js';
import {
  TOOL_KINDS,
  MAX_CONVERSATIONS,
  isConversationPanel,
  toolKindOf,
  groupsOf,
} from './docking-layout.js';
import { createConversationViews, PRIMARY_VIEW_ID, originSessionId } from './conversation-views.js';
import { createConversationPicker } from './conversation-picker.js';
import { bindInlineImages } from './inline-images.js';
import { createPasskeySettings } from './passkeys.js';
import { createVoiceUI } from './voice.js';
import { createQuestions } from './questions.js';
import { createComputerUse } from './computer-use.js';
import { createBrowserPanels, endBrowser, paintBrowserOption, renderBrowserTool, showsPages } from './browser.js';
import { createPushSettings } from './push.js';
import {
  initSyncMonitor,
  subscribeSync,
  getSyncSnapshot,
  refreshSyncNow,
  patchSyncSession,
} from './sync-settings.js';
import {
  isDesktopComponentsAvailable,
  isNewComponentsBridgeAvailable,
  openDesktopComponents,
} from './desktop-components-action.js';
import { needsComponentsUpdate, readComponentsStatus } from './desktop-components.js';
// Browsers only have it on HTTPS or on this PC: a device can come by plain HTTP.
crypto.randomUUID ||= requestId;
// Internal Back/Forward: meaningful pushState/replaceState + popstate, no dummy traps.
// Guard routes Backspace-outside-text, Alt+Left/Right, BrowserBack/Fwd, mouse 3/4 internally.
const navHistory = createNavigationHistory({ max: 50 });
let historyBootDone = false;
let historyNavSilence = false;
let historyTargetViewId = null;
function updateHistoryButtons() {
  try {
    const back = $('nav-back');
    const fwd = $('nav-forward');
    if (back) back.disabled = !navHistory.canBack();
    if (fwd) fwd.disabled = !navHistory.canForward();
  } catch {}
}
function currentHistoryEntry() {
  try {
    const view = convViews?.focused?.() || null;
    const scrollTop = view ? Math.max(0, Number(view.scrollTop) || 0) : 0;
    const follow = view ? view.follow !== false : true;
    if (view?.sessionId) {
      return { kind: 'session', sessionId: view.sessionId, projectCwd: view.projectCwd || state.projectCwd, viewId: view.id, nonce: view.nonce || null, scrollTop, follow };
    }
    if (view?.viewRunId) {
      return { kind: 'run', runId: view.viewRunId, sessionId: view.sessionId || null, projectCwd: view.projectCwd || state.projectCwd, viewId: view.id, nonce: view.nonce || null, scrollTop, follow };
    }
    if (state.projectOverview) {
      return { kind: 'project', projectCwd: view?.projectCwd || state.projectCwd, viewId: view?.id || null, nonce: view?.nonce || null, scrollTop, follow };
    }
    return { kind: 'new', projectCwd: view?.projectCwd || state.projectCwd, viewId: view?.id || null, nonce: view?.nonce || null, scrollTop, follow };
  } catch {
    return null;
  }
}
function historyScroller(view) {
  return view?.id === PRIMARY_VIEW_ID || !dockingUI?.active ? $('conversation-scroll') : view?.shell?.scroller;
}
// Where the reader is: the anchor row counts more than the pixels, which only
// hold for the pages loaded so far. Null while the view is off screen.
function readingPosition(view) {
  const scroller = historyScroller(view);
  if (!scroller?.clientHeight) return null;
  const top = scroller.getBoundingClientRect().top;
  const row = !view.follow && [...scroller.querySelectorAll('[data-message-id]')]
    .find((el) => el.getBoundingClientRect().bottom > top + 1);
  return {
    scrollTop: Math.max(0, Number(view.scrollTop) || 0),
    follow: view.follow !== false,
    anchor: row ? { id: row.dataset.messageId, offset: (row.getBoundingClientRect().top - top) / drawnScale(scroller), depth: view.history.length } : null,
  };
}
// Loads older pages again until the anchor row can exist.
async function loadBackTo(view, reading, current) {
  while (!reading.follow && current() && view.history.length < reading.anchor?.depth && historyPageFor(view)?.meta?.hasBefore) {
    const count = view.history.length;
    await loadOlderViewHistory(view);
    if (view.history.length <= count) break;
  }
}
// Rows mounted above in the next frames replace estimated heights: hold the
// anchor in place meanwhile.
function alignReading(view, anchor, frames = 0) {
  const scroller = historyScroller(view);
  const row = [...(scroller?.querySelectorAll('[data-message-id]') || [])].find((el) => el.dataset.messageId === anchor.id);
  if (row) scroller.scrollTop += (row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / drawnScale(scroller) - anchor.offset;
  if (frames) requestAnimationFrame(() => alignReading(view, anchor, frames - 1));
}
function captureCurrentHistoryScroll() {
  try {
    convViews?.captureFocusedScroll?.();
    const view = convViews?.focused?.() || null;
    // Docking can notify focus again after hiding the previous panel.
    // Keep the last visible anchor rather than replacing it with a hidden one.
    const reading = view && readingPosition(view);
    if (reading) navHistory.currentScrollPatch(reading);
  } catch {}
}
function pushUserSelection() {
  if (!historyBootDone || historyNavSilence) return;
  try {
    const entry = currentHistoryEntry();
    if (!entry) return;
    navHistory.push(entry);
    updateHistoryButtons();
  } catch {}
}
function restoreHistoryScroll(entry, seq) {
  if (seq !== undefined && !navHistory.isCurrent(seq)) return;
  try {
    const view = convViews?.focused?.() || null;
    const top = Math.max(0, Number(entry?.scrollTop) || 0);
    const follow = entry?.follow !== false;
    if (view) {
      view.scrollTop = top;
      view.follow = follow;
      if (view.id === PRIMARY_VIEW_ID || !dockingUI?.active) {
        restoreHostScrollState({ top, follow });
      } else {
        try {
          if (view.shell?.scroller) view.shell.scroller.scrollTop = top;
        } catch {}
      }
    } else {
      restoreHostScrollState({ top, follow });
    }
  } catch {}
  updateHistoryButtons();
}
async function doHistoryNavigate(entry, seq) {
  function focusHistoryTarget(target) {
    if (dockingUI?.active) {
      const anchor = dockAnchor();
      if (!canShowDocked(target.id, anchor)) {
        toast(() => tr('navigation.limit_reached'), true);
        updateHistoryButtons();
        return false;
      }
      showDocked(target, anchor);
    } else {
      convViews.focusView(target.id, { reveal: true });
    }
    afterViewFocused();
    return true;
  }
  if (!entry) return false;
  if (!navHistory.isCurrent(seq)) return false;
  historyNavSilence = true;
  try {
    historyTargetViewId = entry.viewId || null;
  } catch {}
  let ok = false;
  try {
    if (entry.kind === 'session' && entry.sessionId) {
      let known = null;
      try { known = session(entry.sessionId); } catch { known = null; }
      const mounted = convViews?.bySession?.(entry.sessionId) || null;
      if (!known && !mounted) {
        toast(() => tr('navigation.target_missing'), true);
        updateHistoryButtons();
        return false;
      }
      ok = await viewsSelectSession(entry.sessionId, entry.projectCwd || undefined, { fromHistory: true, historyEntry: entry, historySeq: seq });
      // Scroll coordinates belong to the previously loaded range. On return
      // the short first page alone may clamp a detached reader to the bottom.
      const view = convViews?.focused();
      if (ok) await loadBackTo(view, entry, () => navHistory.isCurrent(seq) && view?.sessionId === entry.sessionId);
    } else if (entry.kind === 'run' && entry.runId) {
      const run = state.runs.get(entry.runId) || null;
      const mounted = convViews?.byRun?.(entry.runId) || null;
      if (!run && !mounted) {
        toast(() => tr('navigation.target_missing'), true);
        updateHistoryButtons();
        return false;
      }
      if (mounted && !run) {
        convViews.focusView(mounted.id, { reveal: true });
        afterViewFocused();
        ok = true;
      } else {
        ok = await viewsSelectRun(run, { fromHistory: true, historyEntry: entry, historySeq: seq });
      }
    } else if (entry.kind === 'project') {
      if (entry.viewId && convViews?.byId?.(entry.viewId)) {
        const target = convViews.byId(entry.viewId);
        if (!target.sessionId && !target.viewRunId && (!entry.projectCwd || (() => { try { return samePath(target.projectCwd, entry.projectCwd); } catch { return target.projectCwd === entry.projectCwd; } })())) {
          if (!focusHistoryTarget(target)) return false;
          ok = true;
        } else {
          selectProject(entry.projectCwd, { fromHistory: true, historyEntry: entry, historySeq: seq });
          ok = true;
        }
      } else {
        selectProject(entry.projectCwd, { fromHistory: true, historyEntry: entry, historySeq: seq });
        ok = true;
      }
    } else {
      // Classic reuses ONE primary view for every entry, so a viewId hit alone
      // proves nothing: only reuse a still-new view whose nonce still matches
      // the saved new-chat slot (otherwise the current session binding would
      // be focused and the unsent draft lost). Mismatch rebinds/creates with
      // the EXACT saved nonce (keepNonce) so the original draft slot returns.
      if (entry.viewId && convViews?.byId?.(entry.viewId)) {
        const target = convViews.byId(entry.viewId);
        const stillNew = !target.sessionId && !target.viewRunId;
        const nonceMatch = !entry.nonce || target.nonce === entry.nonce;
        if (stillNew && nonceMatch) {
          if (!focusHistoryTarget(target)) return false;
          ok = true;
        }
      }
      if (!ok) {
        if (dockingUI?.active) {
        saveDraft();
        const view = convViews.createView({ kind: 'new', sessionId: null, viewRunId: null, projectCwd: entry.projectCwd || state.projectCwd, execCwd: entry.projectCwd || state.projectCwd, nonce: entry.nonce || undefined });
        if (!view) {
          toast(() => tr('navigation.limit_reached'), true);
          updateHistoryButtons();
          return false;
        }
        dockingUI.openPanel(view.id, convViews.focused()?.shell?.root?.closest?.('[data-dock-group]')?.dataset?.dockGroup);
        convViews.focusView(view.id, { reveal: true });
        afterViewFocused();
        ok = true;
      } else {
        saveDraft();
        convViews.bindFocused({ kind: 'new', sessionId: null, viewRunId: null, projectCwd: entry.projectCwd || state.projectCwd, execCwd: entry.projectCwd || state.projectCwd, nonce: entry.nonce || undefined, keepNonce: true });
        afterViewFocused();
        ok = true;
      }
      }
    }
  } catch (error) {
    try { toast(translateKnown(error?.message || error), true); } catch {}
    ok = false;
  } finally {
    historyNavSilence = false;
    historyTargetViewId = null;
  }
  if (!navHistory.isCurrent(seq)) return false;
  restoreHistoryScroll(entry, seq);
  if (ok && entry.anchor && entry.kind === 'session') {
    // Virtual spacers are estimates. Once mounted, align the actual row, not
    // its estimated scroll coordinate. Never move a newer navigation.
    requestAnimationFrame(() => {
      const view = convViews?.focused();
      if (navHistory.isCurrent(seq) && view?.sessionId === entry.sessionId) alignReading(view, entry.anchor);
    });
  }
  try { closeSidebar(); } catch {}
  return ok;
}
function requestHistoryBack() {
  if (!navHistory.canBack()) return false;
  captureCurrentHistoryScroll();
  try {
    if (typeof history !== 'undefined' && typeof history.back === 'function' && navHistory.browserWired && typeof window !== 'undefined') {
      history.back();
      return true;
    }
  } catch {}
  const got = navHistory.beginBack();
  if (!got) return false;
  void doHistoryNavigate(got.entry, got.seq);
  return true;
}
function requestHistoryForward() {
  if (!navHistory.canForward()) return false;
  captureCurrentHistoryScroll();
  try {
    if (typeof history !== 'undefined' && typeof history.forward === 'function' && navHistory.browserWired && typeof window !== 'undefined') {
      history.forward();
      return true;
    }
  } catch {}
  const got = navHistory.beginForward();
  if (!got) return false;
  void doHistoryNavigate(got.entry, got.seq);
  return true;
}
installNavigationGuard(document, { onBack: () => requestHistoryBack(), onForward: () => requestHistoryForward() });
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('popstate', (event) => {
    try { captureCurrentHistoryScroll(); } catch {}
    let result = null;
    try { result = navHistory.handlePopState(event); } catch { result = null; }
    if (!result || !result.handled) return;
    if (result.reason === 'same') {
      updateHistoryButtons();
      return;
    }
    void doHistoryNavigate(result.entry, result.seq);
  });
}
let questionsUI;
let imageComposer;
let projectSorting;
let sessionSorting;
let projectNavigation;
const navigationRanks = { startup: new Map(), sent: new Map(), revision: 0 };
let navigationContext;
let sessionWheel;
let liveMessagesUI;
let commandsUI;
let inspectorUI;
let contextDetailsUI = null;
let roadmapUI;
let dockingUI;
let canvasUI = null;
let toolViews = null;
let convViews = null;
let presetCards = null, focusPresets = false;
let voiceUI = null;
// Goal commands sent to a run and not applied yet, by run id.
const goalPending = new Map();
const viewHistoryPages = new WeakMap();
const composerMetrics = new Map();
const inspectorRequests = new Map();
// Sub-agents by session, as last read for the context gauge or the Agents view.
const subagentCounts = new Map();
function metricsKey(cwd, sessionId) {
  return sessionId && cwd ? `${cwd}\0${sessionId}` : '';
}
// Share in-flight inspector reads with visible Session/Agents tools. The gauge
// retains numeric fields only, never agent previews, prompts or tool arguments.
function inspectorApi(url, options) {
  if (!url.startsWith('/api/inspector?')) return api(url, options);
  const params = new URL(url, location.href).searchParams;
  const key = metricsKey(params.get('cwd'), params.get('sessionId'));
  const run = runningForSession(params.get('sessionId'));
  const revision = `${run?.id || ''}:${run?.contextRevision || 0}`;
  const requestKey = `${key}\0${revision}`;
  if (inspectorRequests.has(requestKey)) return inspectorRequests.get(requestKey);
  // Share only reads of the same run/revision. A pre-event response must not
  // consume the event's refresh, even if it finishes during the debounce.
  // One closing tool must not abort the shared read needed by another pane.
  const pending = api(url).then((data) => {
    subagentCounts.set(params.get('sessionId'), data.session?.subagentCount || 0);
    const entry = composerMetrics.get(key);
    if (entry && run === runningForSession(params.get('sessionId')) &&
        revision === `${run?.id || ''}:${run?.contextRevision || 0}`) {
      entry.data = {
        contextUsage: data.contextUsage ?? data.session?.contextUsage,
        session: { lastRequestUsage: data.session?.lastRequestUsage },
      };
      entry.dataKey = revision;
      refreshComposerGauges();
    }
    return data;
  }).finally(() => inspectorRequests.delete(requestKey));
  inspectorRequests.set(requestKey, pending);
  return pending;
}
function lastRequestMetrics(view) {
  const run = view ? runForView(view) : activeRun();
  const messages = isRunning(run) ? [...(run.base || []), ...(run.messages || [])] : view?.history || state.history;
  const last = messages.findLast((message) => message.role === 'assistant' && message.usage &&
    !message.streaming && !['error', 'aborted'].includes(message.stopReason));
  // Compaction invalidates the previous request size until a new response lands.
  const compact = messages.findLastIndex((message) => message.customType === 'compaction');
  if (!last || messages.indexOf(last) < compact) return null;
  const own = last.ownUsage ?? last.usage;
  const fields = ['input', 'output', 'cacheRead', 'cacheWrite'];
  if (!fields.every((key) => Number.isFinite(own[key] ?? 0) && (own[key] ?? 0) >= 0)) return null;
  // Native calculateContextTokens uses these four buckets. This idle snapshot
  // intentionally omits trailing-message estimates and is labelled not live.
  const tokens = fields.reduce((sum, key) => sum + (own[key] || 0), 0);
  const model = state.models.find((item) => item.id === [last.provider, last.model].filter(Boolean).join('/') || item.id === last.model);
  if (!model?.contextWindow || !tokens) return null;
  const prompt = (own.input || 0) + (own.cacheRead || 0) + (own.cacheWrite || 0);
  return {
    contextUsage: { tokens, contextWindow: model.contextWindow, percent: tokens / model.contextWindow * 100 },
    lastRequest: true,
    session: { lastRequestUsage: {
      input: own.input || 0, output: own.output || 0,
      cacheRead: own.cacheRead || 0, cacheWrite: own.cacheWrite || 0,
      cacheHitRatio: prompt ? (own.cacheRead || 0) / prompt : null,
    } },
  };
}
// Event-driven: assistant completion, compaction/done, view changes and load.
// Idle views use their last OWN request and catalog window, with no network.
function actionMessages(view) {
  if (!view) return activeMessages();
  const run = runForView(view);
  return run?.initialized ? [...(run.base || []), ...(run.messages || [])] : view.history || [];
}
function captureConversationAction(view = convViews?.focused() || null) {
  const owner = view || state;
  return {
    view, token: view ? view.token : state.requestId,
    sessionId: owner.sessionId,
    cwd: owner.execCwd || owner.projectCwd,
  };
}
function conversationActionBlocked(action) {
  const { view, token, sessionId, cwd } = action;
  const owner = view || state;
  if ((view && convViews?.byId(view.id) !== view) ||
      token !== (view ? view.token : state.requestId) ||
      sessionId !== owner.sessionId || cwd !== (owner.execCwd || owner.projectCwd))
    return tr('contextDetails.reasonStale');
  if (!sessionId || (view?.id === PRIMARY_VIEW_ID && state.projectOverview))
    return tr('contextDetails.reasonNoSession');
  if (!state.initialized || state.readOnly) return tr('contextDetails.reasonReadonly');
  if (state.sending) return tr('contextDetails.reasonPending');
  if (isRunning(view ? runForView(view) : activeRun()) || isRunning(runningForSession(sessionId)))
    return tr('contextDetails.reasonRunning');
  if (owner.loading || owner.unavailable || generationPending.has(sessionId) || !state.online ||
      state.modelsLoading || state.versionLoading || state.version?.available === false ||
      !isValidRunCwd(cwd) || state.projects.some((p) => p.cwd === owner.projectCwd && p.exists === false))
    return tr('conversation.actionUnavailable');
  return '';
}
function renderViewGauge(element, data, view) {
  renderComposerGauge(element, data, { onOpen: () => {
    const action = captureConversationAction(view);
    contextDetailsUI?.destroy();
    contextDetailsUI = createContextDetails({
      getSnapshot: () => data,
      getState: () => ({
        sessionId: action.sessionId, cwd: action.cwd,
        key: `${view?.id || 'host'}:${view ? view.token : state.requestId}`,
        hasSession: !!action.sessionId, readOnly: state.readOnly,
        running: isRunning(view ? runForView(view) : activeRun()),
        blockedReason: conversationActionBlocked(action),
      }),
      onCompact: () => sendMessage(null, { ...action, message: '/compact' }),
    });
    contextDetailsUI.open(element);
  } });
}

function refreshSubscriptions(force = false) {
  if (!state.initialized || !state.online || document.hidden) return;
  void refreshFooterQuotas(api, force).then(() => {
    refreshComposerGauges();
    document.dispatchEvent(new Event('studio:quotas'));
  });
}
function refreshComposerGauges(only = null) {
  if (!state.initialized || document.hidden) return;
  const targets = only ? [only] : dockingUI?.active && convViews
    ? dockingUI.visiblePanels().map((id) => convViews.byId(id)).filter(Boolean)
    : [convViews?.focused() || null];
  for (const view of targets) {
    const element = dockingUI?.active && view?.id !== PRIMARY_VIEW_ID
      ? view?.composerNodes?.contextGauge
      : $('composer-context-gauge');
    if (!element) continue;
    renderFooterQuotas(element);
    const sessionId = view ? view.sessionId : state.sessionId;
    const cwd = view?.execCwd || view?.projectCwd || execCwdOf();
    const key = metricsKey(cwd, sessionId);
    element.dataset.contextKey = key;
    if (!key || !state.online || (state.projectOverview && view?.id === PRIMARY_VIEW_ID)) {
      renderViewGauge(element, null, view);
      continue;
    }
    const run = view ? runForView(view) : activeRun();
    const fallback = lastRequestMetrics(view);
    const running = isRunning(run);
    let entry = composerMetrics.get(key);
    if (!entry) {
      // Idle conversations ask for nothing: they must not push out the ones at work.
      if (!running) {
        renderViewGauge(element, fallback, view);
        continue;
      }
      entry = { data: null, dataKey: null, requestKey: null, timer: null };
      composerMetrics.set(key, entry);
      if (composerMetrics.size > 30) {
        const oldest = composerMetrics.keys().next().value;
        clearTimeout(composerMetrics.get(oldest)?.timer);
        composerMetrics.delete(oldest);
      }
    }
    const requestKey = `${run?.id || ''}:${run?.contextRevision || 0}`;
    renderViewGauge(element, running && entry.dataKey === requestKey ? entry.data : fallback, view);
    if (!running || !state.inspectorAvailable) continue;
    if (entry.requestKey === requestKey) continue;
    entry.requestKey = requestKey;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (document.hidden || element.dataset.contextKey !== key ||
          !element.closest('.composer-area')?.getClientRects().length || !isRunning(run)) {
        entry.requestKey = null;
        return;
      }
      if (entry.dataKey === requestKey) return;
      const params = new URLSearchParams({ cwd, sessionId });
      void inspectorApi(`/api/inspector?${params}`).catch(() => {
        if (entry.requestKey !== requestKey) return;
        entry.data = null;
        entry.dataKey = null;
        if (element.dataset.contextKey === key) renderViewGauge(element, lastRequestMetrics(view), view);
      });
    }, 1000);
  }
}
let settingsDockApi = null;
let conversationPicker = null;
const getDocking = () => dockingUI;
// Shared entry for picker + sidebar drop: resolves a session/project to a view
// panel id. Returns an existing view that already owns the session, or creates
// a NEW inactive view (never rebinds the focused one). No model/run/history
// fetch until activation. Null on invalid payload or caps, with a toast.
function openConversationView({ projectCwd, sessionId = null, viewId = null } = {}) {
  if (!convViews) return null;
  if (viewId && convViews.byId(viewId)) return viewId;
  const owner =
    projectCwd && state.projects.some((proj) => samePath(proj.cwd, projectCwd)) ? projectCwd : null;
  if (sessionId) {
    const known = allSessions().find((s) => s.id === sessionId);
    if (!known) {
      toast(() => tr('server.session_introuvable'), true);
      return null;
    }
    const existing = convViews.bySession(sessionId);
    if (existing) return convViews.adoptCanvasView(existing) ? existing.id : null;
    const sessOwner =
      owner ||
      state.projects.find((proj) => (proj.sessions || []).some((s) => s.id === sessionId))?.cwd ||
      known.cwd ||
      state.projectCwd;
    if (!sessOwner || !state.projects.some((proj) => samePath(proj.cwd, sessOwner))) {
      toast(() => tr('server.projet_invalide'), true);
      return null;
    }
    const view = convViews.createView({
      kind: 'session',
      sessionId,
      projectCwd: sessOwner,
      execCwd: known.cwd || sessOwner,
    });
    return view?.id || null;
  }
  if (state.readOnly) return null;
  const proj = owner || state.projectCwd;
  if (!proj) {
    toast(() => tr('conversation.missing_project'), true);
    return null;
  }
  const view = convViews.createView({
    kind: 'new',
    sessionId: null,
    projectCwd: proj,
    execCwd: proj,
  });
  return view?.id || null;
}
// Picker failures throw to the caller's explicit error toast below — never a
// silent null that could mask a broken chooser, and never a fallback blank
// view in a default project. User-cancelled close resolves null (silent).
async function runConversationPicker(cwd) {
  if (!conversationPicker) {
    conversationPicker = createConversationPicker({
      getProjects: () => state.projects,
      getViews: () =>
        [...convViews.views.values()].map((view) => ({
          id: view.id,
          projectCwd: view.projectCwd,
          sessionId: view.sessionId,
          title: convViews.titleOf(view.id),
          kind: view.kind,
        })),
      getCurrentProject: () => state.projectCwd,
      isReadOnly: () => state.readOnly,
    });
  }
  return conversationPicker.open(cwd);
}
let archivesUI;
let worktreesUI;
let computerUseUI;
let syncSnapshot = null;
let syncCheckingId = null;
let syncCheckGeneration = 0;
let roadmapNavigationSequence = 0;
const roadmapSummaries = new Map();
let modelPickerTarget = null;
let modelCatalogRequest = null;
let modelCatalogPoll = null;
let modelCatalogPollsRemaining = 0;
const $ = (id) => document.getElementById(id);
const toolTemplates = {
  inspector: $('details-panel').cloneNode(true),
  preferences: $('settings-dialog').cloneNode(true),
  passkeys: $('passkey-dialog').cloneNode(true),
};
const icons = {
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20Z',
  speaker: 'M11 5 6 9H3v6h3l5 4ZM15 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12',
  keyboard: 'M2 6h20v12H2V6Zm4 4h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  'speaker-muted': 'M11 5 6 9H3v6h3l5 4ZM16 9l6 6m0-6-6 6',
  crosshair: 'M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM12 1v5m0 12v5M1 12h5m12 0h5',
  target:
    'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM17.5 12a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4.5v15l12-7.5-12-7.5Z',
  hand: 'M8 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-12 5l-5-6a1.5 1.5 0 0 1 2-2l3 2Z',
  lock: 'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3',
  hash: 'M10 3 6 21M18 3l-4 18M3 9h18M2 15h18',
  plus: 'M12 5v14M5 12h14',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4',
  search: 'm21 21-4.4-4.4M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z',
  'folder-plus': 'M3 7V5h6l2 2h10v13H3V7Zm9 3v7m-3-3.5h6',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9',
  archive: 'M4 8h16v12H4V8ZM3 3h18v5H3V3Zm7 9h4',
  settings:
    'm10 3-.5 2-2 .9-1.8-.6-2 3.4L5.2 10v2l-1.5 1.3 2 3.4 1.8-.6 2 .9.5 2h4l.5-2 2-.9 1.8.6 2-3.4-1.5-1.3v-2l1.5-1.3-2-3.4-1.8.6-2-.9L14 3h-4ZM15 11a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  menu: 'M4 6h16M4 12h16M4 18h16',
  // Dots are drawn as small circles, not near-zero-length strokes: those
  // can vanish on very high-density screens.
  more: 'M4 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M18 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
  grip: 'M8 5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M8 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M8 19a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 19a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
  panel: 'M3 4h18v16H3V4Zm12 0v16',
  layout: 'M3 4h18v16H3V4Zm11 0v16m0-8h7',
  canvas: 'M3 4h8v6H3V4Zm12 3h6v5h-6V7ZM6 14h8v6H6v-6Zm12 2h3v4h-3v-4Z',
  fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 9h6v6H9V9Z',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  minus: 'M5 12h14',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15',
  compass: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM16 8l-2 6-6 2 2-6 6-2Z',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
  bug: 'M8 7V5a4 4 0 0 1 8 0v2M6 7h12v8a6 6 0 0 1-12 0V7Zm6 0v14M2 9h4m12 0h4M2 15h4m12 0h4M4 21l3-3m10 0 3 3',
  sparkles: 'm12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Zm8-1v4m-2-2h4',
  'arrow-up-right': 'M6 18 18 6M6 6h12v12',
  'arrow-up': 'M12 19V5m-6 6 6-6 6 6',
  'arrow-down': 'M12 5v14m-6-6 6 6 6-6',
  'arrow-left': 'M19 12H5m6-6-6 6 6 6',
  'arrow-right': 'M5 12h14m-6-6 6 6-6 6',
  model: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  stop: 'M6 6h12v12H6V6',
  shield: 'M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7l-9-4Zm-4 9 3 3 5-6',
  thumb: 'M7 10v11H3V10h4Zm0 0 5-7c2 0 3 1 2 4l-1 3h6a2 2 0 0 1 2 2.5l-1.6 6.7a2 2 0 0 1-2 1.8H10l-3-1',
  copy: 'M9 9h12v12H9V9ZM5 15H3V3h12v2',
  download: 'M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5',
  upload: 'M12 21V9m-5 5 5-5 5 5M3 16v5h18v-5',
  terminal: 'm4 5 6 6-6 6m8 0h8',
  trash: 'M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6',
  pencil: 'm16 3 5 5L8 21H3v-5L16 3Zm-2 2 5 5',
  pin: 'm9 3 12 12-3 3-5-2-4 4-5-5 4-4-2-5 3-3Zm-3 15-4 4',
  tag: 'M3 3h8.2l9.8 9.8-8.2 8.2L3 11.2V3Zm4.5 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
  star: 'm12 2.8 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3-4.6-4.5 6.3-.9L12 2.8Z',
  x: 'm6 6 12 12M6 18 18 6',
  moon: 'M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4.2 4.2l1.4 1.4m12.8 12.8 1.4 1.4M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  monitor: 'M2 3h20v14H2V3Zm10 14v4m-5 0h10',
  chat: 'M21 4H3v13h5l4 4 4-4h5V4Z',
  chevron: 'm9 5 7 7-7 7',
  check: 'm5 12 4 4L19 6',
  refresh: 'M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-2L20 8M4 16l2.3 3A7 7 0 0 0 17.9 17',
  alert: 'm12 3 10 18H2L12 3Zm0 5v6m0 3v.01',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-3a8 5 0 0 1 16 0v3',
  activity: 'M4 3v18h17M8 17v-5m5 5V7m5 10V4',
  brain: 'M12 4C8 0 4 4 5 7c-5 1-4 7-1 8-1 5 5 8 8 4 3 4 9 1 8-4 3-1 4-7-1-8 1-3-3-7-7-3Zm0 0v15',
  tool: 'M21 3a6 6 0 0 1-8 8L5 21l-3-3 9-9a6 6 0 0 1 8-8l-4 4 3 3 3-5Z',
};
function icon(name, className = '') {
  const s = document.createElement('span');
  if (className) s.className = className;
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name] || icons.chat}"/></svg>`;
  return s;
}
const skillPicker = createSkillPicker({ api, icon });
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((n) => n.replaceChildren(icon(n.dataset.icon)));
}
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) bindText(n, () => text);
  return n;
}
function readStorage(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(`prime-studio.${key}`)) ?? fallback;
  } catch {
    return fallback;
  }
}
function writeStorage(key, value) {
  try {
    localStorage.setItem(`prime-studio.${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
function storedPreferences() {
  const stored = readStorage('preferences', {});
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}
function savePreferences(patch) {
  Object.assign(prefs, storedPreferences(), patch);
  writeStorage('preferences', prefs);
  if ('reasoningMode' in patch) syncFind();
}
const prefs = {
  theme: 'dark',
  enterToSend: true,
  codeHighlight: true,
  reasoningMode: reasoningMode(storedPreferences()),
  details: true,
  modelFavorites: [],
  ...readStorage('preferences', {}),
};
const state = {
  projects: [],
  projectCwd: null,
  execCwd: null,
  sessionId: null,
  viewRunId: null,
  history: [],
  runs: new Map(),
  models: [],
  version: null,
  online: false,
  loading: false,
  sending: false,
  sendingViewId: null,
  // Global subagent default model; undefined until loaded (gate stays off).
  subagentModel: undefined,
  setup: { complete: true, unknown: true },
  archived: false,
  requestId: 0,
  initialized: false,
  readOnly: false,
  remote: false,
  projectOverview: false,
  menuSessionId: null,
  modelFavoritesOnly: false,
  modelConfig: null,
  modelDefaults: null,
  modelCatalogDefault: '',
  modelCatalogRefreshing: false,
  modelCatalogNotice: '',
  // True until the first model catalog lands: the setup gate stays neutral
  // and sending stays disabled so no run starts unconfigured (see hydrate).
  modelsLoading: true,
  versionLoading: true,
};
const selection = readStorage('selection', {});
const sessionActivity = createSessionActivity({
  read: readStorage,
  write: writeStorage,
  loadHistory: (id) => loadRecentViewHistory(id),
  saveRead: (id, answer) => api('/api/sessions/read', { method: 'POST', body: { id, answer } }),
  saveUnread: (id) => api('/api/sessions/unread', { method: 'POST', body: { id } }),
  onChange: () => {
    renderProjects();
    renderSessions();
    renderProjectOverview();
  },
});
const normalizedPath = (p) =>
  String(p || '')
    .replaceAll('\\', '/')
    .replace(/\/$/, '')
    .toLowerCase();
const samePath = (a, b) => normalizedPath(a) === normalizedPath(b);
const project = () => state.projects.find((p) => samePath(p.cwd, state.projectCwd));
const allSessions = () =>
  state.projects.flatMap((p) => (p.sessions || []).map((s) => ({ ...s, cwd: s.cwd || p.cwd })));
const session = (id) => allSessions().find((s) => s.id === (id || state.sessionId));
const execCwdOf = () => state.execCwd || state.projectCwd;
const isValidRunCwd = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('/');
};
const isRunning = (run) => run && ['running', 'stopping'].includes(run.status);
const activeRun = () =>
  state.runs.get(state.viewRunId) ||
  [...state.runs.values()].find((r) => r.sessionId && r.sessionId === state.sessionId && isRunning(r));
const activeMessages = () => {
  const r = activeRun();
  return r?.initialized ? [...r.base, ...r.messages] : state.history;
};
const toTime = (v) => {
  const n = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(n) ? n : 0;
};
// Building a formatter costs far more than using it: one per language and shape.
const dateFormats = new Map();
const dateLabel = (v) => {
  const time = toTime(v);
  if (!time) return '—';
  const d = new Date(time);
  const today = new Date().toDateString() === d.toDateString();
  const key = `${getLanguage()}:${today}`;
  if (!dateFormats.has(key))
    dateFormats.set(key, new Intl.DateTimeFormat(getLanguage(),
      today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }));
  return dateFormats.get(key).format(d);
};
const normalizeModelSearch = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase(getLanguage())
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function favoriteModelIds() {
  const latest = storedPreferences(),
    stored = Array.isArray(latest.modelFavorites)
      ? latest.modelFavorites
      : Array.isArray(prefs.modelFavorites)
        ? prefs.modelFavorites
        : [],
    sanitized = stored.filter((id) => typeof id === 'string' && id.length <= 500);
  prefs.modelFavorites = sanitized;
  return new Set(sanitized);
}
function modelDisplayName(id) {
  return (
    state.models.find((model) => model.id === id)?.name || id?.split('/').pop() || tr('ui.modele_par_defaut')
  );
}
const generationPending = new Map();
// Per-view new-chat generation triples live on the conversation view
// (`view.gen`, sidecar-persisted). Focused-view accessors below.
function focusedNewGen() {
  const view = convViews?.focused();
  if (!view || view.sessionId || view.viewRunId) return null;
  return view.gen || null;
}
const generationConfirmed = new Map();
let selectedGeneration = {};
function applyStudioPreferences(preferences) {
  if (!preferences || (preferences.revision || 0) < (state.studioPreferences?.revision || 0)) return;
  const changed = preferences.allowQuestionsByDefault !== state.studioPreferences?.allowQuestionsByDefault;
  state.studioPreferences = preferences;
  if (changed) restoreGenerationSettings();
  refreshPresetCards();
}
function rememberGenerationSettings(id, settings, revision = 0) {
  const known = generationConfirmed.get(id);
  // A delayed history/overview must not undo an acknowledged save. Revisions
  // also let a newer preference from another device replace the cached value.
  if (id && settings && (!known || revision >= known.revision)) {
    generationConfirmed.set(id, { settings: { ...settings }, revision });
  }
  return generationConfirmed.get(id);
}
function restoreGenerationSettings(history = session(), run = activeRun()) {
  const defaults = {
    model: state.modelCatalogDefault || '',
    thinking: state.modelCatalogThinking || '',
    allowQuestions: state.studioPreferences?.allowQuestionsByDefault !== false,
    sharedMemories: false,
  };
  const saved =
    rememberGenerationSettings(state.sessionId, history?.generationSettings, history?.generationRevision)
      ?.settings || {};
  const pending = generationPending.get(state.sessionId);
  const draft = convViews ? focusedNewGen() : null;
  const settings =
    state.sessionId || run
      ? {
          model: saved.model ?? run?.model ?? history?.model ?? defaults.model,
          thinking: saved.thinking ?? run?.thinking ?? history?.thinking ?? defaults.thinking,
          allowQuestions: saved.allowQuestions ?? run?.allowQuestions ?? defaults.allowQuestions,
          sharedMemories: saved.sharedMemories ?? run?.sharedMemories ?? defaults.sharedMemories,
        }
      : { ...defaults, ...draft };
  selectedGeneration = { ...settings, ...pending?.settings };
  const live = convViews?.composerLive?.();
  const focused = live ? convViews.focused() : null;
  const focusedNodes = focused && convViews.liveUnits(focused)?.nodes;
  if (live && focused && focused.id !== PRIMARY_VIEW_ID && focusedNodes) {
    // Dynamic origin owns its nodes; the host column keeps primary truth.
    writeTripleToNodes(focusedNodes, selectedGeneration);
    writeTripleToNodes(hostComposerNodes(), tripleForView(convViews.byId(PRIMARY_VIEW_ID)));
  } else {
    setSelectedModel(selectedGeneration.model, false);
    $('thinking-select').value = selectedGeneration.thinking;
    $('allow-questions').checked = !!selectedGeneration.allowQuestions;
    const sharedBox = $('allow-shared-memories');
    if (sharedBox) sharedBox.checked = selectedGeneration.sharedMemories === true;
  }
}
// Single origin-aware save path (no shadow state). The origin view AND its
// binding (token) are captured synchronously at invocation; completions
// persist/paint ONLY that binding — never convViews.focused(), never the
// host column. A rebind mid-PATCH (same view, new session) fails the token
// check and repaints nothing. Callers pass explicit views: dynamic controls
// pass their view, host controls pass the host’s current owner, /effort passes
// nothing (focused view intended).
async function saveGenerationSettings(patch, view = null) {
  const origin = view || convViews?.focused() || null;
  const originToken = origin?.token;
  const id = originSessionId(origin, state.sessionId);
  const cwd = origin?.execCwd || origin?.projectCwd || state.execCwd || state.projectCwd;
  const previous = origin ? { ...tripleForView(origin) } : { ...selectedGeneration };
  if (
    state.readOnly ||
    (origin ? !!origin.loading : state.loading) ||
    state.sending ||
    generationPending.has(id)
  ) {
    restoreGenerationSettings();
    toast(() => tr(state.readOnly ? 'ui.lecture_seule' : 'conversation.settingBusy'), true);
    return;
  }
  const run = origin ? runForView(origin) : activeRun();
  if (isRunning(run) && ('model' in patch || 'allowQuestions' in patch || 'sharedMemories' in patch || !id || run.status !== 'running')) {
    restoreGenerationSettings();
    toast(() => tr('server.cette_session_travaille_deja'), true);
    return;
  }
  // Binding guard: the view must still hold the captured binding. Session and
  // server writes below are id-keyed (safe anyway); DOM/global writes require it.
  const bindingOk = () => {
    if (!convViews || !origin) return true;
    const current = convViews.byId(origin.id);
    return !!current && current.token === originToken;
  };
  const originNodes = () => {
    if (!convViews || !origin) return hostComposerNodes();
    const current = convViews.byId(origin.id);
    if (!current || current.token !== originToken) return null;
    const units = convViews.isFocused(current.id) ? convViews.liveUnits(current) : current.units;
    return units?.nodes || hostComposerNodes();
  };
  if (convViews && origin && convViews.isFocused(origin.id)) selectedGeneration = { ...previous, ...patch };
  if (!id) {
    if (origin && bindingOk() && !origin.sessionId) {
      origin.gen = { ...origin.gen, ...patch };
      if (convViews) convViews.persist();
    }
    refreshPresetCards();
    return;
  }
  const entry = { settings: { ...previous, ...patch } };
  generationPending.set(id, entry);
  updateComposer(origin || undefined);
  try {
    const result = await api('/api/conversation-settings', {
      method: 'PATCH',
      body: { id, cwd, settings: patch },
    });
    const confirmed = rememberGenerationSettings(id, result.settings, result.revision);
    for (const project of state.projects) {
      const target = project.sessions?.find((s) => s.id === id);
      if (target) {
        target.generationSettings = confirmed.settings;
        target.generationRevision = confirmed.revision;
      }
    }
    if (result.appliedToRun && run) run.thinking = confirmed.settings.thinking;
    if (!bindingOk()) return;
    if (convViews && origin && convViews.isFocused(origin.id)) {
      selectedGeneration = { ...previous, ...confirmed.settings };
    }
    writeTripleToNodes(originNodes(), { ...previous, ...confirmed.settings });
    if (result.appliedToRun) toast(() => tr('conversation.thinkingApplied'));
  } catch (error) {
    if (!bindingOk()) return;
    if (convViews && origin && convViews.isFocused(origin.id)) selectedGeneration = { ...previous };
    writeTripleToNodes(originNodes(), previous);
    toast(translateKnown(error.message), true);
  } finally {
    generationPending.delete(id);
    restoreGenerationSettings();
    updateComposer(origin || undefined);
  }
}
function setSelectedModel(value, persist = false, render = true, view = null) {
  const id = typeof value === 'string' ? value : '';
  const target = view || convViews?.focused();
  const live = convViews?.composerLive?.();
  // Post-enable the host column is the primary panel: host writes are
  // primary writes. A dynamic origin writes its own nodes instead.
  const targetUnits = target && (convViews.isFocused(target.id) ? convViews.liveUnits(target) : target.units);
  const nodes =
    live && target && target.id !== PRIMARY_VIEW_ID && targetUnits?.nodes ? targetUnits.nodes : hostComposerNodes();
  paintModelControl(nodes, id);
  if (persist) void saveGenerationSettings({ model: id }, view || undefined);
  if (render && $('model-dialog').open) renderModelList();
  renderConfigurationWarning();
}
// First-message gate: a new conversation needs a connected provider plus main
// and subagent default models from a connected provider (see setup-gate.js).
function computeSetup() {
  // While the catalog loads the gate stays neutral: an empty loading list
  // must neither demand setup nor look configured.
  state.setup =
    state.modelsLoading || state.readOnly || state.subagentModel === undefined
      ? { complete: true, unknown: true }
      : setupState({
          configuredProviders: state.configuredProviders,
          models: state.models,
          mainModel: state.modelCatalogDefault,
          subagentModel: state.subagentModel,
        });
  return state.setup;
}
// The welcome of a view is shown only while its conversation has no message:
// that is exactly where the setup steps appear and the first send waits.
const welcomeOf = (view) => view?.shell?.welcome || $('welcome');
// After a change made elsewhere (Models dialog): the bootstrap value is stale.
async function refreshSubagentDefault() {
  try {
    const data = await api('/api/subagent-defaults');
    state.subagentModel = typeof data?.global?.model === 'string' ? data.global.model : '';
  } catch {
    // Read-only or older servers: an unknown setting never blocks sending.
  }
  updateComposer();
}
async function saveSubagentDefault(model) {
  if (!model) return;
  try {
    const current = await api('/api/subagent-defaults');
    // Keep the saved reasoning level only when the new model supports it.
    const thinking = current.global?.thinking || '';
    const supported = state.models.find((item) => item.id === model)?.thinkingLevels?.includes(thinking);
    const saved = await api('/api/subagent-defaults', {
      method: 'POST',
      body: { revision: current.revision, policy: { model, thinking: supported ? thinking : '' } },
    });
    state.subagentModel = saved.global?.model || '';
    document.dispatchEvent(
      new CustomEvent('subagent-defaults-changed', { detail: { source: 'setup', cwd: null } }),
    );
    toast(() => tr('ui.reglages_des_sous_agents_enregistres'));
  } catch (error) {
    toast(() => translateKnown(error.message), true);
  }
  updateComposer();
}
document.addEventListener('subagent-defaults-changed', (event) => {
  if (event.detail?.source !== 'setup' && !event.detail?.cwd) void refreshSubagentDefault();
});
// "Setup complete" follows a step done in the gate, never a catalog refresh.
let setupActed = false;
const setupStep = (action) => (button) => {
  setupActed = true;
  return action(button);
};
const setupGate = createSetupGate({
  getState: () => ({
    setup: state.setup,
    models: state.models,
    mainModel: state.modelCatalogDefault,
    subagentModel: state.subagentModel,
    readOnly: state.readOnly,
    providersAvailable: state.providersAvailable,
  }),
  connectProvider: setupStep((button) => providerSettingsUI.open(button)),
  chooseMainModel: setupStep((button) =>
    openModelPicker({
      button,
      value: state.modelCatalogDefault,
      noDefault: true,
      get title() {
        return tr('ui.modele_principal_par_defaut_2');
      },
      onSelect: (id) => void saveDefaultModel(id),
    }),
  ),
  chooseSubagentModel: setupStep((button) =>
    openModelPicker({
      button,
      value: state.subagentModel || '',
      noDefault: true,
      get title() {
        return tr('ui.modele_des_sous_agents_2');
      },
      onSelect: (id) => void saveSubagentDefault(id),
    }),
  ),
  useMainForSubagents: setupStep(() => saveSubagentDefault(state.modelCatalogDefault)),
});
function renderConfigurationWarning() {
  const wasIncomplete = state.setup.complete === false;
  const setup = computeSetup();
  setupGate.render();
  if (wasIncomplete && setup.complete && !setup.unknown && setupActed) {
    setupActed = false;
    toast(() => tr('setup.done'));
  }
  const providerMissing = Array.isArray(state.configuredProviders) && state.configuredProviders.length === 0;
  const modelMissing = !($('model-select').value || state.modelCatalogDefault);
  // An empty conversation shows the setup steps instead of this banner.
  const gateShown = setup.complete === false && !welcomeOf(convViews?.focused()).hidden;
  const visible =
    state.initialized &&
    state.online &&
    !state.modelsLoading &&
    state.version?.available !== false &&
    !gateShown &&
    (providerMissing || modelMissing);
  $('configuration-warning').hidden = !visible;
  if (!visible) return;
  const key =
    providerMissing && modelMissing ? 'bothMissing' : providerMissing ? 'providerMissing' : 'modelMissing';
  bindText($('configuration-warning-text'), () => tr(`configuration.${key}`));
  // Missing provider keeps its direct target (provider config). Engine
  // components use the separate app-settings target below.
  $('configuration-provider-action').hidden = !providerMissing || !state.providersAvailable || state.readOnly;
  $('configuration-model-action').hidden = !modelMissing || state.readOnly;
  // Desktop-only shortcut to the app component settings. Browser/mobile stays
  // hidden: no broken invoke. Opening never auto-installs.
  const componentsAction = $('configuration-components-action');
  if (componentsAction) componentsAction.hidden = state.readOnly || !isDesktopComponentsAvailable();
}
$('configuration-provider-action').onclick = () => $('open-provider-settings').click();
$('configuration-model-action').onclick = () => $('model-picker-button').click();
if ($('configuration-components-action'))
  $('configuration-components-action').onclick = () => void openDesktopComponents({ toast });
if ($('global-banner-components'))
  $('global-banner-components').onclick = () => void openDesktopComponents({ toast });
if ($('update-banner-action'))
  $('update-banner-action').onclick = () => void openDesktopComponents({ toast });
if ($('update-banner-dismiss')) $('update-banner-dismiss').onclick = () => hideComponentsUpdateBanner();
function modelRow(model, favorite = false) {
  const id = model.id || '',
    defaultChoice = !id,
    unavailable = model.availability === 'unavailable',
    name = model.name || modelDisplayName(id),
    selected = (modelPickerTarget?.value ?? $('model-select').value) === id,
    accessibleName = defaultChoice ? name : `${name}, ${model.id}`,
    row = el('div', `model-row${selected ? ' selected' : ''}${unavailable ? ' unavailable' : ''}`),
    choice = el('button', 'model-choice'),
    copy = el('span', 'model-choice-copy'),
    favoriteButton = defaultChoice ? null : el('button', 'model-favorite');
  row.dataset.modelId = id;
  row.setAttribute('role', 'listitem');
  choice.type = 'button';
  choice.disabled = unavailable;
  choice.dataset.modelId = id;
  bindAttribute(choice, 'aria-label', () =>
    unavailable
      ? tr('common.unavailable', { value1: accessibleName })
      : tr('model.use', { value1: accessibleName }),
  );
  if (selected) choice.setAttribute('aria-current', 'true');
  copy.append(
    el('span', 'model-choice-name', () => name),
    el('span', 'model-choice-detail', () =>
      defaultChoice ? modelPickerTarget?.defaultDetail || tr('ui.configuration_de_prime_agent') : model.id,
    ),
  );
  choice.append(copy);
  if (unavailable) choice.append(el('span', 'model-choice-availability', () => tr('model.unavailable')));
  if (selected) choice.append(icon('check', 'model-choice-check'));
  row.append(choice);
  if (favoriteButton) {
    favoriteButton.type = 'button';
    favoriteButton.dataset.modelId = id;
    favoriteButton.setAttribute('aria-pressed', String(favorite));
    bindAttribute(favoriteButton, 'aria-label', () =>
      tr(favorite ? 'model.removeFavorite' : 'model.addFavorite', { name: accessibleName }),
    );
    bindAttribute(favoriteButton, 'title', () =>
      favorite ? tr('ui.retirer_des_favoris') : tr('ui.ajouter_aux_favoris'),
    );
    favoriteButton.append(icon('star'));
    row.append(favoriteButton);
  }
  return row;
}
function appendModelGroup(title, models, favorites) {
  if (!models.length) return;
  const section = el('section', 'model-group'),
    heading = el('h3', 'model-group-title', () => title),
    list = el('div', 'model-group-list');
  bindAttribute(section, 'aria-label', () => title);
  list.setAttribute('role', 'list');
  for (const model of models) list.append(modelRow(model, favorites.has(model.id)));
  section.append(heading, list);
  $('model-list').append(section);
}
function renderModelList({ focusFavorite, preserveFocus = false } = {}) {
  const root = $('model-list'),
    focused = preserveFocus && root.contains(document.activeElement) ? document.activeElement : null,
    scrollTop = root.scrollTop,
    query = normalizeModelSearch($('model-search').value),
    favorites = favoriteModelIds(),
    matching = state.models.filter((model) =>
      normalizeModelSearch(`${model.name || ''} ${model.provider || ''} ${model.id || ''}`).includes(query),
    ),
    favoriteModels = matching.filter((model) => favorites.has(model.id)),
    otherModels = state.modelFavoritesOnly ? [] : matching.filter((model) => !favorites.has(model.id)),
    defaultMatches = normalizeModelSearch(
      modelPickerTarget?.defaultLabel || tr('ui.modele_par_defaut_configuration_prime_agent'),
    ).includes(query),
    showDefault = !state.modelFavoritesOnly && defaultMatches && !modelPickerTarget?.noDefault,
    visibleCount = favoriteModels.length + otherModels.length + Number(showDefault),
    availableFavoriteCount = state.models.filter((model) => favorites.has(model.id)).length;
  root.replaceChildren();
  $('model-favorites-filter').setAttribute('aria-pressed', String(state.modelFavoritesOnly));
  bindText($('model-favorites-label'), () =>
    availableFavoriteCount
      ? tr('model.favoritesCount', { value1: availableFavoriteCount })
      : tr('ui.favoris'),
  );
  bindText($('model-results-status'), () =>
    state.modelCatalogRefreshing
      ? tr('model.refreshing')
      : state.modelCatalogNotice
        ? tr(state.modelCatalogNotice)
        : query || state.modelFavoritesOnly
          ? tr('count.results', { count: visibleCount })
          : tr('count.choices', { count: visibleCount }),
  );
  appendModelGroup(() => tr('ui.favoris'), favoriteModels, favorites);
  if (showDefault)
    appendModelGroup(
      tr('common.configuration'),
      [{ id: '', name: modelPickerTarget?.defaultLabel || tr('ui.modele_par_defaut'), provider: '' }],
      favorites,
    );
  if (!state.modelFavoritesOnly) {
    const providers = new Map();
    for (const model of otherModels) {
      const provider = model.provider || tr('common.other');
      if (!providers.has(provider)) providers.set(provider, []);
      providers.get(provider).push(model);
    }
    for (const [provider, models] of providers) appendModelGroup(provider, models, favorites);
  }
  if (!visibleCount) {
    const empty = el('div', 'model-list-empty');
    empty.append(
      icon(state.modelFavoritesOnly ? 'star' : 'search'),
      el('strong', '', () =>
        state.modelFavoritesOnly ? tr('ui.aucun_favori_trouve') : tr('ui.aucun_modele_trouve'),
      ),
      el('span', '', () =>
        state.modelFavoritesOnly
          ? tr('ui.ajoutez_un_favori_ou_modifiez_votre_recherche')
          : tr('ui.essayez_un_autre_nom_fournisseur_ou_identifiant'),
      ),
    );
    root.append(empty);
  }
  if (focusFavorite) {
    requestAnimationFrame(() => {
      const target = [...root.querySelectorAll('.model-favorite')].find(
        (button) => button.dataset.modelId === focusFavorite,
      );
      (target || $('model-favorites-filter')).focus();
    });
  } else if (preserveFocus) {
    const replacement =
      focused &&
      [
        ...root.querySelectorAll(focused.matches('.model-favorite') ? '.model-favorite' : '.model-choice'),
      ].find((button) => button.dataset.modelId === focused.dataset.modelId);
    if (replacement && !replacement.disabled) replacement.focus({ preventScroll: true });
    else if (focused) $('model-search').focus({ preventScroll: true });
    root.scrollTop = scrollTop;
  }
}
function renderModelRefresh() {
  const button = $('model-refresh');
  const busy = Boolean(modelCatalogRequest) || state.modelCatalogRefreshing;
  button.disabled = Boolean(modelCatalogRequest) || state.readOnly;
  button.setAttribute('aria-busy', String(busy));
  bindAttribute(button, 'aria-label', () => tr(busy ? 'model.refreshing' : 'model.refresh'));
  bindAttribute(button, 'title', () => tr(busy ? 'model.refreshing' : 'model.refresh'));
}
async function refreshModelCatalog({ force = false, manual = false, poll = false, timeoutMs = 15000, isCurrent = () => true } = {}) {
  if (modelCatalogRequest) return modelCatalogRequest;
  clearTimeout(modelCatalogPoll);
  if (!poll) {
    modelCatalogPollsRemaining = 10;
    state.modelCatalogNotice = '';
  }
  const catalogAbort = timeoutMs > 0 ? new AbortController() : null;
  const catalogTimer = catalogAbort ? setTimeout(() => catalogAbort.abort(), timeoutMs) : null;
  modelCatalogRequest = api(force ? '/api/models/refresh' : '/api/models', {
    method: force ? 'POST' : 'GET',
    ...(force ? { body: {} } : {}),
    ...(catalogAbort ? { signal: catalogAbort.signal } : {}),
  })
    .then((catalog) => {
      if (!isCurrent()) return;
      const firstCatalog = state.modelsLoading;
      populateModels(catalog, { preserveSelection: !firstCatalog });
      updateComposer();
    })
    .catch((error) => {
      state.modelCatalogRefreshing = false;
      state.modelCatalogNotice = 'model.refreshInterrupted';
      modelCatalogPollsRemaining = 0;
      renderConfigurationWarning();
      if (manual) toast(() => tr('model.refreshFailed', { value1: translateKnown(error.message) }), true);
    })
    .finally(() => {
      if (catalogTimer) clearTimeout(catalogTimer);
      modelCatalogRequest = null;
      if ($('model-dialog').open && state.modelCatalogRefreshing && modelCatalogPollsRemaining === 0) {
        state.modelCatalogRefreshing = false;
        state.modelCatalogNotice = 'model.refreshDelayed';
      }
      if ($('model-dialog').open && state.modelCatalogNotice) renderModelList({ preserveFocus: true });
      renderModelRefresh();
      if ($('model-dialog').open && state.modelCatalogRefreshing && modelCatalogPollsRemaining > 0) {
        modelCatalogPollsRemaining -= 1;
        modelCatalogPoll = setTimeout(() => void refreshModelCatalog({ poll: true }), 2000);
      }
    });
  renderModelRefresh();
  return modelCatalogRequest;
}
function toggleModelFavorite(id) {
  if (!state.models.some((model) => model.id === id)) return;
  const favorites = favoriteModelIds(),
    removing = favorites.delete(id);
  if (!removing) favorites.add(id);
  savePreferences({ modelFavorites: [...favorites] });
  renderModelList({ focusFavorite: state.modelFavoritesOnly && removing ? undefined : id });
  if (state.modelFavoritesOnly && removing) requestAnimationFrame(() => $('model-favorites-filter').focus());
}
// Docked, the host column belongs to primary. In classic/mobile it edits
// the focused conversation, which may still be a secondary tab after a resize.
function hostComposerView() {
  return convViews?.isDocked() ? convViews.byId(PRIMARY_VIEW_ID) : convViews?.focused();
}
function openModelDialog() {
  openModelDialogFor(hostComposerView());
}
function openModelPicker(target) {
  if (target.button.disabled || target.button.matches(':disabled')) return;
  modelPickerTarget = target;
  bindText($('model-dialog-title'), () => target.title || tr('ui.choisir_un_modele'));
  state.modelFavoritesOnly = false;
  $('model-search').value = '';
  renderModelList();
  $('model-dialog').showModal();
  target.button.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => {
    $('model-search').focus();
    $('model-list').querySelector('.model-row.selected')?.scrollIntoView({ block: 'center' });
  });
  void refreshModelCatalog();
}
function toast(message, error = false) {
  const n = el('div', `toast${error ? ' error' : ''}`);
  n.append(
    icon(error ? 'alert' : 'check'),
    el('span', '', () => translateKnown(message)),
  );
  const stack = $('toasts');
  stack.append(n);
  stack.hidePopover?.();
  stack.showPopover?.();
  setTimeout(
    () => {
      n.remove();
      if (!stack.childElementCount) stack.hidePopover?.();
    },
    error ? 6500 : 3200,
  );
}
let globalBannerTag = null;
function banner(message, error = false, tag) {
  const text = $('global-banner-text') || $('global-banner');
  bindText(text, () => translateKnown(message || ''));
  $('global-banner').hidden = !message;
  $('global-banner').classList.toggle('error', error);
  if (!message) globalBannerTag = null;
  else if (tag === 'engine-setup') globalBannerTag = 'engine-setup';
  else globalBannerTag = 'other';
  renderEngineComponentsAction();
  if (message && $('update-banner') && !$('update-banner').hidden) hideComponentsUpdateBanner();
}
let componentsBannerState = null;
function hideComponentsUpdateBanner() {
  const bannerNode = $('update-banner');
  if (bannerNode) bannerNode.hidden = true;
  componentsBannerState = null;
}
function showComponentsUpdateBanner(result, kind) {
  const bannerNode = $('update-banner');
  const text = $('update-banner-text');
  if (!bannerNode || !text) return;
  if ($('global-banner') && !$('global-banner').hidden) return;
  const required =
    result.requiredEngine ||
    (result.components && result.components.engine && result.components.engine.version);
  const installed =
    result.installedEngine !== undefined && result.installedEngine !== null
      ? result.installedEngine
      : result.components && result.components.engine && result.components.engine.version;
  const mode =
    kind !== 'install' &&
    result.server?.canRestart === false &&
    (result.server.running || result.server.restartReason === 'server_port_occupied')
      ? 'unverified'
      : kind;
  componentsBannerState = {
    required: required ? String(required) : '',
    installed: installed ? String(installed) : '',
    appVersion: result.appVersion || '',
    serverVersion: result.server?.version || '',
    mode,
  };
  bindText(text, () => {
    if (!componentsBannerState) return '';
    if (componentsBannerState.mode === 'unverified') return tr('updates.banner_unverified');
    if (componentsBannerState.mode === 'studio')
      return tr('updates.banner_studio_restart', {
        version: componentsBannerState.appVersion || tr('components.banner_unknown'),
        active: componentsBannerState.serverVersion || tr('components.banner_unknown'),
      });
    if (componentsBannerState.mode === 'start') return tr('updates.banner_server_start');
    if (componentsBannerState.mode === 'failed') return tr('components.activation_failed');
    if (componentsBannerState.mode === 'activate') {
      return tr('components.banner_activate_text', {
        required: componentsBannerState.required || tr('components.banner_unknown'),
      });
    }
    return tr('components.banner_text', {
      installed: componentsBannerState.installed || tr('components.banner_unknown'),
      required: componentsBannerState.required || tr('components.banner_unknown'),
    });
  });
  bannerNode.hidden = false;
}
function enrichEngineSetupBanner(requiredEngine) {
  const text = $('global-banner-text');
  const bannerNode = $('global-banner');
  if (!bannerNode || !text || !requiredEngine) return false;
  bindText(text, () => tr('components.banner_engine_missing', { required: String(requiredEngine) }));
  bannerNode.hidden = false;
  bannerNode.classList.add('error');
  renderEngineComponentsAction();
  hideComponentsUpdateBanner();
  return true;
}
async function checkComponentsUpdateBanner() {
  const bannerNode = $('update-banner');
  if (!bannerNode) return;
  bannerNode.hidden = true;
  componentsBannerState = null;
  try {
    if (state.readOnly) return;
    if (!isNewComponentsBridgeAvailable()) return;
    const globalVisible = $('global-banner') && !$('global-banner').hidden;
    const isEngineSetup = globalBannerTag === 'engine-setup';
    if (globalVisible && !isEngineSetup) return;
    const result = await readComponentsStatus();
    if (!result || result.cancelled) return;
    if (result.failure) return;
    const required = result.requiredEngine;
    const updateNeeded = needsComponentsUpdate(result);
    const restartNeeded =
      result.needsRestart === true ||
      result.serverUpdatePending === true ||
      result.activation === 'deferred' ||
      result.activation === 'failed';
    if (!result.ready || updateNeeded) {
      if (isEngineSetup && required) {
        enrichEngineSetupBanner(required);
        return;
      }
      if (globalVisible) return;
      showComponentsUpdateBanner(result, 'install');
      return;
    }
    if (globalVisible) return;
    if (result.serverUpdatePending === true) {
      showComponentsUpdateBanner(result, 'studio');
    } else if (result.server?.error && !['deferred', 'failed'].includes(result.activation)) {
      // An unreadable runtime is not evidence that a new engine awaits activation.
      return;
    } else if (result.needsStart === true || result.server?.running === false) {
      showComponentsUpdateBanner(result, 'start');
    } else if (restartNeeded) {
      showComponentsUpdateBanner(result, result.activation === 'failed' ? 'failed' : 'activate');
    }
  } catch {
    // Lightweight read-only probe; never surface errors as a banner.
  }
}
function renderEngineComponentsAction() {
  const action = $('global-banner-components');
  if (!action) return;
  // Engine components target: desktop native only. Browser/mobile stays
  // explanatory with no broken invoke. Opening never auto-installs.
  const engineMissing = state.version?.available === false;
  action.hidden =
    $('global-banner').hidden || !engineMissing || state.readOnly || !isDesktopComponentsAvailable();
}
async function api(path, { method = 'GET', body, signal } = {}) {
  const pushWrite = path === '/api/push/subscriptions' || path === '/api/push/focus';
  if (
    state.readOnly &&
    method.toUpperCase() !== 'GET' &&
    !(method.toUpperCase() === 'POST' && ['/api/sessions/read', '/api/browser/watch', '/api/browser/unwatch'].includes(path)) &&
    !pushWrite
  )
    throw new Error(tr('ui.cette_connexion_permet_de_consulter_les_sessions'));
  let r, data;
  try {
    r = await fetch(path, {
      method,
      signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    data = await r.json();
  } catch (error) {
    const key = typeof path === 'string' && path.startsWith('/api/browser/') && browserOperationErrorKey(error);
    if (key) throw new Error(tr(key));
    if (!r) throw error;
    throw new Error(tr('ui.le_serveur_a_renvoye_une_reponse_illisible'));
  }
  if (!r.ok) {
    const e = new Error(translateKnown(data.error) || tr('common.httpError', { value1: r.status }));
    e.status = r.status;
    e.code = data.code;
    if (path === '/api/remote-access/network') e.setupUrl = data.setupUrl;
    throw e;
  }
  return data;
}
async function apiWithTimeout(path, { timeoutMs = 8000, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await api(path, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      const timeout = new Error('bootstrap timeout');
      timeout.code = 'bootstrap-timeout';
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
function setConnection(online) {
  state.online = online;
  $('connection-dot').className = `status-dot${online ? '' : ' offline'}`;
  bindText($('connection-label'), () =>
    online
      ? state.version?.available === false
        ? tr('ui.prime_agent_indisponible')
        : tr('ui.moteur_connecte')
      : tr('ui.reconnexion_au_serveur'),
  );
  if (online && state.version?.available === false) $('connection-dot').className = 'status-dot waiting';
  updateComposer();
}
function applyPreferences() {
  document.documentElement.dataset.theme =
    prefs.theme === 'system'
      ? matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : prefs.theme;
  for (const key of ['project-order', 'session-order'])
    for (const select of document.querySelectorAll(`#${key}, [data-panel-id="${key}"]`)) select.value = prefs[key] || 'manual';
  for (const input of document.querySelectorAll('#enter-to-send, [data-panel-id="enter-to-send"]'))
    input.checked = prefs.enterToSend;
  for (const input of document.querySelectorAll('#code-highlight, [data-panel-id="code-highlight"]'))
    input.checked = prefs.codeHighlight !== false;
  for (const input of document.querySelectorAll('#canvas-dots, [data-panel-id="canvas-dots"]'))
    input.checked = prefs.canvasDots !== false;
  canvasUI?.showGrid(prefs.canvasDots !== false);
  document
    .querySelectorAll('[name="reasoning-mode"], [data-panel-name="reasoning-mode"]')
    .forEach((input) => {
      input.checked = input.value === reasoningMode(prefs);
    });
  document
    .querySelectorAll('[data-theme-choice]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === prefs.theme)));
  bindText($('send-hint'), () =>
    prefs.enterToSend
      ? tr('ui.entree_pour_envoyer_maj_entree_pour_un_saut_de_ligne')
      : tr('ui.ctrl_entree_pour_envoyer'),
  );
  if (dockingUI?.active) {
    const inspectorVisible = ['session', 'agents', 'files'].some((id) =>
      dockingUI.visiblePanels().includes(id),
    );
    $('toggle-details').setAttribute('aria-pressed', String(inspectorVisible));
  } else if (innerWidth > 1080) {
    $('details-panel').hidden = !prefs.details;
    $('toggle-details').setAttribute('aria-pressed', String(prefs.details));
  } else {
    $('details-panel').hidden = false;
    $('toggle-details').setAttribute(
      'aria-pressed',
      String($('details-panel').classList.contains('mobile-open')),
    );
  }
  const open = $('toggle-details').getAttribute('aria-pressed') === 'true';
  bindAttribute($('toggle-details'), 'title', () =>
    open ? tr('ui.masquer_le_panneau') : tr('ui.afficher_le_panneau_session_agents_et_fichiers'),
  );
  bindAttribute($('toggle-details'), 'aria-label', () => $('toggle-details').title);
  updateToolPanels();
  try {
    dockingUI?.refreshTitles?.();
  } catch {}
}
function applyAccessMode() {
  document.documentElement.dataset.readOnly = String(state.readOnly);
  document.documentElement.dataset.remote = String(state.remote);
  $('remote-view-banner').hidden = !state.remote || !state.readOnly;
  bindText($('remote-view-label'), () =>
    state.readOnly ? tr('ui.consultation_a_distance') : tr('ui.studio_a_distance'),
  );
  bindText($('remote-view-detail'), () =>
    state.readOnly ? tr('ui.lecture_seule') : tr('ui.controle_complet'),
  );

  $('composer').disabled = state.readOnly;
  $('enter-to-send').closest('.settings-row').hidden = state.readOnly;
  $('model-config-settings').hidden = state.readOnly;
  $('remote-access-settings').hidden = state.readOnly;
  $('provider-settings').hidden = state.readOnly || !state.providersAvailable;
  $('logout-button').hidden = !state.remote;
  $('mcp-settings').hidden = state.readOnly;
  const skipLink = document.querySelector('.skip-link');
  skipLink.href = state.readOnly ? '#conversation-scroll' : '#composer';
  bindText(skipLink, () => (state.readOnly ? tr('ui.aller_a_la_conversation') : tr('ui.aller_au_message')));
  bindText(document.querySelector('.local-pill'), () => (state.remote ? tr('ui.distant') : 'LOCAL'));
  if (state.readOnly) {
    closeSessionMenu();
    bindText(document.querySelector('#welcome h1'), () => tr('ui.vos_projets_a_portee_de_main'));
    bindText(document.querySelector('.welcome-description'), () =>
      tr('ui.choisissez_un_projet_pour_retrouver_ses_sessions_et_suivre_l_agen'),
    );
    bindText(document.querySelector('.welcome-eyebrow').lastChild, () => tr('ui.votre_studio_a_distance'));
  }
}
function draftKey() {
  if (convViews) return convViews.focusedDraftKey();
  return state.sessionId ? `session:${state.sessionId}` : `project:${normalizedPath(execCwdOf())}`;
}
function saveDraft() {
  if (state.readOnly) return;
  if (convViews) {
    convViews.saveFocusedDraft();
    return;
  }
  const drafts = readStorage('drafts', {}),
    key = draftKey();
  if (composerText()) drafts[key] = composerText();
  else delete drafts[key];
  writeStorage('drafts', drafts);
}
function acceptDraft(key, text) {
  // An accepted send belongs to its original conversation, even after navigation.
  // Only discard the submitted text; a newer draft must remain intact.
  const drafts = readStorage('drafts', {});
  if (drafts[key] === text) {
    delete drafts[key];
    writeStorage('drafts', drafts);
  }
  if (convViews) {
    convViews.acceptFocusedDraft(key, text);
    resizeComposer();
    return;
  }
  if (draftKey() === key && composerText() === text) {
    setComposerText('');
    saveDraft();
    resizeComposer();
  }
}
function restoreDraft() {
  if (convViews) {
    convViews.restoreFocusedDraft();
    resizeComposer();
    return;
  }
  setComposerText(state.readOnly ? '' : readStorage('drafts', {})[draftKey()] || '');
  resizeComposer();
}
function saveSelection() {
  writeStorage('selection', {
    cwd: state.projectCwd,
    sessionId: state.sessionId,
    runId: state.viewRunId,
    projectOverview: state.projectOverview,
  });
}
function resizeComposer(textarea = null, view = null) {
  const a = textarea || (dockingUI?.active && focusedUnits()?.nodes.textarea) || $('composer');
  if (!a || !a.getClientRects().length) return;
  const style = getComputedStyle(a);
  const minHeight = parseFloat(style.minHeight) || 40;
  const maxHeight = parseFloat(style.maxHeight) || 200;
  if (!a.value) {
    // Empty composer stays compact: a long placeholder wrapping on narrow
    // screens must not inflate scrollHeight and the mobile toolbar budget.
    a.style.height = `${minHeight}px`;
  } else {
    a.style.height = '0px';
    a.style.height = `${Math.min(maxHeight, Math.max(minHeight, a.scrollHeight))}px`;
  }
  updateComposer(view);
}
// Per-view composer refresh. Defaults to the focused view; explicit views
// update background panes. Units missing (primary pre-enable, classic) falls
// back to the host singletons, which mirror the focused view — identical.
const browserPanels = createBrowserPanels({ api, icon, toast,
  getContext:()=>({online:state.online, readOnly:state.readOnly}),
  getBrowserSessionInfo:(sid,cwd)=>{
    const p=browserSessionProject(sid,cwd);
    return { title:p?.sessions?.find(s=>s.id===sid)?.title || convViews?.titleOf(convViews.bySession(sid)?.id) || sid,
      projectName:p?.name || p?.cwd || '', projectColor:p && projectFolderColor(p) };
  },
  onSelectBrowserSession,
  onPageState:(id,page)=>{
    const entry=toolViews.entries.get(id);
    if (!entry || !isFreeBrowser(id)) return;
    entry.fresh=false;
    if (JSON.stringify(entry.page)===JSON.stringify(page)) return;
    entry.page=page; dockingUI?.refreshTitles();
  },
  onPick:(sid,ref)=>{
    const focused=convViews.focused();
    const view=focused?.sessionId===sid ? focused : [...convViews.views.values()].find(v=>v.sessionId===sid && convViews.liveUnits(v));
    if (!view || view.loading || view.unavailable || state.readOnly) return false;
    const editor=convViews.liveUnits(view);
    if ((!editor && hostComposerView()!==view) || (editor?.nodes?.textarea || $('composer')).disabled) return false;
    if (state.attachmentsAvailable && ref.card) return (editor?.images || imageComposer).addElementCard(ref.card);
    (editor?.text.select || selectComposerCommand)({...ref, card:undefined, token:`${tr('browser.elementWarning')}\n${ref.token}`});
    return true;
  },
});
const suppressKey='browser.closedPanels', closedPanels=readStorage(suppressKey,[]);
const suppressedBrowserSessions=new Set(Array.isArray(closedPanels) ? closedPanels : []);
function browserPanelClosed(sid) {
  if (!sid || suppressedBrowserSessions.has(sid)) return;
  suppressedBrowserSessions.add(sid); writeStorage(suppressKey,[...suppressedBrowserSessions]);
}
function browserPanelOpened(sid) {
  if (suppressedBrowserSessions.delete(sid)) writeStorage(suppressKey,[...suppressedBrowserSessions]);
}
let watchedBrowserSid=null, watchStarted=0, probing=false;
function browserWatchTarget() {
  const view=convViews?.focused(), sid=view?.sessionId;
  return window.__PRIME_STUDIO_DESKTOP__===true && !document.hidden && state.online && !state.readOnly &&
    sid && !view.loading && !view.unavailable && !browserPanels.shows(sid) && !suppressedBrowserSessions.has(sid) ? sid : null;
}
function syncBrowserPanels() {
  if (!convViews || !state.initialized) return;
  browserPanels.sync(getVisibleBrowserHosts(), null, placedPanels());
  const sid=browserWatchTarget();
  if (sid!==watchedBrowserSid) { watchedBrowserSid=sid; watchStarted=Date.now(); }
}
async function probeBrowserOpen() {
  const sid=watchedBrowserSid, started=watchStarted;
  if (!sid || probing || browserWatchTarget()!==sid) return;
  probing=true;
  try {
    const {agentOpenedAt}=await api(`/api/browser/state?${new URLSearchParams({sessionId:sid,presence:'1'})}`);
    if (started===watchStarted && browserWatchTarget()===sid && agentOpenedAt>=started) {
      watchStarted=agentOpenedAt+1; showBrowserForSession(sid);
    }
  } catch { /* Offline; check again only while this conversation is focused. */ }
  finally { probing=false; }
}
if (window.__PRIME_STUDIO_DESKTOP__===true) {
  setInterval(probeBrowserOpen,1500);
  document.addEventListener('visibilitychange',syncBrowserPanels);
}
const goalUI = createGoalUI({ el, icon, act: (name, context) => void goalAction(name, context) });
function updateComposer(view = null) {
  syncBrowserPanels();
  contextDetailsUI?.update();
  refreshComposerGauges(dockingUI?.canvas ? view : null);
  const target = view || convViews?.focused();
  // The focused view uses its live editor: its pane while docked, the host otherwise.
  const units = (target && convViews?.isFocused(target.id) ? convViews.liveUnits(target) : target?.units) || null;
  const N = units?.nodes || null;
  const node = (hostId, role) => (N && N[role]) || document.getElementById(hostId);
  const IMG = units?.images || imageComposer;
  const CMD = units?.commands || commandsUI;
  const LIVE = units?.live || liveMessagesUI;
  const Q = units?.questions || questionsUI;
  const textNow = units ? units.text.get() : composerText();
  const viewSessionId = target?.sessionId ?? state.sessionId;
  const run = target ? runForView(target) : activeRun();
  const running = isRunning(run);
  const isPrimaryTarget = !target || target.id === PRIMARY_VIEW_ID;
  const viewLoading = target ? !!target.loading : state.loading;
  const viewOverview = isPrimaryTarget ? state.projectOverview : false;
  const sendButton = node('send-button', 'send');
  const stopButton = node('stop-button', 'stop');
  const modelSelect = node('model-select', 'modelSelect');
  const modelButton = node('model-picker-button', 'modelBtn');
  const allowQuestions = node('allow-questions', 'allowQ');
  const allowShared = node('allow-shared-memories', 'allowSM');
  const thinkingSelect = node('thinking-select', 'thinking');
  const runStatus = node('run-status', 'runStatus');
  const runStatusLabel = node('run-status-label', 'runLabel');
  const composerInput = node('composer', 'textarea');
  voiceUI?.mount(node('composer-form', 'form'), N?.form ? target : hostVoiceOrigin);
  voiceUI?.refresh();
  if (!sendButton || !stopButton) return;
  refreshPresetCards();
  if (!view || convViews?.isFocused(target?.id)) renderConfigurationWarning();
  IMG?.update();
  CMD?.update();
  // The first message of a conversation waits for the setup steps.
  const setupBlocked = state.setup.complete === false && !running && !welcomeOf(target).hidden;
  sendButton.hidden = running;
  stopButton.hidden = !running;
  stopButton.disabled = state.readOnly || run?.status === 'stopping';
  sendButton.disabled =
    state.readOnly ||
    viewOverview ||
    (!textNow.trim() && !IMG?.hasImages()) || textNow.trim() === '/goal' ||
    IMG?.blocked() ||
    setupBlocked || presetCards?.applying(target) ||
    !state.projectCwd ||
    state.sending ||
    generationPending.has(viewSessionId) ||
    viewLoading ||
    running ||
    !state.online ||
    state.modelsLoading ||
    state.versionLoading ||
    state.version?.available === false ||
    project()?.exists === false;
  const settingsDisabled =
    state.readOnly || !state.online || viewLoading || state.sending || presetCards?.applying(target) || generationPending.has(viewSessionId);
  if (modelSelect) modelSelect.disabled = settingsDisabled || running;
  if (modelButton) modelButton.disabled = settingsDisabled || running;
  if (allowQuestions) allowQuestions.disabled = settingsDisabled || running;
  if (allowShared) allowShared.disabled = settingsDisabled || running;
  paintBrowserOption({ box: node('allow-browser', 'allowBrowser'), view: target, sessionId: target ? target.sessionId : state.sessionId,
    disabled: settingsDisabled, api, persist: () => convViews?.persist(), toast });
  Q?.update();
  if (thinkingSelect) {
    thinkingSelect.disabled = settingsDisabled || (running && (!viewSessionId || run?.status !== 'running'));
    bindAttribute(thinkingSelect, 'title', () =>
      running ? tr('conversation.thinkingNextCall') : tr('conversation.scope'),
    );
  }
  // The send in flight belongs to its origin view only (docked panes).
  const sendingHere = state.sending && (!state.sendingViewId || !target || target.id === state.sendingViewId);
  const activity = () =>
    !running && sendingHere
      ? tr('ui.envoi_du_message')
      : run?.status === 'stopping'
        ? tr('ui.arret_de_l_agent')
        : run?.interactions?.some((item) => item.status === 'pending')
          ? tr('questions.waiting')
          : run?.goal?.status === 'active' && run.activityStatus === 'turn_end'
            ? tr('goal.background')
            : run?.statusLabel || tr('ui.l_agent_travaille');
  const goal = viewOverview || viewLoading ? null : goalOf(target);
  const goalShown = goalUI.update(N?.area || document.querySelector('.conversation-column .composer-area'), {
    view: target,
    goal,
    running,
    activity: activity().replace(/…$/, ''),
    pending: goalPending.get(run?.id) || '',
    progress: goalProgress(goal, target?.projectCwd || state.projectCwd),
    disabled: state.readOnly || !state.online || sendingHere || run?.status === 'stopping' || goalPending.has(run?.id) ||
      (!running && !!conversationActionBlocked(captureConversationAction(target))),
  });
  goalUI.updateComposer(N?.form || $('composer-form'), {
    active: composerScope(target).leadingCommand() === 'goal',
    disabled: settingsDisabled,
    toggle: () => {
      const scope = composerScope(target);
      scope.setLeadingCommand(scope.leadingCommand() === 'goal' ? '' : 'goal');
    },
  });
  bindAttribute(stopButton, 'title', () =>
    tr(goal?.status === 'active' ? 'goal.stop' : 'ui.arreter_l_agent'),
  );
  if (runStatus) {
    // The goal bar already carries the activity of the goal it follows.
    runStatus.hidden = running ? goalShown && goal.status === 'active' : !sendingHere;
    // No stale duration from a previous run while the next message is sent.
    const elapsed = node('run-elapsed', 'runElapsed');
    if (!running && elapsed) bindText(elapsed, () => '');
    if (runStatusLabel) bindText(runStatusLabel, activity);
  }
  if (composerInput) {
    bindAttribute(composerInput, 'placeholder', () =>
      state.projectCwd
        ? running
          ? tr('ui.preparez_votre_prochain_message')
          : setupBlocked
            ? tr('setup.placeholder')
            : tr('ui.que_souhaitez_vous_construire')
        : tr('ui.ajoutez_un_projet_pour_commencer'),
    );
  }
  LIVE?.update();
  if (!view || convViews?.isFocused(target?.id)) computerUseUI?.update();
}
function renderProjects() {
  sessionWheel?.renderActivity();
  const pendingQuestionRuns = [...state.runs.values()].filter(hasPendingQuestion);
  $('workspace-question-alert').hidden = !pendingQuestionRuns.length;
  bindAttribute($('workspace-question-alert'), 'aria-label', () =>
    tr('passkeys.pendingQuestions', { count: pendingQuestionRuns.length }),
  );
  bindAttribute($('workspace-question-alert'), 'title', () =>
    tr('passkeys.pendingQuestions', { count: pendingQuestionRuns.length }),
  );
  $('workspace-question-alert').onclick = () => {
    const run = pendingQuestionRuns[0];
    if (run?.sessionId) void selectSession(run.sessionId, run.cwd);
  };
  if (projectSorting?.active || sessionSorting?.active || !projectNavigation) return;
  const query = $('session-search').value.trim();
  bindText($('session-list-label'), () =>
    state.archived
      ? tr('ui.sessions_archivees')
      : query
        ? tr('ui.resultats_de_recherche')
        : tr('ui.espace_de_travail_2'),
  );
  $('show-archived').setAttribute('aria-pressed', String(state.archived));
  bindAttribute($('show-archived'), 'title', () =>
    state.archived ? tr('ui.afficher_les_sessions_recentes') : tr('ui.afficher_les_sessions_archivees'),
  );
  bindAttribute($('show-archived'), 'aria-label', () => $('show-archived').title);
  projectNavigation.render({
    projectOrder: $('project-order').value,
    sessionOrder: $('session-order').value,
    tags: state.tags || [],
    categories: state.categories || [],
    projects: state.projects,
    projectCwd: state.projectCwd,
    sessionId: state.sessionId,
    viewRunId: state.viewRunId,
    archived: state.archived,
    query,
    readOnly: state.readOnly,
    runs: [...state.runs.values()],
    unreadIds: allSessions()
      .filter((s) => sessionActivity.isUnread(s.id))
      .map((s) => s.id),
    sync: syncSnapshot,
  });
  renderSyncFooter();
  renderSyncHeader();
}
function activityDot(status, project = false) {
  const dot = el('span', `${status}-dot${project ? ' project-activity-dot' : ''}`);
  if (status === 'question') dot.textContent = '?';
  const label =
    status === 'question'
      ? tr('questions.pending')
      : status === 'running'
        ? tr('ui.agent_en_cours')
        : tr('ui.reponse_terminee_non_lue');
  bindAttribute(dot, 'title', () => translateKnown(label));
  dot.setAttribute('role', 'img');
  bindAttribute(dot, 'aria-label', () => translateKnown(label));
  return dot;
}
function formatSyncRelative(iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return tr('sync.time_now');
  const diff = Math.max(0, Date.now() - at);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return tr('sync.time_now');
  if (minutes < 60) return tr('sync.time_minutes', { value1: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr('sync.time_hours', { value1: String(hours) });
  try {
    return new Date(at).toLocaleString(getLanguage() === 'en' ? 'en-US' : 'fr-FR');
  } catch {
    return String(iso || '');
  }
}
function syncFooterInfo(snapshot) {
  if (!snapshot || !snapshot.configured) return null;
  if (snapshot.running) {
    const p = snapshot.progress;
    if (p?.total) {
      return {
        state: 'syncing',
        text: tr('sync.footer_syncing', { value1: String(p.done), value2: String(p.total) }),
      };
    }
    return { state: 'syncing', text: tr('sync.running') };
  }
  const last = snapshot.lastSync;
  if (last && last.ok === false) return { state: 'error', text: tr('sync.footer_error') };
  const conflicts = Array.isArray(last?.roadmapConflicts) ? last.roadmapConflicts : [];
  if (conflicts.length) return { state: 'warning', text: tr('sync.footer_warning') };
  const pending = Number(snapshot.pending || 0);
  if (pending > 0) return { state: 'pending', text: tr('sync.footer_pending', { count: pending }) };
  if (last?.at)
    return { state: 'synced', text: tr('sync.footer_synced', { value1: formatSyncRelative(last.at) }) };
  return { state: 'synced', text: tr('sync.footer_never') };
}
function renderSyncFooter() {
  const node = $('sync-footer');
  if (!node) return;
  if (state.readOnly) {
    node.hidden = true;
    return;
  }
  const info = syncFooterInfo(syncSnapshot);
  if (!info) {
    node.hidden = true;
    return;
  }
  node.hidden = false;
  node.dataset.state = info.state;
  bindText($('sync-footer-label'), () => syncFooterInfo(getSyncSnapshot())?.text || info.text);
  const dot = $('sync-footer-dot');
  if (dot) dot.className = 'status-dot';
  bindAttribute(node, 'aria-label', () => syncFooterInfo(getSyncSnapshot())?.text || info.text);
  bindAttribute(node, 'title', () => syncFooterInfo(getSyncSnapshot())?.text || info.text);
}
function syncHeaderInfo() {
  const nodeId = state.sessionId;
  if (!nodeId || state.projectOverview) return null;
  if (state.readOnly) return null;
  const snapshot = syncSnapshot;
  if (!snapshot?.configured) return null;
  const owner = state.projects.find((p) => (p.sessions || []).some((s) => s.id === nodeId));
  if (owner && owner.sync === false) return { state: 'excluded', text: tr('sync.header_excluded') };
  if (syncCheckingId === nodeId) return { state: 'checking', text: tr('sync.header_checking') };
  if (snapshot.running) return { state: 'checking', text: tr('sync.header_checking') };
  const map = snapshot.sessions || {};
  const st = map[nodeId];
  if (st === 'running') return { state: 'checking', text: tr('sync.header_running') };
  if (st === 'pending') return { state: 'pending', text: tr('sync.header_pending') };
  if (st === 'synced') return { state: 'synced', text: tr('sync.header_synced') };
  return { state: 'pending', text: tr('sync.header_pending') };
}
function syncOriginInfo() {
  const nodeId = state.sessionId;
  if (!nodeId || state.projectOverview) return null;
  if (state.readOnly) return null;
  if (!syncSnapshot?.configured) return null;
  const owner = state.projects.find((p) => (p.sessions || []).some((s) => s.id === nodeId));
  if (owner && owner.sync === false) return null;
  return sessionOriginDevice(nodeId, syncSnapshot);
}
function renderSyncOrigin() {
  const node = $('sync-origin-state');
  if (!node) return;
  const device = syncOriginInfo();
  if (!device) {
    node.hidden = true;
    node.replaceChildren();
    node.style.color = '';
    return;
  }
  node.hidden = false;
  if (!node.querySelector('svg')) node.replaceChildren(icon('monitor'));
  const color = typeof device.color === 'string' ? device.color.toLowerCase() : '';
  node.style.color = color && color !== 'transparent' ? color : '';
  const label = device.name || device.id || '';
  bindAttribute(node, 'aria-label', () => tr('sync.origin_last_on', { value1: label }));
  bindAttribute(node, 'title', () => tr('sync.origin_last_on', { value1: label }));
}
function renderSyncHeader() {
  const node = $('sync-header-state');
  if (!node) {
    renderSyncOrigin();
    return;
  }
  const info = syncHeaderInfo();
  if (!info) {
    node.hidden = true;
    renderSyncOrigin();
    return;
  }
  node.hidden = false;
  node.dataset.state = info.state;
  bindText(node, () => syncHeaderInfo()?.text || info.text);
  bindAttribute(node, 'aria-label', () => syncHeaderInfo()?.text || info.text);
  bindAttribute(node, 'title', () => syncHeaderInfo()?.text || info.text);
  renderSyncOrigin();
}
function openSyncPreferences() {
  settingsUI.openTab('sync');
}
async function checkConversationSync(id, token) {
  if (!id) return;
  if (state.readOnly) return;
  const running = [...state.runs.values()].find((r) => r.sessionId === id && isRunning(r));
  if (running) return;
  const owner = state.projects.find((p) => (p.sessions || []).some((s) => s.id === id));
  if (owner && owner.sync === false) {
    renderSyncHeader();
    return;
  }
  const snapshot = getSyncSnapshot();
  if (snapshot && !snapshot.configured) return;
  const checkId = ++syncCheckGeneration;
  syncCheckingId = id;
  renderSyncHeader();
  const clearCheck = () => {
    if (checkId === syncCheckGeneration && syncCheckingId === id) syncCheckingId = null;
  };
  try {
    const res = await api('/api/sync/session', { method: 'POST', body: { id } });
    if (token !== state.requestId || state.sessionId !== id || checkId !== syncCheckGeneration) return;
    syncCheckingId = null;
    if (res?.state === 'synced' || res?.state === 'pending') patchSyncSession(id, res.state);
    if (res?.state === 'busy') {
      renderSyncHeader();
      void refreshSyncNow();
      return;
    }
    if (res?.state === 'off' || res?.state === 'unconfigured') {
      renderSyncHeader();
      return;
    }
    renderSyncHeader();
    if (res?.changed) {
      await refreshOverview();
      if (token !== state.requestId || state.sessionId !== id) return;
      // A view that stopped being focused while the check ran must not paint
      // globals: mark it dirty so it reloads on its next focus instead.
      if (convViews) {
        const origin = convViews.bySession(id);
        if (origin && !convViews.isFocused(origin.id)) {
          origin.dirty = true;
          convViews.refreshView(origin.id);
          void refreshSyncNow();
          return;
        }
      }
      try {
        const h = await loadRecentViewHistory(id);
        if (token !== state.requestId || state.sessionId !== id) return;
        acceptViewHistory(state, h);
        if (convViews) {
          const view = convViews.bySession(id);
          if (view) {
            acceptViewHistory(view, h);
            if (h?.cwd) view.execCwd = h.cwd;
          }
        }
        if (h?.cwd) state.execCwd = h.cwd;
        renderNavigation();
        renderMessages();
      } catch {}
      void refreshSyncNow();
    } else {
      void refreshSyncNow();
    }
  } catch {
    if (token === state.requestId && state.sessionId === id && checkId === syncCheckGeneration) {
      syncCheckingId = null;
      renderSyncHeader();
    }
  } finally {
    clearCheck();
  }
}
function renderSessions() {
  renderProjects();
}
let projectListSignature = '';
function welcomeProjectText(cwd) {
  const p = state.projects.find((item) => samePath(item.cwd, cwd));
  return p
    ? p.exists === false
      ? tr('ui.dossier_introuvable_2', { value1: p.name })
      : p.name
    : state.readOnly
      ? tr('ui.vos_sessions_apparaitront_ici')
      : tr('ui.ajoutez_un_projet_pour_commencer_2');
}
function renderProjectOverview() {
  const p = project();
  const visible = state.projectOverview && Boolean(p);
  $('project-overview').hidden = !visible;
  document.documentElement.dataset.projectOverview = String(visible);
  const skipLink = document.querySelector('.skip-link');
  skipLink.href = visible || state.readOnly ? '#conversation-scroll' : '#composer';
  bindText(skipLink, () =>
    visible
      ? tr('ui.aller_aux_sessions_du_projet')
      : state.readOnly
        ? tr('ui.aller_a_la_conversation')
        : tr('ui.aller_au_message'),
  );
  if (!visible) return;
  bindText($('project-overview-title'), () => p.name || tr('ui.sessions_du_projet'));
  $('project-new-session').hidden = state.readOnly;
  $('project-new-session').disabled = p.exists === false;
  const sessions = (p.sessions || []).map((s) => ({ ...s, cwd: s.cwd || p.cwd }));
  const pendingRuns = [...state.runs.values()].filter(
    (r) => samePath(r.cwd, p.cwd) && isRunning(r) && !sessions.some((s) => s.id === r.sessionId),
  );
  const count = sessions.filter((s) => !s.archived).length + pendingRuns.length;
  bindText($('project-session-count'), () => tr('count.sessions', { count: count }));
  $('project-show-recent').setAttribute('aria-pressed', String(!state.archived));
  $('project-show-archived').setAttribute('aria-pressed', String(state.archived));
  bindText(document.querySelector('.project-overview-description'), () =>
    state.readOnly
      ? tr('ui.ouvrez_une_conversation_pour_consulter_ses_echanges_et_suivre_l_a')
      : tr('ui.retrouvez_une_conversation_et_reprenez_la_ou_vous_en_etiez'),
  );
  const query = $('project-session-search').value.trim().toLocaleLowerCase(getLanguage());
  // Server sessions arrive in stable manual order; preserve it. Ephemeral runs
  // join the top of unpinned until persisted. Activity never reorders.
  const ephemeralRuns = pendingRuns
    .filter((r) => !sessions.some((s) => s.id && s.id === r.sessionId))
    .map((r) => ({
      id: r.sessionId,
      runId: r.id,
      title: r.prompt?.slice(0, 100) || tr('ui.nouvelle_session'),
      cwd: r.cwd,
      updatedAt: r.startedAt,
    }));
  const ordered = [
    ...sessions.filter((s) => s.pinned),
    ...ephemeralRuns,
    ...sessions.filter((s) => !s.pinned),
  ];
  const items = ordered.filter(
    (s) =>
      Boolean(s.archived) === state.archived &&
      (!query || (s.title || '').toLocaleLowerCase(getLanguage()).includes(query)),
  );
  const runningIds = new Set([...state.runs.values()].filter(isRunning).map((r) => r.sessionId));
  const questionRuns = [...state.runs.values()].filter(hasPendingQuestion);
  const unreadIds = items.filter((s) => sessionActivity.isUnread(s.id)).map((s) => s.id);
  const signature = JSON.stringify([
    p.cwd,
    state.readOnly,
    state.archived,
    query,
    items,
    [...runningIds],
    questionRuns.map((run) => [run.id, run.sessionId]),
    unreadIds,
  ]);
  if (signature === projectListSignature) return;
  projectListSignature = signature;
  const root = $('project-session-list');
  root.replaceChildren();
  for (const s of items) {
    const running = Boolean(s.runId || (s.id && runningIds.has(s.id)));
    const waiting = questionRuns.some(
      (run) => (s.runId && run.id === s.runId) || (s.id && run.sessionId === s.id),
    );
    const unread = unreadIds.includes(s.id);
    const card = el('button', `project-session-card${running && !waiting ? ' is-running' : ''}`);
    card.dataset.activity = waiting ? 'question' : running ? 'running' : unread ? 'unread' : 'idle';
    card.type = 'button';
    if (s.id) card.dataset.sessionId = s.id;
    if (s.runId) card.dataset.runId = s.runId;
    const overviewTint = projectFolderColor(p);
    card.dataset.projectColor = s.pinned ? overviewTint || 'transparent' : 'transparent';
    card.dataset.pinned = String(Boolean(s.pinned));
    const overviewIcon = icon(s.archived ? 'archive' : s.pinned ? 'pin' : 'chat', 'project-session-icon');
    if (s.pinned && overviewTint) overviewIcon.style.color = overviewTint;
    card.append(overviewIcon);
    const content = el('span', 'project-session-content');
    content.append(el('span', 'project-session-title', () => s.title || tr('ui.nouvelle_session')));
    const meta = el('span', 'project-session-meta');
    if (waiting) {
      const status = el('span', 'project-session-question');
      status.append(
        activityDot('question'),
        textNode(() => tr('questions.pending')),
      );
      meta.append(status);
    } else if (running) {
      const status = el('span', 'project-session-running');
      status.append(
        el('span', 'running-dot'),
        textNode(() => tr('ui.agent_en_cours')),
      );
      meta.append(status);
    } else if (unread) {
      const status = el('span', 'project-session-unread');
      status.append(
        activityDot('unread'),
        textNode(() => tr('ui.reponse_non_lue')),
      );
      meta.append(status);
    } else if (s.pinned) meta.append(el('span', '', () => tr('ui.epinglee')));
    if (Number.isFinite(s.messageCount))
      meta.append(el('span', '', () => tr('count.messages', { count: s.messageCount })));
    const date = el('time', '', () => dateLabel(s.updatedAt));
    if (toTime(s.updatedAt)) {
      date.dateTime = new Date(toTime(s.updatedAt)).toISOString();
      bindAttribute(date, 'title', () => new Date(toTime(s.updatedAt)).toLocaleString(getLanguage()));
    }
    meta.append(date);
    content.append(meta);
    card.append(content, icon('chevron', 'project-session-chevron'));
    card.onclick = () => {
      if (s.runId) void selectRun(state.runs.get(s.runId));
      else void selectSession(s.id, s.cwd);
    };
    root.append(card);
  }
  if (!items.length) {
    const empty = el('div', 'project-sessions-empty');
    empty.append(
      icon(query ? 'search' : state.archived ? 'archive' : 'chat'),
      el('h2', '', () =>
        query
          ? tr('ui.aucun_resultat')
          : state.archived
            ? tr('ui.aucune_session_archivee_2')
            : tr('ui.votre_premiere_session'),
      ),
      el('p', '', () =>
        query
          ? tr('ui.essayez_un_autre_mot_pour_retrouver_votre_conversation')
          : state.archived
            ? tr('ui.les_conversations_archivees_de_ce_projet_apparaitront_ici')
            : state.readOnly
              ? tr('ui.ce_projet_ne_contient_pas_encore_de_conversation')
              : tr('ui.creez_une_session_pour_commencer_a_travailler_avec_prime_agent'),
      ),
    );
    root.append(empty);
  }
}
// Informative only: the Git state recorded by the conversation (possibly on
// another PC) compared with this PC's current HEAD for the project.
function renderSessionGit(git, head, own = $, context = { readOnly: state.readOnly, run: activeRun() }) {
  const $ = own;
  const row = $('detail-git-row');
  row.hidden = !git;
  $('detail-git-align-row').hidden = true;
  if (!git) return;
  const short = (commit) => (commit ? commit.slice(0, 7) : '');
  const label = (g) => [g.branch, short(g.commit)].filter(Boolean).join(' · ');
  const same = head && head.commit && head.commit === git.commit;
  const local = head && (head.branch || head.commit) && !same ? label(head) : '';
  const dd = $('detail-git');
  dd.replaceChildren(
    el('span', 'detail-git-recorded', () => label(git)),
    el('span', 'detail-git-local', () =>
      same ? tr('session.git_same') : local ? tr('session.git_local', { value1: local }) : '',
    ),
  );
  // Offer alignment only when this PC differs and nothing runs in the project.
  $('detail-git-align-row').hidden =
    same || !git.commit || !head || context.readOnly || context.unavailable || isRunning(context.run);
  bindAttribute(dd, 'title', () =>
    [git.repo, git.commit, git.at ? tr('session.git_recorded', { value1: dateLabel(git.at) }) : '']
      .filter(Boolean)
      .join('\n'),
  );
}
async function alignSessionGit(id = 'session', button = $('detail-git-align')) {
  const context = toolContext(id);
  const s = context.session,
    git = s?.git;
  if (!git?.commit || context.readOnly || context.unavailable || !context.online || isRunning(context.run))
    return;
  const dialog = $('git-align-dialog');
  if (dialog.open) return;
  const target = [git.branch, git.commit.slice(0, 7)].filter(Boolean).join(' · ');
  bindText($('git-align-note'), () => tr('git.align_note', { value1: target }));
  dialog.returnValue = '';
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  const current = toolContext(id);
  if (
    dialog.returnValue !== 'confirm' ||
    current.readOnly ||
    current.unavailable ||
    !current.online ||
    !sameToolContext(current, context) ||
    current.session?.git?.commit !== git.commit ||
    isRunning(current.run)
  )
    return;
  button.disabled = true;
  try {
    const result = await api('/api/projects/git-align', { method: 'POST', body: { sessionId: s.id } });
    if (result.state === 'already') toast(() => tr('git.align_already'));
    else if (result.state === 'ahead') toast(() => tr('git.align_ahead', { value1: result.branch }));
    else toast(() => tr('git.align_done', { value1: target }));
    await refreshOverview();
  } catch (error) {
    toast(() => translateKnown(error.message), true);
  } finally {
    button.disabled = false;
  }
}
function renderMissingProject(scroller, cwd) {
  const previous = scroller.previousElementSibling;
  const notice = previous?.classList.contains('project-relink') ? previous : null;
  const missing = cwd && state.projects.some(p => samePath(p.cwd, cwd) && p.exists === false);
  const canPick = !state.remote && !state.readOnly && state.directoryPickerAvailable;
  if (missing && notice?.dataset.cwd === cwd && !!notice.querySelector('button') === !!canPick) return;
  notice?.remove();
  if (!missing) return;
  const row = document.createElement('div');
  row.className = 'project-relink';
  row.dataset.cwd = cwd;
  row.setAttribute('role', 'status');
  const message = document.createElement('span');
  bindText(message, () => tr(canPick ? 'projects.missingFolder' : 'ui.le_dossier_de_ce_projet_est_introuvable_ses_conversations_restent'));
  row.append(message);
  if (canPick) {
    const button = document.createElement('button');
    button.type = 'button';
    bindText(button, () => tr('projects.relink'));
    button.onclick = () => relinkProject(cwd, button);
    row.append(button);
  }
  scroller.before(row);
}
function renderDetails() {
  syncFind();
  const p = project(),
    s = session(),
    run = activeRun();
  bindText($('header-project'), () => p?.name || tr('ui.espace_de_travail'));
  bindAttribute($('header-project'), 'title', () => p?.cwd || '');
  $('header-project').disabled = !p;
  bindAttribute($('header-project'), 'aria-label', () =>
    p ? tr('ui.afficher_les_sessions_de', { value1: p.name }) : tr('ui.espace_de_travail'),
  );
  bindText(
    $('header-session'),
    () =>
      s?.title ||
      (run
        ? tr('ui.session_en_cours')
        : state.projectOverview
          ? tr('ui.sessions')
          : state.readOnly
            ? tr('ui.consultation_des_sessions')
            : tr('ui.nouvelle_session')),
  );
  bindAttribute($('header-session'), 'title', () => $('header-session').textContent);
  bindAttribute(document, 'title', () =>
    s?.title ? `${s.title} · Prime Agent Studio` : 'Prime Agent Studio',
  );
  bindText($('welcome-project').lastElementChild, () =>
    welcomeProjectText(dockingUI?.active ? convViews?.byId(PRIMARY_VIEW_ID)?.projectCwd : state.projectCwd),
  );
  $('session-state').hidden = !isRunning(run);
  bindText($('session-state'), () => tr('ui.agent_en_cours'));
  if (toolViews) renderToolSession(toolViews.entries.get('session'));
  renderMissingProject($('conversation-scroll'), dockingUI?.active ? convViews.byId(PRIMARY_VIEW_ID)?.projectCwd : p?.cwd);
  if (dockingUI?.active) {
    for (const view of convViews.views.values()) {
      if (view.shell?.scroller) renderMissingProject(view.shell.scroller, view.projectCwd);
    }
  }
  if (state.online && state.version?.available !== false && $('global-banner').dataset.persistent !== 'true') banner('');
  inspectorUI?.update();
}
function renderNavigation() {
  renderProjects();
  renderSessions();
  renderProjectOverview();
  renderDetails();
  try { updateHistoryButtons(); } catch {}
  try {
    convViews?.refreshTitles();
  } catch {}
  archivesUI?.update();
  worktreesUI?.update();
  updateComposer();
  if ($('open-roadmap')) $('open-roadmap').disabled = !state.projectCwd;
  renderRoadmapSummary();
  updateToolPanels();
}
marked.setOptions({ gfm: true, breaks: false });
// One shared checker: every rendered message asks which of its file
// references exist, in batched read-only requests (also allowed in remote
// consultation).
const fileReferences = createReferenceChecker((cwd, basePath, references) => {
  const query = new URLSearchParams({ cwd, basePath });
  for (const reference of references) query.append('reference', reference);
  return api(`/api/project-files/check?${query}`).then((data) => data.results);
});
// Outside-preview preference flips link eligibility immediately: drop cached
// check answers and re-render so outside references gain/lose their link.
try {
  onAllowOutsidePreviewChange(() => {
    try { fileReferences.clear?.(); } catch {}
    try { messageNodes.clear(); } catch {}
    try {
      if (typeof convViews !== 'undefined' && convViews) {
        for (const view of convViews.views.values()) convViews.markDirty(view.id);
      }
    } catch {}
    try { renderMessages(true); } catch {}
  });
} catch {}
function markdown(text, { cwd = execCwdOf(), basePath = '', imageRoot, streaming = false } = {}) {
  const n = el('div', 'markdown');
  const references = [],
    images = [];
  n.dataset.i18nIgnore = '';
  n.innerHTML = DOMPurify.sanitize(
    marked.parse(String(text || ''), { renderer: fileLinkRenderer(marked, references, images) }),
    {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        'style',
        'img',
        'picture',
        'source',
        'form',
        'input',
        'button',
        'textarea',
        'select',
        'iframe',
        'video',
        'audio',
        'object',
        'embed',
        'svg',
        'math',
      ],
      FORBID_ATTR: ['style', 'id', 'name', 'target'],
      ALLOW_DATA_ATTR: false,
      ADD_ATTR: ['data-studio-file', 'data-studio-image'],
    },
  );
  bindFileLinks(n, references, (reference, anchor) => openChatMedia(anchor, reference,
    () => inspectorUI?.openDocument(reference, { cwd, basePath })), {
    context: () => ({
      cwd,
      basePath,
      remote: state.remote,
      readOnly: state.readOnly,
      nativeFileOpen: state.nativeFileOpen,
      online: state.online,
    }),
    resolve: (reference, context) =>
      api(
        `/api/project-files/resolve?${new URLSearchParams({ cwd: context.cwd, reference, basePath: context.basePath || '' })}`,
      ),
    reveal: (reference, context) =>
      api('/api/projects/open', {
        method: 'POST',
        body: { cwd: context.cwd, reference, basePath: context.basePath || '' },
      }),
    copy: (text) => copyText(text),
    check: (reference, context) => fileReferences.check(context.cwd, context.basePath || '', reference),
    toast,
  });
  bindInlineImages(n, images, { cwd, basePath, imageRoot });
  n.querySelectorAll('a').forEach((a) => {
    if (a.matches('.document-link, .document-link-pending, .document-link-missing')) return;
    const href = a.getAttribute('href') || '';
    if (!/^(https?:|mailto:|#|\/)/i.test(href)) {
      a.removeAttribute('href');
      bindAttribute(a, 'title', () => href);
    } else if (/^https?:/i.test(href)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  });
  n.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    if (!code) return;
    const bar = el('div', 'code-bar'),
      lang = (code.className.match(/language-([\w+#.-]+)/) || [])[1] || 'code';
    bar.append(el('span', '', () => lang));
    const b = el('button', 'copy-code');
    b.type = 'button';
    b.append(
      icon('copy'),
      textNode(() => tr('ui.copier')),
    );
    b.onclick = () => copyText(code.textContent, () => tr('ui.code_copie'));
    bar.append(b);
    pre.prepend(bar);
    // Highlighting reads this attribute; unknown fences get '' and stay plain.
    pre.dataset.hlLanguage = lang === 'code' ? '' : lang;
  });
  // Off the critical path: only visible blocks are painted, cached by
  // language + text, and never while a message is still streaming.
  enhanceCodeBlocks(n, {
    enabled: !streaming && prefs.codeHighlight !== false,
  });
  return n;
}
function stringify(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v.content))
    return v.content
      .map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[Image]' : JSON.stringify(c)))
      .join('\n');
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}
const openDetails = new Map();
function makeDetails(className, key, defaultOpen = false) {
  const d = el('details', className);
  d.open = openDetails.get(key) ?? defaultOpen;
  d.addEventListener('toggle', () => {
    if (d.isConnected) openDetails.set(key, d.open);
  });
  return d;
}
// In-place tool patch: preserves open + scrollable <pre> + selection.
// Returns the same <details> on success, null to fall back to renderTool
// (browser_/question blocks, placeholder -> labelled slots).
function patchToolBlock(node, t) {
  if (!node || node.tagName !== 'DETAILS' || !node.classList.contains('tool-block')) return null;
  if (!t || t.name?.startsWith('browser_') || t.name === 'question') return null;
  const summary = node.querySelector(':scope > summary');
  const content = node.querySelector(':scope > .tool-content');
  if (!summary || !content) return null;
  const fresh = renderTool(t, node.dataset.messageId);
  const freshSummary = fresh.querySelector(':scope > summary');
  if (freshSummary) summary.replaceChildren(...freshSummary.childNodes);
  const freshContent = fresh.querySelector(':scope > .tool-content');
  const curKids = [...content.childNodes];
  const freshKids = [...(freshContent?.childNodes || [])];
  const curHasLabel = curKids.some((n) => n.tagName === 'H4');
  const freshHasLabel = freshKids.some((n) => n.tagName === 'H4');
  if (curHasLabel !== freshHasLabel) {
    content.replaceChildren(...freshKids);
    return node;
  }
  const curPres = curKids.filter((n) => n.tagName === 'PRE');
  const freshPres = freshKids.filter((n) => n.tagName === 'PRE');
  if (freshPres.length < curPres.length) return null;
  for (const [i, pre] of curPres.entries()) {
    const next = freshPres[i].textContent;
    if (pre.textContent === next) continue;
    const follow = node.open && pre.clientHeight && pre.scrollHeight - pre.clientHeight - pre.scrollTop <= 4;
    if (pre.firstChild?.nodeType === 3 && next.startsWith(pre.textContent))
      pre.firstChild.appendData(next.slice(pre.textContent.length));
    bindText(pre, next);
    if (follow) pre.scrollTop = pre.scrollHeight;
  }
  if (freshPres.length > curPres.length) {
    content.append(...freshKids.slice(curKids.length));
    if (node.open) freshPres.at(-1).scrollTop = freshPres.at(-1).scrollHeight;
  }
  return node;
}
function renderTool(t, messageId, cwd) {
  const viewCwd = typeof cwd === 'string' && cwd ? cwd : undefined;
  const d = makeDetails('tool-block', `tool:${t.id || messageId}`),
    summary = el('summary');
  // Owning-view scoping anchor (observable in DOM, no visual change): tool
  // blocks always carry their view's project, never ambient focus.
  if (viewCwd) d.dataset.cwd = viewCwd;
  const status =
    t.status === 'running'
      ? tr('ui.en_cours')
      : t.isError
        ? tr('common.error')
        : t.status === 'pending'
          ? tr('ui.preparation')
          : tr('ui.termine');
  summary.append(
    icon(t.status === 'running' ? 'terminal' : 'tool'),
    el('span', 'tool-name', () => t.name || tr('common.tool')),
    el('span', `tool-status${t.isError ? ' error' : ''}`, () => translateKnown(status)),
    icon('chevron', 'chevron'),
  );
  d.append(summary);
  const content = el('div', 'tool-content');
  if (t.name?.startsWith('browser_') && renderBrowserTool({ t, d, summary, content, status, el, icon, stringify })) return d;
  if (t.name === 'question') {
    let result;
    try {
      result = JSON.parse(t.result);
    } catch {
      /* Pending native result. */
    }
    const questions = result?.questions || t.args?.questions || [{ question: result?.question || t.args?.question }];
    questions.forEach((question, index) => {
      const answer = result?.answers?.[index] || (index === 0 ? result : null);
      content.append(el('p', '', () => question.question || tr('questions.title')));
      content.append(el('p', '', () => answer
        ? answer.skipped ? tr('questions.skipped') : answer.answer
          ? `${tr('questions.answered')} ${answer.answer}` : tr('questions.closed')
        : ['pending', 'running'].includes(t.status) ? tr('questions.waiting') : tr('questions.closed')));
    });
    d.append(content);
    return d;
  }
  if (t.args != null)
    content.append(
      el('h4', '', () => tr('ui.parametres')),
      el('pre', '', () => stringify(t.args)),
    );
  if (t.result != null)
    content.append(
      el('h4', '', () => tr('ui.resultat_2')),
      el('pre', '', () => stringify(t.result)),
    );
  if (!content.childNodes.length) content.append(el('pre', '', () => tr('ui.en_attente_du_resultat')));
  d.append(content);
  return d;
}
const messageNodes = new Map();
function renderMessage(m, index, nodes = messageNodes, cwd) {
  const renderCwd = typeof cwd === 'string' && cwd ? cwd : undefined;
  const id = m.id || `history-${index}`,
    signature = JSON.stringify(m),
    old = nodes.get(id);
  if (old?.signature === signature) return old.node;
  const notice = renderGoalNotice(m, id, { el, icon, makeDetails, dateLabel });
  if (notice) {
    nodes.set(id, { node: notice, signature });
    return notice;
  }
  const agent =
    m.agentMessage ||
    (m.role === 'system' && (!m.customType || m.customType === 'agent_message')
      ? parseAgentEnvelope(m.text)
      : null);
  if (agent) {
    const card = el('article', 'message system agent-message');
    card.dataset.messageId = id;
    const disclosure = makeDetails('agent-message-disclosure', `agent-message:${id}`);
    const summary = el('summary', 'agent-message-summary');
    const header = el('span', 'agent-message-heading');
    header.append(
      el('span', 'agent-message-author', () => agent.name || tr('agents.message_title')),
      el('span', 'agent-message-badge', () =>
        tr(
          agent.relationship === 'child'
            ? 'agents.message_child'
            : agent.relationship === 'parent'
              ? 'agents.parent'
              : 'agents.message_title',
        ),
      ),
      el('span', 'message-time', () => dateLabel(m.timestamp)),
    );
    const body = el('div', 'agent-message-body');
    const content = markdown(agent.text, renderCwd ? { cwd: renderCwd } : undefined);
    const preview = el('span', 'agent-message-preview', () =>
      content.textContent.replace(/\s+/g, ' ').trim(),
    );
    summary.append(icon('chevron', 'agent-message-chevron'), header, preview);
    body.append(content);
    const details = makeDetails('agent-message-details', `agent-source:${id}`);
    details.append(el('summary', '', () => tr('agents.details')));
    const metadata = el('dl');
    for (const [label, value] of [
      ['agents.sender', agent.sender],
      ['agents.recipient', agent.target],
      ['agents.identifier', agent.id],
    ]) {
      if (value)
        metadata.append(
          el('dt', '', () => tr(label)),
          el('dd', '', () => value),
        );
    }
    details.append(metadata);
    body.append(details);
    disclosure.append(summary, body);
    card.append(disclosure);
    nodes.set(id, { node: card, signature });
    return card;
  }
  const n = el('article', `message ${['assistant', 'user'].includes(m.role) ? m.role : 'system'}`);
  n.dataset.messageId = id;
  const heading = el('div', 'message-heading'),
    avatar = el('span', 'message-avatar');
  avatar.append(m.role === 'user' ? icon('user') : icon('model'));
  heading.append(
    avatar,
    el('span', 'message-author', () =>
      m.role === 'user' ? tr('ui.vous') : m.role === 'assistant' ? 'Prime Agent' : tr('ui.contexte'),
    ),
  );
  if (m.model) {
    const model = el('span', 'message-model', () => String(m.model).split('/').pop());
    bindAttribute(model, 'title', () => String(m.model));
    heading.append(model);
  }
  heading.append(el('span', 'message-time', () => dateLabel(m.timestamp)));
  n.append(heading);
  const body = el('div', 'message-body');
  if (m.role === 'user') {
    const goal = goalCommand(m.text);
    const blocks = parseSkillBlocks(m.text || '');
    const hasSkill = blocks.some((part) => part.type === 'skill');
    if (goal) {
      const label = el('span', 'goal-label');
      label.append(icon('target'), textNode(() => tr('goal.label')));
      body.append(label, textNode(() => goal.objective));
    } else if (!hasSkill) bindText(body, () => m.text || '');
    else {
      for (const part of blocks) {
        if (part.type === 'skill') {
          const disclosure = makeDetails('tool-block skill-block', `skill:${id}:${part.name}`);
          const summary = el('summary');
          summary.append(
            icon('tool'),
            el('span', 'tool-name', () => `${tr('ui.skill')} · ${part.name}`),
            icon('chevron', 'chevron'),
          );
          disclosure.append(summary);
          const content = el('div', 'tool-content');
          content.append(el('h4', '', () => tr('ui.contenu_du_skill')));
          const pre = el('pre');
          pre.textContent = part.content;
          content.append(pre);
          if (part.location) content.append(el('span', 'command-source', () => part.location));
          disclosure.append(content);
          body.append(disclosure);
        } else {
          const text = el('div', 'user-text');
          bindText(text, () => part.text);
          body.append(text);
        }
      }
    }
  } else {
    if (m.thinking) {
      const d = makeDetails('thinking-block', `thinking:${id}`, reasoningMode(prefs) === 'expanded'),
        s = el('summary');
      s.append(
        icon('brain'),
        el('span', '', () => (m.streaming ? tr('ui.reflexion_en_cours') : tr('ui.raisonnement'))),
        icon('chevron', 'chevron'),
      );
      const content = el('div', 'thinking-content reasoning-markdown');
      content.append(
        markdown(m.thinking, { cwd: renderCwd, streaming: m.streaming }),
      );
      d.hidden = reasoningMode(prefs) === 'hidden';
      d.append(s, content);
      body.append(d);
    }
    if (m.text)
      body.append(markdown(m.text, { cwd: renderCwd, streaming: m.streaming }));
    for (const tool of m.tools || []) body.append(renderTool(tool, id));
    if (translateKnown(m.error)) body.append(el('div', 'message-error', () => translateKnown(m.error)));
    if (m.streaming) body.append(el('span', 'stream-caret'));
    if (!m.text && !m.thinking && !m.tools?.length && !translateKnown(m.error) && !m.streaming)
      body.append(
        el('span', '', () =>
          m.stopReason === 'aborted' ? tr('ui.reponse_interrompue') : tr('ui.aucun_contenu_textuel'),
        ),
      );
  }
  if (m.attachments?.length) body.append(renderImages(m.attachments));
  n.append(body);
  if (m.text) {
    const actions = el('div', 'message-actions'),
      b = el('button', '');
    b.append(
      icon('copy'),
      textNode(() => tr('ui.copier')),
    );
    b.onclick = () => {
      copyText(readableCopyText(m.role, m.text), () => tr('ui.message_copie'));
    };
    actions.append(b);
    n.append(actions);
  }
  if (
    m.role === 'system' &&
    !m.error &&
    !m.isError &&
    ['compaction', 'branch_summary'].includes(m.customType)
  ) {
    n.classList.add('context-summary');
    const disclosure = makeDetails('context-disclosure', `context:${id}`);
    const summary = el('summary');
    summary.append(
      icon('chevron', 'context-chevron'),
      el('span', 'context-title', () =>
        tr(m.customType === 'compaction' ? 'ui.context_compacted' : 'ui.context_branch_summary'),
      ),
      el('span', 'context-hint', () => tr('ui.context_view_summary')),
      el('span', 'message-time', () => dateLabel(m.timestamp)),
    );
    // Move the existing content and copy action, not a shortened copy of the message.
    disclosure.append(summary, ...Array.from(n.children).filter((child) => child !== heading));
    n.replaceChildren(disclosure);
  }
  nodes.set(id, { node: n, signature });
  return n;
}
const renderVoteButtons = (target) => voteButtons(target, { api, icon, toast });
const conversationRenderer = createConversationRenderer({
  renderVoteButtons,
  windowed: true,
  renderInteractions: (message) => questionsUI?.partsFor(message) || [],
  el,
  icon,
  markdown,
  renderTool,
  patchTool: patchToolBlock,
  makeDetails,
  dateLabel,
  copyText,
  reasoningMode: () => reasoningMode(prefs),
  codeHighlight: () => prefs.codeHighlight !== false,
  renderMessage,
});

// Multi-conversation view registry (approach B). The manager owns view shells,
// per-view scroll/draft/generation slots and host adoption; globals below keep
// mirroring the FOCUSED view so every singleton engine (Roadmap, Inspector,
// questions, live queue, SSE fan-out) behaves exactly as before.
convViews = createConversationViews({
  read: readStorage,
  write: writeStorage,
  getDocking,
  renderer: {
    renderVoteButtons,
    windowed: true,
    el,
    icon,
    markdown,
    renderTool,
    patchTool: patchToolBlock,
    makeDetails,
    dateLabel,
    copyText,
    renderMessage,
    reasoningMode: () => reasoningMode(prefs),
    codeHighlight: () => prefs.codeHighlight !== false,
  },
  getRun: (id) => state.runs.get(id),
  isRunActive: (run) => isRunning(run),
  getSessionTitle: (id) => session(id)?.title || '',
  getHostText: () => composerText(),
  setHostText: (text) => setComposerText(text),
  afterTextRestore: (view) => {
    const units = view && convViews?.isFocused(view.id) ? convViews.liveUnits(view) : view?.units;
    resizeComposer(units?.nodes.textarea, view);
  },
  hostRender: (force) => renderMessages(force),
  historyRenderOptions: (view) => historyRenderOptions(view),
  renderNavigation: () => renderNavigation(),
  saveSelection: () => saveSelection(),
  peekImages: (key) => imageComposer?.peek(key) || { count: 0, pending: 0, loading: false },
  clearHostNodes: () => messageNodes.clear(),
  paintViewChrome: (view) => paintViewChrome(view),
  markSessionRead: (view) => markVisibleSessionRead(view),
  welcomeProjectText,
  // Pre-bootstrap the access mode is unknown: act readonly so dock captures
  // can neither erase a restored draft with an empty composer nor render
  // private stored drafts. Bootstrap restores normally once initialized.
  isReadOnly: () => !state.initialized || state.readOnly,
  getHostScrollState: () => getHostScrollState(),
  restoreHostScrollState: (saved) => restoreHostScrollState(saved),
  onToast: (message, error) => toast(message, error),
  afterFocus: (view) => {
    const units = convViews?.liveUnits(view);
    (units?.images || imageComposer)?.update();
    (units?.commands || commandsUI)?.update();
    (units?.live || liveMessagesUI)?.update();
    (units?.questions || questionsUI)?.update();
    computerUseUI?.onSessionChange();
    updateComposer();
    if (view) ensureViewUnits(view);
    updateToolPanels();
  },
  mirrorToGlobal: (view) => {
    state.sessionId = view.sessionId;
    state.viewRunId = view.viewRunId;
    state.history = view.history;
    state.execCwd = view.execCwd;
    state.projectCwd = view.projectCwd;
    state.projectOverview = false;
    state.loading = view.loading;
    state.requestId++;
  },
});
// True only at the actual bottom. Follow mode reattaches exclusively here, so even a
// small upward gesture near the bottom still detaches.
function atConversationBottom() {
  const s = $('conversation-scroll');
  return s.scrollHeight - s.scrollTop - s.clientHeight < 3;
}
function markVisibleSessionRead(view = null) {
  const live = convViews?.composerLive?.() && dockingUI?.active;
  const target = view || (live ? convViews.byId(PRIMARY_VIEW_ID) : convViews?.focused());
  if (!target || !target.sessionId) return;
  if (document.hidden || target.loading || state.projectOverview) return;
  // Every caller (paint, scroll, focus refresh) must check the owning viewport.
  // A parked shell or a periodic overview refresh must not acknowledge unseen text.
  if (dockingUI?.active && !dockingUI.visiblePanels().includes(target.id)) return;
  if (!live && target !== convViews?.focused()) return;
  const pane = live && target.id !== PRIMARY_VIEW_ID;
  const scroller = pane ? target.shell?.scroller : $('conversation-scroll');
  if (pane && target.shell?.bg?.hidden) return;
  if (!scroller?.getClientRects().length || scroller.clientHeight <= 0 || scroller.clientWidth <= 0) return;
  if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight >= (pane ? 3 : 110)) return;
  const run = runForView(target);
  if (isRunning(run)) return;
  if (document.querySelector('dialog:modal, #sidebar.mobile-open, #details-panel.mobile-open')) return;
  const msgs = run && run.initialized ? [...(run.base || []), ...(run.messages || [])] : target.history || [];
  // An optimistic/live run has a newer answer than the pre-run page receipt.
  const fetchedPage = run?.initialized ? null : historyPageFor(target);
  if (sessionActivity.markRead(target.sessionId, msgs, fetchedPage?.meta ? fetchedPage.receipt : null)) {
    renderProjects();
    renderSessions();
    renderProjectOverview();
  }
}
// Host-scroller routing; viewport gates live in the shared acknowledgement path.
function markHostSessionRead() {
  markVisibleSessionRead();
}
async function syncSessionActivity() {
  const token = state.requestId;
  const owner = historyOwner(),
    ownerId = owner?.sessionId,
    ownerToken = owner?.token;
  const histories = await sessionActivity.sync(allSessions(), [...state.runs.values()], {
    activeSessionId: state.sessionId,
  });
  const current = histories.find((history) => history.id === state.sessionId);
  if (
    current &&
    token === state.requestId &&
    (!owner || historyBindingCurrent(owner, ownerId, ownerToken)) &&
    !state.loading &&
    !state.viewRunId &&
    !isRunning(activeRun())
  ) {
    acceptViewHistory(state, current);
    if (convViews) {
      const view = convViews.focused();
      if (view && view.sessionId === state.sessionId) acceptViewHistory(view, current);
    }
    renderMessages();
  }
  markVisibleSessionRead(convViews?.focused());
  renderProjects();
  renderSessions();
  renderProjectOverview();
}
function conversationVisible() {
  if (convViews?.composerLive?.())
    return !dockingUI?.active || dockingUI.visiblePanels().includes('conversation');
  if (convViews) return convViews.hostVisible();
  return !dockingUI?.active || dockingUI.visiblePanels().includes('conversation');
}
function resizeDockedConversation(panes = dockingUI?.visiblePanels()) {
  if (dockingUI?.active) {
    for (const id of panes) {
      const view = convViews?.byId(id);
      if (view?.units) resizeComposer(view.units.nodes.textarea, view);
    }
  } else resizeComposer($('composer'));
  if (!conversationVisible()) return;
  if (!followConversation) return;
  cancelAnimationFrame(bottomScrollFrame);
  bottomScrollFrame = requestAnimationFrame(() => {
    bottomScrollFrame = 0;
    if (followConversation && conversationVisible()) scrollBottom();
  });
}
function scrollBottom(smooth = false) {
  cancelAnimationFrame(bottomScrollFrame);
  bottomScrollFrame = 0;
  followConversation = true;
  if (!conversationVisible()) return;
  $('conversation-scroll').scrollTo({
    top: $('conversation-scroll').scrollHeight,
    behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
  });
  $('scroll-bottom').hidden = true;
  markHostSessionRead();
}
function detachConversation() {
  followConversation = false;
  cancelAnimationFrame(bottomScrollFrame);
  bottomScrollFrame = 0;
  lastConversationTop = $('conversation-scroll').scrollTop;
  $('scroll-bottom').hidden = state.projectOverview || atConversationBottom();
}
// Per-view scroll contract (injected into the conversation manager): globals
// always describe the focused view. Capture saves top+follow; restore cancels
// any pending bottom snap and applies the view's saved pair consistently.
function getHostScrollState() {
  const scroller = $('conversation-scroll');
  return { top: scroller ? scroller.scrollTop : 0, follow: followConversation !== false };
}
function restoreHostScrollState(saved) {
  const scroller = $('conversation-scroll');
  cancelAnimationFrame(bottomScrollFrame);
  bottomScrollFrame = 0;
  followConversation = !saved || saved.follow !== false;
  if (scroller) {
    scroller.scrollTop = Math.max(0, saved?.top || 0);
    lastConversationTop = scroller.scrollTop;
  }
  $('scroll-bottom').hidden = state.projectOverview || atConversationBottom();
}
let renderScheduled = false;
// Explicit per-frame owner routing: SSE deltas name their run; the frame
// repaints only panes bound to a named run (null = unqualified, repaint all).
// Identity-based (run object), never length/seq watermarks.
const pendingRenderRuns = new Set();
let bottomScrollFrame = 0;
let followConversation = true;
let lastConversationTop = 0;
function scheduleMessages(onlyRun = null) {
  pendingRenderRuns.add(onlyRun);
  if (renderScheduled) {
    // A concurrent second run widens the pending frame instead of stealing it.
    return;
  }
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    const onlyRuns = pendingRenderRuns.has(null) ? null : new Set(pendingRenderRuns);
    pendingRenderRuns.clear();
    renderMessages(false, onlyRuns);
    renderDetails();
    updateComposer();
  });
}
function renderMessages(forceScroll = false, onlyRuns = null) {
  // Live routing: the host column always shows the primary view; the focused
  // dynamic view renders in its own shell. Force applies to the focused target
  // only, so selecting a session never yanks the primary pane. Undocked (or
  // pre-enable) keeps the legacy single-view path verbatim.
  // Owner-routed frame: only panes bound to a pending run repaint. Unrelated
  // focused/primary transcripts keep their DOM; needed chrome still refreshes
  // in the scheduleMessages frame via renderDetails/updateComposer.
  if (convViews?.composerLive?.() && dockingUI?.active) {
    const primary = convViews.byId(PRIMARY_VIEW_ID);
    renderHostPrimary(forceScroll && convViews.isFocused(PRIMARY_VIEW_ID), primary, onlyRuns);
    const focused = convViews.focused();
    if (focused && focused.id !== PRIMARY_VIEW_ID && (!onlyRuns || onlyRuns.has(runForView(focused))))
      convViews.renderViewNow(focused.id, forceScroll);
    return;
  }
  cancelAnimationFrame(bottomScrollFrame);
  bottomScrollFrame = 0;
  if (forceScroll) {
    // Explicit navigation / new-run switches always restart from the bottom.
    followConversation = true;
  }
  const stick = forceScroll || followConversation,
    messages = activeMessages();
  paintHostMessages(messages, stick);
}
// Host transcript always shows the primary view (globals are primary-scoped
// post-enable: dynamic restores never touch them). Inline question forms use
// the singleton (focused run) — a documented transient edge when a background
// run holds pending questions while primary is visible; the standalone root
// below the transcript always shows the focused run.
function renderHostPrimary(forceScroll = false, primary = null, onlyRuns = null) {
  const view = primary || (convViews ? convViews.byId(PRIMARY_VIEW_ID) : null);
  if (!view || (dockingUI?.active && !dockingUI.visiblePanels().includes(PRIMARY_VIEW_ID))) return;
  if (onlyRuns && !onlyRuns.has(runForView(view))) return;
  cancelAnimationFrame(bottomScrollFrame);
  bottomScrollFrame = 0;
  if (forceScroll) followConversation = true;
  const run = runForView(view);
  const stick = forceScroll || followConversation;
  const messages =
    run && run.initialized ? [...(run.base || []), ...(run.messages || [])] : view.history || [];
  paintHostMessages(messages, stick, view);
  // Panes repaint their own composer; the host one follows its run even unfocused.
  if (!convViews.isFocused(view.id)) updateComposer(view);
}
function paintHostMessages(messages, stick, view) {
  const source = view || state;
  $('welcome').hidden = state.projectOverview || messages.length > 0 || source.loading;
  $('conversation-loading').hidden = !source.loading;
  $('messages').hidden = state.projectOverview || source.loading;
  const root = $('messages'),
    keep = new Set();
  questionsUI?.update();
  const windowInfo = conversationRenderer.render(root, messages, view ? historyRenderOptions(view) : historyRenderOptions());
  if (windowInfo?.anchorPreserved) {
    lastConversationTop = windowInfo.scrollTop;
    if (view) view.scrollTop = windowInfo.scrollTop;
  }
  messages.forEach((m, i) => keep.add(m.id || `history-${i}`));
  for (const key of messageNodes.keys()) if (!keep.has(key)) messageNodes.delete(key);
  if (!messages.length && !source.loading) {
    $('conversation-scroll').scrollTop = 0;
    $('scroll-bottom').hidden = true;
  } else if (stick && !windowInfo?.anchorPreserved)
    // Re-check followConversation when the frame fires: the user may have scrolled up
    // between render and paint, and scrollBottom() itself would otherwise reattach.
    bottomScrollFrame = requestAnimationFrame(() => {
      bottomScrollFrame = 0;
      if (followConversation) scrollBottom();
    });
  else $('scroll-bottom').hidden = state.projectOverview || atConversationBottom();
}
function closeSidebar() {
  $('sidebar').classList.remove('mobile-open');
  $('mobile-backdrop').hidden = true;
}
function openSidebar() {
  $('sidebar').classList.add('mobile-open');
  $('mobile-backdrop').hidden = false;
}
function resetView() {
  state.history = [];
  state.viewRunId = null;
  state.sessionId = null;
  state.loading = false;
  state.projectOverview = false;
  state.requestId++;
  messageNodes.clear();
}
function newSession(execCwd, projectCwd = state.projectCwd, opts = {}) {
  if (state.readOnly) return;
  // Direct onclick wiring passes a MouseEvent as the first argument. Only a
  // non-empty string is a valid execution cwd. Every caller routes through
  // here, so ignore anything else and fall back to the selected project.
  const maybeOpts = execCwd && typeof execCwd === 'object' && (execCwd.fromHistory !== undefined || execCwd.historyEntry !== undefined) ? execCwd : null;
  if (maybeOpts) {
    opts = maybeOpts;
    execCwd = undefined;
  }
  const fromHistory = opts?.fromHistory === true;
  if (!fromHistory && historyNavSilence) {
    historyNavSilence = false;
    historyTargetViewId = null;
  }
  if (fromHistory && opts?.historySeq !== undefined && !navHistory.isCurrent(opts.historySeq)) return;
  const cwd = typeof execCwd === 'string' && execCwd.trim() ? execCwd : projectCwd;
  const legacy = !convViews;
  if (!fromHistory) {
    try { navHistory.invalidate(); } catch {}
    captureCurrentHistoryScroll();
  }
  saveDraft();
  let view;
  if (legacy) {
    resetView();
    state.projectCwd = projectCwd;
    state.execCwd = cwd;
    selectNewConversationModel();
  } else {
    const binding = {
      kind: 'new',
      sessionId: null,
      viewRunId: null,
      projectCwd,
      execCwd: cwd || projectCwd,
    };
    // Modular creation is additive. Never rebind a tab that owns a conversation,
    // draft or running agent; classic mode still uses its single editor.
    const groupId = convViews.focused()?.shell?.root?.closest('[data-dock-group]')?.dataset.dockGroup;
    view = dockingUI?.active
      ? convViews.createView(binding)
      : convViews.bindFocused(binding, { keepNonce: true });
    if (!view) return; // At the tab limit, leave the previous selection intact.
    if (dockingUI?.active) {
      dockingUI.openPanel(view.id, groupId);
      convViews.focusView(view.id, { reveal: true });
    }
    afterViewFocused();
    selectNewConversationModel();
    projectNavigation?.reveal(state.projectCwd);
  }
  state.archived = false;
  saveSelection();
  restoreDraft();
  renderNavigation();
  renderMessages(true);
  closeSidebar();
  computerUseUI?.onSessionChange();
  if (!state.projectCwd) openProjectDialog();
  else if (legacy) $('composer').focus();
  // A pane composer exists only while docked; classic and mobile use the host editor.
  else ((dockingUI?.active && view?.units?.nodes?.textarea) || $('composer')).focus();
  if (fromHistory) restoreHistoryScroll(opts.historyEntry, opts.historySeq);
  else pushUserSelection();
}
function selectProject(cwd, opts = {}) {
  const fromHistory = opts?.fromHistory === true;
  if (!fromHistory && historyNavSilence) {
    historyNavSilence = false;
    historyTargetViewId = null;
  }
  if (fromHistory && opts?.historySeq !== undefined && !navHistory.isCurrent(opts.historySeq)) return;
  if (!fromHistory) {
    try { navHistory.invalidate(); } catch {}
    captureCurrentHistoryScroll();
  }
  saveDraft();
  if (dockingUI?.canvas) return canvasUI.showProject(cwd);
  if (convViews && dockingUI?.active) {
    // Docked: the overview opens in its own tab (a mounted session-less view of
    // this project is reused), never in place of a conversation.
    const anchor = dockAnchor();
    let view = [...convViews.views.values()].find(
      (v) => anchor.mounted.includes(v.id) && !v.sessionId && !v.viewRunId && samePath(v.projectCwd, cwd),
    );
    if (!view && !canShowDocked(null, anchor)) return;
    view ||= convViews.createView({ kind: 'new', sessionId: null, viewRunId: null, projectCwd: cwd, execCwd: cwd });
    if (!view) return;
    showDocked(view, anchor);
    afterViewFocused();
  } else if (convViews) {
    // The focused panel genuinely becomes the project overview: a fresh
    // session-less binding, so view and globals describe the same target and
    // session dedupe can never return this panel for its old session.
    convViews.bindFocused(
      { kind: 'new', sessionId: null, viewRunId: null, projectCwd: cwd, execCwd: cwd },
    );
    afterViewFocused();
  } else {
    resetView();
  }
  state.sessionId = null;
  state.viewRunId = null;
  state.history = [];
  state.loading = false;
  state.projectOverview = false;
  state.requestId++;
  messageNodes.clear();
  state.projectCwd = cwd;
  state.execCwd = cwd;
  restoreGenerationSettings(null, null);
  projectNavigation?.reveal(cwd);
  state.projectOverview = true;
  state.archived = false;
  $('session-search').value = '';
  $('project-session-search').value = '';
  saveSelection();
  restoreDraft();
  renderNavigation();
  renderMessages(true);
  closeSidebar();
  computerUseUI?.onSessionChange();
  $('project-overview-title').focus({ preventScroll: true });
  if (opts?.fromHistory === true) restoreHistoryScroll(opts.historyEntry, opts.historySeq);
  else pushUserSelection();
}
function runningForSession(id) {
  return id ? [...state.runs.values()].find((r) => r.sessionId === id && isRunning(r)) : null;
}
function runForView(view) {
  if (!view) return null;
  if (view.viewRunId) return state.runs.get(view.viewRunId) || null;
  return runningForSession(view.sessionId);
}
function modelForView(view) {
  if (!view) return state.modelCatalogDefault || '';
  return tripleForView(view).model || state.modelCatalogDefault || '';
}
function imageContextFor(view) {
  return {
    key: convViews.imageKeyOf(view),
    available: state.attachmentsAvailable === true,
    disabled:
      state.readOnly ||
      (view.id === PRIMARY_VIEW_ID && state.projectOverview) ||
      state.sending ||
      !view.projectCwd,
    input: state.models.find((model) => model.id === (modelForView(view) || state.modelCatalogDefault))
      ?.input,
  };
}
function liveContextFor(view) {
  const run = runForView(view);
  return {
    draftKey: convViews.draftKeyFor(view),
    runId: run?.id,
    sessionId: run?.sessionId || view.sessionId,
    cwd: view.execCwd,
    running: isRunning(run),
    stopping: run?.status === 'stopping',
    readOnly: state.readOnly,
    online: state.online,
  };
}
function commandsContextFor(view) {
  return {
    cwd: view.execCwd,
    sessionId: runForView(view)?.sessionId || view.sessionId,
    running: isRunning(runForView(view)),
    readOnly: state.readOnly,
    loading: !!view.loading || (view.id === PRIMARY_VIEW_ID && state.projectOverview),
    remote: state.remote,
  };
}
function questionsContextFor(view) {
  return {
    run: runForView(view),
    readOnly: state.readOnly || !state.online,
    hidden: view.id === PRIMARY_VIEW_ID ? state.projectOverview || !!view.loading : false,
  };
}
function onComposerError(error) {
  toast(translateKnown(error.message) || String(error), true);
}
function makeImageComposer(view, roots) {
  return createImageComposer({
    getContext: () => imageContextFor(view),
    onChange: () => updateComposer(view),
    onError: onComposerError,
    roots,
  });
}
function makeCommands(view, text, chipFactory, attachControls, input, images) {
  return createCommands({
    api,
    getContext: () => commandsContextFor(view),
    action: commandsAction,
    onChange: () => {
      if (convViews?.isFocused(view.id)) saveDraft();
      resizeComposer(input || $('composer'), view);
    },
    onError: onComposerError,
    hasAttachments: () => images?.hasImages() || false,
    ...(input ? { input } : {}),
    ...(attachControls ? { attachControls } : {}),
    ...(text ? { text } : {}),
    ...(chipFactory ? { chipFactory } : {}),
  });
}
function makeLiveMessages(view, images, text, roots) {
  return createLiveMessages({
    api,
    imageComposer: images,
    getContext: () => liveContextFor(view),
    onAccepted: ({ key, text: sent }) => convViews.acceptDraftFor(view, key, sent),
    onSent: (_, { context }) => {
      projectNavigation.sent(view.projectCwd, context.sessionId, context.runId);
      renderProjects();
      if (convViews?.isFocused(view.id)) saveDraft();
      resizeComposer(roots?.composer || $('composer'), view);
    },
    onError: onComposerError,
    ...(roots ? { roots } : {}),
    ...(text ? { text } : {}),
  });
}
function makeQuestions(view, root) {
  return createQuestions({ root, api, icon, getContext: () => questionsContextFor(view) });
}
// Live per-view composer controllers. Primary keeps the singletons until the
// enable commit; dynamic views build scoped units on docked focus/mount only,
// so classic never gains background traffic or duplicate host controllers.
function ensureViewUnits(view) {
  if (!view || !convViews || view.id === PRIMARY_VIEW_ID || view.units) return view?.units || null;
  if (!dockingUI?.active) return null;
  const nodes = view.composerNodes;
  if (!nodes?.textarea || !nodes?.form || !nodes?.send || !nodes?.stop) return null;
  const scope = createComposer(() => nodes.textarea);
  const images = makeImageComposer(view, { form: nodes.form, textarea: nodes.textarea });
  const text = {
    get: () => scope.composerText(),
    set: (value) => scope.setComposerText(value),
    select: (value, word) => scope.selectComposerCommand(value, word),
    insert: (item, opts) => scope.insertReference(item, opts),
  };
  const live = makeLiveMessages(view, images, text, {
    form: nodes.form,
    composer: nodes.textarea,
    send: nodes.send,
    stop: nodes.stop,
  });
  const attachControls = nodes.form.querySelector('[data-cvw="attach-controls"]');
  const commands = makeCommands(
    view,
    text,
    () => scope.createChip(),
    attachControls || undefined,
    nodes.textarea,
    images,
  );
  const questions = makeQuestions(view, view.shell.questions);
  nodes.textarea.addEventListener('input', () => {
    saveDraft();
    resizeComposer(nodes.textarea);
  });
  nodes.textarea.addEventListener('keydown', handleComposerEnter);
  nodes.form.addEventListener('submit', (event) => sendMessage(event));
  nodes.stop.addEventListener('click', () => stopRun());
  nodes.thinking.addEventListener('change', () => {
    void saveGenerationSettings({ thinking: nodes.thinking.value }, view);
  });
  nodes.allowQ.addEventListener('change', () => {
    void saveGenerationSettings({ allowQuestions: nodes.allowQ.checked }, view);
  });
  nodes.allowSM.addEventListener('change', () => {
    void saveGenerationSettings({ sharedMemories: nodes.allowSM.checked }, view);
  });
  // Computer Use engine stays sibling-owned: the pane checkbox delegates to
  // the host checkbox flow (focus-first makes it the acting view).
  nodes.allowCU.addEventListener('change', () => {
    const hostBox = document.getElementById('allow-computer-use');
    if (hostBox && hostBox.checked !== nodes.allowCU.checked) {
      hostBox.checked = nodes.allowCU.checked;
      hostBox.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  nodes.modelBtn.addEventListener('click', () => openModelDialogFor(view));
  view.units = { scope, text, images, live, commands, questions, nodes };
  voiceUI?.mount(nodes.form, view);
  if (state.initialized) convViews.restoreDraftFor(view);
  resizeComposer(nodes.textarea, view);
  return view.units;
}
// Model picker target for a pane: the singleton dialog serves whichever view
// opened it; selection persists through the shared generation flow, then the
// pane button repaints from the triple.
function openModelDialogFor(view) {
  const token = view?.token;
  openModelPicker({
    button: convViews?.liveUnits(view)?.nodes.modelBtn || $('model-picker-button'),
    value: view ? tripleForView(view).model : $('model-select').value,
    onSelect: (id) => {
      if (view && (convViews.byId(view.id) !== view || view.token !== token)) {
        toast(() => tr('conversation.settingTargetChanged'), true);
        return;
      }
      setSelectedModel(id, true, true, view);
    },
  });
}
// Writes a triple into a control set (host refs or per-view unit refs —
// identical key names). The ONLY generation-DOM write path besides init.
function writeTripleToNodes(nodes, triple) {
  if (!nodes || !triple) return;
  try {
    if (nodes.thinking) nodes.thinking.value = triple.thinking || '';
    if (nodes.allowQ) nodes.allowQ.checked = !!triple.allowQuestions;
    if (nodes.allowSM) nodes.allowSM.checked = triple.sharedMemories === true;
  } catch {}
  paintModelControl(nodes, triple.model || '');
}
function paintModelControl(nodes, id) {
  if (!nodes?.modelBtn) return;
  const select = nodes.modelSelect;
  if (select) {
    if (id && ![...select.options].some((option) => option.value === id)) {
      const option = el('option', '', () => id);
      option.value = id;
      select.append(option);
    }
    select.value = id;
  }
  const name = modelDisplayName(id);
  const model = state.models.find((item) => item.id === id);
  const provider =
    model?.provider ||
    (id.includes('/')
      ? id.slice(0, id.indexOf('/'))
      : id
        ? tr('ui.modele_personnalise')
        : tr('ui.configuration_prime_agent'));
  bindText(nodes.modelName, () => name);
  if (nodes.modelProvider) bindText(nodes.modelProvider, () => provider);
  bindAttribute(nodes.modelBtn, 'title', () => (id ? `${name} · ${model?.id || id}` : name));
  bindAttribute(nodes.modelBtn, 'aria-label', () =>
    tr('ui.choisir_le_modele_selection_actuelle', { value1: id ? `${name}, ${model?.id || id}` : name }),
  );
}
function paintViewModelButton(view) {
  const nodes = view?.units?.nodes;
  if (!nodes) return;
  paintModelControl(nodes, tripleForView(view).model);
}
function focusedUnits() {
  return convViews?.focused()?.units || null;
}
// Media panel -> composer. The capsule lands in the composer of the ACTIVE
// conversation (the focused pane, or the single host editor in classic and on
// mobile), at the caret that conversation retained before the tile click moved
// the focus. The pane that receives the text is also the pane whose draft is
// saved and resized, so switching panes can never move a reference into another
// conversation's draft, and nothing already typed is replaced.
// Returns false when no composer can take it (read-only access, a pane whose
// editor is not live, a field locked by a send) or when the item carries no
// usable reference; the caller then knows nothing was inserted.
function insertMediaReference(item) {
  if (state.readOnly) return false;
  const view = convViews?.focused() || null;
  const units = convViews ? convViews.liveUnits(view) || ensureViewUnits(view) : focusedUnits();
  // A reference from a pinned panel can name another project: the capsule is
  // built against the cwd of the conversation that receives it.
  const cwd = view?.execCwd || view?.projectCwd || state.execCwd || state.projectCwd || '';
  const inserted = units?.text?.insert
    ? units.text.insert(item, { cwd })
    : insertComposerReference(item, { cwd });
  if (!inserted) return false;
  saveDraft();
  resizeComposer(units?.nodes?.textarea, view);
  return true;
}
// The host composer is the module scope itself; a pane owns its own.
function composerScope(view) {
  return (view && convViews?.liveUnits(view)?.scope) || { leadingCommand, setLeadingCommand };
}
function hostComposerNodes() {
  const pick = (id) => document.getElementById(id);
  return {
    area: document.querySelector('.conversation-column .composer-area'),
    form: pick('composer-form'),
    textarea: pick('composer'),
    toolbar: document.querySelector('.conversation-column .composer-toolbar'),
    attachControls: document.querySelector('.conversation-column .attachment-controls'),
    modelBtn: pick('model-picker-button'),
    modelName: pick('model-picker-label'),
    modelProvider: pick('model-picker-provider'),
    modelSelect: pick('model-select'),
    thinking: pick('thinking-select'),
    allowQ: pick('allow-questions'),
    allowSM: pick('allow-shared-memories'),
    allowCU: pick('allow-computer-use'),
    allowBrowser: pick('allow-browser'),
    send: pick('send-button'),
    stop: pick('stop-button'),
    runStatus: pick('run-status'),
    runLabel: pick('run-status-label'),
    runElapsed: pick('run-elapsed'),
    footnote: document.querySelector('.conversation-column .composer-footnote'),
  };
}
// Atomic enable: teardown singleton host chrome, rebuild identical primary
// units (default ID path — same DOM, same IDs), adopt them as primary.units,
// mount dynamic subtrees. Synchronous: no paint lands mid-swap.
function enableLiveComposers() {
  // Adoption guard (not the DOM-mounted flag: sidecar restore builds shells
  // without mounting composers, which must never skip primary teardown).
  if (!convViews || convViews.byId(PRIMARY_VIEW_ID)?.units) return true;
  try {
    liveMessagesUI?.destroy?.();
  } catch {}
  try {
    imageComposer?.destroy?.();
  } catch {}
  try {
    commandsUI?.destroy?.();
  } catch {}
  try {
    $('interactive-questions')?.replaceChildren();
  } catch {}
  const primary = convViews.byId(PRIMARY_VIEW_ID);
  if (!primary) return false;
  imageComposer = makeImageComposer(primary, undefined);
  commandsUI = makeCommands(primary, null, null, undefined, undefined, imageComposer);
  liveMessagesUI = makeLiveMessages(primary, imageComposer);
  questionsUI = makeQuestions(primary, $('interactive-questions'));
  primary.units = {
    scope: null,
    text: {
      get: () => composerText(),
      set: (value) => setComposerText(value),
      select: (value, word) => selectComposerCommand(value, word),
      insert: (item, opts) => insertComposerReference(item, opts),
    },
    images: imageComposer,
    live: liveMessagesUI,
    commands: commandsUI,
    questions: questionsUI,
    nodes: hostComposerNodes(),
  };
  for (const view of convViews.views.values()) {
    if (view.id === PRIMARY_VIEW_ID) continue;
    try {
      convViews.mountComposer(view.id);
    } catch {}
    ensureViewUnits(view);
  }
  try {
    convViews.bindHost();
  } catch {}
  renderMessages(true);
  renderNavigation();
  return true;
}
// View-owned generation triple. Sources in order: per-view draft (new chats),
// in-flight PATCH (optimistic, session-keyed, single writer per session),
// server-confirmed/session row, catalog defaults. Host controls are NEVER a
// source: post-enable they show the primary panel, not the acting view.
function tripleForView(view) {
  const defaults = {
    model: state.modelCatalogDefault || '',
    thinking: state.modelCatalogThinking || '',
    allowQuestions: state.studioPreferences?.allowQuestionsByDefault !== false,
    sharedMemories: false,
    skills: state.studioPreferences?.defaultSkills ?? 'all',
  };
  // Draft picks belong to unbound new chats only; a stale gen must never
  // override a bound session (cleared on bind, guarded here regardless).
  if (view?.gen && !view.sessionId && !view.viewRunId) return { ...defaults, ...view.gen };
  if (view?.sessionId || view?.viewRunId) {
    // Per-field nullish fallback (same semantics as restoreGenerationSettings):
    // the backend legitimately returns partial settings, so each field falls
    // through pending → confirmed → session row → live run → raw session and
    // history response fields (legacy records predate generationSettings) →
    // defaults.
    const run = runForView(view);
    const pending = view.sessionId ? generationPending.get(view.sessionId)?.settings : null;
    const confirmed = view.sessionId ? generationConfirmed.get(view.sessionId)?.settings : null;
    const row = view.sessionId ? session(view.sessionId) : null;
    const settings = row?.generationSettings;
    const meta = view.historyMeta || null;
    return {
      model:
        pending?.model ??
        confirmed?.model ??
        settings?.model ??
        run?.model ??
        row?.model ??
        meta?.model ??
        defaults.model,
      thinking:
        pending?.thinking ??
        confirmed?.thinking ??
        settings?.thinking ??
        run?.thinking ??
        row?.thinking ??
        meta?.thinking ??
        defaults.thinking,
      allowQuestions:
        pending?.allowQuestions ??
        confirmed?.allowQuestions ??
        settings?.allowQuestions ??
        run?.allowQuestions ??
        row?.allowQuestions ??
        defaults.allowQuestions,
      sharedMemories:
        (pending?.sharedMemories ??
          confirmed?.sharedMemories ??
          settings?.sharedMemories ??
          run?.sharedMemories ??
          row?.sharedMemories ??
          defaults.sharedMemories) === true,
    };
  }
  return { ...defaults };
}
// Repaints a visible pane's controls from its triple + refreshes its unit
// engines. Cheap and idempotent; unit updates self-dedupe internally.
function paintViewChrome(view) {
  const units = view?.units;
  if (!units?.nodes) return;
  const nodes = units.nodes;
  paintViewModelButton(view);
  const triple = tripleForView(view);
  if (nodes.thinking.value !== (triple.thinking || '')) nodes.thinking.value = triple.thinking || '';
  if (nodes.allowQ.checked !== triple.allowQuestions) nodes.allowQ.checked = triple.allowQuestions;
  if (nodes.allowSM && nodes.allowSM.checked !== (triple.sharedMemories === true))
    nodes.allowSM.checked = triple.sharedMemories === true;
  const hostCU = document.getElementById('allow-computer-use');
  if (hostCU && nodes.allowCU.checked !== hostCU.checked) nodes.allowCU.checked = hostCU.checked;
  const run = runForView(view);
  nodes.runStatus.hidden = !isRunning(run);
  updateComposer(view);
}

function restoreGenerationForView(view) {
  if (!view || !convViews) return;
  if (view.sessionId || view.viewRunId) {
    restoreGenerationSettings();
    return;
  }
  const triple = tripleForView(view);
  if (convViews?.composerLive?.() && view.units?.nodes) {
    // Dynamic pane owns its nodes; host keeps primary truth (untouched here).
    writeTripleToNodes(view.units.nodes, triple);
  } else {
    setSelectedModel(triple.model, false);
    $('thinking-select').value = triple.thinking;
    $('allow-questions').checked = triple.allowQuestions;
    const sharedBox = $('allow-shared-memories');
    if (sharedBox) sharedBox.checked = triple.sharedMemories === true;
  }
  renderConfigurationWarning();
}

// Paging is per view/binding, never a global cursor that another pane can advance.
// Only UI data is paged; exports and the native engine still use complete history.
function historyOwner(id = state.sessionId) {
  return convViews?.bySession(id) || (id === state.sessionId ? state : null);
}
function historyPageFor(view) {
  const page = view && viewHistoryPages.get(view);
  return page?.sessionId === view?.sessionId ? page : null;
}
function historySnapshot(view) {
  const page = historyPageFor(view);
  return {
    id: view?.sessionId,
    messages: view?.history || [],
    historyPage: page?.meta || null,
    readState: { answer: page?.receipt || '' },
    goal: page?.goal || null,
  };
}
function acceptViewHistory(view, history) {
  if (!view) return;
  view.history = history.messages || [];
  viewHistoryPages.set(view, {
    sessionId: view.sessionId,
    meta: history.historyPage || null,
    receipt: history.readState?.answer || '',
    goal: history.goal || null,
    loading: false,
    error: null,
  });
}
function historyViewFollowing(view) {
  return !convViews?.composerLive?.() || view?.id === PRIMARY_VIEW_ID || view === state
    ? followConversation
    : view?.follow !== false;
}
function historyBindingCurrent(view, id, token) {
  if (!view || view.sessionId !== id || view.token !== token) return false;
  return view === state || convViews?.byId(view.id) === view;
}
async function loadRecentViewHistory(id, view = historyOwner(id)) {
  const token = view?.token;
  return fetchRecentHistory(api, id, historySnapshot(view), {
    preserveReading: !!view && !historyViewFollowing(view),
    isCurrent: () => !view || historyBindingCurrent(view, id, token),
  });
}
function paintHistoryView(view) {
  if (convViews?.composerLive?.() && dockingUI?.active) {
    if (view.id === PRIMARY_VIEW_ID) renderHostPrimary(false, view);
    else convViews.renderViewNow(view.id);
  } else if (view === state || convViews?.isFocused(view.id)) renderMessages();
}
function loadOlderViewHistory(view) {
  const page = historyPageFor(view);
  if (page?.loading) return page.task;
  if (!page?.meta?.hasBefore || !page.meta.beforeCursor) return;
  const id = view.sessionId,
    token = view.token;
  const current = () => historyBindingCurrent(view, id, token) && historyPageFor(view) === page;
  page.loading = true;
  page.error = null;
  paintHistoryView(view);
  page.task = (async () => {
    try {
      let next;
      try {
        const older = await api(historyPageUrl(id, page.meta.beforeCursor));
        if (!current()) return;
        next = prependHistoryPage(historySnapshot(view), older);
      } catch (error) {
        if (error?.status !== 409 || !current()) throw error;
        // A source replacement invalidates the old cursor. Restart cleanly; never
        // mix old-generation messages into the new source or lose saved history.
        next = await fetchRecentHistory(api, id);
        if (!current()) return;
        toast(() => tr('conversation_window.history_changed'));
      }
      if (!current()) return;
      acceptViewHistory(view, next);
      const run = runForView(view);
      if (run?.initialized) run.base = historyBeforeRun(view.history, run);
      if (view === state || convViews?.isFocused(view.id)) state.history = view.history;
      paintHistoryView(view);
    } catch {
      if (current()) {
        page.error = tr('conversation_window.load_failed');
        page.loading = false;
        paintHistoryView(view);
      }
    } finally {
      if (current()) page.loading = false;
    }
  })();
  return page.task;
}
let historyMessageNavigation = 0;
async function revealHistoryMessage(messageId) {
  const navigation = ++historyMessageNavigation;
  const view = convViews?.focused() || state;
  const id = view.sessionId;
  const loading = view.loading && view !== state ? loadSessionIntoView(view) : null;
  const token = view.token;
  if (loading) await loading;
  const current = () =>
    navigation === historyMessageNavigation &&
    historyBindingCurrent(view, id, token) &&
    (view === state || convViews.isFocused(view.id));
  while (current() && !view.history.some((m) => m.id === messageId)) {
    const page = historyPageFor(view);
    if (!page?.meta?.hasBefore) break;
    await loadOlderViewHistory(view);
    if (historyPageFor(view) === page) break; // failure/exhaustion; never spin on a stale cursor
  }
  if (!current()) return;
  if (!view.history.some((m) => m.id === messageId)) {
    toast(() => tr('conversation_window.message_unavailable'), true);
    return;
  }
  const ownShell = convViews?.composerLive?.() && dockingUI?.active && view.id !== PRIMARY_VIEW_ID;
  view.follow = false;
  if (!ownShell) detachConversation();
  paintHistoryView(view);
  const root = ownShell ? view.shell.messages : $('messages');
  const renderer = ownShell ? view.renderer : conversationRenderer;
  const node = renderer.reveal(root, messageId);
  if (!node) {
    toast(() => tr('conversation_window.message_unavailable'), true);
    return;
  }
  view.scrollTop = (ownShell ? view.shell.scroller : $('conversation-scroll')).scrollTop;
  if (!ownShell) lastConversationTop = view.scrollTop;
}
function historyRenderOptions(view = convViews?.focused() || state) {
  const action = captureConversationAction(view === state ? null : view);
  const page = historyPageFor(view);
  const following = historyViewFollowing(view);
  const host = !convViews?.composerLive?.() || view?.id === PRIMARY_VIEW_ID || view === state;
  return {
    key: `${view?.id || 'host'}:${view?.sessionId || view?.nonce || 'new'}`,
    hasOlder: page?.meta?.hasBefore === true,
    loadOlder: () => loadOlderViewHistory(view),
    loadingOlder: page?.loading === true,
    olderError: page?.error || null,
    follow: following,
    scrollTop: view?.scrollTop ?? (host ? $('conversation-scroll').scrollTop : 0),
    stopContinue: {
      resumableId: findLatestResumableId(actionMessages(action.view)) || '',
      canContinue: (id) => !conversationActionBlocked(action) &&
        id === findLatestResumableId(actionMessages(action.view)),
      onContinue: (messageId) => void sendMessage(null, {
        ...action, messageId, message: tr('conversation.continuePrompt'),
      }),
    },
  };
}

// Focused navigation restores controls and reloads stale session data. Visible
// background panes hydrate separately without changing the global selection.
// deferLoad lets the caller own the single history/sync fetch.
function afterViewFocused(opts = {}) {
  const view = convViews?.focused();
  if (!view) return;
  restoreGenerationForView(view);
  if (
    !opts.deferLoad &&
    view.sessionId &&
    !view.loading &&
    (view.dirty || (!view.historyMeta && !view.history.length && !view.viewRunId))
  ) {
    view.dirty = false;
    void loadSessionIntoView(view);
  }
}

function hydrateVisibleSessionViews(panes = dockingUI?.visiblePanels()) {
  if (!state.initialized || !dockingUI?.active || !convViews) return;
  for (const id of panes) hydrateView(convViews.byId(id));
}
function hydrateView(view) {
  if (
    view?.sessionId &&
    !view.loading &&
    !view.unavailable &&
    (view.dirty || (!view.historyMeta && !view.history.length))
  ) {
    view.dirty = false;
    void loadSessionIntoView(view);
  }
}

// Docked navigation never replaces a conversation in the layout: a mounted
// target is focused in place, anything else opens right after the active
// conversation, in its group. Classic and mobile keep their single editor.
function dockAnchor() {
  if (dockingUI.canvas) return { mounted: [] };
  const groups = groupsOf(dockingUI.getLayout());
  const mounted = groups.flatMap((group) => group.panels);
  const focused = convViews.focusedId();
  for (const group of groups) {
    const at = group.panels.indexOf(focused);
    if (at >= 0) return { mounted, groupId: group.id, index: at + 1 };
  }
  const fallback = groups.find((group) => group.panels.some(isConversationPanel)) || groups[0];
  return { mounted, groupId: fallback?.id, index: undefined };
}
// Checked before any focus or selection change, so a refusal leaves the
// layout, focus and drafts exactly as they were.
function canShowDocked(viewId, anchor) {
  if (viewId && anchor.mounted.includes(viewId)) return true;
  if (anchor.mounted.filter(isConversationPanel).length < MAX_CONVERSATIONS) return true;
  toast(() => tr('docking.conversation_limit'), true);
  return false;
}
let navigationFrame;
function highlightDockedConversation(id) {
  cancelAnimationFrame(navigationFrame);
  navigationFrame = requestAnimationFrame(() => {
    const tab = document.querySelector(`[data-dock-tab="${CSS.escape(id)}"][aria-selected="true"]`);
    const group = tab?.closest('.dock-group');
    if (!group) return;
    document.querySelector('.dock-group.is-located')?.classList.remove('is-located');
    const strip = tab.closest('.dock-tabs');
    if (strip) {
      const bounds = strip.getBoundingClientRect();
      const item = tab.parentElement.getBoundingClientRect();
      strip.scrollLeft += Math.min(0, item.left - bounds.left) || Math.max(0, item.right - bounds.right);
    }
    group.classList.add('is-located');
    group.onanimationend = event => {
      if (event.animationName !== 'dock-locate') return;
      group.classList.remove('is-located');
      group.onanimationend = null;
    };
  });
}
function showDocked(view, anchor = dockAnchor()) {
  if (!dockingUI.canvas) convViews.adoptCanvasView(view);
  if (!anchor.mounted.includes(view.id)) dockingUI.openPanel(view.id, anchor.groupId, anchor.index);
  convViews.focusView(view.id, { reveal: true });
  highlightDockedConversation(view.id);
}

// opts.replace keeps the historical in-place binding for lifecycle callers
// (startup restore, interrupted run): it never applies to user navigation.
// Returns false when the docked tab limit refused the navigation.
async function viewsSelectSession(id, cwd, opts = {}) {
  const fromHistory = opts?.fromHistory === true;
  const historyEntry = opts?.historyEntry || null;
  const historySeq = opts?.historySeq;
  if (!fromHistory && historyNavSilence) {
    historyNavSilence = false;
    historyTargetViewId = null;
  }
  if (fromHistory && historySeq !== undefined && !navHistory.isCurrent(historySeq)) return true;
  if (!fromHistory && !opts.replace) {
    try { navHistory.invalidate(); } catch {}
    captureCurrentHistoryScroll();
  }
  // Dedupe: a view already showing this session is focused, never duplicated,
  // so two panels can never hold dual drafts for one session.
  const existing = convViews.bySession(id);
  // The canvas has no single editor to rebind: everything opens beside the rest.
  const docked = dockingUI?.active && (!opts.replace || dockingUI.canvas);
  let anchor;
  if (docked) {
    anchor = dockAnchor();
    if (!canShowDocked(existing?.id, anchor)) return false;
  }
  if (existing) {
    // Same-id activation runs the full focus contract (global mirror), so a
    // sidecar-restored focused session at boot mirrors state.sessionId before
    // any awaited hydration — first send and Roadmap provenance stay on S.
    if (docked) showDocked(existing, anchor);
    else convViews.focusView(existing.id, { reveal: true });
    afterViewFocused();
    closeSidebar();
  } else {
    saveDraft();
    const owner = cwd && state.projects.some((p) => samePath(p.cwd, cwd)) ? cwd : state.projectCwd;
    const binding = () => ({
      kind: 'session',
      sessionId: id,
      projectCwd: owner,
      execCwd: session(id)?.cwd || cwd || owner,
    });
    let view;
    if (docked) {
      view = convViews.createView(binding());
      if (!view) return false;
      // Hydrated just below: keeps the dock activation callback from starting a second fetch.
      view.loading = true;
      showDocked(view, anchor);
    } else {
      view = convViews.bindFocused(binding());
    }
    afterViewFocused({ deferLoad: true });
    projectNavigation?.reveal(state.projectCwd);
    closeSidebar();
    await loadSessionIntoView(view);
  }
  if (fromHistory) {
    if (historySeq !== undefined && !navHistory.isCurrent(historySeq)) return true;
    restoreHistoryScroll(historyEntry, historySeq);
  } else if (docked || !opts.replace) pushUserSelection();
  return true;
}

async function viewsSelectRun(run, opts = {}) {
  const fromHistory = opts?.fromHistory === true;
  if (!fromHistory && historyNavSilence) {
    historyNavSilence = false;
    historyTargetViewId = null;
  }
  if (fromHistory && opts?.historySeq !== undefined && !navHistory.isCurrent(opts.historySeq)) return true;
  if (!fromHistory && !opts.replace) {
    try { navHistory.invalidate(); } catch {}
    captureCurrentHistoryScroll();
  }
  const binding = {
    kind: 'run',
    sessionId: null,
    viewRunId: run.id,
    projectCwd: run.projectCwd || run.cwd,
    execCwd: run.cwd,
  };
  if (dockingUI?.active && (!opts.replace || dockingUI.canvas)) {
    const existing = convViews.byRun(run.id);
    const anchor = dockAnchor();
    if (!canShowDocked(existing?.id, anchor)) return false;
    saveDraft();
    const view = existing || convViews.createView(binding);
    if (!view) return false;
    showDocked(view, anchor);
  } else {
    saveDraft();
    convViews.bindFocused(binding);
  }
  afterViewFocused();
  projectNavigation?.reveal(run.cwd);
  messageNodes.clear();
  if (!run.initialized) initializeRun(run, []);
  subscribe(run);
  saveSelection();
  renderNavigation();
  renderMessages(true);
  closeSidebar();
  if (fromHistory) restoreHistoryScroll(opts.historyEntry, opts.historySeq);
  else if (!opts.replace) pushUserSelection();
  return true;
}

// Conversations freed by the canvas while the user was reading further up.
const canvasReadings = new Map();
async function restoreCanvasReading(view) {
  const id = view.sessionId, { token } = view;
  const reading = canvasReadings.get(id);
  canvasReadings.delete(id);
  const current = () => historyBindingCurrent(view, id, token);
  const show = () => {
    view.follow = false;
    view.scrollTop = reading.scrollTop;
    convViews.renderViewNow(view.id);
  };
  show();
  await loadBackTo(view, reading, current);
  if (!current()) return;
  show();
  if (reading.anchor) requestAnimationFrame(() => current() && alignReading(view, reading.anchor, 6));
}
async function loadSessionIntoView(view) {
  const originId = view.id;
  const sessionId = view.sessionId;
  if (!sessionId || !convViews.byId(originId)) return;
  const myToken = ++view.token;
  const focusedNow = convViews.isFocused(originId);
  // Only an explicit focused load may invalidate global navigation or run the
  // focus-scoped sync check. Background completions update their view only.
  if (focusedNow) state.requestId++;
  view.loading = true;
  view.unavailable = false;
  if (focusedNow) {
    state.loading = true;
    restoreGenerationSettings(session(sessionId), runningForSession(sessionId));
    messageNodes.clear();
    saveSelection();
    restoreDraft();
    renderNavigation();
    renderMessages(true);
  } else if (originId === PRIMARY_VIEW_ID && dockingUI?.active) {
    renderHostPrimary();
  } else {
    convViews.refreshView(originId);
  }
  if (focusedNow) void checkConversationSync(sessionId, state.requestId);
  const running = runningForSession(sessionId);
  try {
    let h;
    try {
      h = await loadRecentViewHistory(sessionId, view);
    } catch (e) {
      if (e.status === 404 && running) h = { messages: [] };
      else throw e;
    }
    const current = convViews.byId(originId);
    if (!current || current.token !== myToken || current.sessionId !== sessionId) return;
    acceptViewHistory(current, h);
    current.historyMeta = h && typeof h === 'object' ? { model: h.model, thinking: h.thinking } : null;
    if (h?.cwd) current.execCwd = h.cwd;
    else if (session(sessionId)?.cwd) current.execCwd = session(sessionId).cwd;
    // A newly notified session may not be in the cached list yet. History
    // includes the saved worktree binding; never infer ownership from a prefix.
    if (h?.cwd && !session(sessionId)) {
      const ownerCwd = h.worktreeProjectCwd || h.cwd;
      const owner = state.projects.find((o) => samePath(o.cwd, ownerCwd));
      if (owner && !samePath(owner.cwd, current.projectCwd)) {
        current.projectCwd = owner.cwd;
        if (convViews.isFocused(originId)) {
          state.projectCwd = owner.cwd;
          projectNavigation?.reveal(owner.cwd);
        }
      }
    }
    if (h.id && !running) sessionActivity.observe(h);
    if (running) {
      current.viewRunId = running.id;
      if (!running.initialized) initializeRun(running, current.history);
      else running.base = historyBeforeRun(current.history, running);
      subscribe(running);
    }
    current.loading = false;
    current.unavailable = false;
    if (convViews.isFocused(originId)) {
      state.history = current.history;
      state.execCwd = current.execCwd;
      state.projectCwd = current.projectCwd;
      state.viewRunId = current.viewRunId;
      state.loading = false;
      restoreGenerationSettings(h, running);
      restoreGenerationForView(current);
      messageNodes.clear();
      renderNavigation();
      renderMessages(true);
      saveSelection();
    } else if (originId === PRIMARY_VIEW_ID && dockingUI?.active) {
      renderHostPrimary();
    } else {
      convViews.refreshView(originId);
    }
    convViews.refreshTitles();
    if (canvasReadings.has(sessionId)) void restoreCanvasReading(current);
  } catch (e) {
    const current = convViews.byId(originId);
    if (!current || current.token !== myToken || current.sessionId !== sessionId) return;
    current.loading = false;
    if (e?.status === 404 && !running) current.unavailable = true;
    if (convViews.isFocused(originId)) {
      state.loading = false;
      renderMessages();
      banner(translateKnown(e.message), true);
      toast(translateKnown(e.message), true);
    } else if (originId === PRIMARY_VIEW_ID && dockingUI?.active) {
      renderHostPrimary();
    } else {
      convViews.refreshView(originId);
    }
  }
}

function historyBeforeRun(messages, run) {
  const start = toTime(run.startedAt);
  let i = messages.findIndex(
    (m) => m.role === 'user' && m.text?.trim() === run.prompt?.trim() && toTime(m.timestamp) >= start - 1000,
  );
  if (i < 0) i = messages.findIndex((m) => toTime(m.timestamp) >= start);
  return i < 0 ? messages : messages.slice(0, i);
}
async function selectSession(id, cwd, opts) {
  if (convViews) return viewsSelectSession(id, cwd, opts);
  saveDraft();
  const token = ++state.requestId;
  state.sessionId = id;
  state.projectOverview = false;
  const knownOwner = cwd && state.projects.some((p) => samePath(p.cwd, cwd)) ? cwd : state.projectCwd;
  state.projectCwd = knownOwner;
  state.execCwd = session(id)?.cwd || cwd || state.projectCwd;
  projectNavigation?.reveal(state.projectCwd);
  state.viewRunId = null;
  state.history = [];
  state.loading = true;
  restoreGenerationSettings(
    session(id),
    [...state.runs.values()].find((r) => r.sessionId === id && isRunning(r)),
  );
  messageNodes.clear();
  closeSidebar();
  saveSelection();
  restoreDraft();
  renderNavigation();
  renderMessages(true);
  computerUseUI?.onSessionChange();
  void checkConversationSync(id, token);
  const running = [...state.runs.values()].find((r) => r.sessionId === id && isRunning(r));
  try {
    let h;
    try {
      h = await loadRecentViewHistory(id, state);
    } catch (e) {
      if (e.status === 404 && running) h = { messages: [] };
      else throw e;
    }
    if (token !== state.requestId) return;
    acceptViewHistory(state, h);
    if (h?.cwd) state.execCwd = h.cwd;
    else if (session(id)?.cwd) state.execCwd = session(id).cwd;
    // A newly notified session may not be in the cached list yet. History
    // includes the saved worktree binding; never infer ownership from a prefix.
    if (h?.cwd && !session(id)) {
      const ownerCwd = h.worktreeProjectCwd || h.cwd;
      const owner = state.projects.find((p) => samePath(p.cwd, ownerCwd));
      if (owner && !samePath(owner.cwd, state.projectCwd)) {
        state.projectCwd = owner.cwd;
        projectNavigation?.reveal(owner.cwd);
      }
    }
    if (h.id && !running) sessionActivity.observe(h);
    if (running) {
      state.viewRunId = running.id;
      if (!running.initialized) initializeRun(running, state.history);
      subscribe(running);
    }
    restoreGenerationSettings(h, running);
    state.loading = false;
    renderNavigation();
    renderMessages(true);
    saveSelection();
  } catch (e) {
    if (token !== state.requestId) return;
    state.loading = false;
    renderMessages();
    banner(translateKnown(e.message), true);
    toast(translateKnown(e.message), true);
  }
}
async function selectRun(run, opts) {
  if (run.sessionId) return selectSession(run.sessionId, run.projectCwd || run.cwd, opts);
  if (convViews) return viewsSelectRun(run, opts);
  saveDraft();
  resetView();
  state.projectCwd = run.projectCwd || run.cwd;
  state.execCwd = run.cwd;
  projectNavigation?.reveal(run.cwd);
  state.viewRunId = run.id;
  restoreGenerationSettings(null, run);
  if (!run.initialized) initializeRun(run, []);
  subscribe(run);
  restoreDraft();
  saveSelection();
  renderNavigation();
  renderMessages(true);
  closeSidebar();
  computerUseUI?.onSessionChange();
}
function initializeRun(run, history) {
  run.initialized = true;
  run.base = historyBeforeRun(history, run);
  // The message of another agent starts a run too: the user wrote nothing.
  run.messages = run.prompt
    ? [{ id: `${run.id}-user`, role: 'user', text: run.prompt, timestamp: run.startedAt, tools: [] }]
    : [];
  run.lastSeq = 0;
  run.currentMessage = null;
  run.initialUserEchoSeen = false;
}
function upsertSession(id, run) {
  projectNavigation.bindSession(run.id, id);
  if (!id) return;
  const owner = run.projectCwd || run.cwd;
  const p = state.projects.find((p) => samePath(p.cwd, owner));
  if (!p) return;
  if (!p.sessions.some((s) => s.id === id)) {
    // Transient optimistic row grouped under the authoritative owner project
    // (run.projectCwd); the server refresh confirms grouping. Never invents a
    // standalone task project. Entry cwd stays the actual execution cwd.
    const entry = {
      id,
      cwd: run.cwd,
      ...(run.worktreeId ? { worktreeId: run.worktreeId } : {}),
      title: run.prompt?.replace(/\s+/g, ' ').slice(0, 100) || tr('ui.nouvelle_session'),
      createdAt: run.startedAt,
      updatedAt: run.startedAt,
    };
    const pinnedCount = p.sessions.filter((s) => s.pinned).length;
    p.sessions.splice(pinnedCount, 0, entry);
  }
}
function ensureAssistant(run, seq) {
  if (!run.currentMessage || !run.currentMessage.streaming) {
    const m = {
      id: `${run.id}-${seq}`,
      role: 'assistant',
      text: '',
      thinking: '',
      tools: [],
      timestamp: new Date().toISOString(),
      streaming: true,
    };
    run.messages.push(m);
    run.currentMessage = m;
  }
  return run.currentMessage;
}
function findTool(run, id) {
  for (let i = run.messages.length - 1; i >= 0; i--) {
    const t = run.messages[i].tools?.find((t) => t.id === id);
    if (t) return t;
  }
  return null;
}
function applyRunEvent(run, e) {
  if (e.seq && e.seq <= run.lastSeq) return;
  if (e.seq) run.lastSeq = e.seq;
  switch (e.kind) {
    case 'interaction': {
      run.interactions ||= [];
      const index = run.interactions.findIndex((item) => item.id === e.request.id);
      if (index < 0) run.interactions.push(e.request);
      else run.interactions[index] = e.request;
      renderNavigation();
      break;
    }
    case 'session':
      run.sessionId = e.sessionId;
      upsertSession(e.sessionId, run);
      if (convViews) {
        const origin = convViews.byRun(run.id);
        if (origin && !origin.sessionId) {
          origin.sessionId = e.sessionId;
          if (origin.kind === 'new') origin.kind = 'session';
        }
        if (origin && convViews.isFocused(origin.id)) {
          saveDraft();
          state.sessionId = e.sessionId;
          saveSelection();
          saveDraft();
        }
        if (origin) convViews.refreshTitles();
      } else if (state.viewRunId === run.id) {
        saveDraft();
        state.sessionId = e.sessionId;
        saveSelection();
        saveDraft();
      }
      renderNavigation();
      break;
    case 'message_start':
      noteActivity(run, tr);
      if (e.role === 'assistant') {
        if (run.currentMessage) run.currentMessage.streaming = false;
        ensureAssistant(run, e.seq);
      }
      break;
    case 'text':
      noteActivity(run, tr);
      ensureAssistant(run, e.seq).text += e.delta || '';
      break;
    case 'thinking':
      noteActivity(run, tr);
      ensureAssistant(run, e.seq).thinking += e.delta || '';
      break;
    case 'message': {
      noteActivity(run, tr);
      const incoming = translateKnown(e.message) || {};
      if (incoming.role === 'assistant') {
        const m = ensureAssistant(run, e.seq),
          known = new Map((m.tools || []).map((t) => [t.id, t]));
        Object.assign(m, incoming, {
          id: m.id,
          streaming: false,
          tools: (incoming.tools || []).map((t) => ({ ...t, ...known.get(t.id) })),
        });
        run.currentMessage = null;
      } else if (incoming.role === 'user') {
        const user = run.messages.find((m) => m.role === 'user');
        if (!run.initialUserEchoSeen && user) {
          Object.assign(user, incoming, { id: user.id });
        } else {
          if (run.currentMessage) run.currentMessage.streaming = false;
          run.currentMessage = null;
          run.messages.push({ ...incoming, id: `${run.id}-user-${e.seq}` });
        }
        run.initialUserEchoSeen = true;
      } else if (incoming.role === 'system') {
        // Applied or refused, a goal command is no longer pending.
        if (incoming.customType === 'session_slash_command_result') goalPending.delete(run.id);
        run.messages.push({ ...incoming, id: `${run.id}-system-${e.seq}`, tools: [] });
      } else if (incoming.role === 'toolResult') {
        const t = findTool(run, incoming.toolCallId);
        if (t)
          Object.assign(t, {
            result: incoming.text,
            ...(incoming.details ? { details: incoming.details } : {}),
            isError: incoming.isError,
            status: incoming.isError ? 'error' : 'done',
          });
      }
      break;
    }
    case 'tool_start': {
      noteActivity(run, tr);
      let t = findTool(run, e.id);
      if (!t) {
        let m = run.messages.findLast((m) => m.role === 'assistant');
        if (!m) m = ensureAssistant(run, e.seq);
        t = { id: e.id };
        m.tools.push(t);
      }
      Object.assign(t, { name: e.name, args: e.args, status: 'running' });
      break;
    }
    case 'tool_update':
    case 'tool_end': {
      noteActivity(run, tr);
      const t = findTool(run, e.id);
      if (t)
        Object.assign(t, {
          result: e.result,
          ...(e.details ? { details: e.details } : {}),
          isError: e.isError,
          status: e.kind === 'tool_end' ? (e.isError ? 'error' : 'done') : 'running',
        });
      break;
    }
    case 'runtime':
    case 'status':
      applyRuntimeStatus(run, e, tr);
      break;
    case 'goal':
      run.goal = e.goal;
      goalPending.delete(run.id);
      renderNavigation();
      break;
    case 'replay_truncated':
      if (state.viewRunId === run.id)
        toast(() => tr('ui.le_debut_de_cette_execution_sera_recharge_depuis_l_historique_a_l'));
      break;
    case 'done':
      for (const entry of toolViews?.entries.values() || [])
        if (entry.kind === 'performance' || entry.kind === 'media') entry.ui?.runDone(run);
      performancePopup?.ui.runDone();
      void finishRun(run, e);
      break;
  }
  if (
    (e.kind === 'message' && (e.message?.role === 'assistant' || e.message?.customType === 'compaction')) ||
    e.kind === 'done' ||
    (['runtime', 'status'].includes(e.kind) && ['compacting', 'turn_end'].includes(e.status))
  ) {
    run.contextRevision = (run.contextRevision || 0) + 1;
    refreshComposerGauges();
  }
  if (convViews?.composerLive?.()) {
    // Coalesce live deltas per frame; never repaint the full history in the SSE callback.
    // The frame is owner-routed: only panes bound to this run repaint.
    convViews.notifyRunEvent(run, e.kind);
    scheduleMessages(run);
  } else if (convViews) {
    const origin = convViews.byRun(run.id);
    if (origin && convViews.isFocused(origin.id)) {
      if (state.viewRunId === run.id) scheduleMessages();
    } else if (origin) {
      convViews.notifyRunEvent(run, e.kind);
    } else if (state.viewRunId === run.id) {
      scheduleMessages();
    }
  } else if (state.viewRunId === run.id) {
    scheduleMessages();
  }
}
// A page has six connections to the server: on the canvas, every agent at work is
// followed on a single one. It is opened again when another agent starts, from
// where each of them was.
let canvasFeed = null;
function closeCanvasFeed() {
  if (!canvasFeed) return;
  canvasFeed.connection.close();
  for (const run of state.runs.values()) if (run.source === canvasFeed) run.source = null;
  canvasFeed = null;
}
function syncCanvasStreams() {
  const ids = new Set([convViews.focusedId(), ...dockingUI.visiblePanels()]);
  const runs = [...ids]
    .map((id) => runForView(convViews.byId(id)))
    .filter((run) => isRunning(run) && !run.replayedDone);
  if (runs.every((run) => run.source && run.source === canvasFeed)) return;
  closeCanvasFeed();
  for (const run of runs) {
    run.source?.close();
    if (!run.initialized) initializeRun(run, []);
  }
  const from = runs.map((run) => `${run.id}:${run.lastSeq || 0}`).join();
  const connection = new EventSource(`/api/runs/events?${new URLSearchParams({ runs: from })}`);
  const followed = () => runs.filter((run) => run.source === feed);
  // One agent that ends leaves the connection to the others.
  const feed = { connection, close: () => followed().length > 1 || closeCanvasFeed() };
  canvasFeed = feed;
  for (const run of runs) {
    run.source = feed;
    connection.addEventListener(run.id, (event) => {
      if (run.source === feed) receiveRunEvent(run, event);
    });
  }
  connection.onopen = () => followed().forEach(streamOpened);
  // Not the reconnection of the browser: it would ask for the first events again.
  connection.onerror = () => {
    const lost = followed();
    closeCanvasFeed();
    setTimeout(() => lost.filter((run) => isRunning(run) && !run.source).forEach(streamLost), 1000);
  };
}
function subscribe(run) {
  if (run.source || run.replayedDone) return;
  if (dockingUI?.canvas) return syncCanvasStreams();
  if (!run.initialized) initializeRun(run, []);
  const source = new EventSource(`/api/runs/${encodeURIComponent(run.id)}/events?after=${run.lastSeq || 0}`);
  run.source = source;
  source.onmessage = (event) => receiveRunEvent(run, event);
  source.onopen = () => streamOpened(run);
  source.onerror = () => {
    if (isRunning(run)) return streamLost(run);
    source.close();
    run.source = null;
  };
}
// While the canvas moves, what the agents write waits: drawing it would make the
// movement jerk. It is caught up a few milliseconds at a time.
const lateEvents = [];
function receiveRunEvent(run, { data }) {
  if (!lateEvents.length && !canvasUI?.moving) return readRunEvent(run, data);
  if (lateEvents.push([run, data]) === 1) setTimeout(catchUp, 16);
}
function catchUp() {
  const start = performance.now();
  while (lateEvents.length && !canvasUI.moving && performance.now() - start < 6) readRunEvent(...lateEvents.shift());
  if (lateEvents.length) setTimeout(catchUp, 16);
}
function readRunEvent(run, data) {
  try {
    const event = JSON.parse(data);
    if (event.kind !== 'unknown_run') return applyRunEvent(run, event);
    run.source = null;
    streamLost(run);
  } catch (error) {
    translateKnown(console.error)(tr('ui.evenement_prime_agent_invalide'), error);
  }
}
function streamOpened(run) {
  if (run.disconnected) applyRuntimeStatus(run, { status: run.activityStatus || 'running' }, tr);
  run.disconnected = false;
  if (state.viewRunId === run.id) updateComposer();
}
function streamLost(run) {
  run.disconnected = true;
  run.statusLabel = tr('ui.reconnexion_a_l_agent');
  if (state.viewRunId === run.id) updateComposer();
  void refreshOverview();
}
async function finishRun(run, e) {
  run.replayedDone = true;
  run.status = e.status || 'completed';
  refreshSubscriptions(true);
  if (run.status === 'failed') void refreshModelCatalog();
  run.endedAt = new Date().toISOString();
  run.source?.close();
  run.source = null;
  for (const m of run.messages) m.streaming = false;
  if (e.sessionId) {
    run.sessionId = e.sessionId;
    upsertSession(e.sessionId, run);
  }
  if (run.sessionId) navHistory.resolveDraft({ runId: run.id, sessionId: run.sessionId });
  if (translateKnown(e.error)) {
    run.messages.push({
      id: `${run.id}-error`,
      role: 'system',
      text: e.error,
      tools: [],
      timestamp: run.endedAt,
    });
    toast(translateKnown(e.error), true);
  } else if (e.status === 'stopped' || e.status === 'cancelled') toast(() => tr('ui.l_agent_a_ete_arrete'));
  const finishOrigin = convViews?.byRun(run.id) || null;
  const finishViewToken = finishOrigin?.token;
  if (convViews && finishOrigin) {
    if (finishOrigin.kind === 'new' && run.sessionId) {
      finishOrigin.sessionId = run.sessionId;
      finishOrigin.kind = 'session';
    }
    finishOrigin.history = [...run.base, ...run.messages];
    if (convViews.isFocused(finishOrigin.id)) {
      state.sessionId = run.sessionId || state.sessionId;
      state.history = finishOrigin.history;
      saveSelection();
      scheduleMessages();
    } else {
      convViews.refreshView(finishOrigin.id);
    }
  } else if (!convViews && state.viewRunId === run.id) {
    state.sessionId = run.sessionId || state.sessionId;
    state.history = [...run.base, ...run.messages];
    saveSelection();
    scheduleMessages();
  }
  if (run.sessionId && (finishOrigin || state.viewRunId === run.id)) {
    run.loadingFinalHistory = true;
    try {
      const h = await loadRecentViewHistory(run.sessionId, finishOrigin || historyOwner(run.sessionId));
      sessionActivity.observe(h);
      const current = finishOrigin
        ? convViews.byId(finishOrigin.id) === finishOrigin &&
          finishOrigin.token === finishViewToken &&
          finishOrigin.viewRunId === run.id
        : state.viewRunId === run.id;
      if (current && h.messages?.length) {
        const owner = finishOrigin || state;
        acceptViewHistory(owner, h);
        if (translateKnown(e.error))
          owner.history.push({
            id: `${run.id}-error`,
            role: 'system',
            text: e.error,
            tools: [],
            timestamp: run.endedAt,
          });
        owner.viewRunId = null;
        // Focus can change during the page walk. Mirror the CURRENT owner,
        // never the focus captured before awaiting, and don't clear a newer run.
        if (owner === state || convViews.isFocused(owner.id)) {
          state.history = owner.history;
          state.viewRunId = null;
        }
        if (finishOrigin) paintHistoryView(finishOrigin);
        else scheduleMessages();
        convViews?.refreshTitles();
      }
    } catch {} finally {
      run.loadingFinalHistory = false;
    }
  }
  await refreshOverview();
  renderNavigation();
  computerUseUI?.notifyRunFinished();
  updateComposer(finishOrigin || undefined);
}
async function sendMessage(event, action = null) {
  event?.preventDefault();
  if (state.readOnly || state.sending) return false;
  if (action && (conversationActionBlocked(action) ||
      (action.messageId && action.messageId !== findLatestResumableId(actionMessages(action.view))))) return false;
  // Origin view captured BEFORE any await: late completions update the origin
  // only and never rebind globals or the host from a background send.
  const entryOriginId = action ? action.view?.id || null : convViews?.focusedId() || null;
  const origin = convViews?.byId(entryOriginId) || null;
  const originUnits = convViews?.liveUnits(origin) || null;
  const originCommands = originUnits?.commands || commandsUI;
  if (!action) {
    if (await originCommands?.intercept()) return;
    const draft = originUnits ? originUnits.text.get() : composerText();
    // The switch alone is not a goal yet.
    if (draft.trim() === '/goal') return;
    const command = goalCommand(draft);
    if (command?.action === 'start' && !(await goalUI.confirmReplace(goalOf(origin), command.objective))) return;
    if (convViews && convViews.focusedId() !== entryOriginId) return;
    if (isRunning(activeRun())) return (originUnits?.live || liveMessagesUI)?.submitDraft();
    updateComposer();
    const originSend = originUnits?.nodes?.send || $('send-button');
    if (state.readOnly || (originSend && originSend.disabled) || state.sending) return;
    if (convViews && convViews.focusedId() !== entryOriginId) return;
  }
  const originToken = origin?.token;
  const originNonce = origin?.nonce;
  const originKey = origin ? convViews.draftKeyFor(origin) : null;
  const originImages = originUnits?.images || imageComposer;
  const originText = action ? action.message : originUnits ? originUnits.text.get() : composerText();
  const imageDraft = action ? null : originImages?.snapshot();
  const images = imageDraft?.images || [];
  const files = imageDraft?.files || [];
  const originalDraft = originText,
    originalDraftKey = originKey || draftKey();
  const message =
      attachmentMessage(originalDraft, imageDraft),
    // The loaded session of the origin view is the authoritative send target:
    // globals always mirror the focused view, but the origin wins on paper so
    // a send can never file under a stale global id after a view switch.
    // Model/effort/questions likewise come from the origin triple, never from
    // whichever panel happens to own the host controls.
    cwd = origin?.execCwd || origin?.projectCwd || state.execCwd || state.projectCwd,
    sessionId = origin ? origin.sessionId || null : state.sessionId,
    originTriple = origin ? tripleForView(origin) : null,
    base = [...actionMessages(origin)],
    token = state.requestId;
  if (!isValidRunCwd(cwd)) {
    toast(() => tr('conversation.missing_project'), true);
    updateComposer();
    return;
  }
  // Existing-session actions inherit the server's current permission; they
  // never grant desktop access from a stale or differently focused checkbox.
  const computerUse = !action && computerUseUI?.shouldIncludeInRun() === true;
  // Computer Use is a permission only: the main run always keeps the origin
  // conversation model+thinking unchanged. The Preferences > Tools decision
  // model+thinking (empty means same as conversation, in a separate child)
  // apply only to the delegated desktop child, never to this main model.
  // No per-run backend is sent; the server applies the stored backend.
  const effectiveModel = origin
    ? originTriple?.model || state.modelCatalogDefault || ''
    : $('model-select').value || state.modelCatalogDefault || '';
  // Immediate feedback: the sent text stays visible but locked until the
  // server accepts it, so an edit can never be lost or sent twice.
  const originForm = originUnits?.nodes?.form || $('composer-form');
  const originInput = originUnits?.nodes?.textarea || $('composer');
  state.sending = true;
  state.sendingViewId = entryOriginId;
  if (!action) setComposerSending(originForm, originInput, true);
  updateComposer();
  try {
    const run = await api('/api/runs', {
      method: 'POST',
      body: {
        cwd,
        message,
        ...(images.length ? { images } : {}),
        ...(files.length ? { files } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(computerUse ? { computerUse: true } : {}),
        ...(!sessionId && !action && origin?.gen?.browser === true ? { browser: true } : {}),
        ...(!sessionId && originTriple?.skills ? { skills: originTriple.skills } : {}),
        model: effectiveModel,
        thinking: origin ? originTriple?.thinking ?? '' : $('thinking-select').value || state.modelCatalogThinking || '',
        allowQuestions: origin ? !!originTriple?.allowQuestions : $('allow-questions').checked,
        sharedMemories: origin ? originTriple?.sharedMemories === true : $('allow-shared-memories')?.checked === true,
      },
    });
    projectNavigation.sent(cwd, run.sessionId || sessionId, run.id);
    Object.assign(run, {
      initialized: true,
      base,
      messages: [
        {
          id: `${run.id}-user`,
          role: 'user',
          text: message,
          attachments: [...images, ...(run.attachments || [])],
          tools: [],
          timestamp: run.startedAt,
        },
      ],
      lastSeq: 0,
      currentMessage: null,
    });
    if (!sessionId) navHistory.resolveDraft({ nonce: originNonce, runId: run.id, sessionId: run.sessionId });
    state.runs.set(run.id, run);
    if (imageDraft) originImages.accepted(imageDraft);
    if (run.sessionId) upsertSession(run.sessionId, run);
    if (origin) toolViews?.bindDraftRun(origin.id, originNonce, run);
    if (convViews && origin) {
      // Key-scoped accept runs regardless of rebinding: the captured binding
      // key is cleared when it still holds the submitted text, even if this
      // pane now shows another conversation (different key, untouched) or
      // another view is focused (host textarea kept).
      if (!action) convViews.acceptDraftFor(origin, originalDraftKey, originalDraft);
      const current = convViews.byId(origin.id);
      if (current && current.token === originToken) {
        current.viewRunId = run.id;
        if (convViews.isFocused(current.id) && token === state.requestId) {
          state.viewRunId = run.id;
          state.sessionId = run.sessionId || sessionId;
          saveSelection();
          resizeComposer();
          renderMessages(!action);
        } else {
          if (current.id === PRIMARY_VIEW_ID && dockingUI?.active) scheduleMessages(run);
          else convViews.refreshView(current.id);
          convViews.refreshTitles();
        }
      } else {
        convViews.refreshTitles();
      }
    } else {
      if (!action) acceptDraft(originalDraftKey, originalDraft);
      if (token === state.requestId) {
        state.viewRunId = run.id;
        state.sessionId = run.sessionId || sessionId;
        saveSelection();
        resizeComposer();
        renderMessages(!action);
      }
    }
    subscribe(run);
    computerUseUI?.notifyRunCreated(run);
    renderNavigation();
    return true;
  } catch (e) {
    // Keep failures inside the native confirmation dialog, above its backdrop.
    if (action?.message === '/compact') throw e;
    toast(translateKnown(e.message), true);
    return false;
  } finally {
    state.sending = false;
    state.sendingViewId = null;
    if (!action) setComposerSending(originForm, originInput, false);
    updateComposer();
  }
}
// Goal of a conversation: its run while it is bound, the saved state afterwards.
function goalOf(view) {
  const run = view ? runForView(view) : activeRun();
  const goal = run ? run.goal : historyPageFor(view || state)?.goal;
  return goal && !(goal.status === 'complete' && readStorage('goal.hidden', []).includes(goal.id)) ? goal : null;
}
// A goal launched from the Roadmap names its plans: show how far they are.
function goalProgress(goal, cwd) {
  if (!goal?.objective.includes('planId ') || goal.objective.includes('stepId ')) return null;
  const plans = (roadmapSummaries.get(normalizedPath(cwd))?.plans || []).filter((plan) => goal.objective.includes(plan.id));
  const [done, total] = ['done', 'total'].map((key) => plans.reduce((sum, plan) => sum + (plan.progress?.[key] || 0), 0));
  return total ? { done, total } : null;
}
async function goalAction(name, { view, goal, running }) {
  if (name === 'hide') {
    writeStorage('goal.hidden', [goal.id, ...readStorage('goal.hidden', [])].slice(0, 50));
    updateComposer(view);
    return (convViews?.liveUnits(view)?.nodes.textarea || $('composer')).focus({ preventScroll: true });
  }
  if (name === 'edit') {
    const pursued = running && goal.status === 'active';
    const objective = await goalUI.edit(goal, pursued);
    if (!objective) return;
    // An unchanged text only resumes, with its elapsed time. A spent budget cannot.
    if (objective === goal.objective && goal.status !== 'budget_limited')
      return pursued ? undefined : sendGoalCommand(view, '/goal resume');
    return sendGoalCommand(view, `/goal ${objective}`);
  }
  await sendGoalCommand(view, name === 'restart' ? `/goal ${goal.objective}` : `/goal ${name}`);
}
async function sendGoalCommand(view, message) {
  const run = runForView(view);
  if (!isRunning(run)) return sendMessage(null, { ...captureConversationAction(view), message });
  const { action } = goalCommand(message);
  goalPending.set(run.id, action);
  updateComposer(view);
  try {
    await api(`/api/live/sessions/${encodeURIComponent(run.sessionId)}/messages`, {
      method: 'POST',
      // Pausing waits for the action in progress, resuming for the whole answer.
      body: { cwd: run.cwd, message, mode: action === 'resume' ? 'follow_up' : 'steer', requestId: requestId() },
    });
  } catch (error) {
    goalPending.delete(run.id);
    toast(translateKnown(error.message), true);
  }
  updateComposer(view);
}
async function stopRun() {
  if (state.readOnly) return;
  const r = activeRun();
  if (!isRunning(r) || r.status === 'stopping') return;
  r.status = 'stopping';
  renderNavigation();
  updateComposer();
  renderDetails();
  try {
    await api(`/api/runs/${encodeURIComponent(r.id)}/stop`, { method: 'POST', body: {} });
  } catch (e) {
    r.status = 'running';
    renderNavigation();
    toast(translateKnown(e.message), true);
    updateComposer();
  }
}
// How runs ended, for the ones no page followed: the server keeps the last ones.
const runOutcomes = new Map();
let outcomeFeed = { sequence: 0 };
async function refreshRunOutcomes() {
  try {
    const read = () => api(`/api/desktop-notifications?after=${outcomeFeed.sequence}`);
    let feed = await read();
    if (outcomeFeed.instance && feed.instance !== outcomeFeed.instance) {
      outcomeFeed = { sequence: 0 };
      feed = await read();
    }
    outcomeFeed = feed;
    for (const event of feed.events) if (event.kind === 'turnComplete') runOutcomes.set(event.sessionId, event.status);
    canvasUI.refresh();
  } catch {} // Remote consultation has no access to it: cards only miss past errors.
}
let overviewPromise = null,
  overviewQueued = false;
function refreshOverview() {
  if (overviewPromise) {
    overviewQueued = true;
    return overviewPromise;
  }
  overviewPromise = (async () => {
    do {
      overviewQueued = false;
      try {
        const data = await api('/api/overview');
        applyStudioPreferences(data.studioPreferences);
        applyTagOverview(data);
        state.projects = data.projects || [];
        canvasUI?.sync(data.canvas);
        const remoteRuns = data.runs || [];
        for (const remote of remoteRuns) {
          const existing = state.runs.get(remote.id);
          if (existing) Object.assign(existing, remote);
          else state.runs.set(remote.id, remote);
        }
        for (const run of state.runs.values()) {
          if (
            isRunning(run) &&
            !remoteRuns.some((r) => r.id === run.id) &&
            (!run.source || run.disconnected)
          ) {
            run.status = 'interrupted';
            run.source?.close();
            run.source = null;
            for (const m of run.messages || []) m.streaming = false;
            if (state.viewRunId === run.id) {
              toast(() => tr('ui.cette_execution_n_est_plus_active_l_historique_enregistre_a_ete_c'), true);
              if (run.sessionId) void selectSession(run.sessionId, run.cwd, { replace: true });
              else scheduleMessages();
            }
          }
        }
        setConnection(true);
        if (dockingUI?.canvas) void refreshRunOutcomes();
        adoptVisibleRuns();
        renderNavigation();
        await syncSessionActivity();
      } catch {
        setConnection(false);
      }
    } while (overviewQueued);
  })().finally(() => {
    overviewPromise = null;
  });
  return overviewPromise;
}
// Runs learned from overview that belong to an open session view are adopted
// so background views render real buffers. Subscriptions start only for
// visible views (docked) or the focused view; hidden views render on focus.
function adoptVisibleRuns() {
  if (!convViews) return;
  // Restored bindings can dangle on runs that died without a done event
  // (interrupted, expired). Release them first so re-adoption is never
  // blocked: interrupted/expired views reload on next focus, completed runs
  // were already merged by finishRun and clear silently.
  for (const view of convViews.views.values()) {
    if (!view.viewRunId) continue;
    const bound = state.runs.get(view.viewRunId);
    // finishRun owns this binding until its canonical history request settles.
    if (isRunning(bound) || bound?.loadingFinalHistory) continue;
    view.viewRunId = null;
    if (!bound || bound.status === 'interrupted') {
      view.dirty = true;
      convViews.refreshView(view.id);
    }
  }
  // Restored run bindings whose run expired server-side resolve safely back
  // to session/new views instead of dangling on an unknown run id.
  for (const view of convViews.views.values()) {
    if (view.viewRunId && !state.runs.has(view.viewRunId)) {
      view.viewRunId = null;
      if (view.kind === 'run' && !view.sessionId) view.kind = 'new';
    }
  }
  const docked = !!dockingUI?.active;
  let visible = [];
  try {
    visible = docked ? dockingUI.visiblePanels() : [convViews.focusedId()];
  } catch {
    visible = [convViews.focusedId()];
  }
  for (const run of state.runs.values()) {
    if (!isRunning(run) || !run.sessionId) continue;
    if (convViews.byRun(run.id)) continue;
    const view = convViews.bySession(run.sessionId);
    if (!view || view.viewRunId) continue;
    view.viewRunId = run.id;
    if (!run.initialized) initializeRun(run, view.history);
    if (visible.includes(view.id) || convViews.isFocused(view.id)) subscribe(run);
    if (convViews.isFocused(view.id)) {
      state.viewRunId = run.id;
      renderMessages(true);
    } else {
      convViews.refreshView(view.id);
    }
  }
  hydrateVisibleSessionViews();
  if (dockingUI?.canvas) return syncCanvasStreams();
  // The connection of the canvas goes on behind the tabs: if it was lost, they take over.
  for (const id of visible) {
    const run = runForView(convViews.byId(id));
    if (isRunning(run)) subscribe(run);
  }
}
function modelConfigNumber(value) {
  return new Intl.NumberFormat('fr-FR').format(value || 0);
}
function updateModelsAfterConfiguration(data, removedId = '') {
  if (!data?.catalog) return;
  const selected = $('model-select').value;
  populateModels(data.catalog);
  if (selected && selected !== removedId && state.models.some((model) => model.id === selected))
    setSelectedModel(selected, false, true, hostComposerView());
  renderModelDefaults();
}
function renderModelDefaults() {
  selectDefaultModel(state.modelDefaults?.mainModel || '');
  paintDefaultSkills();
}
function paintDefaultThinking(id = state.modelDefaults?.mainModel) {
  paintThinking(
    $('default-main-thinking'),
    { thinking: state.modelDefaults?.mainThinking || '' },
    state.models.find((item) => item.id === id),
    'ui.effort_par_defaut',
  );
}
function selectDefaultModel(id) {
  const button = $('default-main-model'),
    model = state.models.find((item) => item.id === id),
    name = model?.name || (id ? tr('common.unavailable', { value1: id }) : tr('ui.choix_automatique'));
  button.value = id;
  bindText(button.querySelector('.model-picker-name'), () => name);
  bindText(
    button.querySelector('.model-picker-provider'),
    () => model?.provider || (id ? tr('ui.modele_indisponible') : tr('ui.configuration_prime_agent')),
  );
  bindAttribute(button, 'title', () => id || tr('ui.choix_automatique_de_prime_agent'));
  bindAttribute(button, 'aria-label', () =>
    tr('ui.modele_principal_par_defaut', { value1: name, value2: model ? ', ' + model.id : '' }),
  );
  paintDefaultThinking(id);
}
function renderModelConfig() {
  const configuration = state.modelConfig || { models: [] },
    models = configuration.models || [],
    list = $('custom-model-list');
  bindText($('model-config-count'), () =>
    models.length ? tr('count.models', { count: models.length }) : tr('ui.aucun_modele_configure'),
  );
  $('model-config-empty').hidden = models.length > 0;
  list.replaceChildren();
  const apiNames = new Map((configuration.apis || []).map((item) => [item.id, item.name]));
  models.forEach((model, index) => {
    const card = el('article', 'custom-model-card'),
      symbol = el('div', 'custom-model-symbol'),
      copy = el('div', 'custom-model-copy'),
      title = el('div', 'custom-model-title'),
      badges = el('div', 'custom-model-badges'),
      actions = el('div', 'custom-model-actions'),
      editButton = el('button', 'secondary-button', () => ''),
      deleteButton = el('button', 'model-config-delete', () => '');
    symbol.append(icon('model'));
    title.append(
      el('strong', '', () => model.name),
      el('code', '', () => `${model.provider}/${model.id}`),
    );
    badges.append(
      el('span', '', () => apiNames.get(model.api) || model.api || tr('ui.api_heritee')),
      el('span', '', () => tr('model.tokens', { value1: modelConfigNumber(model.contextWindow) })),
    );
    if (model.reasoning) badges.append(el('span', '', () => tr('ui.raisonnement')));
    if (model.input?.includes('image')) badges.append(el('span', '', () => tr('ui.images')));
    if (!model.authenticationAvailable)
      badges.append(el('span', 'warning', () => tr('ui.identification_a_verifier')));
    if (!model.editable)
      badges.append(el('span', 'warning', () => tr('ui.options_avancees_en_lecture_seule')));
    copy.append(title, badges);
    editButton.type = 'button';
    editButton.dataset.editModel = String(index);
    editButton.disabled = !model.editable;
    bindAttribute(editButton, 'aria-label', () => tr('common.editName', { value1: model.name }));
    editButton.append(
      icon('pencil'),
      textNode(() => tr('ui.modifier')),
    );
    deleteButton.type = 'button';
    deleteButton.dataset.deleteModel = String(index);
    bindAttribute(deleteButton, 'aria-label', () => tr('common.deleteName', { value1: model.name }));
    deleteButton.append(
      icon('x'),
      textNode(() => tr('ui.supprimer')),
    );
    actions.append(editButton, deleteButton);
    card.append(symbol, copy, actions);
    list.append(card);
  });
}
function showModelConfigList(focus = false) {
  $('model-config-form').hidden = true;
  $('model-config-list-view').hidden = false;
  if (focus) $('add-custom-model').focus();
}
function showModelConfigForm(model = null) {
  customDraft = { original: model ? { provider: model.provider, id: model.id } : null };
  clearCustomError();
  $('model-config-list-view').hidden = true;
  $('model-config-form').hidden = false;
  bindText($('model-config-form-title'), () =>
    model ? tr('ui.modifier_le_modele') : tr('ui.ajouter_un_modele'),
  );
  $('custom-model-provider').value = model?.provider || '';
  $('custom-model-id').value = model?.id || '';
  $('custom-model-name').value = model?.name || '';
  $('custom-model-api').value = model?.api || 'openai-responses';
  $('custom-model-url').value = model?.baseUrl || '';
  $('custom-model-credential').value = model?.credentialEnv || '';
  bindAttribute($('custom-model-credential'), 'placeholder', () =>
    model?.credentialConfigured ? tr('ui.identification_existante_conservee') : tr('example.keyVariable'),
  );
  $('custom-model-context').value = String(model?.contextWindow || 128000);
  $('custom-model-output').value = String(model?.maxTokens || 16384);
  $('custom-model-reasoning').checked = model?.reasoning === true;
  $('custom-model-image').checked = model?.input?.includes('image') === true;
  if (!model) scheduleCustomModel(false);
  requestAnimationFrame(() => $(model ? 'custom-model-name' : 'custom-model-provider').focus());
}
async function openModelConfig(preferencesOwner = settingsDockApi) {
  if (state.readOnly) {
    toast(() => tr('ui.la_configuration_des_modeles_est_disponible_uniquement_sur_l_ordi'), true);
    return;
  }
  const focusSection = focusPresets;
  focusPresets = false;
  // Release the settings top layer (if modal) through the Preferences owner
  // so the popup session survives the async model-picker open that follows.
  preferencesOwner?.prepareDockMove?.();
  $('model-config-loading').hidden = false;
  bindText($('model-config-loading'), () => tr('ui.chargement_de_la_configuration'));
  $('model-config-content').hidden = true;
  $('model-config-dialog').showModal();
  if (await modelAutosave.flush()) modelSaveStatus('idle');
  try {
    [state.modelConfig, state.modelDefaults] = await Promise.all([
      api('/api/model-config'),
      api('/api/model-defaults'),
    ]);
    renderModelConfig();
    renderModelDefaults();
    void subagentSettings.open();
    presetEditor.show();
    showModelConfigList();
    $('model-config-loading').hidden = true;
    $('model-config-content').hidden = false;
    requestAnimationFrame(() => {
      const target = focusSection ? $('preset-settings') : $('default-main-model');
      target.focus();
      if (focusSection) target.scrollIntoView({ block: 'center' });
    });
  } catch (error) {
    const message =
      error.status === 404
        ? tr('ui.le_serveur_en_cours_doit_etre_redemarre_pour_activer_le_configura')
        : tr('ui.impossible_de_charger_la_configuration', { value1: translateKnown(error.message) });
    bindText($('model-config-loading'), () => message);
    toast(message, true);
  }
}
function modelSaveStatus(status, error) {
  const output = $('model-autosave-status');
  output.dataset.state = status;
  const key = { idle: 'models.autosave', saving: 'common.saving', saved: 'machines.saved', error: 'ui.modification_non_enregistree', invalid: 'ui.modification_non_enregistree' }[status];
  bindText(output, () => tr(key) + (error ? ' ' + translateKnown(error.message) : ''));
  if (error && !$('model-config-dialog').open) toast(translateKnown(error.message), true);
}
const modelAutosave = createModelAutosave(modelSaveStatus);
function saveDefaultModel(model) {
  if (state.readOnly) return;
  const picker = $('default-main-model');
  picker.disabled = true;
  selectDefaultModel(model);
  return modelAutosave.schedule(async () => {
    try {
      const data = await api('/api/model-defaults', { method: 'POST', body: { model } });
      state.modelDefaults = data;
      if (data.catalog) populateModels(data.catalog);
    } finally {
      picker.disabled = false;
      renderModelDefaults();
    }
  });
}
function saveDefaultThinking(thinking) {
  if (state.readOnly) return;
  const select = $('default-main-thinking');
  select.disabled = true;
  return modelAutosave.schedule(async () => {
    try {
      const data = await api('/api/model-defaults', { method: 'POST', body: { thinking } });
      state.modelDefaults = data;
      if (data.catalog) populateModels(data.catalog);
    } finally {
      select.disabled = false;
      renderModelDefaults();
    }
  });
}
let customDraft;
function clearCustomError() {
  const field = $('model-config-form').querySelector('[aria-invalid]');
  if (field) { field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby'); }
  $('model-config-error').hidden = true;
}
function scheduleCustomModel(delayed) {
  if (state.readOnly) return;
  clearCustomError();
  const draft = customDraft, form = $('model-config-form'), body = {
      provider: $('custom-model-provider').value.trim().toLowerCase(),
      id: $('custom-model-id').value.trim(),
      name: $('custom-model-name').value.trim(),
      api: $('custom-model-api').value,
      baseUrl: $('custom-model-url').value.trim(),
      credentialEnv: $('custom-model-credential').value.trim(),
      reasoning: $('custom-model-reasoning').checked,
      input: $('custom-model-image').checked ? ['text', 'image'] : ['text'],
      contextWindow: Number($('custom-model-context').value),
      maxTokens: Number($('custom-model-output').value),
    };
  const invalid = customFieldError(body, state.modelConfig.providers || []);
  const field = form.querySelector(':invalid') || (invalid && $('custom-model-' + invalid));
  if (field) {
    const error = $('model-config-error');
    field.after(error);
    error.hidden = false;
    const hint = {
      credential: body.credentialEnv ? 'server.la_reference_de_cle_doit_etre_un_nom_de_variable_d_environnement' : 'server.indiquez_la_variable_d_environnement_contenant_la_cle_du_fournis',
      url: 'models.invalidUrl', output: 'server.la_sortie_maximale_ne_peut_pas_depasser_la_fenetre_de_contexte',
    }[invalid];
    bindText(error, () => field.validationMessage || tr(hint || 'models.invalidField'));
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', error.id);
    modelAutosave.schedule(null);
    return;
  }
  modelAutosave.schedule(async () => {
    // Resolve the original identity only after the previous create/rename has finished.
    if (draft.original) body.original = draft.original;
    const data = await api('/api/model-config', { method: 'POST', body });
    draft.original = { provider: body.provider, id: body.id };
    state.modelConfig = data;
    updateModelsAfterConfiguration(data);
    renderModelConfig();
  }, delayed);
}
function deleteModelConfiguration(index) {
  const model = state.modelConfig?.models?.[index];
  if (state.readOnly || !model || !confirm(tr('ui.supprimer_de_prime_agent', { value1: model.name }))) return;
  modelAutosave.write(async () => {
    const data = await api('/api/model-config', {
      method: 'DELETE',
      body: { provider: model.provider, id: model.id },
    });
    state.modelConfig = data;
    updateModelsAfterConfiguration(data, `${model.provider}/${model.id}`);
    renderModelConfig();
  });
}
function populateModels(catalog, { preserveSelection = false } = {}) {
  state.modelsLoading = false;
  const selected = $('model-select').value,
    thinking = $('thinking-select').value;
  state.models = Array.isArray(catalog?.models) ? catalog.models : [];
  state.configuredProviders = Array.isArray(catalog?.configuredProviders)
    ? catalog.configuredProviders
    : null;
  state.modelCatalogDefault = typeof catalog?.default?.model === 'string' ? catalog.default.model : '';
  state.modelCatalogThinking = catalog?.default?.thinking || '';
  state.modelCatalogRefreshing = catalog?.refreshing === true;
  state.modelCatalogNotice = '';
  const select = $('model-select');
  select.replaceChildren();
  const option = el('option', '', () => tr('ui.modele_par_defaut'));
  option.value = '';
  select.append(option);
  const groups = new Map();
  for (const model of state.models) {
    if (!groups.has(model.provider)) {
      const group = el('optgroup');
      group.label = model.provider;
      groups.set(model.provider, group);
      select.append(group);
    }
    const item = el('option', '', () => model.name || model.id);
    item.value = model.id;
    item.disabled = model.availability === 'unavailable';
    groups.get(model.provider).append(item);
  }
  if (preserveSelection) setSelectedModel(selected, false, false, hostComposerView());
  else restoreGenerationSettings();
  if (preserveSelection) $('thinking-select').value = thinking;
  if ($('model-dialog').open) renderModelList({ preserveFocus: true });
  renderModelRefresh();
  renderConfigurationWarning();
}
function selectNewConversationModel() {
  restoreGenerationSettings(null, null);
}
const bootGuard = createBootstrapGuard();
const LIGHT_BOOTSTRAP_TIMEOUT_MS = 8000;
const BOOTSTRAP_RETRY_DELAYS_MS = [1500, 3000, 5000];
const HYDRATE_TIMEOUT_MS = 15000;
function applyBootstrapCore(data) {
  $('studio-version').textContent = data.studioVersion || '';
  state.studioPreferences = data.studioPreferences;
  state.attachmentsAvailable = data.preferences?.attachments === true;
  state.inspectorAvailable = data.preferences?.inspector === true;
  state.nativeFileOpen = data.preferences?.nativeFileOpen === true;
  state.providersAvailable = data.preferences?.providers === true;
  state.directoryPickerAvailable = data.preferences?.directoryPicker === true;
  state.terminalAvailable = data.preferences?.openTerminal === true;
  state.readOnly = data.preferences?.readOnly === true;
  state.remote = data.preferences?.remote === true || state.readOnly;
  applyAccessMode();
  applyTagOverview(data);
  state.projects = data.projects || [];
  canvasHead = data.canvas;
  projectNavigation.snapshot(state.projects);
  sessionActivity.initialize(allSessions());
  // Version and models hydrate separately (hydrateBootstrap): the engine
  // version check and the cold model catalog must not block the list.
  for (const run of data.runs || []) state.runs.set(run.id, run);
  // Known before the first render: the setup steps never flash or lag.
  state.subagentModel = typeof data.subagentModel === 'string' ? data.subagentModel : undefined;
}
function renderEngineState() {
  // The skills of the sub-agents are not a setting with every engine: see skills.css.
  document.documentElement.toggleAttribute('data-shared-skills', state.version?.subagentSkills === false);
  bindText($('cli-version'), () => (state.version?.version ? `v${state.version.version}` : ''));
  bindText($('settings-runtime'), () =>
    state.version?.available === false
      ? tr('ui.prime_agent_introuvable_sur_cet_ordinateur')
      : tr('ui.prime_agent_sessions_natives_conservees', { value1: state.version?.version || '' }),
  );
  if (state.version?.available === false) {
    banner(
      () => tr('ui.prime_agent_est_introuvable_installez_ou_configurez_le_cli_puis_r'),
      true,
      'engine-setup',
    );
    $('global-banner').dataset.persistent = 'true';
  }
}
async function hydrateBootstrap(id) {
  const pause = (attempt) => new Promise((resolve) => setTimeout(resolve, Math.min(2000 * (attempt + 1), 10000)));
  const version = async () => {
    for (let attempt = 0; bootGuard.isCurrent(id); attempt += 1) {
      try {
        const value = await apiWithTimeout('/api/version', { timeoutMs: HYDRATE_TIMEOUT_MS });
        if (!bootGuard.isCurrent(id)) return;
        state.version = value || {};
      state.versionLoading = false;
        renderEngineState();
        updateComposer();
        return;
      } catch {
        if (!bootGuard.isCurrent(id)) return;
        await pause(attempt);
      }
    }
  };
  const models = async () => {
    for (let attempt = 0; bootGuard.isCurrent(id) && state.modelsLoading; attempt += 1) {
      await refreshModelCatalog({ timeoutMs: HYDRATE_TIMEOUT_MS, isCurrent: () => bootGuard.isCurrent(id) });
      if (!bootGuard.isCurrent(id) || !state.modelsLoading) return;
      await pause(attempt);
    }
  };
  await Promise.all([version(), models()]);
}
async function bootstrap() {
  // Single in-flight read with bounded backoff retries while pending: a
  // cold first-run index migration may exceed one timeout, and stale runs
  // drop their results instead of overwriting newer state.
  const id = bootGuard.start();
  setConnection(false);
  let attempt = 0;
  for (;;) {
    if (!bootGuard.isCurrent(id)) return;
    try {
      const data = await apiWithTimeout('/api/bootstrap?light=1', { timeoutMs: LIGHT_BOOTSTRAP_TIMEOUT_MS });
      if (!bootGuard.isCurrent(id)) return;
      applyBootstrapCore(data);
      const finishing = finishBootstrap();
      void hydrateBootstrap(id);
      await finishing;
      return;
    } catch (error) {
      if (!bootGuard.isCurrent(id)) return;
      setConnection(false);
      banner(() => tr('ui.impossible_de_joindre_le_serveur', { value1: translateKnown(error.message) }), true);
      projectNavigation?.invalidate();
      $('session-list').replaceChildren(
        el('div', 'sidebar-empty', () => tr('ui.le_serveur_local_est_indisponible_reconnexion_automatique')),
      );
      const delay = BOOTSTRAP_RETRY_DELAYS_MS[Math.min(attempt, BOOTSTRAP_RETRY_DELAYS_MS.length - 1)];
      attempt += 1;
      await new Promise((resolve) => {
        if (!bootGuard.schedule(id, delay, resolve)) resolve();
      });
    }
  }
}
let canvasHead = null;
async function finishBootstrap() {
    state.projectCwd =
      state.projects.find((p) => samePath(p.cwd, selection.cwd))?.cwd || state.projects[0]?.cwd || null;
    const initialView = convViews?.focused();
    if (initialView && !initialView.projectCwd && !initialView.sessionId && !initialView.viewRunId) {
      initialView.projectCwd = state.projectCwd;
      initialView.execCwd = state.projectCwd;
      convViews.persist();
    }
    state.projectOverview = Boolean(state.projectCwd && (selection.projectOverview ?? state.remote));
    state.initialized = true;
    queueMicrotask(refreshSubscriptions);
    // Outside-preview default (global server pref): prefetch so file links
    // know their eligibility before Preferences is ever opened. Failure keeps
    // the enabled default; the settings form surfaces the error on open.
    void fetchFilePreviewSettings(api).catch(() => {});
    setConnection(true);
    renderEngineState();
    renderNavigation();
    if (convViews) {
      const primary = convViews.focused();
      if (primary) {
        if (!primary.sessionId && !primary.viewRunId && selection.cwd && !primary.projectCwd) {
          primary.projectCwd = selection.cwd;
          primary.execCwd = selection.cwd;
        }
        restoreGenerationForView(primary);
      }
    }
    const lastRun = state.runs.get(selection.runId);
    if (lastRun && isRunning(lastRun)) await selectRun(lastRun, { replace: true });
    else if (selection.sessionId && session(selection.sessionId))
      await selectSession(selection.sessionId, session(selection.sessionId).cwd, { replace: true });
    else {
      // No saved selection: a sidecar-restored focused session still hydrates
      // (mirror + history), otherwise the host renders the fresh primary.
      const bootView = convViews?.focused();
      if (bootView?.sessionId) await selectSession(bootView.sessionId, bootView.projectCwd, { replace: true });
      else {
        restoreDraft();
        renderMessages();
      }
    }
    if (convViews) {
      for (const view of convViews.views.values()) {
        if (view.units && !convViews.isFocused(view.id)) convViews.restoreDraftFor(view);
      }
    }
    adoptVisibleRuns();
    // Permissions are known only now: re-gate a saved-visible prefs tab that
    // may still show pre-bootstrap full-control content.
    try {
      updateToolPanels();
    } catch {}
    try {
      const initialEntry = currentHistoryEntry();
      if (initialEntry) navHistory.replaceInitial(initialEntry);
      historyBootDone = true;
      updateHistoryButtons();
      try {
        const backBtn = $('nav-back');
        const fwdBtn = $('nav-forward');
        if (backBtn && !backBtn.dataset.histWired) {
          backBtn.dataset.histWired = '1';
          backBtn.addEventListener('click', () => requestHistoryBack());
        }
        if (fwdBtn && !fwdBtn.dataset.histWired) {
          fwdBtn.dataset.histWired = '1';
          fwdBtn.addEventListener('click', () => requestHistoryForward());
        }
      } catch {}
    } catch {}
    saveSelection();
    canvasUI?.sync(canvasHead);
    if (dockingUI?.canvas) void refreshRunOutcomes();
    void syncSessionActivity();
    void checkComponentsUpdateBanner();
    try {
      if (document.getElementById('settings-dialog')?.open) settingsUI?.updates?.refresh?.();
    } catch {}
}

function syncLinkContext() {
  const snapshot = getSyncSnapshot();
  if (!snapshot?.configured) return null;
  return {
    remotes: Array.isArray(snapshot.remoteProjects) ? snapshot.remoteProjects : [],
    links: snapshot.projectLinks && typeof snapshot.projectLinks === 'object' ? snapshot.projectLinks : {},
  };
}

function appendSyncOptions(select, ctx, skipLocal) {
  for (const remote of ctx.remotes) {
    if (!remote || typeof remote.id !== 'string' || (skipLocal && remote.local)) continue;
    const option = document.createElement('option');
    option.value = remote.id;
    option.textContent = remote.name || remote.id;
    select.append(option);
  }
  const fresh = document.createElement('option');
  fresh.value = 'new';
  bindText(fresh, () => tr('sync.project_new'));
  select.append(fresh);
}
function refreshProjectSyncSelect() {
  const wrap = $('project-sync-select-wrap');
  const select = $('project-sync-select');
  if (!wrap || !select) return;
  const checked = $('project-sync')?.checked !== false;
  const ctx = checked && !state.readOnly ? syncLinkContext() : null;
  if (!ctx) {
    wrap.hidden = true;
    select.replaceChildren();
    return;
  }
  const current = select.value || 'auto';
  select.replaceChildren();
  const auto = document.createElement('option');
  auto.value = 'auto';
  bindText(auto, () => tr('sync.project_auto'));
  select.append(auto);
  appendSyncOptions(select, ctx, true);
  select.value = [...select.options].some((option) => option.value === current) ? current : 'auto';
  wrap.hidden = false;
}

function openSyncLinkDialog(p) {
  const ctx = syncLinkContext();
  if (!ctx || p.sync === false) return;
  const dialog = $('sync-link-dialog');
  const select = $('sync-link-select');
  const current = $('sync-link-current');
  const remote = ctx.remotes.find((entry) => entry?.local && samePath(entry.local, p.cwd));
  const via = ctx.links[p.cwd]?.via;
  if (remote && via === 'git') bindText(current, () => tr('sync.link_git', { value1: remote.name || '' }));
  else if (remote) bindText(current, () => tr('sync.link_name', { value1: remote.name || '' }));
  else bindText(current, () => tr('sync.link_separate'));
  select.replaceChildren();
  appendSyncOptions(select, ctx, false);
  select.value = remote ? remote.id : 'new';
  dialog.returnValue = '';
  dialog.addEventListener('close', () => void confirmSyncLink(p.cwd, dialog), { once: true });
  dialog.showModal();
}

async function confirmSyncLink(cwd, dialog) {
  if (dialog.returnValue !== 'confirm') return;
  const syncId = $('sync-link-select').value;
  if (!syncId) return;
  try {
    await api('/api/projects', { method: 'PATCH', body: { cwd, syncId } });
    await refreshOverview();
    toast(() => tr('projects.sync_updated'));
    try {
      await api('/api/sync/run', { method: 'POST', body: {} });
      refreshSyncNow();
    } catch (error) {
      toast(() => translateKnown(error.message), true);
    }
  } catch (error) {
    toast(() => translateKnown(error.message), true);
  }
}

function applyTagOverview(data) {
  state.tags = data.tags || [];
  state.categories = data.categories || [];
}
async function saveTags(body) {
  if (state.readOnly) return false;
  try {
    await api('/api/tags', { method: 'POST', body });
    await refreshOverview();
    return true;
  } catch (error) {
    toast(translateKnown(error.message), true);
    return false;
  }
}
function manageTags() {
  closeSessionMenu();
  closeProjectMenu();
  settingsUI.open('tags');
}
function selectProjectColor(group, color) {
  group.dataset.color = color;
  const custom = group.querySelector('input[type=color]');
  custom.value = color === 'transparent' ? '#000000' : color;
  let preset = false;
  for (const swatch of group.querySelectorAll('[data-project-color]')) {
    const active = color === swatch.dataset.projectColor;
    preset ||= active;
    swatch.classList.toggle('selected', active);
    swatch.setAttribute('aria-checked', String(active));
  }
  custom.classList.toggle('selected', !preset);
}
function openProjectDialog() {
  if (state.readOnly) return;
  $('project-form').reset();
  $('project-category').replaceChildren(
    new Option(tr('explorer.no_category'), ''),
    ...(state.categories || []).map(({ label, id }) => new Option(label, id)),
  );
  const colors = $('add-project-colors');
  colors.replaceChildren(...[...$('project-color-group').children].map((node) => node.cloneNode(true)));
  colors.onclick = (event) => {
    const swatch = event.target.closest('[data-project-color]');
    if (swatch) selectProjectColor(colors, swatch.dataset.projectColor);
  };
  colors.oninput = (event) => selectProjectColor(colors, event.target.value);
  selectProjectColor(colors, 'transparent');
  const syncInput = $('project-sync');
  if (syncInput) syncInput.checked = true;
  $('project-error').hidden = true;
  $('project-browse').hidden = !state.directoryPickerAvailable;
  refreshProjectSyncSelect();
  $('project-dialog').showModal();
  $('project-cwd').focus();
}
let projectPickerGeneration = 0;
let projectPickerController;
function cancelProjectDirectoryPicker() {
  projectPickerGeneration++;
  projectPickerController?.abort();
  projectPickerController = undefined;
  $('project-browse').disabled = false;
  $('project-browse').removeAttribute('aria-busy');
  $('project-submit').disabled = false;
}
async function pickProjectDirectory(cwd, signal) {
  const nativePicker =
    !state.remote &&
    window.__PRIME_STUDIO_DESKTOP__ === true &&
    window.__PRIME_STUDIO_DIRECTORY_PICKER__ === true &&
    typeof window.__TAURI__?.core?.invoke === 'function';
  return nativePicker
    ? {
        cwd: await window.__TAURI__.core.invoke('desktop_pick_directory', {
          cwd,
          title: tr('folders.choose'),
        }),
      }
    : await api('/api/projects/pick-directory', {
        method: 'POST',
        body: { cwd },
        signal,
      });
}
async function relinkProject(cwd, button) {
  if (state.remote || state.readOnly || button.disabled) return;
  button.disabled = true;
  try {
    const { cwd: newCwd } = await pickProjectDirectory('');
    if (!newCwd) return;
    const result = await api('/api/projects/relink', { method: 'POST', body: { cwd, newCwd } });
    for (const view of [state, ...(convViews?.views.values() || [])]) {
      if (!samePath(view.projectCwd, cwd)) continue;
      view.projectCwd = result.cwd;
      if (!view.execCwd || samePath(view.execCwd, cwd)) view.execCwd = result.cwd;
    }
    if (samePath(state.projectCwd, result.cwd)) {
      projectNavigation?.reveal(result.cwd);
      saveSelection();
    }
    convViews?.persist();
    await refreshOverview();
  } catch (error) {
    toast(() => translateKnown(error.message || String(error)), true);
  } finally {
    button.disabled = false;
  }
}
async function browseProjectDirectory() {
  if (state.readOnly || !state.directoryPickerAvailable || projectPickerController) return;
  const generation = ++projectPickerGeneration;
  const controller = new AbortController();
  projectPickerController = controller;
  const button = $('project-browse');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  $('project-submit').disabled = true;
  $('project-error').hidden = true;
  try {
    const result = await pickProjectDirectory($('project-cwd').value.trim(), controller.signal);
    if (generation === projectPickerGeneration && $('project-dialog').open && result.cwd) {
      $('project-cwd').value = result.cwd;
      $('project-cwd').focus();
    }
  } catch (error) {
    if (!controller.signal.aborted && generation === projectPickerGeneration && $('project-dialog').open) {
      const key =
        String(error) === 'picker_busy'
          ? 'folders.already_open'
          : ['picker_failed', 'picker_forbidden'].includes(String(error))
            ? 'folders.picker_failed'
            : null;
      bindText($('project-error'), () => (key ? tr(key) : translateKnown(error.message || String(error))));
      $('project-error').hidden = false;
    }
  } finally {
    if (generation === projectPickerGeneration) {
      projectPickerController = undefined;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      $('project-submit').disabled = false;
    }
  }
}
async function addProject(e) {
  e.preventDefault();
  const b = $('project-submit');
  b.disabled = true;
  $('project-error').hidden = true;
  try {
    const syncInput = $('project-sync');
    const syncChoice =
      syncInput && syncInput.checked && !$('project-sync-select-wrap')?.hidden
        ? $('project-sync-select').value
        : 'auto';
    const body = {
      cwd: $('project-cwd').value.trim(),
      name: $('project-name').value.trim() || undefined,
      category: $('project-category').value || undefined,
      color: $('add-project-colors').dataset.color,
      sync: syncInput ? syncInput.checked : true,
    };
    if (body.sync && syncChoice && syncChoice !== 'auto') body.syncId = syncChoice;
    const p = await api('/api/projects', { method: 'POST', body });
    await refreshOverview();
    $('project-dialog').close();
    const cwd = p.cwd || $('project-cwd').value.trim();
    if (dockingUI?.active) newSession(cwd, cwd);
    else selectProject(cwd);
    toast(() => tr('ui.projet_ajoute_a_votre_espace_de_travail'));
  } catch (e) {
    bindText($('project-error'), () => translateKnown(e.message));
    $('project-error').hidden = false;
  } finally {
    b.disabled = false;
  }
}
let sessionMenuAnchor, projectMenuAnchor, menuProjectCwd;
function positionMenus() {
  positionMenu($('session-menu'));
  positionMenu($('project-menu'));
}
function closeProjectMenu() {
  $('project-menu').hidden = true;
  projectMenuAnchor?.setAttribute('aria-expanded', 'false');
}
function openProjectMenu(cwd, anchor) {
  closeSessionMenu();
  closeProjectMenu();
  const p = state.projects.find((p) => samePath(p.cwd, cwd));
  if (!p) return;
  menuProjectCwd = cwd;
  projectMenuAnchor = anchor;
  for (const item of $('project-menu').querySelectorAll('[data-project-action]'))
    item.hidden = state.readOnly && item.dataset.projectAction !== 'knowledge';
  for (const divider of $('project-menu').querySelectorAll('.menu-divider')) divider.hidden = state.readOnly;
  bindText($('project-pin-label'), () => (p.pinned ? tr('ui.desepingler') : tr('ui.epingler')));
  bindText($('project-sync-label'), () =>
    p.sync === false ? tr('projects.sync_enable') : tr('projects.sync_disable'),
  );
  const linkItem = $('project-menu').querySelector('[data-project-action="link"]');
  if (linkItem) linkItem.hidden = state.readOnly || p.sync === false || !getSyncSnapshot()?.configured;
  $('project-menu').querySelector('[data-project-action="open"]').disabled = p.exists === false;
  const terminalButton = $('project-menu').querySelector('[data-project-action="terminal"]');
  if (terminalButton) {
    if (!state.terminalAvailable) terminalButton.hidden = true;
    terminalButton.disabled = p.exists === false;
  }
  const colorGroup = $('project-color-group');
  if (colorGroup) {
    colorGroup.hidden = state.readOnly;
    const current = projectFolderColor(p) || 'transparent';
    selectProjectColor(colorGroup, current);
  }
  const choices = $('project-tag-choices');
  choices.hidden = state.readOnly;
  setupTagMenu(choices, [{ id: null }, ...(state.categories || [])], (id) => (p.category ?? null) === id,
    async (id) => { closeProjectMenu(); return saveTags({ kind: 'project', cwd, id }); },
    !state.categories?.length && manageTags, false);
  const siblings = state.projects.filter((other) => other.category === p.category && (p.category || !!other.pinned === !!p.pinned));
  if (p.category) siblings.sort((a, b) => a.categoryOrder - b.categoryOrder);
  const projectIndex = siblings.indexOf(p);
  for (const [action, direction] of [
    ['up', -1],
    ['down', 1],
  ]) {
    const next = siblings[projectIndex + direction];
    $('project-menu').querySelector(`[data-project-action="${action}"]`).disabled =
      $('project-order').value !== 'manual' || state.archived || !!$('session-search').value.trim() || !next;
  }
  $('project-menu').hidden = false;
  anchor.setAttribute('aria-expanded', 'true');
  positionMenu($('project-menu'), anchor);
  $('project-menu').querySelector('button:not(:disabled):not([hidden])').focus({ preventScroll: true });
}
async function projectMenuAction(action) {
  const p = state.projects.find((p) => samePath(p.cwd, menuProjectCwd));
  closeProjectMenu();
  if (!p) return;
  if (action === 'knowledge') return knowledgeUI.open(p, projectMenuAnchor);
  if (action === 'archive-export') return archivesUI?.openExport(p);
  if (action === 'archive-import') return archivesUI?.openImport(p);
  if (state.readOnly) return;
  try {
    if (action === 'new-session') {
      newSession(p.cwd, p.cwd);
    } else if (action === 'open') {
      await api('/api/projects/open', { method: 'POST', body: { cwd: p.cwd } });
      toast(() => tr('ui.dossier_ouvert_sur_le_pc'));
    } else if (action === 'terminal') {
      await api('/api/projects/open-terminal', { method: 'POST', body: { cwd: p.cwd } });
      toast(() => tr('ui.powershell_ouvert_sur_le_pc'));
    } else if (action === 'pin') {
      await api('/api/projects', { method: 'PATCH', body: { cwd: p.cwd, pinned: !p.pinned } });
      await refreshOverview();
    } else if (action === 'sync') {
      await api('/api/projects', { method: 'PATCH', body: { cwd: p.cwd, sync: p.sync === false } });
      await refreshOverview();
      toast(() => tr('projects.sync_updated'));
    } else if (action === 'link') {
      openSyncLinkDialog(p);
    } else if (action === 'up' || action === 'down') {
      await api('/api/projects/move', {
        method: 'POST',
        body: { cwd: p.cwd, direction: action === 'up' ? -1 : 1 },
      });
      await refreshOverview();
    } else if (action === 'remove') {
      bindText($('remove-project-name'), () => p.name);
      $('remove-project-dialog').dataset.cwd = p.cwd;
      $('remove-project-error').hidden = true;
      $('remove-project-dialog').showModal();
    }
  } catch (error) {
    toast(translateKnown(error.message), true);
  }
}
async function setProjectFolderColor(color) {
  const p = state.projects.find((p) => samePath(p.cwd, menuProjectCwd));
  closeProjectMenu();
  if (!p || state.readOnly) return;
  const value = String(color || '').toLowerCase();
  if (value !== 'transparent' && !/^#[0-9a-f]{6}$/.test(value)) {
    toast(() => tr('server.valeur_invalide'), true);
    return;
  }
  try {
    await api('/api/projects', { method: 'PATCH', body: { cwd: p.cwd, color: value } });
    await refreshOverview();
    toast(() => tr('projects.color_updated'));
  } catch (error) {
    toast(translateKnown(error.message), true);
  }
}
async function removeProject(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type="submit"]'),
    cwd = $('remove-project-dialog').dataset.cwd;
  button.disabled = true;
  try {
    await api('/api/projects', { method: 'DELETE', body: { cwd } });
    const wasSelected = samePath(cwd, state.projectCwd);
    await refreshOverview();
    $('remove-project-dialog').close();
    if (wasSelected) {
      saveDraft();
      state.projectCwd = state.projects[0]?.cwd || null;
      if (convViews) {
        convViews.bindFocused(
          { kind: 'new', sessionId: null, projectCwd: state.projectCwd, execCwd: state.projectCwd },
          { keepNonce: true },
        );
        afterViewFocused();
      } else {
        resetView();
      }
      selectNewConversationModel();
      saveSelection();
      restoreDraft();
      renderNavigation();
      renderMessages(true);
    }
    toast(() => tr('ui.projet_retire_du_studio'));
  } catch (error) {
    bindText($('remove-project-error'), () => translateKnown(error.message));
    $('remove-project-error').hidden = false;
  } finally {
    button.disabled = false;
  }
}
async function logout(button = $('logout-button')) {
  button.disabled = true;
  try {
    saveDraft();
    const response = await fetch('/lan/logout', { method: 'POST' });
    if (!response.ok && response.status !== 401) throw new Error(tr('ui.la_deconnexion_a_echoue_reessayez'));
    location.replace('/');
  } catch (error) {
    toast(translateKnown(error.message), true);
    button.disabled = false;
  }
}
function closeSessionMenu() {
  $('session-menu').hidden = true;
  sessionMenuAnchor?.setAttribute('aria-expanded', 'false');
}
function openSessionMenu(id, anchor) {
  if (state.readOnly || !id) return;
  closeProjectMenu();
  sessionMenuAnchor = anchor;
  state.menuSessionId = id;
  const s = session(id);
  if (!s) return;
  const menu = $('session-menu');
  setupTagMenu($('session-tag-choices'), state.tags || [], (tag) => s.tags?.includes(tag) === true,
    (tag, checked) => saveTags({ kind: 'session', sessionId: id, id: tag, checked }),
    !state.tags?.length && manageTags, true);
  bindText($('pin-label'), () => (s.pinned ? tr('ui.desepingler') : tr('ui.epingler')));
  bindText($('archive-label'), () => (s.archived ? tr('ui.desarchiver') : tr('ui.archiver')));
  const siblings = (
    (s.cwd ? state.projects.find((p) => samePath(p.cwd, s.cwd))?.sessions : null) || []
  ).filter((entry) => Boolean(entry.archived) === Boolean(s.archived) && !!entry.pinned === !!s.pinned);
  const index = siblings.findIndex((entry) => entry.id === id);
  for (const [action, direction] of [
    ['up', -1],
    ['down', 1],
  ]) {
    const button = menu.querySelector(`[data-action="${action}"]`);
    if (button) button.disabled = $('session-order').value !== 'manual' || !siblings[index + direction] || Boolean($('session-search').value.trim());
  }
  menu.querySelector('[data-action="tool"]').hidden = !dockingUI?.canvas;
  menu.hidden = false;
  positionMenu(menu, anchor);
  anchor.setAttribute('aria-expanded', 'true');
  menu.querySelector('button:not(:disabled):not([hidden])')?.focus({ preventScroll: true });
}
async function patchSession(id, patch) {
  await api('/api/sessions', { method: 'PATCH', body: { id, ...patch } });
  await refreshOverview();
}
async function menuAction(action) {
  if (state.readOnly && action !== 'export') return;
  const id = state.menuSessionId,
    s = session(id);
  if (action === 'tool') {
    const place = $('session-menu').getBoundingClientRect();
    closeSessionMenu();
    return canvasUI.openToolMenu({ sessionId: id }, place.left, place.top);
  }
  closeSessionMenu();
  if (!s) return;
  try {
    if (action === 'rename') {
      $('session-title').value = s.title || '';
      $('rename-error').hidden = true;
      $('rename-dialog').dataset.sessionId = id;
      $('rename-dialog').showModal();
      $('session-title').select();
    } else if (action === 'pin') {
      await patchSession(id, { pinned: !s.pinned });
      toast(() => (s.pinned ? tr('ui.session_desepinglee') : tr('ui.session_epinglee')));
    } else if (action === 'archive') {
      await patchSession(id, { archived: !s.archived });
      toast(() => (s.archived ? tr('ui.session_restauree') : tr('ui.session_archivee')));
      if (s.id === state.sessionId && !s.archived && !dockingUI?.canvas) newSession();
    } else if (action === 'up' || action === 'down') {
      await api('/api/sessions/move', {
        method: 'POST',
        body: { id, direction: action === 'up' ? -1 : 1 },
      });
      await refreshOverview();
    } else if (action === 'unread') {
      if (id === state.sessionId && state.projectCwd && !dockingUI?.canvas) selectProject(state.projectCwd);
      await sessionActivity.markUnread(id);
    } else if (action === 'copy-id') await copyText(id);
    else if (action === 'export') await exportSession(id);
  } catch (e) {
    toast(translateKnown(e.message), true);
  }
}
async function renameSession(e) {
  e.preventDefault();
  const b = e.currentTarget.querySelector('[type=submit]');
  b.disabled = true;
  try {
    await patchSession($('rename-dialog').dataset.sessionId, { title: $('session-title').value.trim() });
    $('rename-dialog').close();
    toast(() => tr('ui.session_renommee'));
  } catch (e) {
    bindText($('rename-error'), () => translateKnown(e.message));
    $('rename-error').hidden = false;
  } finally {
    b.disabled = false;
  }
}
async function copyText(text, label = tr('ui.copie')) {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    const area = el('textarea', 'sr-only');
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (ok) toast(label);
    else toast(() => tr('ui.le_navigateur_ne_permet_pas_la_copie_selectionnez_le_texte_manuel'), true);
  }
}
function fence(text) {
  const longest = Math.max(2, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length)),
    ticks = '`'.repeat(longest + 1);
  return `${ticks}\n${text}\n${ticks}`;
}
async function exportSession(id = state.sessionId) {
  if (!id) return;
  try {
    const h = await api(`/api/history?id=${encodeURIComponent(id)}`),
      parts = [
        `# ${h.title || tr('ui.conversation_prime_agent')}`,
        tr('export.project', { value1: h.cwd || '' }),
        tr('export.session', { value1: h.id }),
      ];
    for (const m of h.messages || []) {
      parts.push(
        `## ${m.role === 'user' ? tr('ui.vous') : m.role === 'assistant' ? 'Prime Agent' : tr('ui.contexte')}`,
        m.text || '',
      );
      if (m.thinking)
        parts.push(
          '<details><summary data-i18n="ui.raisonnement">Raisonnement</summary>',
          '',
          m.thinking,
          '',
          '</details>',
        );
      for (const t of m.tools || [])
        parts.push(
          `### Outil : ${t.name || 'outil'}`,
          tr('ui.parametres_2', { value1: fence(stringify(t.args)) }),
          tr('ui.resultat_3', { value1: fence(stringify(t.result)) }),
        );
    }
    const url = URL.createObjectURL(
        new Blob([parts.join('\n\n') + '\n'], { type: 'text/markdown;charset=utf-8' }),
      ),
      a = el('a');
    a.href = url;
    a.download = `${(h.title || 'prime-agent-session').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 90)}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(() => tr('ui.conversation_exportee_en_markdown'));
  } catch (e) {
    toast(translateKnown(e.message), true);
  }
}

hydrateIcons();
sessionWheel = createSessionWheel({
  getContext: () => ({ projects: state.projects, sessionId: state.sessionId }),
  getActivity: (item) =>
    conversationActivity(item, [...state.runs.values()], sessionActivity.isUnread(item.id)),
  activityDot,
  onSelect: ({ id, cwd }) => selectSession(id, cwd),
});
const knowledgeUI = createKnowledgeBrowser({
  api,
  onOpenSession: async ({ sessionId, cwd, messageId, text }) => {
    if (sessionId && (await selectSession(sessionId, cwd)) === false) return;
    if (text) {
      setComposerText(text);
      saveDraft();
      resizeComposer();
      $('composer').focus();
      return;
    }
    if (messageId && (!sessionId || state.sessionId === sessionId)) await revealHistoryMessage(messageId);
  },
});
for (const id of ['project-knowledge', 'detail-project-knowledge'])
  $(id).onclick = (event) => {
    const selected = project();
    if (selected) knowledgeUI.open(selected, event.currentTarget);
  };
let performancePopup = null;
function openPerformance(context, opener) {
  if (!performancePopup) {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal performance-dialog';
    dialog.setAttribute('aria-label', tr('docking.performance'));
    const close = el('button', 'secondary-button');
    bindText(close, () => tr('ui.fermer'));
    close.onclick = () => dialog.close();
    const ui = createPerformance({ api, getContext: () => performancePopup.context });
    dialog.append(close, ui.root);
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      ui.setDocked({ visible: false });
      performancePopup.opener?.focus({ preventScroll: true });
    });
    performancePopup = { dialog, ui };
  }
  performancePopup.context = context;
  performancePopup.opener = opener;
  performancePopup.dialog.showModal();
  performancePopup.ui.setDocked({ visible: true });
}
$('detail-performance').onclick = (event) => openPerformance(toolContext('session'), event.currentTarget);
function bindToolSession(entry, own) {
  own('detail-performance').onclick = (event) => openPerformance(toolContext(entry.id), event.currentTarget);
  const context = () => toolContext(entry.id);
  own('copy-project-path').onclick = () => {
    const value = context();
    if (!value.unavailable && value.projectCwd)
      void copyText(value.projectCwd, () => tr('ui.chemin_du_projet_copie'));
  };
  own('detail-project-knowledge').onclick = (event) => {
    const value = context();
    if (!value.unavailable && value.project) knowledgeUI.open(value.project, event.currentTarget);
  };
  own('detail-project-roadmap').onclick = (event) => showToolRoadmapFor(context(), event.currentTarget);
  own('export-session').onclick = () => {
    const value = context();
    if (!value.unavailable && value.sessionId) void exportSession(value.sessionId);
  };
  own('detail-git-align').onclick = () => void alignSessionGit(entry.id, own('detail-git-align'));
}
function renderToolSession(entry) {
  if (!entry?.root) return;
  const $ = entry.getElement;
  const context = toolContext(entry.id);
  const p = context.project,
    s = context.session,
    run = context.run;
  bindText($('detail-project-name'), () => p?.name || tr('ui.votre_prochain_projet'));
  bindText(
    $('detail-project-path'),
    () => p?.cwd || tr('ui.connectez_un_dossier_local_pour_donner_du_contexte_a_votre_agent'),
  );
  $('copy-project-path').hidden = !p || context.unavailable;
  $('detail-project-knowledge').hidden = !p || context.unavailable;
  $('detail-project-roadmap').hidden = !p || context.unavailable;
  const status = context.unavailable
    ? tr('docking.unavailable')
    : isRunning(run)
      ? run.status === 'stopping'
        ? tr('ui.arret_en_cours')
        : tr('ui.en_cours')
      : s?.archived
        ? tr('ui.archivee')
        : s
          ? tr('ui.disponible')
          : context.readOnly
            ? tr('ui.consultation')
            : tr('ui.prete_a_demarrer');
  $('detail-status').replaceChildren(
    el('span', `status-dot${s?.archived ? ' waiting' : ''}`),
    textNode(() => translateKnown(status)),
  );
  const messages = run?.initialized ? [...(run.base || []), ...(run.messages || [])] : context.view?.history;
  const messageCount = messages
    ? messages.filter((message) => ['user', 'assistant'].includes(message.role)).length
    : s?.messageCount;
  bindText($('detail-message-count'), () =>
    context.unavailable || messageCount == null ? '—' : String(messageCount),
  );
  bindText($('detail-updated'), () => dateLabel(s?.updatedAt || run?.startedAt));
  renderSessionGit(s?.git, p?.gitHead, $, context);
  $('detail-session-id').hidden = !context.sessionId;
  bindText($('detail-session-id'), () => (context.sessionId ? `ID ${context.sessionId}` : ''));
  bindAttribute($('detail-session-id'), 'title', () => context.sessionId || '');
  $('export-session').hidden = !context.sessionId || context.unavailable;
  const runs = [...state.runs.values()].filter(
    (item) =>
      isRunning(item) &&
      p &&
      (p.sessions?.some((row) => row.id === item.sessionId) ||
        samePath(item.cwd, context.execCwd) ||
        samePath(item.cwd, p.cwd)),
  );
  $('active-runs-section').hidden = !runs.length || context.unavailable;
  $('active-runs').replaceChildren();
  for (const run of runs) {
    const button = el('button', 'active-run');
    // A waiting agent shows the same amber question dot as the sidebar, not a spinner.
    button.append(
      hasPendingQuestion(run) ? activityDot('question') : el('span', 'spinner'),
      el(
        'span',
        'active-run-label',
        () => session(run.sessionId)?.title || run.prompt?.slice(0, 55) || tr('ui.nouvelle_session'),
      ),
    );
    button.onclick = () => selectRun(run);
    $('active-runs').append(button);
  }
}
function pinTool(entry, view, run) {
  entry.locked = true;
  entry.target = captureToolTarget(view, run);
  toolViews.persist();
}
function toolForContext(kind, context, beside = false) {
  if (context.unavailable || !context.projectCwd) return;
  // The tools of the canvas and those of the tabs are never the same ones.
  const { canvas } = dockingUI;
  const placed = canvasUI.tools();
  const matches = (entry) => entry.kind === kind && !isFreeBrowser(entry.id) && placed.includes(entry.id) === canvas &&
    sameToolContext(toolContext(entry.id), context);
  let entry = [...toolViews.entries.values()].find(matches);
  if (!entry) {
    entry = toolViews.createView(kind);
    // At the registry limit Add can reuse a parked panel. A contextual opener
    // must never borrow a different pin merely because it is the same kind.
    if (!entry || (entry.locked && !matches(entry))) {
      toast(() => tr('docking.registry_full'), true);
      return;
    }
    if (!entry.locked && (canvas || !sameToolContext(resolveToolTarget(null, toolSnapshot()), context))) {
      const { projectCwd, execCwd, sessionId } = context;
      pinTool(entry, context.view || { projectCwd, execCwd, sessionId }, context.run);
    }
  }
  entry = toolViews.ensure(entry.id);
  if (!entry) return;
  if (canvas) canvasUI.showTool(entry.id, { sessionId: context.sessionId, nonce: context.view?.nonce }, beside);
  else dockingUI.registerPanel(entry.id, entry.root);
  syncDockingState();
  return entry;
}

function showToolRoadmapFor(context, opener, tab) {
  if (context.unavailable || !context.projectCwd) return;
  if (!dockingUI?.active) return roadmapUI.open(opener, tab);
  toolForContext('roadmap', context)?.ui.open(opener, tab);
}

// Tool tabs own identifiers and UI state; this snapshot supplies live shared data.
async function availableMediaReference(item) {
  if (!item.path || item.kind === 'link') return true;
  const status = await fileReferences.check(item.cwd, item.basePath || '', item.path);
  return !['missing', 'directory', 'invalid'].includes(status);
}
const openChatMedia = createChatMedia({api, toast, check: availableMediaReference,
  getContext: () => ({ remote: state.remote, readOnly: state.readOnly, nativeFileOpen: state.nativeFileOpen, online: state.online }),
  getOwner(button) {
  const scroller = button.closest('.conversation-scroll');
  const view = scroller.id === 'conversation-scroll'
    ? (dockingUI?.active ? convViews.byId(PRIMARY_VIEW_ID) : convViews?.focused() || state)
    : [...convViews.views.values()].find(v => v.shell?.scroller === scroller);
  if (!view) return null;
  const run = runForView(view);
  return { id: view.sessionId || run?.sessionId, cwd: view.execCwd || view.projectCwd, live: run?.messages || [] };
}});
document.addEventListener('click', event => {
  const button = event.target.closest?.('.inline-image-open, .message-image');
  if (!button?.closest('.conversation-scroll') || !button.onclick) return;
  const ref = button.closest('.inline-image')?.dataset.imageReference;
  event.preventDefault();
  event.stopPropagation();
  openChatMedia(button, ref && JSON.parse(ref)[2], () => button.onclick(event));
}, true);
const syncFind = installConversationFind({
  approach: (then) => !!dockingUI?.canvas && canvasUI.approach(then),
  getTarget() {
    const view = convViews?.focused() || state;
    const pane = dockingUI?.active && view.id !== PRIMARY_VIEW_ID;
    const root = pane ? view.shell?.scroller : $('conversation-scroll');
    if (!root?.getClientRects().length || (!view.sessionId && !view.viewRunId)) return null;
    return {view, id:view.sessionId, root, pane};
  },
  messages: actionMessages,
  async older(view) {
    const page = historyPageFor(view);
    if (!page?.meta?.hasBefore) return false;
    await loadOlderViewHistory(view);
    return historyPageFor(view) !== page;
  },
  icon,
  stringify,
  showReasoning: () => reasoningMode(prefs) !== 'hidden',
  reveal({view,pane},id,activity) {
    view.follow=false;
    if (!pane) detachConversation();
    const renderer=pane ? view.renderer : conversationRenderer;
    return renderer.reveal(pane ? view.shell.messages : $('messages'), id, { focus: false, activity });
  },
});
function toolSnapshot() {
  return {
    focused: convViews?.focused() || null,
    views: convViews ? [...convViews.views.values()] : [],
    projects: state.projects,
    runs: [...state.runs.values()],
    // In use, in the tabs or on the canvas: never lent to someone else.
    panelIds: dockingUI ? [...groupsOf(dockingUI.getLayout()).flatMap((group) => group.panels), ...canvasUI.tools()] : [],
    ready: state.initialized,
  };
}
function toolContext(id) {
  const owner =
    !dockingUI?.active && TOOL_KINDS.includes(id)
      ? resolveToolTarget(null, toolSnapshot())
      : toolViews.context(id);
  const view = owner.view || { sessionId: owner.sessionId, viewRunId: owner.run?.id };
  const generation = tripleForView(view);
  const kind = toolKindOf(id);
  return {
    ...owner,
    cwd: owner.unavailable
      ? null
      : ['session', 'agents', 'files', 'media'].includes(kind)
        ? owner.execCwd
        : owner.projectCwd,
    name: owner.project?.name,
    sessions: owner.project?.sessions || [],
    model: generation.model || state.modelCatalogDefault || '',
    mainModel: generation.model || state.modelCatalogDefault || '',
    thinking: generation.thinking,
    enabled: state.initialized && state.inspectorAvailable === true && !owner.unavailable,
    readOnly: !state.initialized || state.readOnly,
    remote: state.remote,
    nativeFileOpen: state.nativeFileOpen,
    online: state.initialized && state.online && !owner.unavailable,
    version: state.version,
  };
}
function toolTargetLabel(context) {
  if (context.unavailable) return tr('docking.unavailable');
  return (
    context.session?.title ||
    (context.view && convViews?.titleOf(context.view.id)) ||
    context.project?.name ||
    tr('ui.nouvelle_session')
  );
}
function toolTitle(id) {
  const entry = toolViews?.entries.get(id);
  if (!entry) return undefined;
  if (isFreeBrowser(id)) return entry.page?.title || tr('docking.free_browser');
  return tr(`docking.${entry.kind}`);
}
function toolLockState(id) {
  const entry = toolViews?.entries.get(id);
  if (!entry || entry.kind === 'explorer' || isFreeBrowser(id)) return null;
  const context = toolContext(id);
  return {
    locked: entry.locked,
    unavailable: context.unavailable || !context.projectCwd || !state.initialized,
    label: `${tr(entry.locked ? 'docking.unlock' : 'docking.lock')} · ${tr(entry.kind === 'performance' ? entry.locked ? 'performance.locked' : 'performance.following' : entry.locked ? 'docking.locked' : 'docking.following', { name: entry.kind === 'performance' ? context.project?.name || tr('docking.unavailable') : toolTargetLabel(context) })}`,
  };
}
function updateToolPanels() {
  if (!toolViews) return;
  const updated = new Set();
  for (const entry of toolViews.entries.values()) {
    if (entry.kind === 'explorer') continue; // Updated with the sidebar, not on chat token events.
    toolViews.context(entry.id);
    if (!entry.ui) continue;
    if (entry.kind === 'session') renderToolSession(entry);
    if (entry.kind === 'preferences') {
      refreshToolPreferences(entry);
      const context = toolContext(entry.id);
      const key = JSON.stringify([
        context.projectCwd,
        context.sessionId,
        context.unavailable,
        context.readOnly,
        context.remote,
        context.online,
      ]);
      if (key !== entry.contextKey) {
        entry.contextKey = key;
        entry.ui.refreshContext();
      }
    } else if (!updated.has(entry.ui)) {
      updated.add(entry.ui);
      entry.ui.update();
    }
  }
  computerUseUI?.update();
  dockingUI?.refreshTitles();
  syncBrowserPanels();
}
function createToolInstance(entry) {
  if (entry.kind === 'browser') {
    if (entry.id === 'browser') return { root: $('inspector-browser') };
    const root = el('div', 'browser-tool-panel');
    root.hidden = true;
    document.body.append(root);
    return { root };
  }
  if (entry.kind === 'explorer') {
    const ui = createExplorer({ entry, el, icon, makeNavigation, getContext: () => navigationContext,
      persist: () => toolViews.persist() });
    document.body.append(ui.root);
    return { ui, root: ui.root };
  }
  if (entry.kind === 'media') {
    const ui = createMediaPanel({ api, toast, check: availableMediaReference, onReference: item => insertMediaReference(item), getContext: () => toolContext(entry.id),
      openDocument: (ref, context) => inspectorUI?.openDocument(ref, context) });
    document.body.append(ui.root);
    return { ui, root: ui.root };
  }
  if (entry.kind === 'performance') {
    const ui = createPerformance({ api, getContext: () => toolContext(entry.id) });
    document.body.append(ui.root);
    return { ui, root: ui.root };
  }
  if (entry.kind === 'roadmap') {
    const ui = makeToolRoadmap(entry);
    return { ui, root: ui.root };
  }
  const scope = clonePanelScope(
    toolTemplates[entry.kind === 'preferences' ? 'preferences' : 'inspector'],
    entry.id,
  );
  hydrateIcons(scope.root);
  entry.home = scope.root;
  document.body.append(scope.root);
  if (entry.kind === 'preferences') {
    const passkeys = clonePanelScope(toolTemplates.passkeys, entry.id);
    hydrateIcons(passkeys.root);
    document.body.append(passkeys.root);
    entry.passkeyRoot = passkeys.root;
    const ui = makeToolPreferences(entry, scope);
    return { ...scope, ui, passkeyRoot: passkeys.root };
  }
  scope.root.hidden = true;
  const ui = createInspector({
    api: inspectorApi,
    markdown,
    getModels: () => state.models,
    openModelPicker,
    skillPicker,
    icon,
    toast,
    renderTool,
    ...scope,
    unit: entry.kind,
    instanceId: entry.id,
    getContext: () => toolContext(entry.id),
    onClose: () => dockingUI?.closePanel(entry.id),
  });
  entry.ui = ui;
  const root = ui.roots()[entry.kind];
  const result = { ...scope, ui, root, home: scope.root };
  if (entry.kind === 'session') bindToolSession(entry, scope.getElement);
  return result;
}
function makeToolPreferences(entry, scope) {
  const ui = createSettings({
    api,
    ...scope,
    instanceId: entry.id,
    isPrimary: entry.id === 'preferences',
    onStudioPreferences: applyStudioPreferences,
    onTagSettings: (panel) => tagSettings(panel, { state, icon, save: saveTags, selectColor: selectProjectColor, palette: $('project-color-group') }),
    onVoiceSettings: () => voiceUI?.reload(),
    getContext: () => {
      const context = toolContext(entry.id);
      return { ...context, projectCwd: context.unavailable ? null : context.projectCwd };
    },
    openResources: (source, opener) => openToolResources(entry, source, opener),
    copyText,
    toast,
    getModels: () => state.models,
    openModelPicker,
    icon,
  });
  // Some child requests can complete before the next dock notification.
  Object.assign(entry, scope, { ui });
  bindToolPreferences(entry);
  return ui;
}
function bindComposerPreferences(own) {
  own('enter-to-send').onchange = (event) => {
    savePreferences({ enterToSend: event.target.checked });
    applyPreferences();
  };
  own('canvas-dots').onchange = (event) => {
    savePreferences({ canvasDots: event.target.checked });
    applyPreferences();
  };
  own('code-highlight').onchange = (event) => {
    savePreferences({ codeHighlight: event.target.checked });
    applyPreferences();
    messageNodes.clear();
    if (convViews) for (const view of convViews.views.values()) convViews.markDirty(view.id);
    renderMessages(true);
  };
}
function bindToolPreferences(entry) {
  const own = entry.getElement;
  const root = entry.root;
  bindOrderPreferences(own);
  bindComposerPreferences(own);
  for (const input of root.querySelectorAll('[name="reasoning-mode"], [data-panel-name="reasoning-mode"]'))
    input.onchange = () => {
      savePreferences({ reasoningMode: input.value });
      applyPreferences();
      messageNodes.clear();
      for (const view of convViews.views.values()) convViews.markDirty(view.id);
      renderMessages(true);
    };
  for (const button of root.querySelectorAll('[data-theme-choice]'))
    button.onclick = () => {
      savePreferences({ theme: button.dataset.themeChoice });
      applyPreferences();
    };
  for (const button of root.querySelectorAll('[data-close-dialog]')) button.onclick = () => root.close();
  own('open-model-config').onclick = () => void openModelConfig(entry.ui);
  own('open-mcp-settings').onclick = (event) => void mcpSettingsUI.open(event.currentTarget);
  own('open-provider-settings').onclick = (event) => void providerSettingsUI.open(event.currentTarget);
  own('open-remote-access').onclick = (event) => void remoteAccessUI.open(event.currentTarget);
  own('logout-button').onclick = () => void logout(own('logout-button'));
  if (entry.id !== 'preferences') {
    entry.passkeys = createPasskeySettings({
      ...entry,
      isPrimary: false,
      getContext: () => toolContext(entry.id),
    });
    entry.push = createPushSettings({ ...entry, isPrimary: false, getContext: () => toolContext(entry.id) });
    own('settings-tab-notifications')?.addEventListener(
      'click',
      () => void entry.push.refresh().catch(() => {}),
    );
  }
  const heading = own('settings-title');
  const group = el('div', 'settings-context-heading');
  heading.replaceWith(group);
  entry.contextLabel = el('p', 'settings-context-label');
  group.append(heading, entry.contextLabel);
  refreshToolPreferences(entry);
}
function refreshToolPreferences(entry) {
  const own = entry.getElement;
  if (!own) return;
  const context = toolContext(entry.id);
  own('enter-to-send').checked = prefs.enterToSend;
  own('code-highlight').checked = prefs.codeHighlight !== false;
  own('canvas-dots').checked = prefs.canvasDots !== false;
  own('enter-to-send').closest('.settings-row').hidden = context.readOnly;
  own('model-config-settings').hidden = context.readOnly;
  own('remote-access-settings').hidden = context.readOnly;
  own('provider-settings').hidden = context.readOnly || !state.providersAvailable;
  own('mcp-settings').hidden = context.readOnly;
  own('logout-button').hidden = !context.remote;
  bindText(own('settings-runtime'), () =>
    state.version?.available === false
      ? tr('ui.prime_agent_introuvable_sur_cet_ordinateur')
      : tr('ui.prime_agent_sessions_natives_conservees', { value1: state.version?.version || '' }),
  );
  if (entry.contextLabel)
    bindText(entry.contextLabel, () =>
      tr(entry.locked && dockingUI?.active ? 'docking.locked' : 'docking.following', {
        name: toolTargetLabel(toolContext(entry.id)),
      }),
    );
}
function openToolResources(entry, source, opener) {
  const context = toolContext(entry.id);
  if (context.unavailable || context.readOnly || !context.projectCwd) return;
  entry.resourceTarget = captureToolTarget(
    context.view || {
      projectCwd: context.projectCwd,
      execCwd: context.execCwd,
      sessionId: context.sessionId,
    },
    context.run,
  );
  const resourceContext = () => {
    const owner = resolveToolTarget(entry.resourceTarget, toolSnapshot());
    return {
      ...owner,
      cwd: owner.execCwd,
      running: isRunning(owner.run),
      remote: state.remote,
      readOnly: state.readOnly || owner.unavailable,
      loading: !state.initialized || !!owner.view?.loading,
    };
  };
  entry.resources ||= createCommands({
    api,
    resourceOnly: true,
    getContext: resourceContext,
    onError: onComposerError,
    onInsert: (command) => {
      const own = resourceContext();
      if (own.readOnly || own.loading) return false;
      const id =
        own.view?.id || openConversationView({ projectCwd: own.projectCwd, sessionId: own.sessionId });
      const view = convViews.byId(id);
      if (!view) return false;
      if (dockingUI?.active) {
        const mounted = groupsOf(dockingUI.getLayout()).flatMap((group) => group.panels);
        if (!mounted.includes(view.id) && mounted.filter(isConversationPanel).length >= MAX_CONVERSATIONS) {
          toast(() => tr('conversation_view.limit_reached'), true);
          return false;
        }
      }
      convViews.focusView(view.id);
      afterViewFocused();
      convViews.ensureFocusedVisible();
      const units = ensureViewUnits(view);
      (units?.text.select || selectComposerCommand)(command);
      saveDraft();
      resizeComposer(units?.nodes.textarea, view);
      return true;
    },
  });
  entry.ui.trackChild?.(entry.resources.dialog, opener);
  void entry.resources.open(source);
}

toolViews = createToolViews({
  read: (key, fallback) => {
    try {
      const raw = localStorage.getItem(`prime-studio.${key}`);
      return raw === null ? fallback : (JSON.parse(raw) ?? { invalid: true });
    } catch (error) {
      return error instanceof SyntaxError ? { invalid: true } : fallback;
    }
  },
  write: writeStorage,
  getSnapshot: toolSnapshot,
  create: createToolInstance,
  onChange: () => {
    updateToolPanels();
  },
});
inspectorUI = createInspector({
  api: inspectorApi,
  markdown,
  getModels: () => state.models,
  openModelPicker,
  skillPicker,
  icon,
  toast,
  renderTool,
  getContext: {
    session: () => toolContext('session'),
    agents: () => toolContext('agents'),
    files: () => toolContext('files'),
  },
  onTabChange: (tab, previous) => {
    if (dockingUI?.active) return;
    const sid = convViews?.focused()?.sessionId;
    if (tab === 'browser') browserPanelOpened(sid);
    else if (previous === 'browser') browserPanelClosed(sid);
    syncBrowserPanels();
  },
  onClose: () => {
    $('toggle-details').click();
    $('toggle-details').focus();
  },
});
function renderRoadmapSummary() {
  const doc = roadmapSummaries.get(normalizedPath(state.projectCwd));
  const percent =
    doc?.initialized && Number.isFinite(doc?.progress?.percent)
      ? Math.max(0, Math.min(100, Math.round(doc.progress.percent)))
      : null;
  $('roadmap-progress').hidden = percent === null;
  $('roadmap-progress').textContent = percent === null ? '' : `${percent} %`;
  bindAttribute($('open-roadmap'), 'aria-label', () =>
    percent === null ? tr('roadmap.open') : tr('roadmap.toolbarProgress', { percent }),
  );
  bindAttribute($('open-roadmap'), 'title', () =>
    percent === null ? tr('roadmap.open') : tr('roadmap.toolbarProgress', { percent }),
  );
}

function makeToolRoadmap(entry) {
  return createRoadmap({
    instanceId: entry.id,
    onSummary: (doc) => {
      const context = toolContext(entry.id);
      if (!context.projectCwd || context.unavailable) return;
      roadmapSummaries.set(normalizedPath(context.projectCwd), doc);
      renderRoadmapSummary();
    },
    api,
    toast,
    getContext: () => toolContext(entry.id),
    onKnowledge: (context) => {
      const owner = state.projects.find((item) => samePath(item.cwd, context.cwd));
      if (owner) knowledgeUI.open(owner, entry.root || $('open-roadmap'));
    },
    onOpenSession: async (link) => {
      const navigation = ++roadmapNavigationSequence;
      const priorRequest = state.requestId;
      const resolved = await api(
        `/api/roadmap/session?${new URLSearchParams({ cwd: link.cwd, sessionId: link.sessionId, ...(link.rootSessionId ? { rootSessionId: link.rootSessionId } : {}) })}`,
      );
      if (navigation !== roadmapNavigationSequence || priorRequest !== state.requestId) return;
      const rootSessionId = resolved.rootSessionId || resolved.sessionId;
      await selectSession(rootSessionId, link.cwd);
      if (
        navigation !== roadmapNavigationSequence ||
        !samePath(state.projectCwd, link.cwd) ||
        state.sessionId !== rootSessionId
      )
        return;
      if (resolved.agentId) {
        const owner = dockingUI?.active
          ? toolForContext('agents', resolveToolTarget(null, toolSnapshot()))?.ui
          : inspectorUI;
        await owner?.openAgentById(resolved.agentId);
      }
      convViews?.ensureFocusedVisible();
    },
    onWork: async (result, context) => {
      if (result.run) {
        const existing = state.runs.get(result.run.id);
        const run = existing || result.run;
        if (!existing) state.runs.set(run.id, run);
        await selectRun(run);
        // Already on screen, the conversation follows its new run at once.
        adoptVisibleRuns();
        updateComposer();
      } else if (result.sessionId) await selectSession(result.sessionId, context.cwd);
      convViews?.ensureFocusedVisible();
      if (result.linkWarning) toast(() => tr('roadmap.linkWarning'), true);
    },
  });
}
for (const [kind, root] of Object.entries(inspectorUI.roots())) {
  Object.assign(toolViews.entries.get(kind), { root, ui: inspectorUI, getElement: $ });
}
roadmapUI = toolViews.ensure('roadmap').ui;
Object.assign(toolViews.entries.get('preferences'), { root: $('settings-dialog'), getElement: $ });
// Shared dock-state sync: safe to call before the settings UI exists
// (settingsDockApi is still null then) and after it is created.
function browserSessionProject(sid,cwd) {
  const view=convViews?.bySession(sid);
  return state.projects.find(p=>p.sessions?.some(s=>s.id===sid)) ||
    state.projects.find(p=>samePath(p.cwd,view?.projectCwd || cwd));
}
async function onSelectBrowserSession(hostId,sid,cwd) {
  if (state.readOnly || !state.online) return false;
  const project=browserSessionProject(sid,cwd);
  if (!project || await selectSession(sid,project.cwd)===false) return false;
  const view=convViews.focused();
  if (view?.sessionId!==sid || view.unavailable || state.readOnly) return false;
  if (dockingUI?.active) {
    const group=dockingUI.canvas ? canvasUI.tools().includes(hostId) && {} : groupsOf(dockingUI.getLayout()).find(g=>g.panels.includes(hostId));
    if (!group) return false; // Closed while the sidebar selection was loading.
    const entry=toolViews.entries.get(hostId);
    if (entry?.locked && toolContext(hostId).sessionId!==sid) {
      entry.target=captureToolTarget(view,resolveToolTarget(null,toolSnapshot()).run);
      toolViews.persist();
      updateToolPanels();
    }
    if (group.active!==hostId) dockingUI.openPanel(hostId);
  }
  browserPanelOpened(sid);
  syncBrowserPanels();
  return true;
}
// In the tabs, hidden ones included, and on the canvas, even while the tabs are shown.
const placedPanels = () => dockingUI
  ? [...groupsOf(windowsUI.getLayout()).flatMap((group) => group.panels), ...canvasUI.panes()]
  : [];
function getVisibleBrowserHosts() {
  if (!toolViews) return [];
  if (!dockingUI?.active) {
    const panel = $('details-panel');
    const host = $('inspector-browser');
    if (host.hidden || panel.hidden || (innerWidth <= 1080 && !panel.classList.contains('mobile-open'))) return [];
    const focused = convViews?.focused();
    return [{ id: 'browser', host, sessionId: focused?.sessionId, unavailable: !!focused?.unavailable }];
  }
  return dockingUI.visiblePanels().filter(id => toolKindOf(id) === 'browser').map(id => {
    const entry = toolViews.entries.get(id);
    if (isFreeBrowser(id)) return { id, host: entry.root, sessionId: freeSession(id), free: true, fresh: entry.fresh };
    const { sessionId, unavailable } = toolContext(id);
    return { id, host: entry.root, locked: entry.locked, sessionId, unavailable };
  });
}

// Its page, and its sound, last exactly as long as its window.
function endFreeBrowser(id) {
  toolViews.remove(id);
  syncBrowserPanels(); // Its pane first: the page is about to be taken from it.
  // Without the right to: the PC also learns by itself that a window of the canvas is gone.
  if (!showsPages(state.readOnly)) return;
  void endBrowser(api, freeSession(id)).catch((error) => toast(error.message || String(error), true));
}
function endClosedBrowsers() {
  if (!state.initialized) return;
  const { panelIds } = toolSnapshot();
  for (const id of [...toolViews.entries.keys()]) if (isFreeBrowser(id) && !panelIds.includes(id)) endFreeBrowser(id);
}

// A fresh browser opens next to, not on top of, the user's conversation.
function showBrowserForSession(sid) {
  if (!sid || convViews?.focused()?.sessionId !== sid) return;
  if (dockingUI?.canvas) return void toolForContext('browser', resolveToolTarget(null, toolSnapshot()), true);
  if (!dockingUI?.active) {
    if (innerWidth <= 1080) $('details-panel').classList.add('mobile-open');
    else if (!prefs.details) {
      prefs.details = true;
      savePreferences({ details: true });
    }
    applyPreferences();
    inspectorUI.setTab('browser');
    return;
  }
  const groups = groupsOf(dockingUI.getLayout());
  const matches = (id) => toolKindOf(id) === 'browser' && !isFreeBrowser(id) && !toolContext(id).unavailable && toolContext(id).sessionId === sid;
  const open = groups.flatMap(group => group.panels).find(matches);
  if (open) dockingUI.openPanel(open);
  else {
    const entry = toolForContext('browser', resolveToolTarget(null, toolSnapshot()));
    if (!entry) return;
    const tools = groups.find(group => !isConversationPanel(group.active));
    const target = tools || groups.find(group => group.active === convViews.focusedId()) || groups[0];
    dockingUI.openPanel(entry.id, target.id, undefined, tools ? 'center' : 'right');
  }
}

function syncDockingState() {
  const active = !!dockingUI?.active;
  const visible = active ? dockingUI.visiblePanels() : [];
  const browser = $('inspector-browser');
  if (active) {
    browser.removeAttribute('role');
    browser.removeAttribute('aria-labelledby');
  } else {
    browser.setAttribute('role', 'tabpanel');
    browser.setAttribute('aria-labelledby', 'inspector-tab-browser');
  }
  inspectorUI?.setDocked?.(active, visible, (id) => dockingUI.openPanel(id));
  if (!toolViews) return;
  for (const entry of toolViews.entries.values()) {
    if (!entry.ui || ['session', 'agents', 'files'].includes(entry.id)) continue;
    if (['session', 'agents', 'files'].includes(entry.kind)) {
      // Secondary tools have no classic/mobile surface: keep them parked.
      entry.ui.setDocked(true, active && visible.includes(entry.id) ? [entry.kind] : [], () =>
        dockingUI?.openPanel(entry.id),
      );
    } else {
      entry.ui.setDocked(
        active || entry.id.startsWith('tool:')
          ? {
              visible: active && visible.includes(entry.id),
              onOpen: () => dockingUI?.openPanel(entry.id),
              onClose: () => dockingUI?.closePanel(entry.id),
            }
          : null,
      );
    }
  }
  updateToolPanels();
}
// Main entrypoints always open the popup (Prefs default modal), even when
// docked. The docked Preferences tab opens only via explicit AddTab.
function openSettings() {
  settingsUI.open();
}
const windowsUI = createDocking({
  panels: {
    ...(convViews
      ? convViews.shellEntries()
      : { conversation: document.querySelector('.conversation-column') }),
    roadmap: $('roadmap-panel'),
    browser: toolViews.ensure('browser').root,
    ...inspectorUI.roots(),
    preferences: $('settings-dialog'),
    ...(toolViews.ensure('explorer') ? { explorer: toolViews.entries.get('explorer').root } : {}),
    media: toolViews.ensure('media').root,
    ...(toolViews.ensure('performance') ? { performance: toolViews.entries.get('performance').root } : {}),
  },
  read: readStorage,
  write: writeStorage,
  toast,
  titleOf: (id) => toolTitle(id) ?? convViews?.titleOf(id) ?? undefined,
  toolStateOf: toolLockState,
  onToggleToolLock: (id) => toolViews.toggleLock(id),
  onClosePanel: (id) => {
    if (toolKindOf(id) === 'browser' && !isFreeBrowser(id)) browserPanelClosed(toolContext(id).sessionId);
  },
  freeBrowser: () => showsPages(state.readOnly),
  onCreateTool: (kind) => {
    try {
      const entry = toolViews.createView(kind);
      if (!entry) {
        toast(() => tr('docking.registry_full'), true);
        return null;
      }
      entry.fresh = isFreeBrowser(entry.id);
      dockingUI.registerPanel(entry.id, entry.root);
      syncDockingState();
      return entry.id;
    } catch (error) {
      console.error('Unable to open tool panel', error);
      toast(() => translateKnown(error.message) || tr('common.error'), true);
      return null;
    }
  },
  onRestoreTool: (id) => toolViews.ensure(id, { restored: true })?.root || null,
  toolIdsOf: (kind) => {
    const placed = canvasUI?.tools() || [];
    return [...toolViews.entries.values()]
      .filter((entry) => entry.kind === kind && entry.id.startsWith('tool:') && !placed.includes(entry.id))
      .map((entry) => entry.id);
  },
  isFocusedPanel: (id) => !!convViews?.isFocused(id),
  // Tab glyph color: the owning project's folder color for conversation tabs,
  // '' when none (dock validates/falls back). Registry-sourced per view, so a
  // background tab keeps ITS project color, not the active project's.
  projectColorOf: (id) => {
    try {
      const view = convViews?.byId(id);
      if (!view?.projectCwd) return '';
      const owner = state.projects.find((proj) => samePath(proj.cwd, view.projectCwd));
      return projectFolderColor(owner) || '';
    } catch {
      return '';
    }
  },
  onChooseConversation: async () => {
    // Popup chooser; user close resolves null (silent no-op). A real picker
    // failure toasts explicitly and returns null — never a silent blank view
    // in the wrong project. The resolved choice becomes a view via the shared
    // entry; dock mounts + focuses the returned id.
    let choice = null;
    try {
      choice = await runConversationPicker();
    } catch (error) {
      const message = error?.message ? translateKnown(error.message) : tr('common.error');
      toast(() => message || tr('common.error'), true);
      return null;
    }
    if (!choice) return null;
    return openConversationView(choice);
  },
  onDropConversation: async ({ sessionId, projectCwd } = {}) =>
    openConversationView({ sessionId, projectCwd }),
  onActivatePanel: (id) => {
    if (toolKindOf(id) === 'browser' && !isFreeBrowser(id)) browserPanelOpened(toolContext(id).sessionId);
    if (!historyBootDone) {
      if (convViews?.activateFromDock(id)) afterViewFocused();
      return;
    }
    if (historyNavSilence) {
      if (id === historyTargetViewId) {
        if (convViews?.activateFromDock(id)) afterViewFocused();
        return;
      }
      // User intent during a pending history load wins: invalidate the pending
      // restore at entry (push also bumps seq after focus).
      historyNavSilence = false;
      historyTargetViewId = null;
      try { navHistory.invalidate(); } catch {}
    } else if (historyBootDone) {
      try { navHistory.invalidate(); } catch {}
    }
    try {
      const focusedBefore = convViews?.focusedId?.() || null;
      if (focusedBefore && focusedBefore !== id) captureCurrentHistoryScroll();
    } catch {}
    if (convViews?.activateFromDock(id)) {
      afterViewFocused();
      try { pushUserSelection(); } catch {}
    }
  },
  onCreateConversation: (opts) => convViews?.handleCreateConversation(opts) || null,
  onBeforeModeChange: () => convViews?.captureForModeChange(),
  onBeforeMove: (id, node) => {
    if (toolKindOf(id) === 'preferences') toolViews?.entries.get(id)?.ui?.prepareDockMove?.();
    // Same-group timing: dock parks panels before onActivatePanel runs. Capture
    // the live host scroll here, while it still has layout — never from a
    // hidden node. Classic switches are already covered by onBeforeModeChange.
    try {
      const host = convViews?.hostNode?.();
      if (dockingUI?.active && host && node?.contains?.(host)) convViews?.captureFocusedScroll?.();
    } catch {}
  },
  onChange: () => {
    syncWorkspace();
    // Closed, or replaced by a preset; not one being placed right now.
    setTimeout(endClosedBrowsers);
  },
  onResize: () => resizeDockedConversation(),
});
// The panes on screen changed, in the tabs or on the canvas. The canvas adds
// and frees its windows one by one: `moved` spares the ones that stay in place.
function syncWorkspace(moved = null) {
  const { active } = dockingUI;
  const visiblePanels = dockingUI.visiblePanels();
  const panes = moved || visiblePanels;
  const tools = !moved || moved.some((id) => toolKindOf(id));
  if (tools) syncDockingState();
  const modeChanged = convViews && convViews.isDocked() !== active;
  convViews?.setDocked(active, visiblePanels, moved);
  if (active && convViews) {
    for (const id of panes) {
      const pane = convViews.byId(id);
      if (pane) ensureViewUnits(pane);
    }
  }
  if (modeChanged && state.initialized) restoreGenerationSettings();
  // Split inspector tabs live outside #details-panel while docked; the empty
  // classic home stays hidden until undock restores it via prefs.details.
  if (active) $('details-panel').hidden = true;
  if (tools) applyPreferences();
  if (active && state.initialized) {
    hydrateVisibleSessionViews(panes);
    if (panes.includes(PRIMARY_VIEW_ID)) renderHostPrimary();
  }
  if (!moved) syncBrowserPanels();
  // The windows of the canvas keep their size, and what they hold.
  if (moved || !dockingUI.canvas) resizeDockedConversation(panes);
  if (dockingUI.canvas && state.initialized) {
    syncCanvasStreams();
    if (!moved) void refreshRunOutcomes();
  }
}
// Canvas mode. It shows the same views and sessions as the tabs: only their
// place on screen and its own saved layout belong to it.
const canvasEntry = (id) => {
  const view = convViews.byId(id);
  const sessionId = view.sessionId || null;
  return {
    cwd: state.projects.find((p) => samePath(p.cwd, view.projectCwd))?.cwd || view.projectCwd,
    sessionId,
    nonce: sessionId ? null : view.nonce,
    execCwd: view.execCwd,
    gen: sessionId ? null : view.gen,
    title: convViews.titleOf(id),
  };
};
const canvasView = ({ sessionId, nonce }) =>
  sessionId ? convViews.bySession(sessionId) : [...convViews.views.values()].find((view) => view.nonce === nonce);
function openCanvasEntry(entry) {
  if (entry.sessionId) {
    if (session(entry.sessionId)) void selectSession(entry.sessionId, entry.cwd);
    return;
  }
  convViews.focusView(openCanvasView(entry).id, { reveal: false });
  afterViewFocused();
}
function openCanvasView(entry) {
  const { cwd, sessionId, nonce, execCwd, gen } = entry;
  const view = canvasView(entry) || convViews.createView({
    kind: sessionId ? 'session' : 'new',
    sessionId,
    nonce,
    projectCwd: cwd,
    execCwd: session(sessionId)?.cwd || execCwd || cwd,
    gen,
  });
  view.usedAt = performance.now();
  return view;
}
// Pictures are drawn like the conversations, by a renderer that keeps nothing.
const stillRenderer = createConversationRenderer({
  renderVoteButtons,
  el,
  icon,
  markdown,
  renderTool,
  makeDetails,
  dateLabel,
  copyText,
  reasoningMode: () => reasoningMode(prefs),
  codeHighlight: () => prefs.codeHighlight !== false,
  renderMessage: (message, index) => renderMessage(message, index, new Map()),
});
let messageBox = null;
// Real conversations lent to the windows of the canvas, close to the user only.
const canvasPanes = {
  toggleLock: (id) => toolViews.toggleLock(id),
  discard(id) {
    if (isFreeBrowser(id)) return endFreeBrowser(id);
    if (toolKindOf(id) === 'browser') browserPanelClosed(toolContext(id).sessionId);
    toolViews.remove(id);
  },
  /** A new tool that follows the active conversation, or stays with `owner`. */
  createTool(kind, owner) {
    const entry = toolViews.createView(kind);
    if (!entry) {
      toast(() => tr('docking.registry_full'), true);
      return null;
    }
    if (owner) {
      const view = openCanvasView(owner);
      pinTool(entry, view, runForView(view));
    } else if (entry.locked) toolViews.toggleLock(entry.id);
    if (kind === 'browser') browserPanelOpened(toolContext(entry.id).sessionId);
    entry.fresh = isFreeBrowser(entry.id);
    return entry.id;
  },
  isDrawn(id) {
    const view = convViews.byId(id);
    if (view.loading || view.scheduled) return false;
    return !view.sessionId || view.unavailable || !!view.history.length || !!view.viewRunId;
  },
  /** The end of a conversation, enough to fill a window. */
  async lastMessages({ sessionId }) {
    const view = convViews.bySession(sessionId);
    const known = view && !view.dirty ? actionMessages(view) : [];
    if (known.length) return known.slice(-HISTORY_FIRST_PAGE_SIZE);
    return (await api(historyPageUrl(sessionId, null, HISTORY_FIRST_PAGE_SIZE))).messages;
  },
  draw: (root, messages) => stillRenderer.render(root, messages),
  box({ sessionId, nonce, gen }) {
    if (!messageBox) {
      const view = convViews.createView({ kind: 'new', projectCwd: state.projectCwd, execCwd: state.projectCwd });
      ensureViewUnits(view);
      messageBox = view.composerNodes.area.cloneNode(true);
      convViews.releaseCanvasView(view.id);
    }
    const area = messageBox.cloneNode(true);
    const node = (role) => area.querySelector(`[data-cvw="${role}"]`);
    writeTripleToNodes({
      thinking: node('thinking'), allowQ: node('allow-questions'), allowSM: node('allow-shared-memories'),
      modelBtn: node('model'), modelName: node('model-name'), modelProvider: node('model-provider'), modelSelect: node('model-select'),
    }, tripleForView({ sessionId, gen }));
    node('composer').value = readStorage('drafts', {})[convViews.draftKeyFor({ sessionId, nonce })] || '';
    // Down to its minimum when empty, like a field that was measured.
    node('composer').style.height = 0;
    return area;
  },
  inTabs: (id) => !toolKindOf(id) && !convViews.byId(id).canvas,
  prepare: (entry) => hydrateView(openCanvasView(entry)),
  open(entry) {
    if (entry.tool) return toolViews.ensure(entry.tool, { restored: true });
    const view = openCanvasView(entry);
    return { id: view.id, root: view.shell.root };
  },
  shown(id) {
    if (toolKindOf(id)) return;
    // The shared column loses its scroll position each time it moves.
    const view = convViews.byId(id);
    if (id === PRIMARY_VIEW_ID) restoreHostScrollState({ top: view.scrollTop, follow: view.follow });
    if (!view.follow && view.reading?.anchor) alignReading(view, view.reading.anchor, 6);
  },
  /** Where the reader is, while the conversation is still in its window. */
  remember(id) {
    const view = convViews.byId(id);
    if (view) view.reading = readingPosition(view);
  },
  close(id) {
    if (toolKindOf(id)) {
      const { root } = toolViews.entries.get(id);
      root.classList.remove('dock-panel');
      root.hidden = true;
      $('cvw-park').append(root);
      return;
    }
    const view = convViews.byId(id);
    view.usedAt = performance.now();
    view.shell.root.classList.remove('dock-panel');
    $('cvw-park').append(view.shell.root);
    freeCanvasViews(4);
  },
  focus(id) {
    const view = convViews.byId(id);
    if (!state.readOnly) view?.units?.nodes.textarea.focus({ preventScroll: true });
  },
};
// Keeps the few most recent views ready, frees the others. What they hold is
// stored by conversation: draft, attachments, reading position, execution.
function freeCanvasViews(keep) {
  const visible = [...dockingUI.visiblePanels(), ...canvasUI.panes()];
  const idle = [...convViews.views.values()]
    .filter((view) => view.canvas && view.id !== convViews.focusedId() && !visible.includes(view.id))
    .sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0));
  for (const view of idle.slice(keep)) {
    const run = runForView(view);
    const images = imageComposer?.peek(convViews.draftKeyFor(view));
    // A send, an upload or an answer being written still needs its view.
    if (state.sendingViewId === view.id || hasPendingQuestion(run) || (run && !view.sessionId) || images?.pending) {
      // Leaving the canvas, it becomes an ordinary closed tab.
      if (!dockingUI.canvas) convViews.adoptCanvasView(view);
      continue;
    }
    if (view.sessionId && view.reading && !view.reading.follow) canvasReadings.set(view.sessionId, view.reading);
    convViews.releaseCanvasView(view.id);
  }
}
// One reading of the shared state per pass, for all the cards.
function canvasState() {
  const rows = new Map(state.projects.flatMap((p) => (p.sessions || []).map((s) => [s.id, s])));
  const runs = [...state.runs.values()];
  return {
    ready: historyBootDone,
    project: (cwd) => {
      const owner = state.projects.find((p) => samePath(p.cwd, cwd));
      return { name: owner?.name || cwd.split(/[\\/]/).filter(Boolean).pop() || cwd, color: projectFolderColor(owner) };
    },
    item(item) {
      if (item.tool) return canvasTool(item.tool);
      const view = canvasView(item);
      const sessionId = item.sessionId || view?.sessionId || null;
      const row = rows.get(sessionId);
      const run =
        runs.filter((r) => (sessionId ? r.sessionId === sessionId : view?.viewRunId === r.id)).at(-1) || null;
      const running = isRunning(run);
      const activity = conversationActivity({ id: sessionId, runId: running ? run.id : null }, run ? [run] : [],
        !!sessionId && sessionActivity.isUnread(sessionId));
      const outcome = run && !running && run.status !== 'interrupted' ? run.status : runOutcomes.get(sessionId);
      const missing = historyBootDone && !!sessionId && !row && !run;
      const status = !running && outcome === 'failed' ? 'error' : activity;
      const statusText = missing
        ? tr('canvas.missing')
        : tr({
            question: 'questions.pending',
            running: 'ui.agent_en_cours',
            error: 'canvas.failed',
            unread: 'ui.reponse_non_lue',
            idle: row?.archived ? 'ui.archivee' : sessionId ? 'canvas.idle' : 'ui.prete_a_demarrer',
          }[status]);
      return {
        sessionId,
        missing,
        gen: sessionId ? null : view?.gen || null,
        title: row?.title || '',
        status,
        statusText,
        quiet: status === 'idle' && !row?.archived,
        tags: (row?.tags || []).map((id) => state.tags?.find((tag) => tag.id === id)).filter(Boolean),
        agents: subagentCounts.get(sessionId) || 0,
        version: `${row?.updatedAt} ${row?.messageCount}`,
      };
    },
  };
}
function canvasTool(id) {
  const kind = toolKindOf(id);
  const { locked, page } = toolViews.entries.get(id) || {};
  if (isFreeBrowser(id)) {
    const elsewhere = !showsPages(state.readOnly);
    const sound = page?.playing && (page.muted ? 'browser.audioMuted' : 'browser.playingAudio');
    return {
      title: toolTitle(id),
      status: 'idle',
      statusText: elsewhere ? tr('browser.desktopOnly') : sound ? tr(sound) : '',
      quiet: elsewhere || !sound,
      elsewhere,
      tags: [],
      owner: null,
      lock: null,
      version: page?.title,
    };
  }
  const context = toolContext(id);
  return {
    title: tr(`docking.${kind}`),
    status: 'idle',
    statusText: kind === 'explorer' ? '' : toolTargetLabel(context),
    quiet: true,
    tags: [],
    owner: locked ? { sessionId: context.sessionId, nonce: context.view?.nonce } : null,
    lock: toolLockState(id),
    // What it is about, and each start or end of its agent: not every message.
    version: [context.projectCwd, context.sessionId, context.run?.id, roadmapSummaries.get(normalizedPath(context.projectCwd))?.revision].join(' '),
    // Pages only exist in the Windows application, and for who has full control of it.
    elsewhere: kind === 'browser' && !showsPages(state.readOnly) ? () => {
      canvasUI.setOpen(false);
      windowsUI.openPanel('browser');
    } : null,
  };
}
// Back to the tabs: the active conversation comes along, the other views opened
// by the canvas are freed. Their drafts and sessions are stored elsewhere.
function leaveCanvas() {
  const view = convViews.focused();
  if (dockingUI.active) {
    const anchor = dockAnchor();
    const known = anchor.mounted.includes(view.id);
    if (known || (canShowDocked(view.id, anchor) && convViews.adoptCanvasView(view))) showDocked(view, anchor);
    else convViews.focusView(dockingUI.visiblePanels().find(isConversationPanel) || PRIMARY_VIEW_ID);
  } else if (view.canvas) {
    const { kind, sessionId, viewRunId, projectCwd, execCwd, gen, nonce } = view;
    convViews.focusView(PRIMARY_VIEW_ID);
    if (sessionId) void selectSession(sessionId, projectCwd, { replace: true });
    else convViews.bindFocused({ kind, viewRunId, projectCwd, execCwd, gen, nonce, keepNonce: true });
  }
  freeCanvasViews(0);
  const primary = convViews.byId(PRIMARY_VIEW_ID);
  if (dockingUI.visiblePanels().includes(PRIMARY_VIEW_ID))
    restoreHostScrollState({ top: primary.scrollTop, follow: primary.follow });
}
canvasUI = createCanvas({
  docking: windowsUI,
  read: readStorage,
  write: writeStorage,
  icon,
  describe: canvasState,
  // First visit: the conversations open in the tabs, without the empty ones.
  seed: () =>
    groupsOf(windowsUI.getLayout())
      .flatMap((group) => group.panels)
      .filter((id) => isConversationPanel(id) && convViews.byId(id)?.projectCwd)
      .map(canvasEntry)
      .filter((entry) => entry.sessionId || readStorage('drafts', {})[`conv:${entry.nonce}`]),
  // The conversations the tabs show, or will show on return, with their pane.
  inTabs: () => {
    const fronts = groupsOf(windowsUI.getLayout()).map((group) => group.active).filter(isConversationPanel);
    return [...new Set([...fronts, convViews.focusedId()])].map((id) => ({
      ...canvasEntry(id),
      tab: windowsUI.active
        ? document.getElementById(`dock-view-${id}`)?.closest('.dock-group')
        : convViews.isFocused(id) && document.querySelector('.conversation-column'),
    }));
  },
  isActive: ({ sessionId, nonce }) => {
    const view = convViews.focused();
    return sessionId ? view.sessionId === sessionId : view.nonce === nonce;
  },
  onSelect: openCanvasEntry,
  panes: canvasPanes,
  adding: {
    get freeBrowser() {
      return showsPages(state.readOnly);
    },
    // The project of the active conversation first.
    projects: () =>
      state.readOnly
        ? []
        : [...state.projects].sort((a, b) => samePath(b.cwd, state.projectCwd) - samePath(a.cwd, state.projectCwd)),
    create: (cwd) => newSession(cwd, cwd),
    async choose(cwd) {
      const choice = await runConversationPicker(cwd);
      if (!choice) return null;
      const { projectCwd, sessionId, viewId } = choice;
      if (sessionId) return () => void selectSession(sessionId, projectCwd);
      if (viewId) return () => showDocked(convViews.byId(viewId));
      return () => newSession(projectCwd, projectCwd);
    },
  },
  onResize: () => resizeDockedConversation(),
  onAgents: (entry) => {
    openCanvasEntry(entry);
    dockingUI.openPanel('agents');
  },
  onItemMenu: ({ sessionId }, anchor) => openSessionMenu(sessionId, anchor),
  onProjectMenu: openProjectMenu,
  onChange: syncWorkspace,
  onClose: leaveCanvas,
  // One layout for every device that opens this Studio.
  shared: {
    api,
    readOnly: () => state.readOnly,
    binding: (id) => toolViews.entries.get(id),
    bind: (id, value) => toolViews.bind(id, value),
  },
});
dockingUI = withCanvas(windowsUI, canvasUI, {
  entryOf: canvasEntry,
  isConversation: isConversationPanel,
  openTool: (kind) => toolForContext(kind, resolveToolTarget(null, toolSnapshot())),
});
dockingUI.updateViewport();
for (const id of ['open-roadmap', 'project-roadmap'])
  $(id).onclick = (event) => showToolRoadmapFor(resolveToolTarget(null, toolSnapshot()), event.currentTarget);
archivesUI = createProjectArchives({
  toast,
  getContext: () => ({
    remote: state.remote,
    readOnly: state.readOnly,
    online: state.online,
    sessionId: state.sessionId,
    session: session(),
    projects: state.projects,
  }),
  refreshOverview,
  openModelPicker: () => openModelDialogFor(convViews?.focused()),
});
worktreesUI = createWorktreesUI({
  api,
  getContext: () => ({
    projectCwd: state.projectCwd,
    executionCwd: state.execCwd || state.projectCwd,
    sessionId: state.sessionId || activeRun()?.sessionId,
    sessionWorktreeId: session(state.sessionId || activeRun()?.sessionId)?.worktreeId || '',
    remote: state.remote,
    readOnly: state.readOnly,
    online: state.online,
    mainModel: tripleForView(convViews?.focused()).model || state.modelCatalogDefault || '',
  }),
  toast,
  refreshOverview,
  requestNewSession: () => newSession(),
  startTaskSession: (taskPath) => {
    // Stay grouped under the owner project; only the execution cwd moves into
    // the worktree. The server binds the first run session to the worktree.
    newSession(taskPath || state.projectCwd);
  },
  openTaskSession: (sessionId, ownerCwd) => {
    if (sessionId) void selectSession(sessionId, ownerCwd || state.projectCwd);
  },
});
// Files workspace bridge: the inspector worktrees tab reuses these managed
// dialogs (create/inspect/integrate/remove) instead of reimplementing them.
// Management stays owned by the global project: a Files pane pinned to another
// project must disable management rather than act on the wrong project.
window.__primeWorktreesUI = Object.assign(worktreesUI, {
  ownerCwd: () => state.projectCwd,
});
imageComposer = makeImageComposer(convViews.byId(PRIMARY_VIEW_ID));
async function commandsAction(name, args) {
  if (!['model', 'effort', 'name'].includes(name) && args)
    throw new Error(tr('ui.ce_raccourci_du_studio_s_utilise_sans_argument'));
  if (['model', 'effort'].includes(name) && isRunning(activeRun()))
    throw new Error(tr('ui.le_modele_et_son_effort_se_choisissent_entre_deux_tours'));
  if (['name', 'session', 'export', 'copy'].includes(name) && !state.sessionId)
    throw new Error(tr('ui.ouvrez_d_abord_une_session'));
  switch (name) {
    case 'roadmap':
    case 'backlog':
      return showToolRoadmapFor(
        resolveToolTarget(null, toolSnapshot()),
        $('open-roadmap'),
        name === 'backlog' ? 'backlog' : 'project',
      );
    case 'help':
      return commandsUI.open();
    case 'skills':
      return commandsUI.open('skill');
    case 'settings':
      openSettings();
      break;
    case 'mcp':
      $('open-mcp-settings').click();
      break;
    case 'model':
      openModelDialogFor(convViews?.focused());
      if (args) {
        $('model-search').value = args;
        renderModelList();
      }
      break;
    case 'effort':
      if (args) {
        if (![...$('thinking-select').options].some((option) => option.value === args))
          throw new Error(tr('ui.niveau_attendu_off_minimal_low_medium_high_xhigh_ou_max'));
        // Direct patch (no host DOM touch): the acting view is focused, and
        // its own nodes repaint through the shared generation flow.
        await saveGenerationSettings({ thinking: args });
        toast(() => tr('ui.effort_de_raisonnement_modifie'));
      } else {
        $('thinking-select').focus();
        try {
          $('thinking-select').showPicker?.();
        } catch {}
      }
      break;
    case 'new':
      newSession();
      break;
    case 'name':
      if (args) await patchSession(state.sessionId, { title: args });
      else {
        state.menuSessionId = state.sessionId;
        await menuAction('rename');
      }
      break;
    case 'session':
      inspectorUI.setTab('session');
      if (dockingUI?.active) dockingUI.openPanel('session');
      else if (innerWidth <= 1080) $('details-panel').classList.add('mobile-open');
      else {
        prefs.details = true;
        savePreferences({ details: true });
        applyPreferences();
      }
      renderDetails();
      break;
    case 'copy': {
      const last = [...activeMessages()]
        .reverse()
        .find((message) => message.role === 'assistant' && message.text);
      if (!last) throw new Error(tr('ui.aucune_reponse_a_copier'));
      await copyText(last.text, () => tr('ui.derniere_reponse_copiee'));
      break;
    }
    case 'export':
      await exportSession();
      break;
    case 'resume':
      openSidebar();
      $('session-search').focus();
      break;
  }
}

commandsUI = makeCommands(convViews.byId(PRIMARY_VIEW_ID), null, null, undefined, undefined, imageComposer);
liveMessagesUI = makeLiveMessages(convViews.byId(PRIMARY_VIEW_ID), imageComposer);
function bindOrderPreferences(get) {
  for (const key of ['project-order', 'session-order']) {
    const select = get(key);
    select.value = prefs[key] || 'manual';
    select.onchange = () => {
      savePreferences({ [key]: select.value });
      applyPreferences();
      renderProjects();
    };
  }
}
bindOrderPreferences($);
function makeNavigation(options) {
  return createProjectNavigation({ el, icon, activityDot, selectProject, selectSession, selectRun,
    openProjectMenu, openSessionMenu, addProject: openProjectDialog, ranks: navigationRanks, ...options });
}
projectNavigation = makeNavigation({
  root: $('session-list'), scroller: $('project-list'), read: readStorage, write: writeStorage, follow: true,
  onRendered(context) {
    navigationContext = context;
    for (const entry of toolViews.entries.values()) if (entry.kind === 'explorer') entry.ui?.update();
  },
});
applyPreferences();
$('new-session').onclick = () => newSession();
$('project-new-session').onclick = () => newSession();
$('header-project').onclick = () => {
  if (state.projectCwd) selectProject(state.projectCwd);
};
$('project-session-search').oninput = renderProjectOverview;
$('project-show-recent').onclick = () => {
  state.archived = false;
  renderSessions();
  renderProjectOverview();
};
$('project-show-archived').onclick = () => {
  state.archived = true;
  renderSessions();
  renderProjectOverview();
};
$('new-project').onclick = $('add-project').onclick = openProjectDialog;
$('project-form').onsubmit = addProject;
$('project-browse').onclick = browseProjectDirectory;
$('project-sync').onchange = refreshProjectSyncSelect;
window.addEventListener('prime-studio:overview', () => {
  if (state.initialized) void refreshOverview();
});
$('project-dialog').addEventListener('close', cancelProjectDirectoryPicker);
$('rename-form').onsubmit = renameSession;
$('composer-form').onsubmit = sendMessage;
$('stop-button').onclick = stopRun;
$('session-search').oninput = renderSessions;
$('show-archived').onclick = () => {
  state.archived = !state.archived;
  renderSessions();
  renderProjectOverview();
};
$('session-menu').onclick = (e) => {
  const b = e.target.closest('[data-action]');
  if (b) void menuAction(b.dataset.action);
};
$('export-session').onclick = () => exportSession();
$('copy-project-path').onclick = () => copyText(state.projectCwd, () => tr('ui.chemin_du_projet_copie'));
$('open-settings').onclick = () => openSettings();
// Full control may rotate the remote PIN via the gateway (it signs out remotes, deliberately).
// Consultation stays blocked via readOnly.
const remoteAccessUI = createRemoteAccessSettings({ api, isRemote: () => state.readOnly, toast });
$('project-color-group').onchange = (event) => void setProjectFolderColor(event.target.value);
$('project-menu').onclick = (e) => {
  const swatch = e.target.closest('[data-project-color]');
  if (swatch) {
    void setProjectFolderColor(swatch.dataset.projectColor);
    return;
  }
  const button = e.target.closest('[data-project-action]');
  if (button) void projectMenuAction(button.dataset.projectAction);
};
projectSorting = createProjectSorting({
  root: $('project-list'),
  externalDrop: categoryDrop(() => !state.readOnly && !state.archived && !$('session-search').value.trim() && state.categories?.length, saveTags),
  canSort: () => $('project-order').value === 'manual' && !state.readOnly && !state.archived && !$('session-search').value.trim(),
  move: (body) => api('/api/projects/move', { method: 'POST', body }),
  refresh: refreshOverview,
  render: renderProjects,
  reportError: (error) => toast(translateKnown(error.message), true),
});
sessionSorting = createSessionSorting({
  root: $('session-list'),
  scroller: $('project-list'),
  canSort: () => $('session-order').value === 'manual' && !state.readOnly && !$('session-search').value.trim(),
  move: (body) => api('/api/sessions/move', { method: 'POST', body }),
  refresh: refreshOverview,
  render: renderProjects,
  reportError: (error) => toast(translateKnown(error.message), true),
  // Sidebar-to-workspace drop bridge (sorting owner drives the gesture; dock
  // owns preview/mount; the view id resolves through openConversationView).
  externalDrop: {
    isEnabled: () => !!dockingUI?.active,
    preview: ({ clientX, clientY }) => dockingUI?.previewConversationDrop?.({ clientX, clientY }),
    drop: ({ sessionId, projectCwd, clientX, clientY }) =>
      dockingUI?.canvas
        ? canvasUI.drop({ clientX, clientY }, () => void selectSession(sessionId, projectCwd))
        : dockingUI?.dropConversation?.({ sessionId, projectCwd, clientX, clientY }),
    cancel: () => dockingUI?.cancelConversationDrop?.(),
  },
});
$('remove-project-form').onsubmit = removeProject;
$('logout-button').onclick = logout;
function refreshPresetCards() {
  if (!presetCards || !convViews || !state.initialized) return;
  const paint = (root, view) => {
    if (root && !root.hidden && !view?.sessionId && !view?.viewRunId)
      presetCards.render(root.querySelector('.preset-grid'), view);
    const skills = root?.querySelector('.welcome-skills');
    if (skills) {
      bindText(skills.querySelector('.welcome-skills-value'), () => skillsLabel(tripleForView(view).skills));
      skills.disabled = state.sending || !(view ? view.projectCwd : state.projectCwd);
      skills.onclick = () => openViewSkills(view);
    }
  };
  paint($('welcome'), hostComposerView());
  if (convViews.isDocked()) for (const view of convViews.views.values()) paint(view.shell?.welcome, view);
}
function openViewSkills(view) {
  const token = view?.token;
  skillPicker.open({
    title: () => tr('presets.main'),
    cwd: view ? view.projectCwd : state.projectCwd,
    value: tripleForView(view).skills,
    onSelect(skills) {
      if (!view || convViews.byId(view.id) !== view || view.token !== token || view.sessionId || view.viewRunId)
        return toast(() => tr('conversation.settingTargetChanged'), true);
      void saveGenerationSettings({ skills }, view);
    },
  });
}
// Global settings have no project of their own: list the skills of the current one.
const skillsCwd = () => state.projectCwd || state.projects?.[0]?.cwd;
const presetEditor = createPresetEditor({ $, state, api, openModelPicker, icon, autosave: modelAutosave, applyStudioPreferences, skillPicker, skillsCwd });
const paintDefaultSkills = setupSkillsField($('default-main-skills'), {
  icon,
  picker: skillPicker,
  title: () => tr('presets.main'),
  cwd: skillsCwd,
  get: () => state.studioPreferences?.defaultSkills ?? 'all',
  set(defaultSkills) {
    if (state.readOnly) return;
    modelAutosave.schedule(async () => {
      try {
        const saved = await api('/api/studio-preferences', { method: 'PATCH', body: { defaultSkills } });
        presetEditor.rebase(saved);
        applyStudioPreferences(saved);
      } finally {
        paintDefaultSkills();
      }
    });
  },
});
presetCards = createPresetCards({ api, state, icon, toast, updateComposer, refresh: refreshPresetCards, modelName: modelDisplayName,
  current: (view) => ({ main: tripleForView(view), cwd: view ? view.projectCwd : state.projectCwd }),
  openEditor() {
    settingsUI.open('models');
    focusPresets = true;
    $('open-model-config').click();
  },
  setMain(view, main, reset) {
    if (!view || convViews.byId(view.id) !== view) return;
    if (reset) {
      if (view.gen) { delete view.gen.model; delete view.gen.thinking; delete view.gen.skills; }
    } else view.gen = { ...view.gen, ...main };
    convViews.persist();
    if (convViews.isFocused(view.id)) restoreGenerationSettings();
    else writeTripleToNodes(view.units?.nodes, tripleForView(view));
    updateComposer(view);
  },
});
const subagentSettings = createSubagentSettings({
  api: (url, options) => options?.method === 'POST'
    ? modelAutosave.write(() => api(url, options)) : api(url, options),
  root: $('subagent-settings'),
  getModels: () => state.models,
  openModelPicker,
  skillPicker,
  skillsCwd,
  icon,
  toast,
});
$('open-model-config').onclick = () => void openModelConfig();
$('default-main-thinking').onchange = (event) => void saveDefaultThinking(event.target.value);
$('default-main-model').onclick = () => {
  openModelPicker({
    button: $('default-main-model'),
    value: $('default-main-model').value,
    get title() {
      return tr('ui.modele_principal_par_defaut_2');
    },
    get defaultLabel() {
      return tr('ui.choix_automatique_de_prime_agent');
    },
    get defaultDetail() {
      return tr('ui.laisser_prime_agent_choisir_le_modele_principal');
    },
    onSelect: saveDefaultModel,
  });
};
$('add-custom-model').onclick = () => showModelConfigForm();
$('back-model-config').onclick = async () => { await modelAutosave.flush(); showModelConfigList(true); };
const customForm = $('model-config-form');
customForm.oninput = ({ target }) => {
  if (target.matches('input:not([type=checkbox])')) scheduleCustomModel(true);
};
customForm.onchange = ({ target }) => {
  if (target.matches('select, input[type=checkbox]')) scheduleCustomModel(false);
};
customForm.onfocusout = () => void modelAutosave.flush();
customForm.onsubmit = (e) => { e.preventDefault(); void modelAutosave.flush(); };
$('model-config-dialog').addEventListener('close', () => void modelAutosave.flush());
$('custom-model-list').onclick = (event) => {
  const editButton = event.target.closest('[data-edit-model]'),
    deleteButton = event.target.closest('[data-delete-model]');
  if (editButton) showModelConfigForm(state.modelConfig?.models?.[Number(editButton.dataset.editModel)]);
  else if (deleteButton) void deleteModelConfiguration(Number(deleteButton.dataset.deleteModel));
};
$('toggle-sidebar').onclick = openSidebar;
$('mobile-backdrop').onclick = closeSidebar;
$('toggle-details').onclick = () => {
  if (dockingUI?.active) {
    const open = ['session', 'agents', 'files'].filter((id) => dockingUI.visiblePanels().includes(id));
    if (open.length) open.forEach((id) => dockingUI.closePanel(id));
    else dockingUI.openPanel('session');
    return;
  }
  if (innerWidth <= 1080) $('details-panel').classList.toggle('mobile-open');
  else prefs.details = !prefs.details;
  savePreferences({ details: prefs.details });
  if ($('inspector-tab-browser').getAttribute('aria-selected') === 'true') {
    const open = innerWidth <= 1080 ? $('details-panel').classList.contains('mobile-open') : prefs.details;
    (open ? browserPanelOpened : browserPanelClosed)(convViews?.focused()?.sessionId);
  }
  applyPreferences();
};
$('scroll-bottom').onclick = () => scrollBottom(true);
$('conversation-scroll').onscroll = () => {
  if (!conversationVisible()) return;
  const top = $('conversation-scroll').scrollTop;
  // Any meaningful upward move detaches, even near the bottom.
  // Only the actual bottom reattaches. Downward moves that stop short keep the current
  // mode, so our own smooth scrollBottom frames are never mistaken for user intent and
  // no gesture listeners or timers are needed.
  const movedUp = top < lastConversationTop - 2,
    atBottom = atConversationBottom();
  lastConversationTop = top;
  if (atBottom) followConversation = true;
  else if (movedUp) {
    followConversation = false;
    // Drop any queued auto-follow so streaming cannot yank the view back.
    cancelAnimationFrame(bottomScrollFrame);
    bottomScrollFrame = 0;
  }
  // The fixed primary scroller can move while another pane has focus. Keep its
  // saved position current so refocusing it cannot restore a pre-pagination top.
  const owner =
    convViews?.composerLive?.() && dockingUI?.active ? convViews.byId(PRIMARY_VIEW_ID) : convViews?.focused();
  if (owner) {
    owner.scrollTop = top;
    owner.follow = followConversation;
  }
  $('scroll-bottom').hidden = state.projectOverview || atBottom;
  markHostSessionRead();
};
// Images and native questions can grow after the transcript render has finished.
// Preserve the user's reading position, or keep following the latest content.
const conversationSizeObserver = new ResizeObserver(() => {
  if (state.projectOverview) return;
  if (followConversation) scrollBottom();
  else $('scroll-bottom').hidden = atConversationBottom();
});
conversationSizeObserver.observe($('messages'));
conversationSizeObserver.observe($('interactive-questions'));
function handleComposerEnter(e) {
  if (e.key === 'Enter' && !e.isComposing) {
    const send = prefs.enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (send) {
      e.preventDefault();
      void sendMessage(e);
    }
  }
}
$('composer').oninput = () => {
  saveDraft();
  resizeComposer();
};
$('composer').onkeydown = handleComposerEnter;
$('model-picker-button').onclick = openModelDialog;
$('model-refresh').onclick = () => void refreshModelCatalog({ force: true, manual: true });
$('model-select').onchange = () => setSelectedModel($('model-select').value, true, true, hostComposerView());
$('model-search').oninput = () => renderModelList();
$('model-favorites-filter').onclick = () => {
  state.modelFavoritesOnly = !state.modelFavoritesOnly;
  renderModelList();
  $('model-favorites-filter').focus();
};
$('model-list').onclick = (event) => {
  const favorite = event.target.closest('.model-favorite');
  if (favorite) {
    toggleModelFavorite(favorite.dataset.modelId);
    return;
  }
  const choice = event.target.closest('.model-choice');
  if (!choice || choice.disabled) return;
  const target = modelPickerTarget;
  $('model-dialog').close();
  target?.onSelect(choice.dataset.modelId);
};
$('model-search').onkeydown = (event) => {
  if (event.key !== 'ArrowDown') return;
  const first = $('model-list').querySelector('.model-choice:not(:disabled)');
  if (first) {
    event.preventDefault();
    first.focus();
  }
};
$('model-list').onkeydown = (event) => {
  if (!event.target.matches('.model-choice') || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
    return;
  event.preventDefault();
  const choices = [...$('model-list').querySelectorAll('.model-choice:not(:disabled)')],
    current = choices.indexOf(event.target),
    index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? choices.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
  choices[index]?.focus();
};
$('model-dialog').addEventListener('close', () => {
  clearTimeout(modelCatalogPoll);
  modelCatalogPollsRemaining = 0;
  modelPickerTarget?.button.setAttribute('aria-expanded', 'false');
  modelPickerTarget = null;
});
$('model-dialog').addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  $('model-dialog').close();
});
$('thinking-select').onchange = () => {
  void saveGenerationSettings(
    { thinking: $('thinking-select').value },
    hostComposerView(),
  );
};
createPasskeySettings({ getContext: () => ({ remote: state.remote, readOnly: state.readOnly }) });
$('allow-questions').onchange = () =>
  void saveGenerationSettings(
    { allowQuestions: $('allow-questions').checked },
    hostComposerView(),
  );
$('allow-shared-memories').onchange = () =>
  void saveGenerationSettings(
    { sharedMemories: $('allow-shared-memories').checked },
    hostComposerView(),
  );
questionsUI = makeQuestions(convViews.byId(PRIMARY_VIEW_ID), $('interactive-questions'));
bindComposerPreferences($);
document.querySelectorAll('[name="reasoning-mode"]').forEach((input) => {
  input.onchange = () => {
    savePreferences({ reasoningMode: input.value });
    messageNodes.clear();
    renderMessages();
  };
});
document.querySelectorAll('[data-theme-choice]').forEach(
  (b) =>
    (b.onclick = () => {
      savePreferences({ theme: b.dataset.themeChoice });
      applyPreferences();
    }),
);
document
  .querySelectorAll('[data-close-dialog]')
  .forEach((b) => (b.onclick = () => b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach((d) =>
  d.addEventListener('click', (e) => {
    if (e.target === d) {
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
    }
  }),
);
// Last: what no part of the interface took. Left to the browser, a link would open elsewhere and
// a file would replace the page. A field still takes text, or its file, by itself.
window.addEventListener('dragover', (e) => {
  const field = e.dataTransfer.types.includes('Files') ? 'input[type=file]:enabled' : ':read-write';
  if (e.defaultPrevented || e.target.closest?.(field)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'none';
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#project-menu') && !e.target.closest('.project-more')) closeProjectMenu();
  if (!e.target.closest('#session-menu') && !e.target.closest('.session-more')) closeSessionMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (document.querySelector('.inspector-viewer:modal, .performance-dialog:modal') || $('knowledge-dialog').open) return;
    closeProjectMenu();
    closeSessionMenu();
    closeSidebar();
    $('details-panel').classList.remove('mobile-open');
    applyPreferences();
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
    if (e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (innerWidth <= 760) openSidebar();
      $('session-search').focus();
      $('session-search').select();
    }
    if (e.key.toLowerCase() === 'n') {
      e.preventDefault();
      if (!document.querySelector('dialog:modal')) newSession();
    }
  }
  const openMenu = [$('session-menu'), $('project-menu')].find((menu) => !menu.hidden);
  if (openMenu && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const items = [...openMenu.querySelectorAll('button:not(:disabled):not([hidden])')].filter(
      (item) => !item.closest('[hidden]') && item.getClientRects().length > 0,
    );
    if (!items.length) return;
    let i = items.indexOf(document.activeElement);
    i =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : (i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    items[i].focus();
  }
});
/** Turned, a tablet goes from the tabs to the drawer, or back: a browser that was shown stays. */
function followViewport() {
  const { active, canvas } = dockingUI;
  const sid = convViews?.focused()?.sessionId;
  const drawer = $('details-panel').classList;
  const shown = matchMedia('(pointer: coarse)').matches && !canvas && (active
    ? getVisibleBrowserHosts().some((host) => !host.free && host.sessionId === sid)
    : drawer.contains('mobile-open') && !$('inspector-browser').hidden);
  dockingUI.updateViewport();
  if (!shown || dockingUI.active === active) return;
  drawer.remove('mobile-open');
  showBrowserForSession(sid);
}
function resized() {
  // A page of the browser has the whole screen: nothing else is seen, and it must stay in place.
  if (document.fullscreenElement?.matches('.browser-panel')) return;
  if (dockingUI) followViewport();
  applyPreferences();
  positionMenus();
  resizeComposer();
}
window.addEventListener('resize', resized);
document.addEventListener('fullscreenchange', resized);
window.visualViewport?.addEventListener('resize', positionMenus);
window.visualViewport?.addEventListener('scroll', positionMenus);
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyPreferences);
window.addEventListener('storage', (event) => {
  if (event.key?.startsWith('prime-studio.session-activity.')) {
    renderProjects();
    renderSessions();
    renderProjectOverview();
    return;
  }
  if (event.key !== 'prime-studio.preferences') return;
  const latest = storedPreferences();
  prefs.modelFavorites = Array.isArray(latest.modelFavorites) ? latest.modelFavorites : [];
  if ($('model-dialog').open) renderModelList();
});
window.addEventListener('beforeunload', saveDraft);
onLanguageChange(() => {
  if (!state.initialized) return;
  renderSyncFooter();
  renderSyncHeader();
  projectNavigation?.invalidate();
  applyAccessMode();
  applyPreferences();
  if ($('update-banner') && !$('update-banner').hidden && $('global-banner') && !$('global-banner').hidden)
    hideComponentsUpdateBanner();
  setConnection(state.online);
  renderNavigation();
  setSelectedModel($('model-select').value, false, true, hostComposerView());
  renderModelDefaults();
  resizeComposer();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.initialized) {
    refreshSubscriptions(true);
    refreshComposerGauges();
    void refreshOverview();
  }
});
setInterval(refreshSubscriptions, 60_000);
window.addEventListener('online', () => {
  if (state.initialized) void refreshOverview();
});
setInterval(() => {
  const r = convViews?.composerLive?.() ? runForView(convViews.byId(PRIMARY_VIEW_ID)) : activeRun();
  if (isRunning(r)) {
    const s = Math.max(0, Math.floor((Date.now() - toTime(r.startedAt)) / 1000));
    bindText($('run-elapsed'), () => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`));
  }
}, 1000);
setInterval(() => {
  if (state.initialized && !document.hidden) void refreshOverview();
}, 10000);
const mcpSettingsUI = createMcpSettings({ api, toast });
const providerSettingsUI = createProviderSettings({
  api,
  toast,
  allowed: () => !state.readOnly && state.providersAvailable,
  onChanged: async () => {
    const catalog = await api('/api/models');
    updateModelsAfterConfiguration({ catalog });
    refreshSubscriptions(true);
  },
});
const settingsUI = makeToolPreferences(toolViews.entries.get('preferences'), {
  root: $('settings-dialog'),
  getElement: $,
  domId: (id) => id,
});
settingsDockApi = settingsUI;
syncDockingState();
const pushSettings = createPushSettings();
pushSettings.listenMessages((sessionId) => selectSession(sessionId));
window.addEventListener('prime-desktop-notification-open', (event) => {
  const sessionId = event?.detail?.sessionId;
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(sessionId)) return;
  // Cancel path only: close('cancel') resets any previous returnValue, so a
  // confirm dialog accepted before (returnValue 'proceed') can never resolve
  // confirmed. The wheel keeps its own held key, so cancel it through its
  // module instead of closing the element directly.
  sessionWheel?.cancel?.();
  // Clear the child-manager return target before its asynchronous close event.
  settingsUI.dismiss();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close('cancel');
  // Owner project by membership (wheel-style): a worktree entry carries its
  // execution cwd, not the owning project, so never route on session cwd.
  const owner = state.projects.find((p) => (p.sessions || []).some((s) => s.id === sessionId));
  void selectSession(sessionId, owner?.cwd);
});
$('settings-tab-notifications')?.addEventListener('click', () => void pushSettings.refresh().catch(() => {}));
void pushSettings.refresh().catch(() => {});
void pushSettings.consumeDeepLink((sessionId) => selectSession(sessionId)).catch(() => {});
computerUseUI = createComputerUse({
  api,
  toast,
  getDetailTargets: () =>
    [...toolViews.entries.values()]
      .filter((entry) => entry.kind === 'session' && entry.root?.getClientRects().length)
      .map((entry) => ({
        getElement: entry.getElement,
        getContext: () => {
          const context = toolContext(entry.id);
          return {
            ...context,
            runId: context.run?.id || null,
            projectOverview: !dockingUI?.active && state.projectOverview,
          };
        },
      })),
  getContext: () => ({
    sessionId: state.sessionId,
    runId: activeRun()?.id || null,
    cwd: state.execCwd || state.projectCwd,
    projectCwd: state.projectCwd,
    projectOverview: state.projectOverview,
    readOnly: state.readOnly,
    online: state.online,
  }),
});
computerUseUI.start();
initSyncMonitor({ api, getContext: () => ({ remote: state.remote, readOnly: state.readOnly }) });
syncSnapshot = getSyncSnapshot();
let syncBadgeKey = '';
subscribeSync((snapshot) => {
  syncSnapshot = snapshot;
  if (!state.initialized) {
    renderSyncFooter();
    return;
  }
  if (document.hidden) return;
  const badges = JSON.stringify([
    snapshot?.configured,
    snapshot?.running,
    snapshot?.lastSync,
    snapshot?.sessions,
    snapshot?.devices,
    snapshot?.sessionDevices,
    snapshot?.deviceId,
    snapshot?.color,
  ]);
  if (badges !== syncBadgeKey) {
    syncBadgeKey = badges;
    projectNavigation?.invalidate();
    renderProjects();
  }
  renderSyncFooter();
  renderSyncHeader();
});
enableLiveComposers();
// The editor a view types into right now: its pane while docked, the shared
// host composer in classic and mobile layouts (same rule as updateComposer).
function voiceUnits(view) {
  return (convViews?.isFocused(view.id) ? convViews.liveUnits(view) : view.units) || null;
}
// The host composer shows the focused view, except while docked where it is
// the primary pane and secondary views type into their own panes.
function hostVoiceOrigin() {
  const focused = convViews?.focused();
  return focused && focused.id !== PRIMARY_VIEW_ID && convViews.liveUnits(focused)
    ? convViews.byId(PRIMARY_VIEW_ID)
    : focused;
}
function voiceSnapshot(view) {
  if (!view || convViews?.byId(view.id) !== view || !convViews.isFocused(view.id)) return null;
  const units = voiceUnits(view);
  const images = units?.images || imageComposer;
  const imageDraft = images?.snapshot();
  return {
    id: view.id,
    token: view.token,
    nonce: view.nonce,
    sessionId: view.sessionId,
    projectCwd: view.projectCwd,
    execCwd: view.execCwd,
    triple: JSON.stringify(tripleForView(view)),
    allowQuestions: tripleForView(view).allowQuestions,
    sharedMemories: tripleForView(view).sharedMemories,
    runId: runForView(view)?.id || null,
    runStatus: runForView(view)?.status || null,
    draft: units ? units.text.get() : composerText(),
    images: JSON.stringify(imageDraft?.ids || []),
    imageKey: imageDraft?.key || '',
    computerUse: !!(units?.nodes?.allowCU || $('allow-computer-use')).checked,
  };
}
voiceUI = createVoiceUI({
  activate(view) {
    if (view && convViews?.byId(view.id) === view && !convViews.isFocused(view.id))
      convViews.focusView(view.id, { reveal: true });
  },
  focusDraft(view) {
    const textarea = voiceUnits(view)?.nodes?.textarea || $('composer');
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  },
  capture: voiceSnapshot,
  current(view, snapshot) {
    const now = voiceSnapshot(view);
    return now && Object.keys(snapshot).every((key) => now[key] === snapshot[key]);
  },
  bindingCurrent(view, snapshot) {
    return !!(
      view &&
      convViews?.byId(view.id) === view &&
      view.token === snapshot.token &&
      view.nonce === snapshot.nonce &&
      view.sessionId === snapshot.sessionId &&
      view.projectCwd === snapshot.projectCwd &&
      view.execCwd === snapshot.execCwd
    );
  },
  insert(view, text, snapshot) {
    if (
      !view ||
      state.readOnly ||
      convViews?.byId(view.id) !== view ||
      view.token !== snapshot.token ||
      view.nonce !== snapshot.nonce ||
      view.sessionId !== snapshot.sessionId ||
      view.projectCwd !== snapshot.projectCwd
    )
      return false;
    if (!convViews.isFocused(view.id)) convViews.focusView(view.id, { reveal: true });
    if (!convViews.isFocused(view.id)) return false;
    const textarea = voiceUnits(view)?.nodes?.textarea || $('composer');
    const existing = textarea.value.trimEnd();
    // A command or skill still waiting for its request takes the words on its line.
    const gap = leadingMentions(existing) === existing ? ' ' : '\n\n';
    textarea.value = existing ? `${existing}${gap}${text}` : text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus({ preventScroll: true });
    return true;
  },
  submit(view) {
    if (!state.readOnly && convViews?.byId(view.id) === view && convViews.isFocused(view.id))
      (voiceUnits(view)?.nodes?.form || $('composer-form')).requestSubmit();
  },
  canRecord(view) {
    return !!(
      state.initialized &&
      !state.readOnly &&
      state.online &&
      view &&
      convViews?.byId(view.id) === view &&
      !view.loading &&
      view.projectCwd &&
      state.version?.available !== false &&
      !!modelForView(view) &&
      project()?.exists !== false &&
      !(view.id === PRIMARY_VIEW_ID && state.projectOverview)
    );
  },
});
voiceUI.mount($('composer-form'), hostVoiceOrigin);
for (const view of convViews.views.values())
  if (view.units?.nodes?.form && view.units.nodes.form !== $('composer-form')) voiceUI.mount(view.units.nodes.form, view);
if ($('sync-footer')) $('sync-footer').onclick = () => openSyncPreferences();
bindToolSession(toolViews.entries.get('session'), $);
void bootstrap();
