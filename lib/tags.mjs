// Separate timestamped registers: changing one tag never overwrites a concurrent
// change to another tag. A missing register is not a deletion.
import { randomUUID } from 'node:crypto';
import { formatMessage as tr } from '../public/i18n-core.js';
import { HttpError, cwdKey, validId } from './store.mjs';

const live = (r) => r && !r.deleted;
const hex = (s) => typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s);
const labelOk = (s) => typeof s === 'string' && s.trim().length && s.length <= 100;
const invalid = () => { throw new HttpError(400, tr('server.valeur_invalide')); };

export function editTags(records, body, projects) {
  const { kind, id, label, color, deleted, cwd, sessionId, checked } = body || {};
  let key, value;
  if (kind === 'tag' || kind === 'category') {
    if (id !== undefined && (!validId(id) || !live(records[`${kind}:${id}`]))) invalid();
    key = `${kind}:${id ?? randomUUID()}`;
    if (deleted === true && id) value = { deleted: true };
    else if (labelOk(label) && hex(color)) value = { label: label.trim(), color: color.toLowerCase() };
    else invalid();
  } else if (kind === 'project') {
    if (typeof cwd !== 'string' || !projects.some((p) => cwdKey(p.cwd) === cwdKey(cwd))) invalid();
    if (id !== null && (!validId(id) || !live(records[`category:${id}`]))) invalid();
    key = `project:${cwdKey(cwd)}`;
    value = id === null ? { deleted: true } : { id };
  } else if (kind === 'session') {
    if (!validId(id) || !live(records[`tag:${id}`]) || !validId(sessionId) || typeof checked !== 'boolean'
        || !projects.some((p) => p.sessions?.some((s) => s.id === sessionId))) invalid();
    key = `session:${sessionId}:${id}`;
    value = checked ? {} : { deleted: true };
  } else invalid();
  records[key] = { ...value, at: Math.max(Date.now(), (records[key]?.at || 0) + 1) };
  return key.slice(key.indexOf(':') + 1);
}

export function projectTags(records, projects) {
  const tags = [], categories = [], assignments = new Map();
  for (const [key, r] of Object.entries(records)) {
    if (!live(r)) continue;
    const [kind, id, tag] = key.split(':');
    if (kind === 'tag' || kind === 'category') (kind === 'tag' ? tags : categories).push({ id, label: r.label, color: r.color });
    if (kind === 'session' && live(records[`tag:${tag}`])) {
      if (!assignments.has(id)) assignments.set(id, []);
      assignments.get(id).push(tag);
    }
  }
  for (const p of projects) {
    const id = records[`project:${cwdKey(p.cwd)}`]?.id;
    if (id && live(records[`category:${id}`])) p.category = id;
    for (const s of p.sessions) if (assignments.has(s.id)) s.tags = assignments.get(s.id);
  }
  return { tags, categories };
}

// beta.8 rebuilds ref.projects and session metadata, but preserves unknown
// top-level ref fields. Never put path names or opted-out assignments on the wire.
export function syncTags(records, projects, own, others) {
  const ids = new Map(projects.map((p) => [p.syncId, cwdKey(p.cwd)]));
  const local = new Map([...ids].map(([id, path]) => [path, id]));
  const visible = new Set(projects.flatMap((p) => (p.sessions || []).map((s) => s.id)));
  let changed = false;
  const onWire = {};
  for (const ref of [own, ...others]) {
    for (const [wire, r] of Object.entries(ref.tagRecords || {})) {
      if (!Number.isSafeInteger(r?.at) || r.at <= 0 || r.at >= Number.MAX_SAFE_INTEGER) continue;
      const [kind, id, tag, extra] = wire.split(':');
      if (!validId(id) || extra !== undefined) continue;
      let key = wire;
      if (kind === 'project' && !tag && ids.has(id) && (r.deleted || validId(r.id))) key = `project:${ids.get(id)}`;
      else if (kind === 'session' && validId(tag) && (visible.has(id) || ids.has(ref.sessions?.[id]?.projectId))) visible.add(id);
      else if (!(['tag', 'category'].includes(kind) && !tag && (r.deleted || (labelOk(r.label) && hex(r.color))))) continue;
      const prev = records[key];
      // Deterministic equal-clock winner; tombstones take precedence on ties.
      if (!prev || r.at > prev.at || (r.at === prev.at && (Number(!!r.deleted) - Number(!!prev.deleted)
          || (JSON.stringify(r) > JSON.stringify(prev) ? 1 : -1)) > 0)) {
        records[key] = r;
        changed = true;
      }
    }
  }
  for (const [key, r] of Object.entries(records)) {
    if (key.startsWith('project:')) {
      const id = local.get(key.slice(8));
      if (id) onWire[`project:${id}`] = r;
    } else if (!key.startsWith('session:') || visible.has(key.split(':')[1])) onWire[key] = r;
  }
  if (Object.keys(onWire).length || own.tagRecords) own.tagRecords = onWire;
  return changed;
}
