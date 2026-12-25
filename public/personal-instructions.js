import { t as tr, bindText, translateKnown } from './i18n.js';

const SAVE_DELAY = 900;
// Same measure as the skills: about 2.5 characters per token, rounded.
const tokens = (text) => Math.round(text.length / 25) * 10;

/** The rules of the user for all projects. Saved while typing, never lost on a conflict. */
export function createPersonalInstructions({ api, getContext, getElement = null }) {
  const $ = (id) => (getElement ? getElement(id) : document.getElementById(id));
  const field = $('personal-instructions'),
    reload = $('personal-instructions-reload');
  let saved = null,
    timer,
    busy = false,
    conflict = false;

  const status = (text) => bindText($('personal-instructions-status'), text);
  function error(message = '') {
    bindText($('personal-instructions-error'), () => translateKnown(message));
    $('personal-instructions-error').hidden = !message;
    reload.hidden = !conflict;
  }
  function show(result) {
    saved = result;
    conflict = false;
    error();
    status(() =>
      result.text
        ? tr('instructions.saved', {
            value1: tokens(result.text).toLocaleString(document.documentElement.lang),
          })
        : tr('instructions.empty'),
    );
    const { count = 0, path = '' } = result.aside || {};
    $('personal-instructions-aside').hidden = !count;
    bindText($('personal-instructions-aside'), () => tr('count.asideMemories', { count, value1: path }));
  }
  const edited = () => saved && field.value.trim() !== saved.text;

  async function save() {
    clearTimeout(timer);
    if (busy || conflict || !edited() || getContext().readOnly) return;
    busy = true;
    status(() => tr('common.saving'));
    try {
      show(
        await api('/api/personal-instructions', {
          method: 'POST',
          body: { text: field.value, revision: saved.revision },
        }),
      );
    } catch (failure) {
      conflict = failure.status === 409;
      status(() => tr('ui.modification_non_enregistree'));
      error(failure.message);
    } finally {
      busy = false;
    }
    // Typed while the previous text was on its way.
    if (edited() && !conflict && $('personal-instructions-error').hidden)
      timer = setTimeout(save, SAVE_DELAY);
  }
  async function refresh({ discard = false } = {}) {
    if (busy || (edited() && !discard)) return;
    try {
      const result = await api('/api/personal-instructions');
      if (edited() && !discard) return;
      show(result);
      field.value = result.text;
      field.disabled = getContext().readOnly;
    } catch (failure) {
      field.disabled = true;
      error(failure.message);
    }
  }
  field.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY);
  };
  field.onblur = () => void save();
  reload.onclick = () => void refresh({ discard: true });
  return { refresh };
}
