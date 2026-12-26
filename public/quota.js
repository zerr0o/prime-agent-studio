import { t as tr, getLanguage } from './i18n.js';

// Upstream itself moves about once a minute (the Codex CLI polls its usage
// endpoint on that cadence), so the client holds a snapshot for one minute; the
// server keeps the anti-spam floor for forced reads.
export const QUOTA_REFRESH_MS = 60_000;
// A failed or unavailable read must not freeze the display for a whole refresh
// interval; it retries soon instead.
const QUOTA_RETRY_MS = 30_000;
// While reads keep failing the last known value stays visible with its own
// timestamp, then leaves rather than ageing into fiction.
const QUOTA_STALE_MS = 15 * 60_000;
const links = new Map(), usage = new Map();
// Freshness follows the data, not the request: a snapshot the server served from
// its own cache is already old, so the client TTL starts at its fetchedAt.
function dataAt(value, ttl) {
  const now = Date.now();
  const fetchedAt = value && typeof value === 'object' ? value.fetchedAt : undefined;
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) return now;
  return Math.min(now, Math.max(now - ttl, fetchedAt));
}
const unusable = (value) => value === null || value === undefined || value.available === false;
function cached(cache, key, ttl, force, load) {
  const hit = cache.get(key);
  if (hit && (hit.pending || (!force && Date.now() - hit.at < hit.ttl))) return hit.promise;
  const next = { at: Date.now(), ttl, pending: true };
  next.promise = load()
    .catch(() => null)
    .then((value) => {
      next.at = dataAt(value, ttl);
      next.ttl = unusable(value) ? Math.min(ttl, QUOTA_RETRY_MS) : ttl;
      return value;
    })
    .finally(() => { next.pending = false; });
  cache.set(key, next);
  return next.promise;
}
export function quotaLink(api, provider, force = false) {
  return cached(links, provider, 30000, force, async () => {
    const link = await api(`/api/providers/codex-link?${new URLSearchParams({ provider })}`);
    return link?.linked === true && /^[a-f0-9]{64}$/.test(link.revision) ? link.revision : '';
  });
}
export function quotaUsage(api, provider, revision, force = false) {
  return cached(usage, `${provider}:${revision}`, QUOTA_REFRESH_MS, force, async () => {
    const read = async (current) => {
      // fresh=1 lets a forced read pierce the shared server cache, which keeps
      // its own floor: the quota stays current without hammering the provider.
      const params = new URLSearchParams({ provider, revision: current });
      if (force) params.set('fresh', '1');
      const result = await api(`/api/providers/codex-usage?${params}`);
      return result?.provider === provider || result?.available === false ? result : null;
    };
    try {
      return await read(revision);
    } catch (error) {
      // 409: refreshing the OAuth token rewrote the credential after the linkage
      // was read. Re-read the linkage once and retry, so the quota always
      // belongs to the account the server holds now; accounts never mix.
      if (error?.status !== 409) throw error;
      const current = await quotaLink(api, provider, true);
      if (!current || current === revision) throw error;
      // Do not cache a response from the new account under the old revision.
      usage.delete(`${provider}:${revision}`);
      return cached(usage, `${provider}:${current}`, QUOTA_REFRESH_MS, force, () => read(current));
    }
  });
}
const subscriptions = [['openai-codex', 'Codex'], ['anthropic', 'Claude']];
// provider -> { entry: [name, result], revision }. Keeping the last good read per
// provider stops one failed poll from blanking the footer.
const footer = new Map();
let reports = [], pending = null, pendingForce = false;
const quotaWindows = (result) =>
  [result.short, result.weekly, ...(Array.isArray(result.scoped) ? result.scoped : [])].filter(validQuotaWindow);
// Upstream names every window: a duration for the fixed ones (windowSeconds, so a
// 30-day plan window never reads as a week) and a model display name for the
// scoped ones. A window upstream leaves unnamed stays unlabelled.
export function windowLabel(window) {
  if (typeof window.label === 'string' && window.label.trim()) return window.label.trim();
  const seconds = window.windowSeconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const hours = seconds < 48 * 60 * 60;
  const value = Math.round(hours ? seconds / 3600 : seconds / 86400);
  try {
    return new Intl.NumberFormat(getLanguage() === 'en' ? 'en-US' : 'fr-FR', {
      style: 'unit',
      unit: hours ? 'hour' : 'day',
      unitDisplay: 'narrow',
    }).format(value);
  } catch {
    return `${value}${hours ? 'h' : 'd'}`;
  }
}
export function quotaLevel(used) {
  return used >= 95 ? 'danger' : used >= 80 ? 'warning' : 'normal';
}
function quotaSegment(window) {
  const label = windowLabel(window);
  return `${label ? `${label} ` : ''}${Math.round(window.usedPercent)}%`;
}
export function renderFooterQuotas(gauge) {
  if (!gauge) return;
  let slot = gauge.parentElement.nextElementSibling;
  if (!slot?.classList.contains('composer-quotas')) {
    if (!reports.length) return;
    slot = document.createElement('span');
    slot.className = 'composer-quotas';
    gauge.parentElement.after(slot);
  }
  const key = JSON.stringify([getLanguage(), reports]);
  if (slot._quotaKey === key) return;
  slot._quotaKey = key;
  slot.replaceChildren(...reports.map(([name, result]) => {
    const badge = document.createElement('span');
    const windows = quotaWindows(result);
    badge.className = 'composer-context-gauge';
    const provider = document.createElement('strong');
    provider.textContent = `${name} `;
    badge.replaceChildren(provider, ...windows.map((window, index) => {
      const segment = document.createElement('span');
      const used = Math.round(window.usedPercent);
      segment.dataset.level = quotaLevel(used);
      segment.textContent = `${index ? ' · ' : ''}${quotaSegment(window)}`;
      return segment;
    }));
    badge.title = `${name} · ${formatQuotaText(result)}`;
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', badge.title);
    return badge;
  }));
  slot.hidden = !reports.length;
}
async function collectFooterQuotas(api, force) {
  await Promise.all(
    subscriptions.map(async ([provider, name]) => {
      // Forcing re-reads the linkage too: a token refresh changes the credential
      // revision, and a stale one would keep reading another account's key.
      const revision = await quotaLink(api, provider, force);
      const result = revision ? await quotaUsage(api, provider, revision, force) : null;
      // The read may have repaired a 409 linkage: record the revision in force
      // now (cached, no extra request) so a kept value never outlives its account.
      const current = revision ? await quotaLink(api, provider) : revision;
      const previous = footer.get(provider);
      if (validQuotaResult(result)) footer.set(provider, { entry: [name, result], revision: current });
      // An unlinked provider, a changed account or an aged-out value leaves the
      // footer; only a recent read of the same credential may stay on screen.
      else if (
        !revision ||
        previous?.revision !== current ||
        Date.now() - (previous.entry[1].fetchedAt ?? 0) >= QUOTA_STALE_MS
      )
        footer.delete(provider);
    }),
  );
  reports = subscriptions.map(([provider]) => footer.get(provider)?.entry).filter(Boolean);
}
export function refreshFooterQuotas(api, force = false) {
  if (pending && (!force || pendingForce)) return pending;
  // A forced refresh never inherits a plain read that may have been served from a
  // cache: it waits for that read, then reads again with force.
  const task = Promise.resolve(pending)
    .catch(() => {})
    .then(() => collectFooterQuotas(api, force))
    .finally(() => {
      if (pending === task) {
        pending = null;
        pendingForce = false;
      }
    });
  pending = task;
  pendingForce = force;
  return task;
}
function quotaDate(value) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return '';
  const locale = getLanguage() === 'en' ? 'en-US' : 'fr-FR';
  try {
    return time.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return time.toLocaleString();
  }
}
function quotaTime(value) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return '';
  const locale = getLanguage() === 'en' ? 'en-US' : 'fr-FR';
  try {
    return time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}
export function validQuotaWindow(window) {
  return (
    window &&
    typeof window.usedPercent === 'number' &&
    Number.isFinite(window.usedPercent) &&
    typeof window.remainingPercent === 'number' &&
    Number.isFinite(window.remainingPercent)
  );
}
export function validQuotaResult(result) {
  return (
    result &&
    result.available === true &&
    (validQuotaWindow(result.short) ||
      validQuotaWindow(result.weekly) ||
      (Array.isArray(result.scoped) && result.scoped.some(validQuotaWindow)))
  );
}
export function formatQuotaText(result) {
  if (!validQuotaResult(result)) return tr('ui.quota_indisponible');
  const parts = [];
  if (typeof result.plan === 'string' && result.plan)
    parts.push(tr('ui.quota_plan', { plan: result.plan }));
  for (const [window, key] of [
    [result.short, 'ui.quota_courte'],
    [result.weekly, 'ui.quota_hebdo'],
    ...(Array.isArray(result.scoped) ? result.scoped.map((window) => [window, 'ui.quota_fenetre']) : []),
  ]) {
    const label = typeof window?.label === 'string' ? window.label.trim() : '';
    // A model-scoped window is only meaningful with the name upstream gave it:
    // without that name it could not be attributed, so it stays out.
    if (!validQuotaWindow(window) || (key === 'ui.quota_fenetre' && !label)) continue;
    const reset =
      typeof window.resetAt === 'number' && Number.isFinite(window.resetAt)
        ? tr('ui.quota_reinitialisation', { date: quotaDate(window.resetAt) })
        : '';
    const params = { used: window.usedPercent, remaining: window.remainingPercent, reset, label };
    const text = tr(key, params);
    // Missing generic template: keep the upstream label on the weekly wording
    // instead of printing a translation key.
    parts.push(text === key ? `${label} — ${tr('ui.quota_hebdo', params)}` : text);
  }
  if (!parts.length) return tr('ui.quota_indisponible');
  if (typeof result.fetchedAt === 'number' && Number.isFinite(result.fetchedAt)) {
    const time = quotaTime(result.fetchedAt);
    if (time) parts.push(tr('ui.quota_actualisee', { time }));
  }
  return parts.join('\n');
}
