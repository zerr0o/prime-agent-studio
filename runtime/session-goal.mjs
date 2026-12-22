import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

let packageRoot;
export function initialize(data) {
  packageRoot = resolve(data.packageRoot);
}

const MARKER = '/* Studio: goals only restart when the user asks. */';
const METHODS = `${MARKER}
  // Stop, a crash or a closed app leaves an active goal on disk. Reload it paused, so
  // an ordinary message never restarts it. A quota park keeps its own native wake.
  _studioHoldInterruptedGoal() {
    if (this._rlmDepth !== 0 || this._goalState.status !== "active") return;
    const quota = this.sessionManager.getBranch().findLast((entry) => entry.type === "custom" && /^provider_quota_/.test(entry.customType));
    if (quota?.customType === "provider_quota_park") return;
    this._goalState = { ...this._goalState, active: false, status: "paused", lastReason: "studio:interrupted" };
  }
  // Three automatic continuations in a row with neither a tool call nor a real text.
  _studioGoalIdle(messages = []) {
    let idle = 0;
    for (let index = messages.length - 1; index >= 0 && idle <= 3; index--) {
      const message = messages[index];
      // The first notice after a command is the user's own start, not a continuation.
      if (message.customType === "session_slash_command") {
        idle--;
        break;
      }
      const parts = Array.isArray(message.content) ? message.content : [];
      const text = parts.reduce((size, part) => size + (part.type === "text" ? part.text.length : 0), 0);
      if (["user", "toolResult"].includes(message.role) || parts.some((part) => part.type === "toolCall")) break;
      if (message.role === "assistant" && text > 600) break;
      if (["async_bash_completion", "agent_message", "rlm_child_terminal_notice", "rlm_child_completion_context"].includes(message.customType)) break;
      if (message.customType === "goal_context" && message.details?.kind === "continuation") idle++;
    }
    return idle >= 3;
  }
  `;

// Each native statement must exist, so an engine update cannot silently drop a rule.
const PATCHES = [
  [/this\._goalState = this\._loadPersistedGoalState\(\);/, '$&\n    this._studioHoldInterruptedGoal();'],
  // A goal stopped by an error resumes with its own counters, like a paused one.
  [
    /this\._goalState\.status !== "paused" && this\._goalState\.status !== "budget_limited"/,
    '$& && this._goalState.status !== "error"',
  ],
  [
    /(this\._goalContinuationAwaitsRlmWork = false;\s*)(try \{\s*this\._ensureGoalRuntimeActive\(context\.context\);)/,
    `$1if (this._studioGoalIdle(context.context?.messages)) {
      this._pauseGoal("studio:idle");
      return [];
    }
    $2`,
  ],
  // A session command is one line: Studio sends the line breaks of an objective as \v.
  [
    /objective: validateGoalObjective\(objective\)/,
    'objective: validateGoalObjective(objective.replace(/\\v/g, "\\n"))',
  ],
  [
    /async _getGoalContinuationMessages\(context, signal\) \{/,
    () => `${METHODS}async _getGoalContinuationMessages(context, signal) {`,
  ],
];

export function transformSessionGoal(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  for (const [pattern, replacement] of PATCHES) {
    if (!pattern.test(source)) throw new Error('Prime Agent goal layout changed; update the Studio adapter.');
    source = source.replace(pattern, replacement);
  }
  return { source, changed: true };
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!packageRoot || !url.startsWith('file:') || result.format !== 'module') return result;
  const path = relative(packageRoot, fileURLToPath(url)).replaceAll('\\', '/');
  const unbundled = path === 'dist/core/agent-session.js';
  if (!unbundled && !/^dist\/bundle\/[^/]+\.m?js$/.test(path)) return result;
  const source =
    typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  if (!unbundled && !source.includes('async _startRlmChildRun(')) return result;
  return { ...result, source: transformSessionGoal(source).source };
}
