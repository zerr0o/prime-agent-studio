import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventProjection } from '../lib/agent.mjs';
import { announcedGoal, goalText, publicGoal, savedGoal } from '../lib/goal.mjs';
import { goalCommand, goalNotice, isPendingGoal } from '../public/goal-command.js';
import { describeGoal, goalDuration } from '../public/goal.js';
import { conversationGoal } from '../public/project-navigation.js';

const native = (extra = {}) => ({
  active: true,
  status: 'active',
  goalId: 'g1',
  objective: 'Ship it',
  tokensUsed: 10,
  timeUsedSeconds: 61,
  continuationsUsed: 2,
  updatedAt: 1000,
  ...extra,
});
const entry = (data) => ({ type: 'custom', customType: 'thread_goal_state', data });

test('one reading of /goal: control words, budgets and free objectives', () => {
  for (const text of ['/goal', '/goal status', ' /goal STATUS '])
    assert.deepEqual(goalCommand(text), { action: 'status' });
  for (const text of ['/goal clear', '/goal stop']) assert.deepEqual(goalCommand(text), { action: 'clear' });
  assert.deepEqual(goalCommand('/goal pause'), { action: 'pause' });
  assert.deepEqual(goalCommand('/goal resume'), { action: 'resume' });
  // Free text is an objective, even when it looks like an order: the UI asks before replacing.
  assert.deepEqual(goalCommand('/goal stop le goal'), { action: 'start', objective: 'stop le goal' });
  assert.deepEqual(goalCommand('/goal --budget 200 Ship\nit'), { action: 'start', objective: 'Ship\nit' });
  for (const text of ['/goals', 'the /goal', '', null]) assert.equal(goalCommand(text), null);
  assert.equal(goalText('/goal a\v- b'), '/goal a\n- b', 'saved by a Studio before 6');
});

test('public goals expose a closed shape and name why a goal waits', () => {
  assert.deepEqual(publicGoal(native({ secret: 'no' })), {
    id: 'g1',
    objective: 'Ship it',
    status: 'active',
    seconds: 61,
    continuations: 2,
    at: 1000,
  });
  assert.equal(publicGoal(native({ status: 'paused', lastReason: 'studio:idle' })).idle, true);
  assert.equal('idle' in publicGoal(native({ status: 'paused', lastReason: 'Paused by user' })), false);
  assert.equal(publicGoal(native({ status: 'error', lastError: 'boom' })).error, 'boom');
  for (const value of [
    null,
    {},
    native({ status: 'idle' }),
    native({ status: 'future' }),
    native({ objective: ' ' }),
  ])
    assert.equal(publicGoal(value), null);
});

test('a saved goal never reads as running, and a reached one leaves with the next message', () => {
  assert.equal(savedGoal([]), null);
  const left = savedGoal([entry(native({ tokenBudget: 5000 }))]);
  assert.deepEqual([left.status, left.interrupted, left.budget], ['paused', true, 5000]);
  assert.equal('interrupted' in announcedGoal('/goal resume', left), false);
  assert.equal(savedGoal([entry(native()), entry(native({ status: 'idle', objective: undefined }))]), null);
  const reached = [
    entry(native({ status: 'complete' })),
    { type: 'message', message: { role: 'assistant' } },
  ];
  assert.equal(savedGoal(reached).status, 'complete');
  assert.equal(savedGoal([...reached, { type: 'message', message: { role: 'user' } }]), null);
});

test('a saved goal tells that it was paused because the agent only talked', () => {
  const message = (value) => ({ type: 'message', message: value });
  const notice = { type: 'custom_message', customType: 'goal_context', details: { kind: 'continuation' } };
  const talk = message({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
  const act = message({ role: 'assistant', content: [{ type: 'toolCall', name: 'ipython' }] });
  const command = { type: 'custom_message', customType: 'session_slash_command', content: '/goal Ship it' };
  const answer = { ...command, customType: 'session_slash_command_result', content: 'Goal active' };
  // The first notice is the start that the user asked for.
  const start = [message({ role: 'user', content: 'Hello' }), command, answer, notice, talk];
  const paused = entry(native({ status: 'paused' }));
  const idle = (...said) => savedGoal([...start, ...said, paused]).idle;
  assert.equal(idle(notice, talk, notice, talk, notice, talk), true);
  assert.equal(idle(notice, talk, notice, talk), true, 'paused before the third one began');
  assert.equal(idle(notice, talk), undefined);
  assert.equal(idle(notice, talk, notice, act, notice, talk), undefined);
  const byUser = { ...command, content: '/goal pause' };
  assert.equal(idle(notice, talk, notice, talk, byUser, answer), undefined);
  const later = [...start, notice, talk, notice, talk, paused, message({ role: 'user', content: 'Why?' })];
  assert.equal(savedGoal(later).idle, true, 'the reason stays');
});

test('a starting run announces the goal its message asks for', () => {
  const saved = {
    id: 'g1',
    objective: 'Ship it',
    status: 'paused',
    idle: true,
    seconds: 5,
    continuations: 3,
    at: 1,
  };
  assert.equal(announcedGoal('hello', null), null);
  assert.equal(announcedGoal('hello', saved), saved);
  assert.equal(announcedGoal('hello', { ...saved, status: 'complete' }), null);
  assert.equal(announcedGoal('/goal clear', saved), null);
  assert.deepEqual(announcedGoal('/goal resume', saved, 9), {
    id: 'g1',
    objective: 'Ship it',
    status: 'active',
    seconds: 5,
    continuations: 3,
    at: 9,
  });
  assert.deepEqual(announcedGoal('/goal New one', saved, 9), {
    id: '',
    objective: 'New one',
    status: 'active',
    seconds: 0,
    continuations: 0,
    at: 9,
  });
});

test('live goal events follow real changes, not every accounting update', () => {
  const project = createEventProjection();
  const send = (goal) => project({ type: 'goal_update', goal });
  const [first] = send(native());
  assert.equal(first.kind, 'goal');
  assert.equal(first.goal.status, 'active');
  assert.ok(first.goal.at > 1000, 'dated by this machine, now');
  assert.deepEqual(send(native({ tokensUsed: 900, timeUsedSeconds: 95 })), []);
  assert.equal(send(native({ continuationsUsed: 3 }))[0].goal.continuations, 3);
  const [failed] = send(native({ status: 'error', lastError: 'Bearer abcdefghijklmnop refused' }));
  assert.doesNotMatch(failed.goal.error, /abcdefghijklmnop/);
  assert.deepEqual(send({ status: 'idle', active: false }), [{ kind: 'goal', goal: null }]);
  // A cleared goal is news even as the first event of a run.
  assert.deepEqual(createEventProjection()({ type: 'goal_update', goal: { status: 'idle' } }), [
    { kind: 'goal', goal: null },
  ]);
});

test('only automatic continuations are numbered, live and saved alike', () => {
  const project = createEventProjection();
  const send = (message) =>
    project({ type: 'message_end', message: { role: 'custom', display: true, ...message } })[0].message;
  const notice = (used) => ({
    customType: 'goal_context',
    content: 'go',
    details: { kind: 'continuation', continuationsUsed: used },
  });
  const command = (content) => ({ customType: 'session_slash_command', content });
  assert.equal(send(notice(3)).continuation, 3);
  send(command('/goal pause'));
  send(command('/goal resume'));
  assert.equal('continuation' in send(notice(3)), false, 'the user resumed');
  assert.equal(send(notice(4)).continuation, 4);
  send(command('/compact'));
  assert.equal(send(notice(5)).continuation, 5);
});

test('the transcript reduces goal traffic to one line per event', () => {
  const context = { role: 'system', customType: 'goal_context' };
  assert.deepEqual(goalNotice({ ...context, contextKind: 'continuation', continuation: 4 }), {
    key: 'goal.continued',
    params: { count: 4 },
    icon: 'refresh',
  });
  assert.equal(
    goalNotice({ ...context, contextKind: 'continuation' }),
    null,
    'the start already has its own card',
  );
  assert.equal(goalNotice({ ...context, contextKind: 'budget_limit' }).key, 'goal.budget_limited');
  assert.equal(goalNotice({ role: 'user', text: '/goal pause' }).key, 'goal.did_pause');
  assert.equal(goalNotice({ role: 'user', text: '/goal Ship it' }), null);
  assert.equal(goalNotice({ role: 'assistant', text: '/goal pause' }), null);
});

test('the bar says what happens and offers one next action', () => {
  const goal = {
    id: 'g1',
    objective: 'Ship it',
    status: 'active',
    seconds: 4320,
    continuations: 3,
    at: Date.now(),
  };
  const active = describeGoal(goal, {
    running: true,
    activity: 'L’agent travaille',
    progress: { done: 5, total: 12 },
  });
  assert.deepEqual([active.tone, active.action, active.detail], ['active', 'pause', 'L’agent travaille']);
  assert.deepEqual(active.meta, ['1 h 12', '3 relances', '5/12 tâches']);
  // Without a run, an active goal is one nobody pursues any more.
  assert.equal(describeGoal(goal).action, 'resume');
  assert.equal(describeGoal({ ...goal, status: 'paused', idle: true }).tone, 'warn');
  assert.equal(describeGoal({ ...goal, status: 'error', error: 'boom' }).action, 'resume');
  assert.equal(describeGoal({ ...goal, status: 'budget_limited' }).action, 'restart');
  const reached = describeGoal({ ...goal, status: 'complete' });
  assert.deepEqual(
    [reached.action, reached.menu, reached.detail, reached.meta],
    ['hide', false, 'En 1 h 12', ['3 relances']],
  );
  assert.equal(
    describeGoal(goal, { running: true, pending: 'pause' }).detail,
    'Pause après l’action en cours',
  );
  assert.deepEqual([5.6, 60, 3599, 3600, 86400].map(goalDuration), [
    '5 s',
    '1 min',
    '59 min',
    '1 h 00',
    '24 h 00',
  ]);
  assert.equal(isPendingGoal(goal), true);
  assert.equal(isPendingGoal({ status: 'complete' }), false);
});

test('the conversation list trusts the run first, then the saved state', () => {
  const session = { id: 's1', goal: { status: 'paused' } };
  assert.equal(conversationGoal(session, []), 'paused');
  assert.equal(
    conversationGoal(session, [{ status: 'running', sessionId: 's1', goal: { status: 'active' } }]),
    'active',
  );
  assert.equal(conversationGoal(session, [{ status: 'running', sessionId: 's1' }]), '');
  assert.equal(
    conversationGoal(session, [{ status: 'completed', sessionId: 's1', goal: { status: 'active' } }]),
    'paused',
  );
  assert.equal(conversationGoal({ id: 's1', goal: { status: 'complete' } }, []), '');
});

// The idle rule itself, taken from the patched engine source.
function rule(source) {
  const start = source.indexOf('_studioGoalIdle(messages = []) {');
  const end = source.indexOf('async _getGoalContinuationMessages(', start);
  return new Function(`return ({ ${source.slice(start, end)} })._studioGoalIdle`)();
}
function checkIdleRule(idle) {
  const command = { role: 'custom', customType: 'session_slash_command', content: '/goal x' };
  const notice = {
    role: 'custom',
    customType: 'goal_context',
    content: 'go',
    details: { kind: 'continuation' },
  };
  const say = (text = 'ok') => ({ role: 'assistant', content: [{ type: 'text', text }] });
  const act = [
    { role: 'assistant', content: [{ type: 'toolCall' }] },
    { role: 'toolResult', content: [] },
  ];
  const turns = (count, answer = say()) => Array.from({ length: count }, () => [notice, answer]).flat();
  assert.equal(idle([]), false);
  assert.equal(idle([command, ...turns(3)]), false, 'the start, then two continuations');
  assert.equal(idle([command, ...turns(4)]), true, 'the start, then three continuations');
  assert.equal(idle([...act, say(), ...turns(2)]), false);
  assert.equal(idle([...act, say(), ...turns(3)]), true);
  assert.equal(idle([...turns(3), ...act, say()]), false, 'work resets the count');
  assert.equal(idle([...turns(2), { role: 'user', content: 'Go on' }, say(), ...turns(2)]), false);
  assert.equal(
    idle([...act, say(), ...turns(3, say('x'.repeat(5000)))]),
    true,
    'explaining at length is no action',
  );
  const edited = { ...notice, details: { kind: 'objective_updated' } };
  assert.equal(idle([command, edited, say(), ...turns(2)]), false);
  assert.equal(idle([command, edited, say(), ...turns(3)]), true, 'a new objective starts its own count');
  assert.equal(
    idle([
      ...turns(2),
      { role: 'custom', customType: 'async_bash_completion', content: 'done' },
      say(),
      ...turns(1),
    ]),
    false,
  );
}
