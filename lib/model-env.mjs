import { META_CREDENTIAL_ENV, META_PROVIDER_ID } from './meta-provider.mjs';

/** The environment variables that connect a provider, without any account in Studio. */
export const MODEL_ENV = {
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  groq: ['GROQ_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  xai: ['XAI_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  [META_PROVIDER_ID]: [META_CREDENTIAL_ENV],
};
