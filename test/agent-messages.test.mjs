import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAgentEnvelope,
  nativeAgentMessage,
  queuedAgentMessage,
  queuedNotice,
  wakeUpNotice,
} from '../public/agent-messages.js';
import { quietNotice } from '../public/goal-command.js';
import { normalizeEvent, normalizeMessage } from '../lib/agent.mjs';
import { applyRuntimeStatus } from '../public/runtime-status.js';

const current = '[agent-message from child:Vérificateur]\n\nRésultat\n<script>not executable</script>';
const legacy =
  '[from child:Vérificateur]\nAgent-to-agent message received.\nSource: agent_message\nFrom: Vérificateur, active child\nTo: parent\nMessage id: agentmsg_old\n\nRésultat';

test('0.9.5 agent envelopes and persisted legacy envelopes retain presentation metadata', () => {
  assert.equal(parseAgentEnvelope(current).name, 'Vérificateur');
  assert.equal(parseAgentEnvelope(current).relationship, 'child');
  assert.equal(parseAgentEnvelope(current).text, 'Résultat\n<script>not executable</script>');
  assert.equal(parseAgentEnvelope(legacy).id, 'agentmsg_old');
  assert.equal(parseAgentEnvelope(legacy.replaceAll('\n', '\r\n')).text, 'Résultat');
  assert.equal(parseAgentEnvelope(current.replaceAll('\n', '\r\n')).name, 'Vérificateur');
  assert.equal(parseAgentEnvelope('[agent-message from worker]\n\nOK').relationship, '');
  for (const text of [
    'ordinary user message',
    '[agent-message from child:x]\nmissing boundary',
    '[agent-message from child:x\nfake]\n\nbody',
  ])
    assert.equal(parseAgentEnvelope(text), null);
  assert.equal(nativeAgentMessage({ role: 'user', content: current }), null);
  assert.equal(nativeAgentMessage({ customType: 'agent_message', content: current }).name, 'Vérificateur');
  assert.equal(queuedAgentMessage(current).relationship, 'child');
  assert.equal(queuedAgentMessage('Agent message received: old preview').text, 'old preview');
});

test('messages delivered by the inbox of the Rust engine read as messages, other notices do not', () => {
  const notice = (summary, body) => ({
    customType: 'inbox_notice',
    content: `<harness_notice kind="inbox" time="15:09-15:09 UTC">${summary}; shown below and marked read; total waiting: 0.\n\n${body}\n</harness_notice>`,
  });
  assert.deepEqual(
    nativeAgentMessage(notice('1 new message (agent-message)', '[agent-message from child:relecture]\n\nPrêt.\n\nSuite.')),
    { relationship: 'child', name: 'relecture', sender: '', target: '', id: '', text: 'Prêt.\n\nSuite.' },
  );
  const both = nativeAgentMessage(
    notice(
      '2 new agent-message messages',
      '[agent-message from child:un]\n\nPremier.\n\n[agent-message from child:deux]\n\nSecond.',
    ),
  );
  assert.deepEqual([both.name, both.text], ['un, deux', '**un**\n\nPremier.\n\n**deux**\n\nSecond.']);
  for (const other of [
    notice('1 new message (bash-done)', '[bash-done pid:1 exit:0]\ntest'),
    notice('2 new messages (1 agent-message, 1 bash-done)', '[bash-done pid:1 exit:0]\n\n[agent-message from child:un]\n\nPremier.'),
    { customType: 'inbox_notice', content: '<harness_notice kind="inbox">5 new messages; total waiting: 5.</harness_notice>' },
  ])
    assert.equal(nativeAgentMessage(other), null);
  assert.equal(normalizeMessage({ role: 'custom', display: true, ...notice('1 new message (agent-message)', '[agent-message from child:un]\n\nOK') }).agentMessage.text, 'OK');
});

test('native customType and structured agent details take precedence over textual envelopes', () => {
  const message = {
    role: 'custom',
    customType: 'agent_message',
    display: true,
    content: current,
    details: {
      id: 'agentmsg_real',
      message: 'Canonical result',
      fromRelationship: 'sibling',
      from: { sessionName: 'Real sender' },
    },
  };
  const result = normalizeMessage(message);
  assert.equal(result.customType, 'agent_message');
  assert.equal(result.agentMessage.name, 'Real sender');
  assert.equal(result.agentMessage.text, 'Canonical result');
  assert.equal(result.role, 'system');
  assert.equal('details' in result, false);
  assert.equal(
    normalizeMessage({ role: 'custom', customType: 'harness_digest', display: false }).role,
    'custom',
  );
});

test('provider recovery events preserve bounded native metadata, not arbitrary details', () => {
  for (const reason of ['usage', 'unavailable', 'backup']) {
    const [event] = normalizeEvent({
      type: 'auto_retry_start',
      reason,
      attempt: 2,
      maxAttempts: 10,
      delayMs: 1500,
      backupModel: 'fixture/backup',
      details: { token: 'secret' },
    });
    assert.equal(event.reason, reason);
    assert.equal(event.maxAttempts, 10);
    assert.equal(event.backupModel, 'fixture/backup');
    assert.equal(event.delayMs, 1500);
    assert.equal('details' in event, false);
  }
  assert.equal(normalizeEvent({ type: 'auto_retry_start', reason: 'unexpected' })[0].reason, undefined);
  const [restored] = normalizeEvent({
    type: 'auto_retry_end',
    success: true,
    restoredModel: 'fixture/primary',
  });
  assert.equal(restored.retryEnded, true);
  assert.equal(restored.restoredModel, 'fixture/primary');
  assert.equal(restored.status, 'running');
  assert.equal(
    normalizeEvent({ type: 'auto_retry_end', success: false, finalError: 'Quota still blocked' })[0].status,
    'retry_failed',
  );
});

test('backup status persists while streaming and clears on restore without changing model selection', () => {
  const run = { model: 'fixture/primary' };
  const tr = (key, values) => key + (values ? JSON.stringify(values) : '');
  applyRuntimeStatus(run, { status: 'retrying', reason: 'usage', delayMs: 1500 }, tr);
  assert.match(run.statusLabel, /providerRetry\.usage.*"seconds":2/);
  applyRuntimeStatus(run, { status: 'retrying', reason: 'backup', backupModel: 'fixture/backup' }, tr);
  applyRuntimeStatus(run, { status: 'running' }, tr);
  assert.match(run.statusLabel, /providerRetry\.backup/);
  assert.equal(run.model, 'fixture/primary');
  applyRuntimeStatus(run, { status: 'running', retryEnded: true, restoredModel: 'fixture/primary' }, tr);
  assert.equal(run.backupModel, undefined);
  assert.match(run.statusLabel, /providerRetry\.restored/);
  applyRuntimeStatus(run, { status: 'retry_failed', retryEnded: true }, tr);
  assert.equal(run.statusLabel, 'providerRetry.failed');
});

test('a wake-up says what it asks, alone, with another notice or only announced', () => {
  const inbox = (summary, body) => ({
    customType: 'inbox_notice',
    text: `<harness_notice kind="inbox" time="04:58 UTC">${summary}; ${body}</harness_notice>`,
  });
  const shown = 'shown below and marked read; total waiting: 0.\n\n';
  const wakeUp = '[heartbeat: every 10m run#3]\n\nVérifie :\n\n- le serveur\n- les tests';
  const instruction = 'Vérifie :\n\n- le serveur\n- les tests';
  const command = '<harness_notice kind="bash_completed" pid="7" exit_code="0">\nCommand: "npm test"\n</harness_notice>';
  for (const [message, alone] of [
    [inbox('1 new message (heartbeat)', `${shown}${wakeUp}\n`), true],
    [inbox('2 new messages (1 heartbeat, 1 bash-done)', `${shown}${wakeUp}\n\n${command}\n`), false],
    [inbox('2 new messages (1 bash-done, 1 heartbeat)', `${shown}${command}\n\n${wakeUp}\n`), false],
    [{ customType: 'heartbeat_prompt', text: wakeUp }, true],
  ]) {
    assert.deepEqual(wakeUpNotice(message), { instruction, alone }, message.text);
    // Nothing of a message is out of reach: one click away, or on its own card.
    const { preview, text } = quietNotice(message);
    assert.deepEqual([preview, text], [instruction, alone ? instruction : message.text]);
  }
  const report = inbox('2 new messages (1 agent-message, 1 heartbeat)', `${shown}[agent-message from child:aide]\n\nÉchec.\n\n${wakeUp}\n`);
  assert.equal(quietNotice({ ...report, agentMessage: nativeAgentMessage({ ...report, content: report.text }) }), null);
  const waiting = 'total waiting: 2. Call `await rlm.inbox.read()` to drain waiting messages.';
  assert.deepEqual(wakeUpNotice(inbox('2 new messages (1 heartbeat, 1 cell-done)', waiting)), { instruction: '', alone: false });
  for (const message of [
    inbox('1 new message (bash-done)', `${shown}${command}\n`),
    { role: 'user', text: wakeUp },
    { customType: 'goal_context', text: 'heartbeat' },
  ])
    assert.equal(wakeUpNotice(message), null);
});

test('the notices that the engine queues for its agent are not messages of the user', () => {
  for (const text of [
    'Inbox: 1 new message (bash-done)',
    'Inbox: 2 new bash-done messages',
    'Inbox: 3 new messages (2 bash-done, 1 cell-done)',
  ])
    assert.ok(queuedNotice(text), text);
  for (const text of ['Inbox: 3 new messages', 'Inbox: 1 new message (bash-done), what is it?', 'inbox', '/goal pause'])
    assert.ok(!queuedNotice(text), text);
});
