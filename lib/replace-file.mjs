import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** Replaces a file at once. Windows refuses while another program reads it: try again for a second. */
export async function replaceFile(file, text) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600 });
    for (let tries = 0; ; tries++) {
      try {
        return await rename(temporary, file);
      } catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries === 20) throw error;
        await delay(50);
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
