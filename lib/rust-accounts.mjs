import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildMcpOAuthProvider } from './mcp-config.mjs';
import {
  MUSE_CODE_PROVIDER_ID,
  fetchServedMuseModelIds,
  parseMuseCredential,
  refreshMuseCredential,
} from './muse-oauth-provider.mjs';
import { loadPrimeNative } from './prime-native.mjs';

// The Rust engine renews Claude, ChatGPT, Copilot, Grok and most MCP servers by itself. It cannot
// renew the key of Muse Code, nor an MCP server that gave Studio a secret when it signed in:
// Studio renews those a little before they expire.
const AHEAD = 10 * 60 * 1000;
const RETRY = 5 * 60 * 1000;

export function createRustAccounts({ agentHome, native = loadPrimeNative, fetchImpl, onDiagnostic }) {
  const json = async (name) => JSON.parse(await readFile(join(agentHome, name), 'utf8'));
  const failures = new Map();
  let running, served;

  /** The engine sends `access` as it is: for Muse Code, it must be the key alone. */
  const forEngine = (credential) => ({ ...credential, access: parseMuseCredential(credential).apiKey });

  const kinds = {
    muse: {
      mine: (id) => id === MUSE_CODE_PROVIDER_ID,
      stale: ({ access }) => access.startsWith('{'),
      renew: async (id, credential, soon) =>
        forEngine(soon ? await refreshMuseCredential(credential, { fetchImpl }) : credential),
    },
    mcp: {
      mine: (id, { clientSecret }) => id.startsWith('mcp:') && !!clientSecret,
      stale: () => false,
      async renew(id, credential) {
        const name = id.slice('mcp:'.length);
        const config = (await json('settings.json')).mcpServers?.[name];
        // Turned off, or another address since: nothing to renew.
        if (!config || config.enabled === false || config.url !== credential.endpoint) return null;
        const provider = buildMcpOAuthProvider(await native(), { name, label: name, url: config.url, config });
        return provider.refreshToken(credential);
      },
    },
  };

  async function save(id, before, after) {
    const { FileAuthStorageBackend } = await native();
    // The lock of the engine. A sign-in or a sign-out that came meanwhile stays.
    new FileAuthStorageBackend(join(agentHome, 'auth.json')).withLock((current) => {
      const data = JSON.parse(current || '{}');
      if (data[id]?.access !== before.access) return {};
      return { next: JSON.stringify({ ...data, [id]: { ...after, type: 'oauth' } }, null, 2) };
    });
  }

  async function renewAll() {
    const auth = await json('auth.json').catch(() => ({}));
    await Promise.all(
      Object.entries(auth).map(async ([id, credential]) => {
        if (credential?.type !== 'oauth' || typeof credential.access !== 'string') return;
        const kind = Object.values(kinds).find(({ mine }) => mine(id, credential));
        const soon = !(credential.expires > Date.now() + AHEAD);
        if (!kind || (!soon && !kind.stale(credential))) return;
        const failure = failures.get(id);
        if (failure?.access === credential.access && Date.now() < failure.until) return;
        try {
          const next = await kind.renew(id, credential, soon);
          if (next) await save(id, credential, next);
          failures.delete(id);
        } catch (error) {
          // The saved one stays: the agent then hears that this account has to be connected again.
          failures.set(id, { access: credential.access, until: Date.now() + RETRY });
          onDiagnostic?.({ kind: 'accounts', message: `${id}: ${error.message}` });
        }
      }),
    );
  }

  return {
    /** Before a turn, and regularly during long ones. Several calls share one renewal. */
    renew: () => (running ||= renewAll().finally(() => (running = null))),
    /** The models of Muse Code that this subscription opens. Null while unknown. */
    async museModels() {
      const credential = (await json('auth.json').catch(() => ({})))[MUSE_CODE_PROVIDER_ID];
      if (served?.access !== credential?.access) {
        served = { access: credential?.access, ids: null };
        const asked = served;
        if (credential?.expires > Date.now())
          void fetchServedMuseModelIds(credential, { fetchImpl }).then((ids) => (asked.ids = ids));
      }
      return served.ids;
    },
  };
}
