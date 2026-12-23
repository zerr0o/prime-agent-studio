import { formatMessage as tr } from '../public/i18n-core.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { lstatSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from './store.mjs';
import { loadPrimeNative } from './prime-native.mjs';
import { thinkingLevels } from './conversation-settings.mjs';

const MAX_SETTINGS_BYTES = 2 * 1024 * 1024;
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const MODEL_ID = /^[^\s\x00-\x1f\x7f]{1,300}$/u;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);

function cleanSelection(selection) {
  if (
    !record(selection) ||
    Object.keys(selection).some((key) => !['provider', 'id'].includes(key)) ||
    typeof selection.provider !== 'string' ||
    !PROVIDER_ID.test(selection.provider) ||
    FORBIDDEN_KEYS.has(selection.provider) ||
    typeof selection.id !== 'string' ||
    !MODEL_ID.test(selection.id)
  )
    throw new HttpError(400, tr('server.selection_de_modele_invalide'));
  return { provider: selection.provider, id: selection.id };
}

export function createModelDefaultsStore({ agentHome } = {}) {
  if (!agentHome) throw new TypeError('agentHome est requis.');
  const file = join(agentHome, 'settings.json'),
    backupFile = join(agentHome, 'settings.json.prime-studio.bak');
  let writes = Promise.resolve();

  async function readSettings() {
    try {
      const info = lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SETTINGS_BYTES)
        throw new HttpError(500, tr('server.le_fichier_settings_json_est_inaccessible_ou_trop_volumineux'));
      const value = JSON.parse(readFileSync(file, 'utf8'));
      if (!record(value)) throw new Error();
      return value;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, tr('server.le_fichier_settings_json_contient_un_json_invalide_corrigez_le_a'));
    }
  }

  async function saveSettings(operation) {
    const { FileSettingsStorage } = await loadPrimeNative();
    // Match the native writer's lock so parallel model and MCP edits merge safely.
    await readSettings();
    await mkdir(agentHome, { recursive: true, mode: 0o700 });
    await writeFile(file, '{}\n', { flag: 'wx', mode: 0o600 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    try {
      new FileSettingsStorage(agentHome, agentHome).withLock('global', (raw) => {
        const settings = raw ? JSON.parse(raw) : {};
        if (!record(settings))
          throw new HttpError(500, tr('server.le_fichier_settings_json_contient_un_json_invalide'));
        operation(settings);
        let backup;
        try {
          backup = lstatSync(backupFile);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (backup && (!backup.isFile() || backup.isSymbolicLink()))
          throw new HttpError(500, tr('server.la_sauvegarde_settings_json_doit_etre_un_fichier_normal'));
        writeFileSync(backupFile, raw || '{}\n', { encoding: 'utf8', mode: 0o600 });
        chmodSync(backupFile, 0o600);
        return JSON.stringify(settings, null, 2) + '\n';
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, tr('server.impossible_d_enregistrer_settings_json_la_configuration_preceden'));
    }
  }

  async function get() {
    await writes.catch(() => {});
    const settings = await readSettings(),
      provider = typeof settings.defaultProvider === 'string' ? settings.defaultProvider : '',
      model = typeof settings.defaultModel === 'string' ? settings.defaultModel : '';
    return {
      mainModel: provider && model ? `${provider}/${model}` : '',
      ...(thinkingLevels.has(settings.defaultThinkingLevel) && { mainThinking: settings.defaultThinkingLevel }),
      subagents: {
        mode: 'inherit',
        configurable: false,
      },
    };
  }

  async function set(selection) {
    const value = selection == null ? null : cleanSelection(selection);
    const operation = (settings) => {
      if (!value) {
        delete settings.defaultProvider;
        delete settings.defaultModel;
        return;
      }
      settings.defaultProvider = value.provider;
      settings.defaultModel = value.id;
      const selector = `${value.provider}/${value.id}`,
        recent = Array.isArray(settings.recentModels)
          ? settings.recentModels.filter((item) => typeof item === 'string' && item !== selector)
          : [];
      settings.recentModels = [selector, ...recent].slice(0, 20);
    };
    return write(operation);
  }
  // '' returns to the engine's own default level.
  async function setThinking(level) {
    if (level !== '' && !thinkingLevels.has(level))
      throw new HttpError(400, tr('server.niveau_de_reflexion_invalide'));
    return write((settings) => {
      if (level) settings.defaultThinkingLevel = level;
      else delete settings.defaultThinkingLevel;
    });
  }
  async function write(operation) {
    writes = writes.catch(() => {}).then(() => saveSettings(operation));
    await writes;
    return get();
  }

  return { file, backupFile, get, set, setThinking };
}
