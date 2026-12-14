import { t, bindText, getLanguage, onLanguageChange } from './i18n.js';

// Module-shared confirmed allowQuestionsByDefault (global studio pref): a
// confirmed PATCH/refresh in one instance fans out to siblings synchronously
// so sendMessage defaults stay fresh. Siblings adopt only when no own save is
// in flight, preserving dirty drafts.
let sharedAllowQuestions = null;
let sharedAllowQuestionsRevision = -1;
const sharedAllowQuestionsListeners = new Set();
function revisionNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function publishAllowQuestions(value, revision) {
  if (typeof value !== 'boolean') return false;
  const rev = revisionNumber(revision);
  // Server revision ordering (same class as computer prefs): a delayed GET or
  // a stale PATCH ack with an older revision must never roll back a newer
  // confirmed value. Reads without a revision keep the legacy merge path.
  if (rev !== undefined) {
    if (rev < sharedAllowQuestionsRevision) return false;
    if (rev > sharedAllowQuestionsRevision) sharedAllowQuestionsRevision = rev;
  }
  sharedAllowQuestions = value;
  for (const fn of [...sharedAllowQuestionsListeners]) {
    try {
      fn(value);
    } catch {}
  }
  return true;
}
// Global Studio policy for conversations an agent opens on its own
// (GET/PATCH /api/studio-preferences, field `agentSessionCreation`). Subagents
// and conversations you create yourself are never covered by it.
export const AGENT_SESSION_CREATION_MODES = ['allow', 'ask', 'deny'];
// Server default is 'allow': a missing or unknown value reads as allow.
export function normalizeAgentSessionCreation(value) {
  return AGENT_SESSION_CREATION_MODES.includes(value) ? value : 'allow';
}
export function createInteractionSettings({
  api,
  getContext,
  onStudioPreferences,
  getElement = null,
  domId = null,
  instanceId = '',
  isPrimary = true,
} = {}) {
  void domId;
  void instanceId;
  void isPrimary;
  const $ = (id) => (typeof getElement === 'function' ? getElement(id) : document.getElementById(id));
  const core = window.__PRIME_STUDIO_NOTIFICATIONS__ === true && window.__TAURI__?.core;
  let defaultBusy = false,
    notificationsBusy = false,
    sessionCreationBusy = false,
    confirmedSessionCreation = 'allow',
    preferences;
  const error = (id, failed) => {
    $(id).hidden = !failed;
    bindText($(id), () => (failed ? t('interactionSettings.saveError') : ''));
  };
  function onSharedAllowQuestions(value) {
    if (defaultBusy || typeof value !== 'boolean') return;
    try {
      $('default-allow-questions').checked = value;
    } catch {}
  }
  sharedAllowQuestionsListeners.add(onSharedAllowQuestions);
  if (sharedAllowQuestions !== null) onSharedAllowQuestions(sharedAllowQuestions);
  // The agent-session policy lives in the same preferences snapshot: it is
  // read with the questions default and never overwrites an in-flight save.
  const sessionCreationControl = () => {
    try {
      return $('agent-session-creation');
    } catch {
      return null;
    }
  };
  function applyAgentSessionCreation(value) {
    if (sessionCreationBusy) return;
    confirmedSessionCreation = normalizeAgentSessionCreation(value);
    const control = sessionCreationControl();
    if (control) control.value = confirmedSessionCreation;
  }
  async function refreshDefault() {
    if (defaultBusy) return;
    defaultBusy = true;
    $('default-allow-questions').disabled = true;
    try {
      const result = await api('/api/studio-preferences');
      const incomingRev = revisionNumber(result?.revision);
      // Late GET safety: a stale read (older revision than the shared
      // confirmed snapshot) adopts the shared value instead of rolling back
      // this checkbox, and never notifies the parent with old data.
      if (
        incomingRev !== undefined &&
        incomingRev < sharedAllowQuestionsRevision &&
        sharedAllowQuestions !== null
      ) {
        try {
          $('default-allow-questions').checked = sharedAllowQuestions;
        } catch {}
        error('default-questions-error', false);
      } else {
        $('default-allow-questions').checked = result.allowQuestionsByDefault;
        publishAllowQuestions(result.allowQuestionsByDefault, incomingRev);
        applyAgentSessionCreation(result.agentSessionCreation);
        onStudioPreferences(result);
        error('default-questions-error', false);
        error('agent-session-creation-error', false);
      }
    } catch {
      error('default-questions-error', true);
    } finally {
      defaultBusy = false;
      $('default-allow-questions').disabled = getContext().readOnly;
      const control = sessionCreationControl();
      if (control && !sessionCreationBusy) control.disabled = getContext().readOnly;
    }
  }
  $('default-allow-questions').onchange = async () => {
    if (defaultBusy || getContext().readOnly) return;
    defaultBusy = true;
    const control = $('default-allow-questions'),
      value = control.checked;
    control.disabled = true;
    try {
      const result = await api('/api/studio-preferences', {
        method: 'PATCH',
        body: { allowQuestionsByDefault: value },
      });
      const ackRev = revisionNumber(result?.revision);
      // Stale PATCH ack (older revision than the shared confirmed snapshot,
      // e.g. out-of-order completions): restore the shared value, never
      // publish and never notify the parent with old data.
      if (ackRev !== undefined && ackRev < sharedAllowQuestionsRevision && sharedAllowQuestions !== null) {
        control.checked = sharedAllowQuestions;
        error('default-questions-error', false);
      } else {
        onStudioPreferences(result);
        control.checked = result.allowQuestionsByDefault;
        publishAllowQuestions(result.allowQuestionsByDefault, ackRev);
        error('default-questions-error', false);
      }
    } catch {
      control.checked = !value;
      error('default-questions-error', true);
    } finally {
      defaultBusy = false;
      control.disabled = getContext().readOnly;
    }
  };
  const sessionCreationNode = sessionCreationControl();
  if (sessionCreationNode) {
    sessionCreationNode.value = confirmedSessionCreation;
    sessionCreationNode.onchange = async () => {
      const control = sessionCreationControl();
      if (!control || sessionCreationBusy || getContext().readOnly) return;
      const value = normalizeAgentSessionCreation(control.value),
        previous = confirmedSessionCreation;
      // An unknown value in the select can only come from tampering: write the
      // normalized value back so the form always matches what is sent.
      control.value = value;
      if (value === previous) return;
      sessionCreationBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { agentSessionCreation: value },
        });
        confirmedSessionCreation = normalizeAgentSessionCreation(result?.agentSessionCreation);
        control.value = confirmedSessionCreation;
        // The ack carries the whole snapshot: publishing its revision keeps the
        // questions default fresh and makes a late GET detectable as stale.
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('agent-session-creation-error', false);
      } catch {
        control.value = previous;
        error('agent-session-creation-error', true);
      } finally {
        sessionCreationBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const native = () => !!core && !getContext().remote;
  function renderNotifications() {
    for (const [id, key] of [
      ['notify-questions', 'questions'],
      ['notify-turn-complete', 'turnComplete'],
    ]) {
      $(id).checked = preferences?.[key] !== false;
      $(id).disabled = notificationsBusy || !preferences;
    }
  }
  async function refreshNotifications() {
    $('notification-options').hidden = !native();
    $('notifications-desktop-note').hidden = native();
    if (!native() || notificationsBusy) return;
    notificationsBusy = true;
    renderNotifications();
    try {
      preferences = await core.invoke('desktop_notification_preferences');
      error('notifications-error', false);
    } catch {
      error('notifications-error', true);
    } finally {
      notificationsBusy = false;
      renderNotifications();
    }
  }
  for (const [id, key] of [
    ['notify-questions', 'questions'],
    ['notify-turn-complete', 'turnComplete'],
  ]) {
    $(id).onchange = async () => {
      if (!native() || notificationsBusy) return;
      notificationsBusy = true;
      const value = $(id).checked,
        previous = preferences;
      preferences = { ...preferences, [key]: value };
      renderNotifications();
      try {
        preferences = await core.invoke('desktop_notification_preferences', { patch: { [key]: value } });
        error('notifications-error', false);
      } catch {
        preferences = previous;
        error('notifications-error', true);
      } finally {
        notificationsBusy = false;
        renderNotifications();
      }
    };
  }
  const syncLanguage = () => {
    if (native())
      void core
        .invoke('desktop_notification_preferences', {
          patch: { language: getLanguage() },
        })
        .catch(() => {});
  };
  const offLanguage = onLanguageChange(syncLanguage);
  syncLanguage();
  const root = () =>
    typeof getElement === 'function'
      ? getElement('settings-dialog')
      : document.getElementById('settings-dialog');
  return {
    refreshDefault,
    refreshNotifications,
    get root() {
      return root();
    },
    dispose: () => {
      try {
        sharedAllowQuestionsListeners.delete(onSharedAllowQuestions);
      } catch {}
      try {
        offLanguage?.();
      } catch {}
    },
  };
}
