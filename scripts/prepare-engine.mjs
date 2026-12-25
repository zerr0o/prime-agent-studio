// Puts in engine/ what Studio runs its agents with: Prime Agent, and uv, with which the engine
// installs its Python. Official releases, checked against the digests below before anything is
// unpacked. To change a version, change its digests with it.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ENGINE = '0.10.10';
export const UV = '0.8.22';
const PLATFORMS = {
  'win32-x64': {
    engine: 'a4402d818c173fe0a1607096e96304c8844c02547cbc3f71e794e34ed353beab',
    uv: ['x86_64-pc-windows-msvc.zip', '5049375aa2a5162f132b2c1cb992e25d42d47d934cab8c174dbe6f60973dcc12'],
  },
  'darwin-arm64': {
    engine: 'ded8f71d6498a5e7bad968da1db99bf4d7b11447f2104fab5772426fdcd7a0a5',
    uv: ['aarch64-apple-darwin.tar.gz', '3f61099e261e449527141dbf125629fab33ad696468c8c90cebbac40185a306c'],
  },
  'darwin-x64': {
    engine: '46b12867414923178c72f5d5f328c2e53648efe40bd09085b356ba7d8e48080d',
    uv: ['x86_64-apple-darwin.tar.gz', '76638fdcfa91357858771551a1c88de1f7c3b270b33ab1866f8a0618d9e442d8'],
  },
  'linux-arm64': {
    engine: 'b4e87d833e01f18b890d3d49a8f5a1ba2b69a3ddd5b1591b19b9873a60f85527',
    uv: ['aarch64-unknown-linux-gnu.tar.gz', '726b72a137fda33565143325f7d31c42cd30ff9ccdf067e00d124d37b4081cb2'],
  },
  'linux-x64': {
    engine: 'e9296ca88b4a452d2557b43121d9ef13854ea879cf64cb4bd2a92adc73c2a8e2',
    uv: ['x86_64-unknown-linux-gnu.tar.gz', '741ff1f5742c5a4a25d2f829e8395355e43f7a5ae2ebc6368e9ae2df0efb69cf'],
  },
};
// The one of Windows also reads zip files, unlike the one of Git.
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';

async function fetchFile(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
async function unpack(url, digest, folder, options = []) {
  const data = await fetchFile(url);
  if (createHash('sha256').update(data).digest('hex') !== digest) throw new Error(`Unexpected content: ${url}`);
  await mkdir(folder, { recursive: true });
  const archive = join(folder, 'archive');
  await writeFile(archive, data);
  execFileSync(TAR, ['-xf', archive, '-C', folder, ...options], { windowsHide: true });
  await rm(archive);
}

/** Does nothing when the folder already has these versions. Returns the folder. */
export async function prepareEngine(target, platform = `${process.platform}-${process.arch}`) {
  const source = PLATFORMS[platform];
  if (!source) throw new Error(`No Prime Agent engine for ${platform}.`);
  const marker = JSON.stringify({ engine: ENGINE, uv: UV, platform });
  if ((await readFile(join(target, 'studio.json'), 'utf8').catch(() => '')) === marker) return target;
  const temporary = `${target}.${randomUUID()}`;
  try {
    await unpack(
      `https://github.com/PrimeIntellect-ai/prime-agent/releases/download/v${ENGINE}/prime-agent-${ENGINE}-${platform}.tar.gz`,
      source.engine,
      temporary,
    );
    const [name, digest] = source.uv;
    await unpack(
      `https://github.com/astral-sh/uv/releases/download/${UV}/uv-${name}`,
      digest,
      join(temporary, 'uv'),
      name.endsWith('.zip') ? [] : ['--strip-components=1'],
    );
    for (const license of ['LICENSE-MIT', 'LICENSE-APACHE'])
      await writeFile(
        join(temporary, 'uv', license),
        await fetchFile(`https://raw.githubusercontent.com/astral-sh/uv/${UV}/${license}`),
      );
    await writeFile(join(temporary, 'studio.json'), marker);
    await rm(target, { recursive: true, force: true });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return target;
}

// npm run setup:runtime: what a Studio started from its source files needs, its Python included.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  console.log(`Prime Agent ${ENGINE} and uv ${UV}: ${await prepareEngine(join(root, 'engine'))}`);
  // Loaded once the engine is there.
  const { preparePython } = await import('../lib/desktop-components.mjs');
  await preparePython({ dataRoot: root });
  console.log('Python is ready.');
}
