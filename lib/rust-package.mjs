import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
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
    for (const name of await readdir(cli.dir)) {
      // Everything but the programs, which are large and stay where they are.
      if (name !== basename(cli.path) && name !== 'uv')
        await cp(join(cli.dir, name), join(temporary, name), { recursive: true, filter: own });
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

/**
 * A skill that the user left out of a conversation: a copy that the engine keeps out of the
 * prompt. Given for the session, it loads before the original, and the first of a name wins.
 * `/skill:name` still works. Returns the path of the copy.
 */
export async function hiddenSkill({ name, path, root }) {
  const text = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const end = text.indexOf('\n---', 3);
  const header = text.slice(0, end).replace(/\ndisable-model-invocation:.*/, '');
  const folder = dirname(path);
  const source = join(folder, 'src');
  const notes = [`This skill is installed in ${folder}: its relative paths start there.`];
  if (existsSync(join(folder, 'pyproject.toml')) && existsSync(source))
    notes.push(`Before you import its Python module: \`import sys; sys.path.insert(0, ${JSON.stringify(source)})\`.`);
  const copy = `${header}\ndisable-model-invocation: true\n---\n\n${notes.join('\n')}\n${text.slice(end + 4)}`;
  const id = createHash('sha256').update(path).digest('hex').slice(0, 16);
  const file = join(root, '.local', 'rust-skills', id, name, 'SKILL.md');
  if ((await readFile(file, 'utf8').catch(() => '')) !== copy) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, copy);
  }
  return file;
}
