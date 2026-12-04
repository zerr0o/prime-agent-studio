import { t as tr, getLanguage } from './i18n.js';

export const QUOTA_REFRESH_MS = 5 * 60_000;
const links = new Map(), usage = new Map();
function cached(cache, key, ttl, force, load) {
  const hit = cache.get(key);
  if (hit && (hit.pending || (!force && Date.now() - hit.at < ttl))) return hit.promise;
  const next = { at: Date.now(), pending: true };
  next.promise = load().catch(() => null).finally(() => { next.pending = false; });
  cache.set(key, next);
  return next.promise;
}
export function quotaLink(api, provider) {
  return cached(links, provider, 30000, false, async () => {
    const link = await api(`/api/providers/codex-link?${new URLSearchParams({ provider })}`);
    return link?.linked === true && /^[a-f0-9]{64}$/.test(link.revision) ? link.revision : '';
  });
}
export function quotaUsage(api, provider, revision, force = false) {
  return cached(usage, `${provider}:${revision}`, QUOTA_REFRESH_MS, force, async () => {
    const result = await api(`/api/providers/codex-usage?${new URLSearchParams({ provider, revision })}`);
    return result?.provider === provider || result?.available === false ? result : null;
  });
}
const subscriptions = [['openai-codex', 'OpenAI'], ['anthropic', 'Claude']];
let reports = [], pending;
export function renderFooterQuotas(gauge) {
  if (!gauge) return;
  let slot = gauge.nextElementSibling;
  if (!slot?.classList.contains('composer-quotas')) {
    if (!reports.length) return;
    slot = document.createElement('span');
    slot.className = 'composer-quotas';
    gauge.after(slot);
  }
  const key = JSON.stringify([getLanguage(), reports]);
  if (slot._quotaKey === key) return;
  slot._quotaKey = key;
  slot.replaceChildren(...reports.map(([name, result]) => {
    const badge = document.createElement('span');
    const used = Math.round(Math.max(...[result.short, result.weekly].filter(validQuotaWindow).map((w) => w.usedPercent)));
    badge.className = 'composer-context-gauge';
    badge.dataset.level = used >= 95 ? 'danger' : used >= 80 ? 'warning' : 'normal';
    badge.textContent = `${name} ${used}%`;
    badge.title = `${name} · ${formatQuotaText(result)}`;
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', badge.title);
    return badge;
  }));
  slot.hidden = !reports.length;
}
export function refreshFooterQuotas(api, force = false) {
  return pending ??= Promise.all(subscriptions.map(async ([provider, name]) => {
    const revision = await quotaLink(api, provider);
    const result = revision && await quotaUsage(api, provider, revision, force);
    return validQuotaResult(result) ? [name, result] : null;
  })).then((rows) => { reports = rows.filter(Boolean); }).finally(() => { pending = null; });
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
    (validQuotaWindow(result.short) || validQuotaWindow(result.weekly))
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
  ]) {
    if (!validQuotaWindow(window)) continue;
    const reset =
      typeof window.resetAt === 'number' && Number.isFinite(window.resetAt)
        ? tr('ui.quota_reinitialisation', { date: quotaDate(window.resetAt) })
        : '';
    parts.push(tr(key, { used: window.usedPercent, remaining: window.remainingPercent, reset }));
  }
  if (!parts.length) return tr('ui.quota_indisponible');
  if (typeof result.fetchedAt === 'number' && Number.isFinite(result.fetchedAt)) {
    const time = quotaTime(result.fetchedAt);
    if (time) parts.push(tr('ui.quota_actualisee', { time }));
  }
  return parts.join('\n');
}
