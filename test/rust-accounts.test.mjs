import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPrimeNative } from '../lib/prime-native.mjs';
import { createRustAccounts } from '../lib/rust-accounts.mjs';

const NOTES = 'https://notes.example/mcp';
const later = Date.now() + 3600 * 1000;
const notes = (more = {}) => ({
  type: 'oauth',
  access: 'ancien',
  refresh: 'r1',
  expires: Date.now() - 1000,
  endpoint: NOTES,
  clientId: 'c',
  clientSecret: 's',
  ...more,
});

/** The real storage and locks of Prime Agent, with false servers. */
async function home(t, auth, { servers = { Notes: { type: 'http', url: NOTES, oauth: true } }, refresh, fetchImpl } = {}) {
  const agentHome = await mkdtemp(join(tmpdir(), 'prime-studio-rust-accounts-'));
  t.after(() => rm(agentHome, { recursive: true, force: true }));
  const file = join(agentHome, 'auth.json');
  const write = (value) => writeFile(file, JSON.stringify(value));
  await write(auth);
  await writeFile(join(agentHome, 'settings.json'), JSON.stringify({ mcpServers: servers }));
  const { FileAuthStorageBackend } = await loadPrimeNative();
  const calls = [];
  const diagnostics = [];
  const accounts = createRustAccounts({
    agentHome,
    fetchImpl,
    onDiagnostic: ({ message }) => diagnostics.push(message),
    native: async () => ({
      FileAuthStorageBackend,
      resolveMcpOAuthIdentity: () => ({}),
      createConfiguredMcpProvider: ({ server, url }) => ({
        refreshToken: async (credential) => {
          calls.push({ server, url, refresh: credential.refresh });
          return refresh
            ? refresh(credential)
            : { ...credential, access: 'nouveau', refresh: 'r2', expires: later };
        },
      }),
    }),
  });
  return { ...accounts, write, calls, diagnostics, read: async () => JSON.parse(await readFile(file, 'utf8')) };
}

test('an MCP server with a secret is renewed, everything else is left to the engine', async (t) => {
  const others = {
    anthropic: { type: 'oauth', access: 'a', refresh: 'b', expires: 1 },
    openai: { type: 'api_key', key: 'k' },
    'mcp:Public': { type: 'oauth', access: 'a', refresh: 'b', expires: 1, endpoint: NOTES },
    'mcp:Valide': notes({ expires: later }),
  };
  const place = await home(t, { ...others, 'mcp:Notes': notes() });
  await Promise.all([place.renew(), place.renew()]);
  const { 'mcp:Notes': renewed, ...rest } = await place.read();
  assert.deepEqual(place.calls, [{ server: 'Notes', url: NOTES, refresh: 'r1' }]);
  assert.deepEqual(renewed, { ...notes(), access: 'nouveau', refresh: 'r2', expires: later });
  assert.deepEqual(rest, others);
  await place.renew();
  assert.equal(place.calls.length, 1);
});

test('a server that is off, or that moved, is not contacted', async (t) => {
  for (const server of [{ type: 'http', url: NOTES, oauth: true, enabled: false }, { type: 'http', url: 'https://ailleurs.example/mcp', oauth: true }]) {
    const place = await home(t, { 'mcp:Notes': notes() }, { servers: { Notes: server } });
    await place.renew();
    assert.equal(place.calls.length, 0);
    assert.equal((await place.read())['mcp:Notes'].access, 'ancien');
  }
});

test('a sign-in or a sign-out that comes meanwhile stays', async (t) => {
  for (const meanwhile of [{}, { 'mcp:Notes': notes({ access: 'autre', refresh: 'autre', expires: later }) }]) {
    const place = await home(
      t,
      { 'mcp:Notes': notes() },
      {
        refresh: async (credential) => {
          await place.write(meanwhile);
          return { ...credential, access: 'nouveau' };
        },
      },
    );
    await place.renew();
    assert.equal((await place.read())['mcp:Notes']?.access, meanwhile['mcp:Notes']?.access);
  }
});

test('a refusal keeps the account, and is not asked again at once', async (t) => {
  let refused = true;
  const place = await home(
    t,
    { 'mcp:Notes': notes() },
    {
      refresh: async (credential) => {
        if (refused) throw new Error('invalid_grant');
        return { ...credential, access: 'nouveau', expires: later };
      },
    },
  );
  await place.renew();
  await place.renew();
  assert.equal(place.calls.length, 1);
  assert.deepEqual(place.diagnostics, ['mcp:Notes: invalid_grant']);
  assert.equal((await place.read())['mcp:Notes'].access, 'ancien');
  // Connected again: another credential, tried at once.
  refused = false;
  await place.write({ 'mcp:Notes': notes({ access: 'reconnecté' }) });
  await place.renew();
  assert.equal((await place.read())['mcp:Notes'].access, 'nouveau');
});

const minted = (apiKey) => async (url, { headers }) => {
  if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'muse-spark-1.3' }] }) };
  assert.equal(headers.Authorization, 'Bearer compte');
  return { ok: true, text: async () => JSON.stringify({ is_subs_active: true, api_key: apiKey, user_id: 'u' }) };
};
const muse = (more) => ({ type: 'oauth', refresh: 'compte', accountId: 'u', ...more });

test('Muse Code: the engine gets the key alone, renewed every day', async (t) => {
  const old = muse({ access: JSON.stringify({ oauthAccessToken: 'compte', apiKey: 'cle-1' }), expires: later });
  const place = await home(t, { 'muse-code': old }, { fetchImpl: minted('cle-2') });
  await place.renew();
  assert.deepEqual((await place.read())['muse-code'], { ...old, access: 'cle-1' });

  await place.write({ 'muse-code': muse({ access: 'cle-1', expires: Date.now() - 1 }) });
  await place.renew();
  const renewed = (await place.read())['muse-code'];
  assert.equal(renewed.access, 'cle-2');
  assert.equal(renewed.refresh, 'compte');
  assert.ok(renewed.expires > Date.now());

  assert.equal(await place.museModels(), null);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await place.museModels(), new Set(['muse-spark-1.3']));
});
