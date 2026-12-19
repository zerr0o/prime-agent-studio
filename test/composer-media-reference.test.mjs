import test from 'node:test';
import assert from 'node:assert/strict';

// Modules first, inert document second: public/i18n.js bootstraps a real page
// when it sees a document at import time. The capsule mirror needs
// getComputedStyle, which exists only in a browser, so these tests exercise the
// text model, the retained caret and the token scan; the painted layer is
// covered by scripts/test-composer-capsule-ui.mjs.
const { capsuleRanges, createComposer, mediaReferenceText } = await import('../public/composer.js');
const { isFileReference } = await import('../public/file-links.js');
globalThis.document = { activeElement: null, getElementById: () => null };

// Minimal textarea, faithful on the one behaviour the insertion relies on:
// assigning `value` collapses the caret to the end of the field (HTML spec),
// while a selection set by the user survives until something else moves it.
function field(value = '') {
  const node = {
    selectionStart: value.length,
    selectionEnd: value.length,
    disabled: false,
    readOnly: false,
    inputs: 0,
    addEventListener() {},
    removeEventListener() {},
    focus() {
      globalThis.document.activeElement = node;
    },
    setSelectionRange(start, end) {
      node.selectionStart = start;
      node.selectionEnd = end;
    },
    dispatchEvent(event) {
      if (event.type === 'input') node.inputs++;
      return true;
    },
  };
  let text = value;
  Object.defineProperty(node, 'value', {
    get: () => text,
    set(next) {
      text = String(next);
      node.selectionStart = node.selectionEnd = text.length;
    },
  });
  return node;
}

test('a gallery item becomes the most useful reference its origin allows', () => {
  const inProject = { path: 'media/capture.png', cwd: 'E:\\projects\\studio', name: 'capture.png' };
  // Same project: the relative path, as a code span. public/file-links.js turns
  // exactly this form back into a clickable file link in the sent message.
  assert.equal(mediaReferenceText(inProject, { cwd: 'E:\\projects\\studio' }), '`media/capture.png`');
  assert.equal(mediaReferenceText(inProject, { cwd: 'E:\\projects\\studio\\' }), '`media/capture.png`');
  assert.ok(isFileReference('media/capture.png'));
  // Another project (media panel pinned elsewhere): a relative path would
  // resolve nowhere there, so the capsule carries the absolute path, with one
  // single separator family.
  assert.equal(
    mediaReferenceText(inProject, { cwd: 'E:\\projects\\other' }),
    '`E:\\projects\\studio\\media\\capture.png`',
  );
  assert.equal(
    mediaReferenceText({ path: 'docs/a.md', cwd: '/srv/app' }, { cwd: '/srv/other' }),
    '`/srv/app/docs/a.md`',
  );
  // An already rooted path is never joined again.
  assert.equal(
    mediaReferenceText({ path: 'D:\\shared\\clip.webm', cwd: 'E:\\projects\\studio' }, { cwd: 'E:\\x' }),
    '`D:\\shared\\clip.webm`',
  );
  // No target cwd known: the item keeps the reference the conversation used.
  assert.equal(mediaReferenceText(inProject), '`media/capture.png`');
  // A backtick inside the path would break the span: stay readable instead.
  assert.equal(mediaReferenceText({ path: 'media/we`ird.png' }), 'media/we`ird.png');
});

test('web items and attachments say what they are instead of faking a path', () => {
  // Web item: no project path, no cwd, but a URL anyone can open.
  assert.equal(
    mediaReferenceText({ url: 'https://example.com/shot.png', name: 'shot.png' }),
    '[https://example.com/shot.png]',
  );
  assert.equal(
    mediaReferenceText({ url: null, downloadUrl: 'http://cdn.example.com/a.pdf' }),
    '[http://cdn.example.com/a.pdf]',
  );
  // Studio's own routes are reachable by this browser only, never by a reader:
  // the attachment mention wins over a useless local URL.
  assert.equal(
    mediaReferenceText({ url: '/api/files/abc', name: 'rapport.pdf', origin: 'attachment' }),
    mediaReferenceText({ name: 'rapport.pdf' }),
  );
  assert.equal(
    mediaReferenceText({ url: 'http://127.0.0.1:4310/api/files/abc', name: 'rapport.pdf' }),
    mediaReferenceText({ name: 'rapport.pdf' }),
  );
  // An attachment is a bracketed mention: never a code span, because a link to
  // a file nobody can open is worse than no link at all.
  const mention = mediaReferenceText({ name: 'capture.png', origin: 'attachment' });
  assert.match(mention, /^\[.+capture\.png\]$/);
  assert.ok(!mention.includes('`'));
  // Inline image bytes are not a reference either.
  assert.equal(
    mediaReferenceText({ url: 'data:image/png;base64,AAAA', downloadName: 'collée.png' }),
    mediaReferenceText({ name: 'collée.png' }),
  );
  // A capsule always stays on one line.
  assert.equal(mediaReferenceText({ name: 'deux\nlignes .png' }).includes('\n'), false);
  // Nothing usable: no capsule, so the caller refuses the insertion.
  for (const item of [null, undefined, 'media/a.png', {}, { path: '  ' }, { url: 'mailto:a@b.c' }])
    assert.equal(mediaReferenceText(item), '');
});

test('the composer paints a capsule exactly where a reference token stands', () => {
  const ranges = (text) => capsuleRanges(text).map(({ start, end }) => text.slice(start, end));
  assert.deepEqual(ranges('voici `media/capture.png` et la suite'), ['`media/capture.png`']);
  assert.deepEqual(ranges('[Fichier joint : capture.png] regarde'), ['[Fichier joint : capture.png]']);
  assert.deepEqual(ranges('source https://example.com/a.png ok'), ['https://example.com/a.png']);
  // Several references in one draft, in document order.
  assert.deepEqual(ranges('`a/b.png` puis [x : y.pdf] puis `c/d.md`'), [
    '`a/b.png`',
    '[x : y.pdf]',
    '`c/d.md`',
  ]);
  // Ordinary code spans stay ordinary: the composer only promises a capsule
  // where the transcript makes a file link.
  assert.deepEqual(ranges('lance `npm test` puis `--force`'), []);
  // A Markdown link is a link, not a reference token.
  assert.deepEqual(ranges('[capture](media/capture.png)'), []);
  assert.deepEqual(ranges(''), []);
  assert.deepEqual(ranges('rien à signaler'), []);
});

test('an inserted capsule lands at the retained caret and loses no text', () => {
  const textarea = field('regarde ce rendu');
  const scope = createComposer(() => textarea);
  // The user placed the caret after 'regarde ', then clicked a tile: the field
  // lost the focus but kept that caret, and that is the insertion point.
  textarea.focus();
  textarea.setSelectionRange(8, 8);
  globalThis.document.activeElement = null;
  assert.equal(scope.insertReference({ path: 'media/capture.png' }), true);
  assert.equal(textarea.value, 'regarde `media/capture.png` ce rendu');
  // Caret after the capsule and its separator, ready for the next word.
  assert.equal(textarea.selectionStart, 'regarde `media/capture.png` '.length);
  assert.equal(textarea.selectionEnd, textarea.selectionStart);
  // Exactly one input event: the host saves this pane's draft and resizes it.
  assert.equal(textarea.inputs, 1);
  assert.equal(globalThis.document.activeElement, textarea);
  // A second reference follows the caret the insertion left behind.
  globalThis.document.activeElement = null;
  scope.insertReference({ name: 'notes.pdf', origin: 'attachment' });
  assert.match(textarea.value, /^regarde `media\/capture\.png` \[[^\]]*notes\.pdf\] ce rendu$/);
  assert.equal(textarea.inputs, 2);
});

test('insertion never replaces a selection, a command prefix or another pane', () => {
  // A forgotten selection is text too: the capsule is spliced at its start and
  // nothing is deleted.
  const selected = field('garde tout ce texte');
  selected.setSelectionRange(6, 19);
  const scope = createComposer(() => selected);
  scope.insertReference({ path: 'a/b.png' }, { focus: false });
  assert.equal(selected.value, 'garde `a/b.png` tout ce texte');

  // Separators: never two spaces, never a glued word.
  const spaced = field('fin ');
  createComposer(() => spaced).insertReference({ path: 'a/b.png' }, { focus: false });
  assert.equal(spaced.value, 'fin `a/b.png` ');
  const empty = field('');
  createComposer(() => empty).insertReference({ path: 'a/b.png' }, { focus: false });
  assert.equal(empty.value, '`a/b.png` ');

  // A restored draft the user never touched takes the capsule at the end, never
  // before the text: writing `value` left the caret there.
  const restored = field('');
  const restoredScope = createComposer(() => restored);
  restoredScope.setComposerText('brouillon restauré');
  restoredScope.insertReference({ path: 'a/b.png' }, { focus: false });
  assert.equal(restored.value, 'brouillon restauré `a/b.png` ');

  // The command chip keeps its own serialization: the capsule belongs to the
  // argument text, and the sent message carries both, once.
  const withCommand = field('corrige');
  const commandScope = createComposer(() => withCommand);
  commandScope.selectComposerCommand({ name: 'skill:review', source: 'skill' }, 'corrige');
  commandScope.insertReference({ path: 'media/capture.png' }, { focus: false });
  assert.equal(commandScope.composerText(), '/skill:review corrige `media/capture.png` ');
  assert.equal(withCommand.value, 'corrige `media/capture.png` ');

  // Pane ownership: each scope writes to its own field only.
  const a = field('pane A'),
    b = field('pane B');
  const scopeA = createComposer(() => a),
    scopeB = createComposer(() => b);
  scopeA.insertReference({ path: 'a/b.png' }, { focus: false });
  assert.equal(b.value, 'pane B');
  assert.equal(b.inputs, 0);
  scopeB.insertReference({ path: 'c/d.png' }, { focus: false });
  assert.equal(a.value, 'pane A `a/b.png` ');
  assert.equal(b.value, 'pane B `c/d.png` ');
});

test('a composer that cannot take a reference says so instead of losing it', () => {
  const sending = field('texte en vol');
  sending.readOnly = true;
  const scope = createComposer(() => sending);
  assert.equal(scope.insertReference({ path: 'a/b.png' }), false);
  assert.equal(sending.value, 'texte en vol');
  assert.equal(sending.inputs, 0);

  const disabled = field('hors ligne');
  disabled.disabled = true;
  assert.equal(createComposer(() => disabled).insertReference({ path: 'a/b.png' }), false);
  assert.equal(disabled.value, 'hors ligne');

  // No usable reference, and no field at all: both refused, nothing thrown.
  const open = field('prêt');
  assert.equal(createComposer(() => open).insertReference({}), false);
  assert.equal(open.value, 'prêt');
  assert.equal(createComposer(() => null).insertReference({ path: 'a/b.png' }), false);
});
