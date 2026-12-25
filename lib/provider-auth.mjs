import { formatMessage as tr } from '../public/i18n-core.js';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverLibrary } from './agent.mjs';
import { registerStudioModelSupport } from './studio-models.mjs';
import { HttpError } from './store.mjs';
import {
  META_PROVIDER_ID,
  META_PROVIDER_NAME,
  ensureMetaProvider,
  hasUserMetaConfig,
  isMetaPlaceholderStatus,
} from './meta-provider.mjs';
import {
  MUSE_CODE_PROVIDER_ID,
  ensureMuseCodeProvider,
  hasUserMuseCodeConfig,
  isMuseCodePlaceholderStatus,
  isMuseCodeStoredOAuth,
  loadMuseCodeConfig,
} from './muse-code-gate.mjs';
import {
  fetchClaudeUsage,
  fetchCodexUsage,
  parseClaudeUsageBody,
  parseCodexUsageBody,
  toPublicSnapshot,
} from './codex-usage.mjs';
// Subscription quota is read only for these OAuth providers.
const USAGE_PROVIDERS = ['openai-codex', 'anthropic'];

const clean = (value, limit = 160) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, limit) : '';
export const credentialRevision = (value) =>
  createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex');
export function providerId(value) {
  if (
    typeof value !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value) ||
    ['__proto__', 'constructor', 'prototype'].includes(value)
  )
    throw new HttpError(400, tr('server.fournisseur_invalide'));
  return value;
}
// NOTE: the prime-inference guidance text is owned by public/translations.js.
// With Prime Agent 0.9.5 only PRIME_API_KEY (env) then auth.json apply in ordinary
// resolution; the CLI sentence is stale and should be reworded by the settings owner.
const guidance = {
  'prime-inference': tr('server.la_variable_prime_api_key_et_la_configuration_prime_cli_sont_pri'),
  'amazon-bedrock': tr('server.utilisez_un_profil_aws_ou_les_variables_aws_du_pc_ces_reglages_r'),
  'google-vertex': tr('server.configurez_les_identifiants_google_cloud_le_projet_et_la_region_'),
  'azure-openai-responses': tr('server.la_cle_peut_etre_enregistree_ici_l_adresse_azure_et_les_deploiem'),
  'cloudflare-ai-gateway': tr('server.la_cle_peut_etre_enregistree_ici_le_compte_et_la_passerelle_clou'),
  'cloudflare-workers-ai': tr('server.la_cle_peut_etre_enregistree_ici_le_compte_cloudflare_se_regle_d'),
  // Meta Model API guidance (translations key, Contributor warning included).
  [META_PROVIDER_ID]: tr('providers.meta_guidance'),
  // Muse Code subscription guidance (experimental warning, OAuth only).
  [MUSE_CODE_PROVIDER_ID]: tr('providers.muse_code_guidance'),
  // Not a model provider: the key behind the agent's web search skill.
  serper: tr('providers.serper_guidance'),
};
export async function createProviderAuth({ agentHome, native } = {}) {
  for (const name of ['auth.json', 'models.json']) {
    const info = await lstat(join(agentHome, name)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024))
      throw new HttpError(409, tr('server.le_fichier_de_configuration_doit_etre_un_fichier_local_de_taille'));
  }
  if (!native) {
    const cli = discoverLibrary();
    if (!cli?.packageDir)
      throw new HttpError(503, tr('server.installez_prime_agent_pour_gerer_les_fournisseurs'));
    registerStudioModelSupport(cli.packageDir);
    const importNative = (path) => import(pathToFileURL(join(cli.packageDir, path)).href);
    const [auth, models] = await Promise.all([
      importNative('dist/core/auth-storage.js'),
      importNative('dist/core/model-registry.js'),
    ]);
    native = { ...auth, ...models };
  }
  const backend = new native.FileAuthStorageBackend(join(agentHome, 'auth.json'));
  backend.withLock((current) => {
    const content = JSON.parse(current || '{}');
    if (!content || Array.isArray(content) || typeof content !== 'object')
      throw new HttpError(409, tr('server.le_fichier_auth_json_est_invalide_les_connexions_existantes_ont_'));
    return { result: undefined };
  });
  const auth = native.AuthStorage.fromStorage(backend);
  if (auth.drainErrors().length)
    throw new HttpError(409, tr('server.impossible_de_lire_les_connexions_existantes_corrigez_auth_json_'));
  const registry = native.ModelRegistry.create(auth, join(agentHome, 'models.json'));
  // Canonical Meta provider overlay: appear in manage connections without any
  // manual custom setup. Credentials stay in native auth storage (auth.json or
  // MODEL_API_KEY env). ANY user models.json meta entry (custom models, empty
  // object, name or baseUrl only, JSONC comments included) wins; malformed
  // content fails closed and also skips the canonical registration.
  let metaCanonical = false;
  try {
    metaCanonical = ensureMetaProvider(registry, {
      hasUserConfig: hasUserMetaConfig(join(agentHome, 'models.json')),
    });
  } catch {
    metaCanonical = false;
  }
  // Gated Muse Code subscription provider (experimental, OAuth-only). The
  // protocol adapter is owned by lib/muse-oauth-provider.mjs; when it is
  // missing or invalid the provider stays invisible: no stub registration,
  // no API key form, no environment fallback.
  let museCodeAvailable = false;
  try {
    const loaded = await loadMuseCodeConfig(() => import('./muse-oauth-provider.mjs'));
    if (loaded) {
      museCodeAvailable = ensureMuseCodeProvider(registry, loaded.config, {
        hasUserConfig: hasUserMuseCodeConfig(join(agentHome, 'models.json')),
      });
    }
  } catch {
    museCodeAvailable = false;
  }
  // OAuth flows follow the native registry (Prime Agent 0.9.5 adds xAI/Grok as `xai`);
  // Studio keeps no frozen OAuth list. The same `xai` id supports both subscription
  // (OAuth) and API-key credentials natively.
  const oauth = new Map(
    auth
      .getOAuthProviders()
      .filter((p) => !p.id.startsWith('mcp:'))
      .map((p) => [p.id, p]),
  );
  const counts = new Map();
  for (const model of registry.getAll()) counts.set(model.provider, (counts.get(model.provider) || 0) + 1);
  const ids = new Set([
    ...counts.keys(),
    ...oauth.keys(),
    ...auth.list().filter((id) => !id.startsWith('mcp:') && id !== 'prime-agent-traces'),
    // Always offered so web search can be set up from Studio (same entry as the CLI /login).
    'serper',
  ]);
  function item(id) {
    providerId(id);
    if (!ids.has(id))
      throw new HttpError(404, tr('server.fournisseur_inconnu_ajoutez_d_abord_ses_modeles_dans_le_configur'));
    const status = registry.getProviderAuthStatus(id),
      stored = auth.get(id);
    const methods = [];
    if (oauth.has(id)) methods.push('oauth');
    // Only subscription-only or externally-configured providers hide the API-key
    // form. Every other registry entry (including xAI/Grok `xai`) keeps it, so an
    // existing API key stays usable without opening a real external login.
    // Muse Code is OAuth-only, but only when its real adapter is present. Without
    // the adapter the id stays invisible (or behaves as a generic custom entry
    // when the user defined it by hand in models.json).
    if (
      !['amazon-bedrock', 'google-vertex', 'openai-codex', 'github-copilot'].includes(id) &&
      !(museCodeAvailable && id === MUSE_CODE_PROVIDER_ID)
    )
      methods.push('api_key');
    // The canonical Meta registration carries apiKey MODEL_API_KEY as a native
    // placeholder. Without a stored key or env value that placeholder source
    // must not read as configured.
    const placeholder =
      (id === META_PROVIDER_ID &&
        isMetaPlaceholderStatus({
          canonical: metaCanonical,
          source: status.source,
          stored: !!stored,
          envSet: !!process.env.MODEL_API_KEY,
        })) ||
      (id === MUSE_CODE_PROVIDER_ID &&
        isMuseCodePlaceholderStatus({
          canonical: museCodeAvailable,
          source: status.source,
          storedIsOAuth: isMuseCodeStoredOAuth(stored),
        }));
    return {
      id,
      name:
        id === 'serper'
          ? tr('providers.serper_name')
          : id === META_PROVIDER_ID
            ? META_PROVIDER_NAME
            : clean(oauth.get(id)?.name || registry.getProviderDisplayName(id) || id),
      methods,
      configured: placeholder ? false : !!status.source && status.source !== 'stale',
      // `prime_cli` is kept for older engines only. Prime Agent 0.9.5 ordinary
      // resolution is Prime env then auth.json; the CLI config is reused only
      // during an explicit upstream login and never appears here otherwise.
      source: [
        'stored',
        'environment',
        'prime_cli',
        'models_json_key',
        'models_json_command',
        'stale',
        'fallback',
        'runtime',
      ].includes(status.source)
        ? status.source
        : null,
      stored: !!stored,
      credentialType: stored?.type === 'oauth' ? 'oauth' : stored ? 'api_key' : null,
      revision: credentialRevision(stored),
      models: counts.get(id) || 0,
      guidance: guidance[id] || '',
    };
  }
  function selected(body) {
    const entry = item(body.provider);
    if (body.revision !== entry.revision)
      throw new HttpError(409, tr('server.cette_connexion_a_change_actualisez_la_liste_avant_de_reessayer'));
    return entry;
  }
  function persist(body, credential) {
    selected(body);
    // Apply the revision check inside Prime Agent's own file lock. Another
    // provider or MCP may change concurrently; its credentials are preserved.
    const guarded = {
      withLock: (fn) =>
        backend.withLock((current) => {
          const result = fn(current);
          if (
            result.next !== undefined &&
            credentialRevision(JSON.parse(current || '{}')[body.provider]) !== body.revision
          )
            throw new HttpError(
              409,
              tr('server.cette_connexion_a_change_actualisez_la_liste_avant_de_reessayer'),
            );
          return result;
        }),
      withLockAsync: (fn) => backend.withLockAsync(fn),
    };
    // Never import Prime CLI credentials silently: ordinary writes stay Agent-owned.
    const writer = native.AuthStorage.fromStorage(guarded, { usePrimeCliConfig: false });
    if (writer.drainErrors().length)
      throw new HttpError(409, tr('server.impossible_de_lire_les_connexions_existantes'));
    if (credential) writer.set(body.provider, credential);
    else writer.removeVerified(body.provider);
    const errors = writer.drainErrors();
    if (errors.length)
      throw (
        errors.find((error) => error.status) ||
        new HttpError(500, tr('server.la_connexion_n_a_pas_pu_etre_enregistree'))
      );
    auth.reload();
    return { provider: body.provider, saved: true };
  }
  return {
    entry: selected,
    list: () => ({
      providers: [...ids]
        .filter(
          (id) =>
            /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(id) &&
            !['constructor', 'prototype', '__proto__'].includes(id),
        )
        .map(item)
        .sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name)),
      warning: registry.getError()
        ? tr('server.certaines_definitions_de_modeles_ne_peuvent_pas_etre_chargees_ve')
        : null,
    }),
    async save(body) {
      const entry = selected(body);
      if (!entry.methods.includes('api_key'))
        throw new HttpError(400, tr('server.ce_fournisseur_utilise_un_autre_mode_de_connexion'));
      const value = typeof body.value === 'string' ? body.value.trim() : '';
      if (!value || value.length > 8192 || /[\u0000-\u0020\u007f]/.test(value) || value.startsWith('!'))
        throw new HttpError(400, tr('server.saisissez_une_cle_valide_sans_espaces_ni_commande'));
      if (!['key', 'environment'].includes(body.kind))
        throw new HttpError(400, tr('server.mode_de_cle_invalide'));
      if (body.kind === 'environment' && !/^[A-Z_][A-Z0-9_]{0,127}$/.test(value))
        throw new HttpError(400, tr('server.nom_de_variable_invalide'));
      if (body.kind === 'environment' && !process.env[value])
        throw new HttpError(
          400,
          tr('server.cette_variable_est_absente_ou_vide_dans_l_environnement_du_studi'),
        );
      if (body.kind === 'key' && process.env[value] !== undefined)
        throw new HttpError(
          400,
          tr('server.cette_valeur_correspond_a_une_variable_du_pc_choisissez_le_mode_'),
        );
      return persist(body, { type: 'api_key', key: value });
    },
    remove(body) {
      if (!selected(body).stored)
        throw new HttpError(400, tr('server.cette_connexion_est_geree_en_dehors_du_studio'));
      return persist(body, null);
    },
    async login(body, callbacks, beforeSave = async () => {}) {
      const entry = selected(body),
        provider = oauth.get(entry.id);
      if (!provider)
        throw new HttpError(
          400,
          tr('server.la_connexion_par_compte_n_est_pas_disponible_pour_ce_fournisseur'),
        );
      const credentials = await provider.login(callbacks);
      await beforeSave(entry);
      return persist(body, { ...credentials, type: 'oauth' });
    },
    codexLink(provider = 'openai-codex') {
      // Minimal safe linkage metadata for mobile/remote quota.
      // No secrets, no full provider list. Only linked flag + revision hash.
      if (!USAGE_PROVIDERS.includes(provider)) throw new HttpError(400, tr('server.fournisseur_invalide'));
      let entry = null;
      try {
        entry = item(provider);
      } catch {
        return { provider, linked: false, revision: credentialRevision(null) };
      }
      const linked = entry.credentialType === 'oauth' && entry.stored === true;
      return { provider, linked, revision: entry.revision };
    },
    async codexUsage(body) {
      const provider = body?.provider;
      if (!USAGE_PROVIDERS.includes(provider)) throw new HttpError(400, tr('server.fournisseur_invalide'));
      // The revision stays a hard gate: a quota must never be attributed to
      // another account. Refreshing an expired OAuth token below rewrites the
      // credential, so the client re-reads its linkage once after a 409.
      const entry = selected(body);
      const fetchedAt = Date.now();
      const none = (reason) => ({ available: false, reason, provider, fetchedAt, cached: false });
      // Read-only: no network unless a stored OAuth credential exists.
      // API-key-only and unlinked states stay local and neutral.
      if (entry.id !== provider || entry.credentialType !== 'oauth' || !entry.stored) return none('unlinked');
      const stored = auth.get(provider);
      if (!stored || stored.type !== 'oauth') return none('unlinked');
      let access;
      try {
        // Native refresh with file locking when the OAuth token is expired.
        access = await auth.getApiKey(provider);
      } catch {
        return none('unavailable');
      }
      if (typeof access !== 'string' || !access) return none('unavailable');
      let raw;
      try {
        if (provider === 'anthropic') raw = await fetchClaudeUsage({ accessToken: access });
        else {
          const current = auth.get(provider);
          const accountId =
            current && typeof current.accountId === 'string' && current.accountId
              ? current.accountId
              : stored.accountId;
          raw = await fetchCodexUsage({ accessToken: access, accountId });
        }
      } catch (error) {
        return none(error?.status === 401 || error?.status === 403 ? 'auth' : 'unavailable');
      }
      const parsed =
        provider === 'anthropic' ? parseClaudeUsageBody(raw, fetchedAt) : parseCodexUsageBody(raw, fetchedAt);
      if (!parsed) return none('unavailable');
      return toPublicSnapshot(parsed, { fetchedAt, cached: false, provider });
    },
  };
}
