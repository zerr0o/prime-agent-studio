// Every file of this PC has the same origin here. Chromium says "null", as for a blank page.
export const LOCAL_FILES = 'file://';
export const browserOrigin = (url) => url.protocol === 'file:' ? LOCAL_FILES : url.origin;
/** On a drive, never on a network share or a device; nor a shortcut, which Edge follows to one,
    even from what a file hides after a ":". */
export function isLocalFile(url) {
  if (url.protocol !== 'file:' || url.host || !/^\/[a-z]:\//i.test(url.pathname) || /%(?:2f|5c)/i.test(url.pathname)) return false;
  const path = url.pathname.slice(3).replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return !/:|\.lnk[\0- ./]*$/i.test(path);
}
// A path as Windows copies it, or an address, where only a stray % is a mistake.
function localAddress(text) {
  const url = new URL(/^file:/i.test(text) ? text.replace(/%(?![\da-f]{2})/gi, '%25') : `file:///${text.replace(/[%#?]/g, encodeURIComponent)}`);
  url.pathname = url.pathname.replace(/^\/[a-z]:/, (drive) => drive.toUpperCase()); // As Chromium writes it.
  return isLocalFile(url) ? url.href : '';
}

// Address entry only. Native requests and redirects still require absolute, authorized URLs.
export function normalizeBrowserAddress(value) {
  const text = typeof value === 'string' ? value.trim().replace(/^"(.*)"$/, '$1') : '';
  if (!text || text.length > 8192) return '';
  if (/^(?:file:|[a-z]:[\\/])/i.test(text)) {
    try { return localAddress(text); } catch { return ''; }
  }
  if (/[\s\\]/u.test(text)) return '';
  if (text === 'about:blank') return text;
  try {
    const explicit = /^https?:\/\//i.test(text);
    const authority = text.split(/[/?#]/, 1)[0];
    const hasPort = /:\d+$/.test(authority);
    if (!explicit && (!authority || /^(?:about|data|ftp|https?|javascript|mailto):/i.test(text))) return '';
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
