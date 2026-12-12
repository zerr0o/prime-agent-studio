import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applySubagentDefaults,
  commitSpawnPolicy,
  readSpawnPolicyRecord,
  spawnSidecarName,
  stageSpawnPolicy,
} from '../runtime/subagent-policy.mjs';

function policyFile(contents = { version: 1, revision: 'r', global: { model: 'fixture/default', thinking: 'high' }, projects: {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'prime-spawn-policy-'));
  const file = join(dir, 'subagent-defaults.json');
  writeFileSync(file, JSON.stringify(contents));
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('stage applies the same defaults as a single policy read and records expected', () => {
  const { dir, file, cleanup } = policyFile();
  try {
    const kwargs = { name: 'worker' };
    const staged = stageSpawnPolicy('/proj', kwargs, file, 0);
    assert.deepEqual(staged, applySubagentDefaults('/proj', { name: 'worker' }, file, 0));
    assert.equal(kwargs.model, undefined);
    const childDir = join(dir, 'art', 'w1');
    assert.equal(commitSpawnPolicy(staged, { childSessionDir: childDir, actualModel: 'fixture/default', actualThinking: 'high' }), true);
    assert.deepEqual(readSpawnPolicyRecord(childDir)?.expected, { model: 'fixture/default', thinking: 'high' });
  } finally {
    cleanup();
  }
});

test('commit writes a create-once sidecar with expected, explicit and actual', () => {
  const { dir, file, cleanup } = policyFile();
  try {
    const childDir = join(dir, 'art', 'c1');
    const staged = stageSpawnPolicy('/proj', { name: 'c1' }, file, 0);
    assert.equal(commitSpawnPolicy(staged, { childSessionDir: childDir, actualModel: 'fixture/default', actualThinking: 'high' }), true);
    const record = readSpawnPolicyRecord(childDir);
    assert.equal(record.depth, 1);
    assert.equal(record.level, 2);
    assert.deepEqual(record.expected, { model: 'fixture/default', thinking: 'high' });
    assert.deepEqual(record.explicit, { model: false, thinking: false });
    assert.equal(record.source, 'studio');
    assert.deepEqual(record.actual, { model: 'fixture/default', thinking: 'high' });
    assert.equal(record.name, 'c1');
    // Second commit to the same dir never overwrites: first write wins.
    const staged2 = stageSpawnPolicy('/proj', { name: 'c1' }, file, 0);
    assert.equal(commitSpawnPolicy(staged2, { childSessionDir: childDir, actualModel: 'fixture/other', actualThinking: 'off' }), true);
    assert.deepEqual(readSpawnPolicyRecord(childDir)?.actual, { model: 'fixture/default', thinking: 'high' });
    const raw = readFileSync(join(childDir, spawnSidecarName), 'utf8');
    assert.doesNotMatch(raw, /fixture\/other/);
  } finally {
    cleanup();
  }
});

test('explicit model/thinking are tracked per field', () => {
  const { dir, file, cleanup } = policyFile();
  try {
    const onlyModel = stageSpawnPolicy('/proj', { name: 'm', model: 'fixture/x' }, file, 1);
    const dirM = join(dir, 'art', 'm');
    assert.equal(commitSpawnPolicy(onlyModel, { childSessionDir: dirM, actualModel: 'fixture/x', actualThinking: 'high' }), true);
    const recM = readSpawnPolicyRecord(dirM);
    assert.deepEqual(recM.explicit, { model: true, thinking: false });
    assert.equal(recM.source, 'explicit');
    assert.equal(recM.depth, 2);
    assert.equal(recM.level, 3);
    const onlyThinking = stageSpawnPolicy('/proj', { name: 't', thinking: 'off' }, file, 0);
    const dirT = join(dir, 'art', 't');
    assert.equal(commitSpawnPolicy(onlyThinking, { childSessionDir: dirT, actualModel: 'fixture/default', actualThinking: 'off' }), true);
    const recT = readSpawnPolicyRecord(dirT);
    assert.deepEqual(recT.explicit, { model: false, thinking: true });
    assert.equal(recT.source, 'explicit');
    assert.deepEqual(recT.actual, { model: 'fixture/default', thinking: 'off' });
  } finally {
    cleanup();
  }
});

test('missing and malformed records read as null, never throw', () => {
  const { dir, cleanup } = policyFile();
  try {
    assert.equal(readSpawnPolicyRecord(join(dir, 'nope')), null);
    assert.equal(readSpawnPolicyRecord('relative/path'), null);
    assert.equal(readSpawnPolicyRecord(null), null);
    const bad = join(dir, 'art', 'bad');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, spawnSidecarName), '{invalid');
    assert.equal(readSpawnPolicyRecord(bad), null);
    const wrongVersion = join(dir, 'art', 'v2');
    mkdirSync(wrongVersion, { recursive: true });
    writeFileSync(join(wrongVersion, spawnSidecarName), JSON.stringify({ v: 2, depth: 1 }));
    assert.equal(readSpawnPolicyRecord(wrongVersion), null);
    const badDepth = join(dir, 'art', 'd0');
    mkdirSync(badDepth, { recursive: true });
    writeFileSync(join(badDepth, spawnSidecarName), JSON.stringify({ v: 1, depth: 0 }));
    assert.equal(readSpawnPolicyRecord(badDepth), null);
    const badThinking = join(dir, 'art', 'bt');
    mkdirSync(badThinking, { recursive: true });
    writeFileSync(join(badThinking, spawnSidecarName), JSON.stringify({ v: 1, depth: 1, actual: { model: 'm', thinking: 42 } }));
    assert.equal(readSpawnPolicyRecord(badThinking), null);
  } finally {
    cleanup();
  }
});

test('unstaged kwargs and invalid dirs never record', () => {
  const { dir, file, cleanup } = policyFile();
  try {
    assert.equal(commitSpawnPolicy({ name: 'ghost' }, { childSessionDir: join(dir, 'art', 'ghost') }), false);
    const staged = stageSpawnPolicy('/proj', { name: 'rel' }, file, 0);
    assert.equal(commitSpawnPolicy(staged, { childSessionDir: 'relative/dir' }), false);
    assert.equal(commitSpawnPolicy(staged, {}), false);
  } finally {
    cleanup();
  }
});
