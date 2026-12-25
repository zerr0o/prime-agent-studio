// Persistent goals: one public shape for live events, saved histories and runs.
import { goalCommand } from '../public/goal-command.js';

const STATUSES = new Set(['active', 'paused', 'budget_limited', 'complete', 'error']);
export const IDLE = 'studio:idle';
const count = (value) => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);

/** Native goal state to its public form, or null without a goal. `at` dates `seconds`. */
export function publicGoal(goal, at = goal?.updatedAt) {
  if (!STATUSES.has(goal?.status) || typeof goal.objective !== 'string' || !goal.objective.trim())
    return null;
  return {
    id: String(goal.goalId || '').slice(0, 100),
    objective: goal.objective.slice(0, 8000),
    status: goal.status,
    seconds: count(goal.timeUsedSeconds),
    continuations: count(goal.continuationsUsed),
    at: count(at),
    ...(goal.tokenBudget ? { budget: count(goal.tokenBudget) } : {}),
    // Paused by Studio: see idleContinuations().
    ...(goal.status === 'paused' && goal.lastReason === IDLE ? { idle: true } : {}),
    ...(goal.status === 'error' && goal.lastError ? { error: String(goal.lastError).slice(0, 2000) } : {}),
  };
}

/** Tells when the agent only talks: two automatic continuations in a row without an action.
 *  Studio then pauses the goal; the third one has usually begun when the engine hears it.
 *  Feed it one conversation, in order. */
export function idleContinuations() {
  let turns = 0;
  return (message) => {
    const talks =
      message.role === 'assistant' && !message.content?.some?.((part) => part.type === 'toolCall');
    // The notice after a command is the user's own start, not a continuation.
    if (message.customType === 'session_slash_command') turns = -1;
    else if (message.customType === 'goal_context' && message.details?.kind === 'continuation') turns++;
    else if (!talks && message.customType !== 'session_slash_command_result') turns = 0;
    return talks && turns >= 2;
  };
}

/** Goal of a saved conversation. Without a run nothing pursues it: active reads as paused. */
export function savedGoal(branch) {
  const index = branch.findLastIndex((e) => e.type === 'custom' && e.customType === 'thread_goal_state');
  const goal = publicGoal(branch[index]?.data);
  if (!goal) return null;
  if (goal.status === 'paused') {
    const idle = idleContinuations();
    const said = branch.slice(0, index).map((entry) => (entry.type === 'custom_message' ? entry : entry.message));
    if (said.filter(Boolean).map(idle).at(-1)) goal.idle = true;
  }
  // A reached goal is news until the conversation moves on.
  if (goal.status === 'complete' && branch.slice(index).some((e) => e.message?.role === 'user')) return null;
  return goal.status === 'active' ? { ...goal, status: 'paused', interrupted: true } : goal;
}

/** Goal a starting run announces, shown until the engine confirms it. */
export function announcedGoal(message, saved, now = Date.now()) {
  const command = goalCommand(message);
  if (command?.action === 'start')
    return { id: '', objective: command.objective, status: 'active', seconds: 0, continuations: 0, at: now };
  if (!saved || command?.action === 'clear' || saved.status === 'complete') return null;
  const { idle, error, interrupted, ...goal } = saved;
  return command?.action === 'resume' ? { ...goal, status: 'active', at: now } : saved;
}

/** Keeps the number of automatic continuations only: the notice after `/goal …` or
 *  `/goal resume` is the user's own start. Feed it one conversation, in order. */
export function goalNumbering() {
  let started = false;
  return (message) => {
    if (message.customType === 'session_slash_command')
      started = ['start', 'resume'].includes(goalCommand(message.text)?.action);
    else if (message.customType === 'goal_context') {
      if (started) delete message.continuation;
      started = false;
    }
    return message;
  };
}

/** Number of an automatic continuation notice, 0 for any other message. */
export const goalContinuation = (message) =>
  message.customType === 'goal_context' && message.details?.kind === 'continuation'
    ? count(message.details.continuationsUsed)
    : 0;

/** The engine answers every goal command in English; the command itself already says it. */
export const goalEcho = ({ customType, details }) =>
  customType === 'session_slash_command_result' &&
  details?.command?.name === 'goal' &&
  details.success !== false;

/** Before Studio 6, an objective of several lines was saved on one line, with \v. */
export const goalText = (text) => text.replaceAll('\v', '\n');
