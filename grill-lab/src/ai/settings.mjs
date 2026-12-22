// GLM first, Gemma as backup: both free hosts (Decart, Google AI Studio) pass the "keep no data" filter below.
export const MODEL = 'z-ai/glm-5.3:free';
export const BACKUP_MODELS = ['google/gemma-4-31b-it:free'];
export const PROVIDER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const TIMEOUT_MS = 170000;
export const MAX_ATTEMPTS = 2;
export const MAX_REPLY_TOKENS = 4000;
export const MAX_TEXT_CHARS = 1000;
// Gemma 4 26B: on Dec 22 it passed the app's reply check on every real call (8 of 8), while GLM 4.7 Flash
// failed it twice in a row in one turn. Free-plan model, JSON mode, thinking turned off in callModel.
export const CLOUDFLARE_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const CLOUDFLARE_URL = 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1/chat/completions';
// Every OpenRouter request asks only for hosts that keep no data (provider routing, data_collection "deny"),
// so the no-training rule is kept in the code, whatever the OpenRouter account's privacy settings say.
export const OPENROUTER_PROVIDER = { data_collection: 'deny' };
