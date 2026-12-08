// Address entry only. Native requests and redirects still require absolute, authorized URLs.
export function normalizeBrowserAddress(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 8192 || /[\s\\]/u.test(text)) return '';
  if (text === 'about:blank') return text;
  try {
    const explicit = /^https?:\/\//i.test(text);
    const authority = text.split(/[/?#]/, 1)[0];
    const hasPort = /:\d+$/.test(authority);
    if (!explicit && (!authority || /^(?:about|data|file|ftp|https?|javascript|mailto):/i.test(text))) return '';
    const url = new URL(explicit ? text : `http://${text}`);
    if (url.username || url.password) return '';
    if (!explicit) {
      const host = url.hostname.replace(/\.$/, '');
      const ip = /^\d+\.\d+\.\d+\.\d+$/.test(host);
      const local = host === 'localhost' || host === '[::1]' || /\.(?:localhost|local)$/.test(host) ||
        ip && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(host);
      if (!host || (!local && !hasPort && !authority.includes('.') && !authority.startsWith('['))) return '';
      if (!host.startsWith('[') && !host.split('.').every(label => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(label))) return '';
      if (!local && !hasPort) url.protocol = 'https:';
    }
    return url.href;
  } catch { return ''; }
}
