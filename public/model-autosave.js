// One write lane for the configurator. Text drafts are snapshots; flush never rereads the DOM.
export function createModelAutosave(status, delay = 500) {
  let tail = Promise.resolve(true), timer, pending, sequence = 0;
  function write(work) {
    const turn = ++sequence;
    status('saving');
    const result = tail.then(work);
    tail = result.then(() => {
      if (turn === sequence) status('saved');
      return true;
    }, (error) => {
      status('error', error);
      return false;
    });
    return result;
  }
  function flush() {
    clearTimeout(timer);
    if (pending) { const work = pending; pending = null; write(work); }
    return tail;
  }
  function schedule(work, delayed = false) {
    clearTimeout(timer);
    pending = work;
    ++sequence;
    if (!work) { status('invalid'); return; }
    if (!delayed) return flush();
    status('saving');
    timer = setTimeout(flush, delay);
  }
  return { write, schedule, flush };
}

// Constraints shared across fields cannot be expressed as HTML attributes.
export function customFieldError(body, providers) {
  const { provider, id, name, credentialEnv, baseUrl, contextWindow, maxTokens } = body;
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(provider) || ['constructor', 'prototype'].includes(provider)) return 'provider';
  if (!id || /[\s\x00-\x1f\x7f]/u.test(id)) return 'id';
  if (!name || /[\x00-\x1f\x7f]/.test(name)) return 'name';
  if (credentialEnv ? !/^[A-Z][A-Z0-9_]{1,127}$/.test(credentialEnv) : !providers.includes(provider)) return 'credential';
  try {
    const url = new URL(baseUrl), host = url.hostname.replace(/\.$/, '');
    const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host.startsWith('127.');
    if (/[\x00-\x20\x7f]/.test(baseUrl) || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) return 'url';
  } catch { return 'url'; }
  if (maxTokens > contextWindow) return 'output';
  return '';
}
