// What fingers and the keyboard of a phone or a tablet do to a page shown from the computer.
const AGAIN = 25;
const TEXT_MAX = 4096;
const TIMES_MAX = 200;
const FINGERS = { pointerdown: 'down', pointermove: 'move', pointerup: 'up', pointercancel: 'cancel' };
// In a field nothing is known about, so that deleting still says something.
const UNKNOWN = ' '.repeat(40);
const MODES = { email: 'email', url: 'url', tel: 'tel', number: 'decimal', search: 'search' };
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const count = (text) => [...letters.segment(text)].length;

/** Each event is said again until the computer answers for it: nothing typed is ever lost. */
export function createQueue(channel) {
  let last = 0;
  let waiting = [];
  let timer = 0;
  const say = () => {
    if (channel.readyState !== 'open' || channel.bufferedAmount > 65536) return;
    channel.send(JSON.stringify(waiting));
  };
  function stop() {
    clearInterval(timer);
    timer = 0;
  }
  return {
    push(...events) {
      if (channel.readyState !== 'open') return;
      waiting.push(...events.map((event) => [++last, event]));
      say();
      timer ||= setInterval(say, AGAIN);
    },
    done(number) {
      waiting = waiting.filter(([n]) => n > number);
      if (!waiting.length) stop();
    },
    stop,
  };
}

/** `point` turns a place on screen into one of the page; `may` tells whether the page is the user's. */
export function followFingers(frame, { point, may, refused, tapped, send, signal }) {
  const slots = new Map();
  const free = () => [...Array(10).keys()].find((f) => ![...slots.values()].includes(f));
  const event = (f, k, { clientX, clientY, timeStamp }) => ({ f, k, ...point(clientX, clientY), t: Math.round(timeStamp) });
  function giveUp(from) {
    for (const f of slots.values()) send(event(f, 'cancel', from));
    slots.clear();
  }
  function finger(pointer) {
    const { type, pointerId, target, button } = pointer;
    if (type === 'pointerdown') {
      if (target !== frame || button) return;
      pointer.preventDefault();
      // Two fingers move the canvas, everywhere on it.
      if (slots.size && frame.closest('.canvas')) return giveUp(pointer);
      if (!may()) return refused(point(pointer.clientX, pointer.clientY));
      const f = free();
      if (f === undefined) return;
      slots.set(pointerId, f);
      frame.setPointerCapture(pointerId);
    }
    const f = slots.get(pointerId);
    if (f === undefined) return;
    const said = event(f, FINGERS[type], pointer);
    if (type === 'pointerup') tapped(said);
    send(said);
    if (type === 'pointerup' || type === 'pointercancel') slots.delete(pointerId);
  }
  for (const type of Object.keys(FINGERS)) frame.addEventListener(type, finger, { signal });
  // Nothing of the interface answers to a finger that is on the page, nor takes the keyboard from it.
  for (const type of ['mousedown', 'contextmenu', 'touchstart'])
    frame.addEventListener(type, (event) => event.target === frame && event.cancelable && event.preventDefault(), {
      passive: false,
      signal,
    });
}

/**
 * The keyboard of the device writes in a field of this interface, invisible, that begins like the
 * one of the page: suggestions, corrections and capitals work as they do everywhere on the device.
 * What changes there is told to the page.
 */
export function createKeyboard(frame, { send, changed, signal }) {
  const make = (tag, more) => {
    const node = Object.assign(document.createElement(tag), more);
    node.className = 'browser-device-field';
    node.setAttribute('autocomplete', 'off');
    node.setAttribute('aria-hidden', 'true');
    node.tabIndex = -1;
    return node;
  };
  const text = make('textarea', { spellcheck: false });
  const secret = make('input', { type: 'password' });
  let node = text;
  let field = null;
  let known = '';
  let caret = 0;

  const key = (name, times = 1) => {
    for (; times > 0; times -= TIMES_MAX) send({ key: name, times: Math.min(times, TIMES_MAX) });
  };
  function moveTo(place) {
    const [from, to] = [Math.min(place, caret), Math.max(place, caret)];
    if (from !== to) key(place < caret ? 'ArrowLeft' : 'ArrowRight', count(known.slice(from, to)));
    caret = place;
  }
  /** Begins like the field of the page, whose cursor is where the user has just put it. */
  function begin(before) {
    node.value = known = before;
    caret = before.length;
    node.setSelectionRange(caret, caret);
  }
  function written() {
    const { value, selectionEnd } = node;
    // After the cursor, nothing changed.
    let end = 0;
    const most = Math.min(value.length - selectionEnd, known.length);
    while (end < most && known.at(-1 - end) === value.at(-1 - end)) end++;
    let start = 0;
    const least = Math.min(known.length, value.length) - end;
    while (start < least && known[start] === value[start]) start++;
    const [gone, come] = [known.slice(start, known.length - end), value.slice(start, value.length - end)];
    if (gone || come) moveTo(known.length - end);
    if (gone) key('Backspace', count(gone));
    come.split('\n').forEach((line, index) => {
      if (index) key('Enter');
      for (let at = 0; at < line.length; at += TEXT_MAX) send({ text: line.slice(at, at + TEXT_MAX) });
    });
    known = value;
    caret = value.length - end;
    if (!field && known.length < 9) begin(UNKNOWN);
  }
  function enter(event) {
    event.preventDefault();
    key('Enter');
    if (field?.multiline !== false) begin(`${known.slice(0, caret)}\n`);
  }
  function typed(event) {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    const { key: name } = event;
    const edge = { ArrowLeft: 0, Backspace: 0, ArrowRight: known.length, Delete: known.length }[name];
    if (name === 'Enter') enter(event);
    else if (edge === caret || ['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(name)) {
      event.preventDefault();
      key(name);
    }
  }
  for (const each of [text, secret]) {
    each.addEventListener('keydown', typed, { signal });
    each.addEventListener('keyup', (event) => event.stopPropagation(), { signal });
    each.addEventListener('beforeinput', (event) => /^insert(LineBreak|Paragraph)$/.test(event.inputType) && enter(event), { signal });
    each.addEventListener('input', written, { signal });
    for (const type of ['focus', 'blur']) each.addEventListener(type, () => changed(), { signal });
  }
  // The cursor moved by the keyboard itself, as by sliding on its space bar.
  document.addEventListener(
    'selectionchange',
    () => {
      const { value, selectionStart, selectionEnd } = node;
      if (document.activeElement === node && value === known && selectionStart === selectionEnd) moveTo(selectionEnd);
    },
    { signal },
  );
  return {
    get open() {
      return document.activeElement === node;
    },
    get node() {
      return node;
    },
    /** `next` is the field of the page that is being written in; without one, it is not known. */
    show(next = null) {
      const same = next && field && field.id === next.id;
      field = next;
      const { type = 'text', multiline = true, before = UNKNOWN } = next || {};
      node = type === 'password' ? secret : text;
      node.inputMode = MODES[type] || 'text';
      node.autocapitalize = MODES[type] ? 'none' : 'sentences';
      node.enterKeyHint = multiline ? 'enter' : type === 'search' ? 'search' : 'go';
      if (!node.isConnected) frame.append(node);
      (node === text ? secret : text).remove();
      if (!same || before !== known) begin(before);
      node.focus({ preventScroll: true });
    },
    /** The field of the page moved, or its text changed there. */
    update(next) {
      field = next;
    },
    hide() {
      node.blur();
    },
  };
}

/** A list, a date or a color: chosen with what the device has for it. */
export function choose(frame, field, { answer, signal }) {
  const { type, options, value, min, max, step } = field;
  const node = document.createElement(options ? 'select' : 'input');
  node.className = 'browser-device-field is-choice';
  if (options) {
    let group = null;
    options.forEach((option, index) => {
      if (option.group !== group?.label) {
        group = option.group ? node.appendChild(Object.assign(document.createElement('optgroup'), { label: option.group })) : null;
      }
      const { label, selected, disabled } = option;
      (group || node).append(Object.assign(new Option(label, index, selected, selected), { disabled: !!disabled }));
    });
  } else {
    node.type = type;
    for (const [name, limit] of Object.entries({ min, max, step })) if (limit) node.setAttribute(name, limit);
    node.value = value;
  }
  const first = node.value;
  let told = false;
  const tell = (chosen) => {
    if (told) return;
    told = true;
    node.remove();
    answer(chosen);
  };
  const done = () => tell(node.value === first ? null : options ? Number(node.value) : node.value);
  node.addEventListener('change', done, { signal });
  node.addEventListener('blur', done, { signal });
  frame.append(node);
  node.focus({ preventScroll: true });
  // Refused without a recent touch: it stays there, to be touched.
  try {
    node.showPicker();
  } catch {
    node.classList.add('is-shown');
  }
  return node;
}
