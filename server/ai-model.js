/**
 * Chat-model compatibility layer for the OpenAI-compatible client (Groq / OpenAI).
 * - Reasoning models (gpt-oss, qwen3, deepseek-r1) spend output tokens on hidden
 *   reasoning, so a small max_tokens can return an empty reply: give them headroom
 *   and keep reasoning short.
 * - Providers retire models (Groq shut down llama-3.3-70b-versatile for free tiers):
 *   when the configured model is gone, switch to a fallback instead of failing every call.
 */

const REASONING_MODEL_RE = /gpt-oss|qwen3|deepseek-r1/i;
const REASONING_HEADROOM_TOKENS = 800;

export function isReasoningModel(model) {
  return REASONING_MODEL_RE.test(String(model || ''));
}

export function isModelUnavailable(err) {
  const status = Number(err?.status) || 0;
  const code = String(err?.code || err?.error?.code || '');
  if (/model_(decommissioned|not_found)/i.test(code)) return true;
  const msg = String(err?.message || '');
  return (
    (status === 404 || status === 400) &&
    /model/i.test(msg) &&
    /does not exist|decommissioned|not found|no longer supported/i.test(msg)
  );
}

export function adaptChatParams(params) {
  if (!isReasoningModel(params.model)) return params;
  const { max_tokens, frequency_penalty, presence_penalty, ...rest } = params;
  const budget = rest.max_completion_tokens ?? max_tokens ?? 512;
  return {
    reasoning_effort: 'low',
    ...rest,
    max_completion_tokens: budget + REASONING_HEADROOM_TOKENS,
  };
}

/** Default fallback when the env does not set AI_FALLBACK_MODEL. */
export function defaultFallbackModel(baseUrl) {
  return /groq\.com/i.test(String(baseUrl || '')) ? 'openai/gpt-oss-120b' : '';
}

/**
 * Patch client.chat.completions.create in place so every call site gets
 * param adaptation and the model fallback. Once the fallback is used it sticks.
 */
export function withModelFallback(client, { fallbackModel, log = console } = {}) {
  if (!client?.chat?.completions) return client;
  const completions = client.chat.completions;
  const original = completions.create.bind(completions);
  let override = null;

  completions.create = async (params, options) => {
    const model = override || params.model;
    try {
      return await original(adaptChatParams({ ...params, model }), options);
    } catch (err) {
      if (!fallbackModel || model === fallbackModel || !isModelUnavailable(err)) throw err;
      log.warn(
        `[ai] model "${model}" unavailable — using "${fallbackModel}". Update AI_MODEL / OPENAI_MODEL.`
      );
      override = fallbackModel;
      return original(adaptChatParams({ ...params, model: fallbackModel }), options);
    }
  };
  return client;
}
