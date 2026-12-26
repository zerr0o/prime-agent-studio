import assert from 'node:assert/strict';
import test from 'node:test';
import { activityOf, activityWords, scheduleText, whenText } from '../public/activity.js';

const MINUTE = 60000;
const interval = (minutes) => scheduleText({ kind: 'interval', expression: `every ${minutes}m`, intervalMs: minutes * MINUTE });
const cron = (expression) => scheduleText({ kind: 'cron', expression });

test('a schedule reads as a sentence, and an unusual one stays as the agent wrote it', () => {
  assert.deepEqual(
    [0.5, 10, 60, 90, 120, 1440, 2880].map(interval),
    ['Toutes les 30 s', 'Toutes les 10 min', 'Toutes les heures', 'Toutes les 1 h 30', 'Toutes les 2 h', 'Tous les jours', 'Tous les 2 jours'],
  );
  assert.deepEqual(['*/15 * * * *', '5 * * * *', '0 8 * * *'].map(cron), ['Toutes les 15 min', 'Toutes les heures', 'Tous les jours']);
  assert.deepEqual(['0 8 * * 1-5', '0 8,20 * * *'].map(cron), ['0 8 * * 1-5 (UTC)', '0 8,20 * * * (UTC)']);
});

test('the next wake-up is a delay when it is near, and a date when it is not', () => {
  const now = new Date(2026, 11, 26, 9, 0).getTime();
  const at = (minutes) => whenText(now + minutes * MINUTE, now);
  assert.deepEqual([-3, 0.5, 3.2, 40].map(at), ['dans un instant', 'dans 30 s', 'dans 4 min', 'dans 40 min']);
  assert.equal(at(5 * 60), 'à 14:00');
  assert.equal(at(24 * 60), 'le 27 déc. à 09:00');
});

test('a conversation says what it has running, then its next wake-up', () => {
  const armed = (minutes) => ({ sessionId: 'a', status: 'active', nextRunAt: new Date(Date.now() + minutes * MINUTE).toISOString() });
  const runs = [{ sessionId: 'a', commands: [{ running: true }, { running: false }] }];
  assert.deepEqual(activityWords(activityOf({ runs, wakeUps: [armed(30), armed(4)] }, 'a')), ['1 commande en cours', 'Réveil dans 4 min']);
  assert.deepEqual(activityWords(activityOf({ runs: [], wakeUps: [{ sessionId: 'a', status: 'paused' }] }, 'a')), ['Réveils en pause']);
  const delayed = { ...armed(1), retryAt: new Date(Date.now() + 9 * MINUTE).toISOString() };
  assert.deepEqual(activityWords(activityOf({ runs: [], wakeUps: [delayed] }, 'a')), ['Réveil dans 9 min']);
  assert.deepEqual(activityWords(activityOf({ runs, wakeUps: [armed(4)] }, 'b')), []);
  assert.deepEqual(activityWords(activityOf({ runs: [{ sessionId: null }], wakeUps: [armed(4)] }, null)), []);
});
