import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { validSkills } from '../public/skill-selection.js';

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const projectKey = (cwd) => (process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd));
export const inheritedPolicy = () => ({ model: '', thinking: '' });
// Per-role routing was removed in 4.4.1. Legacy saved `roles` objects are
// still accepted for backward compatibility but never applied.
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const validModel = (value) => typeof value === 'string' &&
  (value === '' || /^[a-z0-9][a-z0-9._-]{0,99}\/[^\s\x00-\x1f\x7f]{1,300}$/u.test(value));
const validThinking = (value) => value === '' || THINKING_LEVELS.includes(value);
export function validPolicy(value) {
  return Boolean(object(value) &&
    Object.keys(value).every((key) => ['model', 'thinking', 'roles', 'skills'].includes(key)) &&
    validModel(value.model) && validThinking(value.thinking) &&
    (value.skills === undefined || validSkills(value.skills)) &&
    (!Object.hasOwn(value, 'roles') || object(value.roles)));
}
export function effectivePolicy(global, project) {
  const base = project ?? global;
  // Legacy `roles` are accepted by validPolicy/readPolicyFile but never
  // applied: only the general model/thinking defaults take effect.
  return { model: base.model, thinking: base.thinking };
}
export function readPolicyFile(file) {
  const empty = { version: 1, revision: '', global: inheritedPolicy(), projects: {} };
  if (!file) return empty;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error();
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (
      data.version !== 1 ||
      typeof data.revision !== 'string' ||
      !validPolicy(data.global) ||
      !data.projects ||
      typeof data.projects !== 'object' ||
      Array.isArray(data.projects) ||
      !Object.values(data.projects).every(validPolicy) ||
      (data.level3 !== undefined && (!object(data.level3) || !Object.values(data.level3).every(validPolicy)))
    )
      throw new Error();
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return empty;
    throw new Error(
      'Les réglages des sous-agents du Studio sont illisibles. Corrigez la configuration avant de déléguer.',
    );
  }
}
export function policyFor(cwd, file = process.env.PRIME_STUDIO_SUBAGENT_POLICY, depth = 0) {
  const data = readPolicyFile(file);
  const key = projectKey(cwd);
  const base = effectivePolicy(data.global, data.projects[key]);
  const nested = depth > 0 && data.level3?.[data.projects[key] ? key : 'global'];
  return nested ? { model: nested.model || base.model, thinking: nested.thinking || base.thinking } : base;
}
// Visible skills of a subagent at this depth (1 = level 2). undefined: same as its parent.
export function skillPolicyFor(cwd, depth, file = process.env.PRIME_STUDIO_SUBAGENT_POLICY) {
  const data = readPolicyFile(file);
  const key = projectKey(cwd);
  const saved = data.skills?.[data.projects[key] ? key : 'global'];
  const skills = (depth > 1 ? saved?.level3 : undefined) ?? saved?.level2;
  return validSkills(skills) ? skills : undefined;
}
export const spawnSidecarName = 'studio-spawn.json';
// Single policy read shared by defaults + spawn snapshot. Never throws.
function resolveWithPolicy(policy, kwargs) {
  const { role: _ignoredRole, ...native } = kwargs && typeof kwargs === 'object' ? kwargs : {};
  return {
    ...(policy.model ? { model: policy.model } : {}),
    ...(policy.thinking ? { thinking: policy.thinking } : {}),
    ...native,
  };
}
// Snapshot Studio spawn inputs with the SAME single policy read used for
// defaults. Staged by kwargs identity; commit writes the sidecar. Never throws.
const stagedSpawns = new WeakMap();
const cleanStr = (value) => (typeof value === 'string' ? value.slice(0, 500) : '');
export function stageSpawnPolicy(cwd, kwargs, file, parentDepth) {
  const original = kwargs && typeof kwargs === 'object' ? kwargs : {};
  const policy = policyFor(cwd, file, parentDepth);
  const resolved = resolveWithPolicy(policy, original);
  const explicit = {
    model: Object.hasOwn(original, 'model') && original.model !== undefined,
    thinking: Object.hasOwn(original, 'thinking') && original.thinking !== undefined,
  };
  const safeParent = Number.isSafeInteger(parentDepth) && parentDepth >= 0 ? parentDepth : 0;
  try {
    stagedSpawns.set(resolved, {
      parentDepth: safeParent,
      depth: safeParent + 1,
      name: cleanStr(original.name) || cleanStr(resolved.name),
      expected: { model: policy.model || '', thinking: policy.thinking || '' },
      explicit,
      source: explicit.model || explicit.thinking ? 'explicit' : 'studio',
      requested: {
        model: typeof resolved.model === 'string' ? resolved.model : '',
        thinking: resolved.thinking === null
          ? null
          : typeof resolved.thinking === 'string'
            ? resolved.thinking
            : '',
      },
    });
  } catch {}
  return resolved;
}
// Persist one immutable per-child sidecar at admission, create-once (wx):
// the first write wins, later commits never overwrite. The dir comes from
// the engine itself; read-side only ever opens <validated child dir>/name.
// Never throws: a recording failure must never break a delegation.
export function commitSpawnPolicy(resolvedKwargs, info = {}) {
  let staged;
  try {
    staged = stagedSpawns.get(resolvedKwargs);
  } catch {
    staged = undefined;
  }
  if (!staged) return false;
  try {
    stagedSpawns.delete(resolvedKwargs);
  } catch {}
  const dir = typeof info.childSessionDir === 'string' ? info.childSessionDir : '';
  if (!dir || !isAbsolute(dir)) return false;
  const actualModel = typeof info.actualModel === 'string' ? info.actualModel.slice(0, 500) : '';
  const actualThinking = info.actualThinking === null
    ? null
    : typeof info.actualThinking === 'string'
      ? info.actualThinking.slice(0, 40)
      : '';
  const record = {
    v: 1,
    at: new Date().toISOString(),
    parentDepth: staged.parentDepth,
    depth: staged.depth,
    level: staged.depth + 1,
    name: staged.name,
    expected: staged.expected,
    explicit: staged.explicit,
    source: staged.source,
    requested: staged.requested,
    actual: { model: actualModel, thinking: actualThinking },
  };
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, spawnSidecarName), `${JSON.stringify(record)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    return true;
  } catch (error) {
    return error?.code === 'EEXIST';
  }
}
// Read one child sidecar (bounded, tolerant). Never throws; null when absent.
export function readSpawnPolicyRecord(dir) {
  try {
    if (typeof dir !== 'string' || !dir || !isAbsolute(dir)) return null;
    const path = resolve(dir, spawnSidecarName);
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 4096) return null;
    const raw = readFileSync(path, 'utf8');
    const value = JSON.parse(raw);
    if (!value || value.v !== 1) return null;
    if (!Number.isSafeInteger(value.depth) || value.depth < 1) return null;
    const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');
    const think = (v) => (v === null ? null : typeof v === 'string' ? v.slice(0, 40) : undefined);
    const expectedThinking = think(value.expected?.thinking);
    const requestedThinking = think(value.requested?.thinking);
    const actualThinking = think(value.actual?.thinking);
    if (expectedThinking === undefined || requestedThinking === undefined || actualThinking === undefined)
      return null;
    return {
      at: typeof value.at === 'string' ? value.at.slice(0, 64) : '',
      parentDepth: Number.isSafeInteger(value.parentDepth) ? value.parentDepth : null,
      depth: value.depth,
      level: Number.isSafeInteger(value.level) ? value.level : value.depth + 1,
      name: str(value.name),
      expected: { model: str(value.expected?.model), thinking: expectedThinking ?? '' },
      explicit: {
        model: value.explicit?.model === true,
        thinking: value.explicit?.thinking === true,
      },
      source: value.source === 'explicit' ? 'explicit' : 'studio',
      requested: { model: str(value.requested?.model), thinking: requestedThinking ?? '' },
      actual: { model: str(value.actual?.model), thinking: actualThinking ?? '' },
    };
  } catch {
    return null;
  }
}
export function applySubagentDefaults(cwd, kwargs, file, depth) {
  // Compatibility: old conversations may still pass `role`. It is stripped
  // silently and never selects a model; only general defaults apply.
  return resolveWithPolicy(policyFor(cwd, file, depth), kwargs);
}
export function subagentInstruction(cwd, file, depth = 0) {
  const describe = (parentDepth) => {
    const { model, thinking } = policyFor(cwd, file, parentDepth);
    return `${model || 'native default or inherited model'} · ${thinking || 'inherited thinking'}`;
  };
  return [
    '## Prime Agent Studio — subagent defaults',
    'Studio applies the owner’s delegation hierarchy automatically (main agent = level 1).',
    `Your sub-agents (level ${depth + 2}): ${describe(depth)}.`,
    ...(depth === 0 ? [`Their sub-agents (level 3): ${describe(1)}.`] : []),
    'Every rlm.spawn requires a unique `name`. Do NOT pass `model` or `thinking`.',
    'NEVER write a model or thinking level in a delegated task prompt or tell a sub-agent what its own sub-agents should use.',
    'Only if the user explicitly names a model or thinking level for this task, pass the named argument explicitly and tell the user you did so.',
  ].join('\n');
}
