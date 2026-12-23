import { formatMessage as tr } from '../public/i18n-core.js';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HttpError } from './store.mjs';
import { readPolicyFile, projectKey, validPolicy, effectivePolicy } from '../runtime/subagent-policy.mjs';

export function createSubagentDefaultsStore({ dataDir }) {
  const file = join(dataDir, 'subagent-defaults.json');
  let writes = Promise.resolve();
  function read() {
    try {
      return readPolicyFile(file);
    } catch (error) {
      throw new HttpError(500, error.message);
    }
  }
  async function get(cwd) {
    await writes.catch(() => {});
    const data = read();
    const withNested = (base, key) => {
      const { level2, level3 } = data.skills?.[key] || {};
      if (!base || (!data.level3?.[key] && !level2 && !level3)) return base;
      return {
        ...base,
        ...(level2 && { skills: level2 }),
        ...((data.level3?.[key] || level3) && {
          level3: { model: '', thinking: '', ...data.level3?.[key], ...(level3 && { skills: level3 }) },
        }),
      };
    };
    const global = withNested(data.global, 'global');
    const key = cwd && projectKey(cwd);
    const project = withNested(data.projects[key] ?? null, key);
    return { revision: data.revision, global, project, effective: withNested(effectivePolicy(global, project), project ? key : 'global') };
  }
  async function set({ cwd, policy, revision }) {
    const { level3, ...base } = policy || {};
    if ((level3 !== undefined && !validPolicy(level3)) || typeof revision !== 'string' || (policy === null ? !cwd : !validPolicy(base)))
      throw new HttpError(400, tr('server.reglages_des_sous_agents_invalides'));
    const operation = writes
      .catch(() => {})
      .then(async () => {
        const data = read();
        if (data.revision !== revision)
          throw new HttpError(
            409,
            tr('server.ces_reglages_ont_change_dans_une_autre_fenetre_rechargez_les_ava'),
          );
        // Per-role routing was removed in 4.4.1: legacy `roles` are accepted
        // by validPolicy but stripped on write so old role settings never apply.
        const { roles: _ignoredRoles, skills, ...cleanPolicy } = base;
        // Previous v1 readers ignore top-level extensions, but reject extra keys on a policy.
        const key = cwd ? projectKey(cwd) : 'global';
        if (level3?.model || level3?.thinking) (data.level3 ??= {})[key] = effectivePolicy(level3);
        else if (data.level3) delete data.level3[key];
        if (skills || level3?.skills)
          (data.skills ??= {})[key] = { ...(skills && { level2: skills }), ...(level3?.skills && { level3: level3.skills }) };
        else if (data.skills) delete data.skills[key];
        if (cwd) {
          if (policy === null) delete data.projects[projectKey(cwd)];
          else data.projects[projectKey(cwd)] = { ...cleanPolicy };
        } else if (policy !== null) data.global = { ...cleanPolicy };
        data.revision = randomUUID();
        await mkdir(dirname(file), { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
          await rename(temporary, file);
        } finally {
          await rm(temporary, { force: true });
        }
      });
    writes = operation;
    await operation;
    return get(cwd);
  }
  return { file, get, set };
}
