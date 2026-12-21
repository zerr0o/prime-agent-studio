// Anthropic release metadata, verified 2026-09-23:
// https://platform.claude.com/docs/en/models/opus-5-5/overview
import { register } from 'node:module';
import { realpathSync } from 'node:fs';

export const ANTHROPIC_OPUS_55 = {
  id: 'claude-opus-5-5',
  name: 'Claude Opus 5.5',
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  reasoning: true,
  thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' },
  input: ['text', 'image'],
  cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  contextWindow: 1000000,
  maxTokens: 128000,
};

// https://platform.claude.com/docs/en/models/fable-5-2/overview (verified 2026-11-11)
export const ANTHROPIC_FABLE_52 = {
  id: 'claude-fable-5-2',
  name: 'Claude Fable 5.2',
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  reasoning: true,
  thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' },
  input: ['text', 'image'],
  cost: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  contextWindow: 1000000,
  maxTokens: 128000,
};

// Opus 5.6 and Sonnet 5.6, verified 2026-12-21: same limits and effort levels as Opus 5.5.
// https://platform.claude.com/docs/en/models/opus-5-6/overview
// https://platform.claude.com/docs/en/models/sonnet-5-6/overview
export const ANTHROPIC_OPUS_56 = { ...ANTHROPIC_OPUS_55, id: 'claude-opus-5-6', name: 'Claude Opus 5.6' };
export const ANTHROPIC_SONNET_56 = {
  ...ANTHROPIC_OPUS_55,
  id: 'claude-sonnet-5-6',
  name: 'Claude Sonnet 5.6',
  cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

// OpenAI release metadata: GPT-6 verified 2026-09-23; GPT-6.1 Sol 2026-09-29.
// GPT-6.2 Astra/Sol verified 2026-11-17 (Standard short-context prices, 30m cache writes).
// https://developers.openai.com/api/docs/models/gpt-6.2-astra
// https://developers.openai.com/api/docs/models/gpt-6.2-sol
// https://developers.openai.com/api/docs/models/gpt-6-sol
// https://developers.openai.com/api/docs/models/gpt-6-luna
// https://developers.openai.com/api/docs/models/gpt-6.1-sol
// https://developers.openai.com/api/docs/models/gpt-6.1-terra (verified 2026-10-27)
export const OPENAI_GPT6_MODELS = [
  {
    id: 'gpt-6-sol',
    name: 'GPT-6 Sol',
    cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  },
  {
    id: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  },
  {
    id: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' },
  },
  {
    id: 'gpt-6.1-terra',
    name: 'GPT-6.1 Terra',
    cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  },
  {
    id: 'gpt-6.2-astra',
    name: 'GPT-6.2 Astra',
    cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' },
  },
  {
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' },
  },
  // GPT-6.3 Astra verified 2026-12-12: Standard short-context rates, 30m cache write.
  // https://developers.openai.com/api/docs/models/gpt-6.3-astra
  // Studio transports text and images only, including browser element cards.
  {
    id: 'gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' },
  },
].map((model) => ({
  api: 'openai-responses',
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  reasoning: true,
  thinkingLevelMap: { off: 'none', minimal: null, xhigh: 'xhigh', max: 'max' },
  input: ['text', 'image'],
  contextWindow: 1050000,
  maxTokens: 128000,
  ...model,
}));

// Codex sign-in is separate from API billing. Keep its per-model default context:
// Terra and GPT-6.2 Sol: 500K; Astra: 272K (not their 872K maximum).
// GPT-6.2 metadata: minimum client 0.166.0, verified in the live catalog 2026-11-17.
// GPT-6.3 Astra verified 2026-12-12: 272K default; ultra and persistent are not Studio efforts.
// https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/models-manager/models.json
// https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json
// https://developers.openai.com/codex/models
// Codex ultra uses automatic delegation; the current native engine exposes low..max only.
// https://github.com/openai/codex/blob/126a0ee92ed2c5e73cd8a8f7e37563e8527552d7/codex-rs/models-manager/models.json
// Sol/Luna verified against the authenticated catalog; GPT-6.1 Sol against
// https://github.com/openai/codex/blob/rust-v0.159.1/codex-rs/models-manager/models.json
// The API output cap is Studio's budget, not a documented subscription limit.
// Keep the native account entitlement check; this grants no access.
export const OPENAI_CODEX_GPT6_MODELS = OPENAI_GPT6_MODELS.map((model) => ({
  ...model,
  api: 'openai-codex-responses',
  provider: 'openai-codex',
  baseUrl: 'https://chatgpt.com/backend-api',
  thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: 'max' },
  contextWindow: ['gpt-6.1-terra', 'gpt-6.2-sol'].includes(model.id) ? 500000 : 272000,
}));

// Gemini Developer API (not the Google AI subscription). Standard USD per 1M tokens:
// https://aistudio.google.com/docs/pricing — implicit caching only. Carbon's introductory
// price ends on Nov 30, 2026. Snapshot the applicable estimate when the native catalog loads.
// The 1M window is shared by input/output; synchronous generation defaults to 64K output.
export function geminiCarbonCost(at = Date.now()) {
  return at < Date.UTC(2026, 11, 1)
    ? { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0 }
    : { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 };
}
export const GOOGLE_GEMINI4_MODELS = [
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
  },
  {
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    cost: geminiCarbonCost(),
    thinkingLevelMap: { off: null, minimal: null, xhigh: null, max: null },
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
  },
].map((model) => ({
  api: 'google-generative-ai',
  provider: 'google',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  reasoning: true,
  thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: null },
  input: ['text', 'image'],
  contextWindow: 1048576,
  maxTokens: 65536,
  ...model,
}));

export const STUDIO_MODELS = [
  ANTHROPIC_OPUS_55,
  ANTHROPIC_FABLE_52,
  ANTHROPIC_OPUS_56,
  ANTHROPIC_SONNET_56,
  ...OPENAI_GPT6_MODELS,
  ...OPENAI_CODEX_GPT6_MODELS,
  ...GOOGLE_GEMINI4_MODELS,
];

// GPT-6.3 Astra minimal_client_version, verified 2026-12-12 in the pinned Codex catalog above.
// This floor affects catalog requests for every Codex model, not account access or newer clients.
export const CODEX_CATALOG_CLIENT_VERSION = '0.177.0';

// Fable 5.2 requires Claude Code 2.1.321 or newer (also covers Opus 5.5).
// https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan
// Raise only the native adapter's default identity, not user header overrides.
export const ANTHROPIC_CLAUDE_CODE_CLIENT_VERSION = '2.1.321';

const registered = new Set();

// Direct server/worker imports need the same compatibility layer as native
// agents. Runtime processes inherit it through Studio's transport loader.
export function registerStudioModelSupport(packageDir) {
  const packageRoot = realpathSync(packageDir);
  if (registered.has(packageRoot)) return;
  register('../runtime/studio-models-hook.mjs', import.meta.url, { data: { packageRoot } });
  registered.add(packageRoot);
}
