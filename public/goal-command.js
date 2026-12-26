// One reading of the /goal command and of the engine's goal notices, shared by the
// server, the composer and the transcript.
import { wakeUpNotice } from './agent-messages.js';

export const GOAL_LIMIT = 4000; // Characters the engine accepts in an objective.

/** `{ action, objective? }` of a /goal command, or null for any other text. */
export function goalCommand(text) {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const args = (match[1] || '').trim();
  const word = args.toLowerCase();
  if (!args || word === 'status') return { action: 'status' };
  if (word === 'clear' || word === 'stop') return { action: 'clear' };
  if (word === 'pause' || word === 'resume') return { action: word };
  return { action: 'start', objective: args.replace(/^--(?:token-)?budget(?:=|\s+)\S+\s+/, '') };
}

/** A goal somebody still expects: a new one must not silently take its place. */
export const isPendingGoal = (goal) => !!goal && goal.status !== 'complete';

/** Goal messages the transcript reduces to one line: `{ key, params, icon }`, or null. */
export function goalNotice(message) {
  if (message.customType === 'goal_context') {
    if (message.contextKind === 'continuation' && message.continuation)
      return { key: 'goal.continued', params: { count: message.continuation }, icon: 'refresh' };
    if (message.contextKind === 'budget_limit') return { key: 'goal.budget_limited', icon: 'alert' };
    if (message.contextKind === 'objective_updated') return { key: 'goal.updated', icon: 'target' };
    return null;
  }
  const action = message.role === 'user' && goalCommand(message.text)?.action;
  return action && action !== 'start' ? { key: `goal.did_${action}`, icon: 'target' } : null;
}

/** The same for every message that the transcript reduces to one line, wake-ups included. */
export function quietNotice(message) {
  // The message of an agent keeps its card, also when a wake-up comes with it.
  const wakeUp = !message.agentMessage && wakeUpNotice(message);
  if (!wakeUp) return goalNotice(message);
  const { instruction, alone } = wakeUp;
  return { key: 'activity.notice', icon: 'clock', preview: instruction, text: alone ? instruction : message.text };
}
