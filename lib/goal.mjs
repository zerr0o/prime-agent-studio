// Persistent goals: one public shape for live events, saved histories and runs.
import { goalCommand } from '../public/goal-command.js';

const STATUSES = new Set(['active', 'paused', 'budget_limited', 'complete', 'error']);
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
    // Set by runtime/session-goal.mjs: three continuations in a row did nothing.
    ...(goal.status === 'paused' && goal.lastReason === 'studio:idle' ? { idle: true } : {}),
    ...(goal.status === 'error' && goal.lastError ? { error: String(goal.lastError).slice(0, 2000) } : {}),
  };
}

/** Goal of a saved conversation. Without a run nothing pursues it: active reads as paused. */
export function savedGoal(branch) {
  const index = branch.findLastIndex((e) => e.type === 'custom' && e.customType === 'thread_goal_state');
  const goal = publicGoal(branch[index]?.data);
  if (!goal) return null;
  // A reached goal is news until the conversation moves on.
  if (goal.status === 'complete' && branch.slice(index).some((e) => e.message?.role === 'user')) return null;
  return goal.status === 'active' ? { ...goal, status: 'paused' } : goal;
}

/** Goal a starting run announces, shown until the engine confirms it. */
export function announcedGoal(message, saved, now = Date.now()) {
  const command = goalCommand(message);
  if (command?.action === 'start')
    return { id: '', objective: command.objective, status: 'active', seconds: 0, continuations: 0, at: now };
  if (!saved || command?.action === 'clear' || saved.status === 'complete') return null;
  const { idle, error, ...goal } = saved;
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

// The engine reads a session command on one line. runtime/session-goal.mjs turns \v back
// into the line breaks of the objective; the transcript does the same for the command.
export const goalLine = (text) => text.trim().replace(/\r\n|[\r\n\u2028\u2029]/g, '\v');
export const goalText = (text) => text.replaceAll('\v', '\n');
