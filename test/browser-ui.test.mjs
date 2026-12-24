import test from 'node:test';
import assert from 'node:assert/strict';
import { browserReference, chooseBrowserOwners } from '../public/browser.js';
import { createComposer } from '../public/composer.js';

test('reference chips serialize once, with existing draft text and no command semantics', () => {
  const textarea = {value:'corrige le CSS',dispatchEvent(){}}, scope = createComposer(() => textarea);
  const ref = browserReference({ref:'e12',role:'button',name:'Créer mon compte'},'http://localhost/inscription');
  scope.selectComposerCommand(ref); scope.selectComposerCommand(ref);
  assert.equal(scope.composerText(),'[élément e12 · button « Créer mon compte » · http://localhost/inscription] corrige le CSS');
  assert.equal(scope.leadingCommand(),'');
  textarea.value='/review /skill:css corrige';
  assert.equal(scope.composerText(),'/review /skill:css [élément e12 · button « Créer mon compte » · http://localhost/inscription] corrige','a command still opens the message');
  scope.setComposerText(''); assert.equal(scope.composerText(),'');
});

test('a conversation keeps one visible owner until moved or hidden', () => {
  const a = {id:'browser', sessionId:'A'}, b = {id:'tool:browser:2', sessionId:'A'};
  const original = chooseBrowserOwners([a,b]);
  assert.deepEqual([...original], [['A',a.id]]);
  assert.deepEqual(chooseBrowserOwners([b,a],original),original);
  const moved = chooseBrowserOwners([a,b],original,b);
  assert.deepEqual([...moved], [['A',b.id]]);
  assert.deepEqual(chooseBrowserOwners([a],moved),original);
  const following = chooseBrowserOwners([{...a,sessionId:'B'},b],moved);
  assert.equal(following.get('A'),b.id); assert.equal(following.get('B'),a.id);
  // Out of sight, a panel gives way to the one that is shown, and takes its page back later.
  assert.deepEqual(chooseBrowserOwners([a,{...b,away:true}],moved),original);
  assert.deepEqual(chooseBrowserOwners([b,{...a,away:true}],original),moved);
  assert.deepEqual([...chooseBrowserOwners([{...b,away:true}],moved)],[['A',b.id]]);
});
