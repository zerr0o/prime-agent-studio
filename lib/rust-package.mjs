import { createHash, randomUUID } from 'node:crypto';
import { cp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STUDIO_SKILL = fileURLToPath(new URL('../runtime/rust-skills/prime-studio', import.meta.url));
const own = (path) => !/__pycache__|\.pyc$/.test(path);

/** Changes with the engine and with Studio's module. */
async function identity(cli) {
  const hash = createHash('sha256').update(`${cli.version}\0${cli.path}\0${(await stat(cli.path)).mtimeMs}`);
  for (const name of (await readdir(STUDIO_SKILL, { recursive: true })).filter(own).sort()) {
    const path = join(STUDIO_SKILL, name);
    if ((await stat(path)).isFile()) hash.update(`\0${name}\0`).update(await readFile(path));
  }
  return hash.digest('hex');
}

/**
 * The folder where the Rust engine finds its Python runtime, its catalogs and its skills
 * (PI_PACKAGE_DIR): a copy of what comes with the binary, plus Studio's own skill. That way
 * every agent loads the module of Studio, sub-agents included. Nothing changes in the folder
 * of the engine, nor in the settings of the user.
 */
export async function prepareRustPackage({ cli, root }) {
  const target = join(root, '.local', 'rust-package');
  const marker = join(target, 'studio-package');
  const id = await identity(cli);
  if ((await readFile(marker, 'utf8').catch(() => '')) === id) return target;
  const temporary = `${target}.${randomUUID()}`;
  try {
    for (const name of await readdir(cli.rustDir)) {
      // Everything but the binary, which is large and stays where it is.
      if (name !== basename(cli.path))
        await cp(join(cli.rustDir, name), join(temporary, name), { recursive: true, filter: own });
    }
    await cp(STUDIO_SKILL, join(temporary, 'skills', 'prime-studio'), { recursive: true, filter: own });
    await writeFile(join(temporary, 'studio-package'), id);
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return target;
}
