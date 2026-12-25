import { join } from 'node:path';
import { componentsStatus } from '../lib/desktop-components.mjs';
import { desktopServerStatus } from './desktop-control.mjs';
import { isDirectInvocation, readJson } from './launcher-common.mjs';

/** A controlled code only: no path, no environment, no output of a tool. */
const safeCode = (error, fallback = 'server_status_failed') =>
  /^[a-z_]{1,80}$/.test(error?.message || '') ? error.message : fallback;

async function runtimeVersion(port, fetcher) {
  const response = await fetcher(`http://127.0.0.1:${port}/api/version`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error('server_validation_failed');
  const { available, version } = await response.json();
  if (typeof available !== 'boolean') throw new Error('server_validation_failed');
  return { available, version: String(version || '').trim() };
}

/** What the agents run with, and the running server next to what this version of Studio brings. */
export async function runComponents(options, deps = {}) {
  if (!['status', 'diagnose'].includes(options.action)) throw new Error('action_invalid');
  const result = await (deps.status || componentsStatus)(options);
  const app = options.resourceDir ? await readJson(join(options.resourceDir, 'desktop-resource.json')) : null;
  result.appVersion = app?.version || null;
  // Read by the page of a server from before 6.0, until it restarts.
  result.requiredEngine = result.installedEngine = result.components.engine.version || null;
  result.needsUpdate = !result.ready;
  try {
    result.server = await (deps.serverStatus || desktopServerStatus)(options);
    if (result.server.running)
      try {
        const runtime = await runtimeVersion(options.port, deps.fetch || fetch);
        result.server.engineVersion = runtime.version || null;
        result.server.engineAvailable = runtime.available;
      } catch (error) {
        result.server.error = safeCode(error);
      }
  } catch (error) {
    result.server = { managed: false, error: safeCode(error) };
  }
  const { running, error, engineAvailable, engineVersion, version } = result.server;
  const outdated = Boolean(result.appVersion && version !== result.appVersion);
  const wrongEngine =
    !error && typeof engineAvailable === 'boolean' && (!engineAvailable || engineVersion !== result.requiredEngine);
  // An unknown state is not a success. A server that is stopped only has to start.
  result.needsRestart = Boolean(result.ready && (running ? outdated || wrongEngine : running !== false));
  result.needsStart = Boolean(result.ready && running === false);
  result.serverUpdatePending = Boolean(running && outdated);
  return result;
}

if (isDirectInvocation(import.meta.url)) {
  const result = await runComponents(JSON.parse(process.argv[2] || '{}')).catch((error) => ({
    failure: { error: safeCode(error, 'preparation_failed') },
  }));
  process.stdout.write(JSON.stringify(result));
}
