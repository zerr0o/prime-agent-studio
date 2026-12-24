// End-to-end budgets, including caller admission, tab queue and the response over IPC.
export function browserToolDeadline(action) {
  switch (action.replace(/^browser_/, '')) {
    case 'open': case 'navigate': case 'tab_new': return 20000;
    case 'snapshot': return 15000;
    default: return 10000;
  }
}

// The native protocol is closed: never treat arbitrary page text as a command error.
const nativeKeys = new Map(Object.entries({
  host:'browser.nativeHost', invalid:'browser.nativeInvalid', denied:'browser.nativeDenied',
  limit:'browser.nativeLimit', stale:'browser.nativeStale', timeout:'browser.operationTimeout',
  hidden:'browser.paneRequired', capture_size:'browser.captureSize', capture_busy:'browser.captureBusy',
}));
export const nativeBrowserErrorKey = code => nativeKeys.get(code);
const operationKeys = new Set([...nativeKeys.values(), 'browser.operationCancelled', 'browser.userHasControl', 'browser.fileUnavailable']);

// Only classify browser operation errors, never website text or arbitrary timeout substrings.
export function browserOperationErrorKey(error) {
  if (operationKeys.has(error?.code)) return error.code;
  const key = nativeBrowserErrorKey(error?.nativeCode);
  if (key) return key;
  if (error?.name === 'TimeoutError' ||
      (error?.name === 'AbortError' && error.cause?.name === 'TimeoutError') ||
      error?.message === 'Navigation failed: net::ERR_TIMED_OUT.') return 'browser.operationTimeout';
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR' ||
      /^(?:This|The) operation was aborted\.?$/.test(error?.message) ||
      error?.message === 'Navigation failed: net::ERR_ABORTED.') return 'browser.operationCancelled';
}
