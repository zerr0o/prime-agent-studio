import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { parseClaudeUsageBody, parseCodexUsageBody, toPublicSnapshot } from '../lib/codex-usage.mjs';
import { createProviderService } from '../lib/provider-service.mjs';

const REVISION = 'a'.repeat(64);
const NEXT_REVISION = 'b'.repeat(64);
const WEEK = 604800;

test('Claude reads model-scoped weekly windows from upstream and invents none', () => {
  const now = Date.parse('2026-09-27T10:00:00Z');
  const resets = '2026-10-01T00:00:00Z';
  const snapshot = toPublicSnapshot(
    parseClaudeUsageBody(
      {
        five_hour: { utilization: 12, resets_at: '2026-09-27T12:00:00Z' },
        seven_day: { utilization: 40, resets_at: resets },
        seven_day_opus: { utilization: 5, resets_at: resets },
        limits: [
          { kind: 'weekly_scoped', scope: { model: { display_name: 'Fable 5.2' } }, percent: 64, resets_at: resets },
          { kind: 'weekly_scoped', scope: { surface: { display_name: 'Cowork' } }, percent: 90, resets_at: resets },
          { kind: 'weekly_all', percent: 99 },
        ],
      },
      now,
    ),
    { fetchedAt: now, provider: 'anthropic' },
  );
  assert.deepEqual(snapshot.short, {
    usedPercent: 12,
    remainingPercent: 88,
    resetAt: Date.parse('2026-09-27T12:00:00Z'),
    windowSeconds: 18000,
  });
  assert.equal(snapshot.weekly.usedPercent, 40, 'a limits[] row never overrides the fixed seven_day key');
  assert.deepEqual(
    snapshot.scoped,
    [
      { usedPercent: 64, remainingPercent: 36, resetAt: Date.parse(resets), windowSeconds: WEEK, label: 'Fable 5.2' },
      { usedPercent: 5, remainingPercent: 95, resetAt: Date.parse(resets), windowSeconds: WEEK, label: 'Opus' },
    ],
    'model scopes surface with their upstream name; a surface scope is not a model quota',
  );
  // Fixed per-model key alone, read as sent and attributed to nothing else.
  assert.deepEqual(toPublicSnapshot(parseClaudeUsageBody({ seven_day_fable: { utilization: 7 } }, now), {
    fetchedAt: now,
    provider: 'anthropic',
  }).scoped, [{ usedPercent: 7, remainingPercent: 93, windowSeconds: WEEK, label: 'Fable' }]);
  // The named row wins over the fixed key for the same model: never counted twice.
  assert.deepEqual(
    parseClaudeUsageBody(
      {
        seven_day_fable: { utilization: 7 },
        limits: [{ kind: 'weekly_scoped', scope: { model: { display_name: 'Fable 5.2' } }, percent: 64 }],
      },
      now,
    ).scoped.map((window) => window.label),
    ['Fable 5.2'],
  );
  // Nothing upstream, nothing displayed: no scoped key at all.
  assert.ok(
    !('scoped' in toPublicSnapshot(parseClaudeUsageBody({ five_hour: { utilization: 1 } }, now), { fetchedAt: now })),
  );
  assert.ok(
    !(
      'scoped' in
      toPublicSnapshot(parseCodexUsageBody({ rate_limit: { primary_window: { used_percent: 3 } } }, now), {
        fetchedAt: now,
      })
    ),
  );
  // limits[] only fills the fixed windows when the keys no longer carry them.
  const moved = parseClaudeUsageBody(
    { five_hour: null, seven_day: null, limits: [{ kind: 'session', percent: 3 }, { kind: 'weekly_all', percent: 9 }] },
    now,
  );
  assert.equal(moved.short.usedPercent, 3);
  assert.equal(moved.weekly.usedPercent, 9);
  assert.equal(parseClaudeUsageBody({ limits: [{ kind: 'weekly_scoped', scope: {}, percent: 5 }] }, now), null);
});

function fakeUsageWorker(onRequest) {
  const spawned = [];
  const spawnProcess = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      child.emit('close', 0);
    };
    child.send = (data) => child.stdout.write(JSON.stringify(data) + '\n');
    let buffer = '';
    child.stdin.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        onRequest(child, JSON.parse(line));
      }
    });
    spawned.push(child);
    return child;
  };
  return { spawnProcess, spawned };
}

test('a forced usage read pierces the shared cache above its floor and publishes only allowlisted fields', async (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let reads = 0;
  const fake = fakeUsageWorker((child, data) => {
    assert.equal(data.operation, 'codex_usage');
    reads += 1;
    child.send({
      type: 'result',
      result: {
        available: true,
        provider: data.body.provider,
        short: { usedPercent: reads, remainingPercent: 100 - reads, windowSeconds: 18000 },
        weekly: { usedPercent: 40, remainingPercent: 60, windowSeconds: WEEK },
        scoped: [
          { usedPercent: 64, remainingPercent: 36, windowSeconds: WEEK, label: 'Fable 5.2\u0007' },
          { usedPercent: 5, remainingPercent: 95, windowSeconds: WEEK },
        ],
        fetchedAt: now,
        accessToken: 'must-never-travel',
      },
    });
  });
  const service = createProviderService({ agentHome: 'unused-fixture', spawnProcess: fake.spawnProcess });
  t.after(() => service.close());
  const read = (options = {}) => service.codexUsage({ provider: 'anthropic', revision: REVISION, ...options });
  const first = await read();
  assert.equal(reads, 1);
  assert.equal(first.cached, false);
  assert.deepEqual(first.scoped, [
    { usedPercent: 64, remainingPercent: 36, windowSeconds: WEEK, label: 'Fable 5.2' },
  ], 'an unnamed scoped row cannot be attributed to a model and never reaches the client');
  assert.ok(!JSON.stringify(first).includes('must-never-travel'));
  now += 5_000;
  assert.equal((await read()).cached, true);
  assert.equal(reads, 1, 'an ordinary read keeps the shared snapshot');
  const forced = await read({ fresh: true });
  assert.equal(reads, 1, 'the forced floor protects upstream from a burst');
  assert.equal(forced.cached, true);
  now += 6_000;
  const pierced = await read({ fresh: true });
  assert.equal(reads, 2, 'past the floor a forced read reaches upstream again');
  assert.equal(pierced.cached, false);
  assert.equal(pierced.short.usedPercent, 2);
  now += 20_000;
  assert.equal((await read()).short.usedPercent, 2, 'the ordinary minute keeps serving the cached snapshot');
  assert.equal(reads, 2);
});

function fakeDom(t) {
  const element = (tag) => {
    const node = {
      tag,
      className: '',
      textContent: '',
      title: '',
      hidden: false,
      isConnected: true,
      dataset: {},
      attributes: {},
      children: [],
      classList: { contains: (name) => node.className.split(/\s+/).includes(name) },
      after(next) {
        node.nextElementSibling = next;
      },
      replaceChildren(...items) {
        node.children = items;
        node.textContent = items.map((item) => typeof item === 'string' ? item : item.textContent).join('');
      },
      setAttribute(name, value) {
        node.attributes[name] = value;
      },
    };
    return node;
  };
  const previous = globalThis.document;
  globalThis.document = { hidden: false, createElement: element };
  t.after(() => {
    globalThis.document = previous;
  });
  const gauge = element('button');
  const status = (gauge.parentElement = element('div'));
  return { gauge, status };
}

test('a forced client read asks the server for a fresh snapshot', async () => {
  const { quotaUsage } = await import('../public/quota.js');
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    return { available: true, provider: 'anthropic', short: { usedPercent: 1, remainingPercent: 99 } };
  };
  await quotaUsage(api, 'anthropic', 'plain-revision');
  await quotaUsage(api, 'anthropic', 'plain-revision', true);
  assert.equal(calls.length, 2);
  assert.ok(!calls[0].includes('fresh=1'), 'an ordinary read never bypasses the shared cache');
  assert.ok(calls[1].includes('fresh=1'));
});

test('a changed credential revision is repaired once, never mixed between accounts', async () => {
  const { quotaUsage } = await import('../public/quota.js');
  let links = 0;
  const reads = [];
  const api = async (path) => {
    if (path.startsWith('/api/providers/codex-link')) {
      links += 1;
      return { provider: 'anthropic', linked: true, revision: NEXT_REVISION };
    }
    const revision = new URLSearchParams(path.slice(path.indexOf('?') + 1)).get('revision');
    reads.push(revision);
    if (revision !== NEXT_REVISION) throw Object.assign(new Error('revision changed'), { status: 409 });
    return { available: true, provider: 'anthropic', short: { usedPercent: 4, remainingPercent: 96 } };
  };
  const result = await quotaUsage(api, 'anthropic', REVISION, true);
  assert.equal(result.short.usedPercent, 4);
  assert.deepEqual(reads, [REVISION, NEXT_REVISION]);
  assert.equal(links, 1, 'the linkage is re-read once, with no retry loop');
  assert.equal(await quotaUsage(api, 'anthropic', NEXT_REVISION), result);
  assert.equal(reads.length, 2, 'the repaired read already belongs to the new revision');
  const old = await quotaUsage(async () => null, 'anthropic', REVISION);
  assert.equal(old, null, 'the old revision must not cache the new account');
  // An unrepairable 409 stays a failure instead of showing another account.
  reads.length = 0;
  const stuck = async (path) => {
    if (path.startsWith('/api/providers/codex-link'))
      return { provider: 'anthropic', linked: true, revision: NEXT_REVISION };
    reads.push(path);
    throw Object.assign(new Error('revision changed'), { status: 409 });
  };
  assert.equal(await quotaUsage(stuck, 'anthropic', NEXT_REVISION, true), null);
  assert.equal(reads.length, 1, 'the same revision is never retried');
});

test('client freshness follows the snapshot age and a failure retries before the next minute', async (t) => {
  const { quotaUsage, QUOTA_REFRESH_MS } = await import('../public/quota.js');
  assert.equal(QUOTA_REFRESH_MS, 60_000);
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let reads = 0;
  let failing = false;
  let age = 40_000;
  const api = async () => {
    reads += 1;
    if (failing) throw new Error('offline');
    return {
      available: true,
      provider: 'anthropic',
      short: { usedPercent: reads, remainingPercent: 100 - reads },
      fetchedAt: now - age,
    };
  };
  await quotaUsage(api, 'anthropic', 'aged');
  assert.equal(reads, 1);
  now += 10_000;
  await quotaUsage(api, 'anthropic', 'aged');
  assert.equal(reads, 1, 'a snapshot younger than a minute is kept');
  now += 11_000;
  await quotaUsage(api, 'anthropic', 'aged');
  assert.equal(reads, 2, 'the client TTL counts the age the server reported, not the request time');
  age = 0;
  failing = true;
  now += 61_000;
  assert.equal(await quotaUsage(api, 'anthropic', 'aged'), null);
  assert.equal(reads, 3);
  now += 20_000;
  assert.equal(await quotaUsage(api, 'anthropic', 'aged'), null);
  assert.equal(reads, 3, 'a failed read is not hammered');
  now += 11_000;
  failing = false;
  assert.ok((await quotaUsage(api, 'anthropic', 'aged')).available);
  assert.equal(reads, 4, 'a failure expires in 30 s instead of blocking the whole minute');
});

test('the footer shows every window with its upstream label, keeps the last good read and drops a dead account', async (t) => {
  const { refreshFooterQuotas, renderFooterQuotas } = await import('../public/quota.js');
  let now = 1_900_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const dom = fakeDom(t);
  const revisions = { 'openai-codex': REVISION, anthropic: NEXT_REVISION };
  const failing = new Set();
  const api = async (path) => {
    const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    const provider = params.get('provider');
    if (path.startsWith('/api/providers/codex-link'))
      return { provider, linked: !!revisions[provider], revision: revisions[provider] || 'f'.repeat(64) };
    if (failing.has(provider)) throw new Error('offline');
    return {
      available: true,
      provider,
      short: { usedPercent: provider === 'anthropic' ? 8 : 12, remainingPercent: 88, windowSeconds: 18000 },
      weekly: { usedPercent: provider === 'anthropic' ? 22 : 43, remainingPercent: 57, windowSeconds: WEEK },
      ...(provider === 'anthropic'
        ? { scoped: [{ usedPercent: 64, remainingPercent: 36, windowSeconds: WEEK, label: 'Fable 5.2' }] }
        : {}),
      fetchedAt: now,
      cached: false,
    };
  };
  const badges = () => dom.status.nextElementSibling?.children ?? [];
  await refreshFooterQuotas(api, true);
  renderFooterQuotas(dom.gauge);
  assert.deepEqual(
    badges().map((badge) => badge.textContent),
    ['Codex 5h 12% · 7j 43%', 'Claude 5h 8% · 7j 22% · Fable 5.2 64%'],
    'short, weekly and model-scoped windows each keep their own value',
  );
  assert.match(badges()[1].title, /Fable 5\.2 : 64% utilisés/);
  assert.equal(badges()[1].children.at(-1).dataset.level, 'normal');
  // A failed poll keeps the last known value on screen with its own timestamp.
  failing.add('openai-codex');
  now += 61_000;
  await refreshFooterQuotas(api, true);
  renderFooterQuotas(dom.gauge);
  assert.equal(badges().length, 2);
  assert.match(badges()[0].textContent, /^Codex 5h 12%/);
  // Aged out: an old reading stops being shown rather than ageing into fiction.
  now += 16 * 60_000;
  await refreshFooterQuotas(api, true);
  renderFooterQuotas(dom.gauge);
  assert.deepEqual(badges().map((badge) => badge.textContent.split(' ')[0]), ['Claude']);
  // Disconnected provider: its badge leaves at once, even with a good last read.
  delete revisions.anthropic;
  failing.add('anthropic');
  now += 61_000;
  await refreshFooterQuotas(api, true);
  renderFooterQuotas(dom.gauge);
  assert.equal(badges().length, 0);
  assert.equal(dom.status.nextElementSibling.hidden, true);
});

test('a forced refresh is never swallowed by an ordinary pass in flight', async (t) => {
  const { refreshFooterQuotas } = await import('../public/quota.js');
  let now = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => now);
  fakeDom(t);
  const fresh = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const api = async (path) => {
    const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    const provider = params.get('provider');
    if (path.startsWith('/api/providers/codex-link'))
      return { provider, linked: provider === 'anthropic', revision: NEXT_REVISION };
    fresh.push(params.get('fresh') === '1');
    if (fresh.length === 1) await gate;
    return {
      available: true,
      provider,
      short: { usedPercent: 3, remainingPercent: 97, windowSeconds: 18000 },
      fetchedAt: now,
    };
  };
  const plain = refreshFooterQuotas(api, false);
  await new Promise((resolve) => setImmediate(resolve));
  const forced = refreshFooterQuotas(api, true);
  assert.notEqual(plain, forced, 'the forced pass does not inherit the ordinary read');
  release();
  await plain;
  await forced;
  assert.deepEqual(fresh, [false, true], 'the end of a turn still reaches upstream');
});
