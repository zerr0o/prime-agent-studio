// Shared synthetic long-conversation fixture for first-paint measurements.
// Synthetic only: no user data, no model call, no real provider.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CODE = [
  '```js',
  "export function compute(input) {",
  '  const rows = input.map((value, index) => ({ value, index }));',
  '  return rows.filter((row) => row.index % 2 === 0).map((row) => row.value * 2);',
  '}',
  '```',
].join('\n');

function toolResult(turn, slot, lines) {
  const header = `> running step ${turn}.${slot}\n`;
  const body = Array.from(
    { length: lines },
    (_, line) => `line ${line} of tool ${slot} in turn ${turn}: value=${(turn * 97 + line) % 977}`,
  ).join('\n');
  return header + body;
}

// One turn = user prompt + assistant answer (thinking + markdown + 2 tools) +
// 2 tool results. Roughly 10 kB of payload per turn, like a real coding session.
export function buildSessionRows(id, cwd, turns, shape = {}) {
  const resultLines = shape.resultLines ?? 40;
  const thinkingRepeat = shape.thinkingRepeat ?? 14;
  const textRepeat = shape.textRepeat ?? 10;
  const rows = [{ type: 'session', id, cwd, timestamp: '2026-10-01T12:00:00Z' }];
  let previous = id;
  const push = (entry) => {
    rows.push({ ...entry, parentId: previous });
    previous = entry.id;
  };
  for (let turn = 0; turn < turns; turn += 1) {
    const at = (offset) => new Date(1790856000000 + turn * 60000 + offset).toISOString();
    push({
      type: 'message',
      id: `${id}-u${turn}`,
      timestamp: at(0),
      message: {
        role: 'user',
        timestamp: at(0),
        content: `PROMPT ${turn}: inspect module ${turn} and report the measured numbers.`,
      },
    });
    push({
      type: 'message',
      id: `${id}-a${turn}`,
      timestamp: at(1000),
      message: {
        role: 'assistant',
        timestamp: at(1000),
        stopReason: 'stop',
        model: 'fixture/model',
        provider: 'fixture',
        content: [
          {
            type: 'thinking',
            thinking:
              `Reasoning for turn ${turn}. ` +
              'I compare the measured values and keep the plan short. '.repeat(thinkingRepeat),
          },
          {
            type: 'text',
            text:
              `ANSWER ${turn}\n\nHere is the **result** for module ${turn} with an inline \`token\`.\n\n` +
              CODE +
              '\n\n' +
              `- first measured point ${turn}\n- second measured point ${turn}\n- third measured point ${turn}\n\n` +
              'Detailed paragraph describing the outcome of the step. '.repeat(textRepeat),
          },
          { type: 'toolCall', id: `${id}-t${turn}-0`, name: 'ipython', arguments: { code: `inspect(${turn})` } },
          { type: 'toolCall', id: `${id}-t${turn}-1`, name: 'bash', arguments: { command: `ls -la part-${turn}` } },
        ],
      },
    });
    for (const slot of [0, 1])
      push({
        type: 'message',
        id: `${id}-r${turn}-${slot}`,
        timestamp: at(2000 + slot),
        message: {
          role: 'toolResult',
          toolCallId: `${id}-t${turn}-${slot}`,
          toolName: slot ? 'bash' : 'ipython',
          isError: false,
          content: toolResult(turn, slot, resultLines),
        },
      });
  }
  return rows;
}

export async function createLongFixture({ turns = 500, id = 'long-conversation', ...shape } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'studio-first-paint-'));
  const cwd = join(temp, 'FirstPaintFixture');
  const sessionDir = join(temp, 'sessions');
  await Promise.all([cwd, sessionDir].map((p) => mkdir(p)));
  const rows = buildSessionRows(id, cwd, turns, shape);
  const file = join(sessionDir, `${id}.jsonl`);
  await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  return { temp, cwd, sessionDir, id, file, rows: rows.length };
}
