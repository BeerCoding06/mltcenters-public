/**
 * Map AI provider errors to a stable code; never send raw provider messages to the browser.
 * Always 503: Cloudflare replaces origin 502/504 bodies with its own page, which hides the code.
 */
export function classifyAiError(err) {
  const status = Number(err?.status) || 0;
  const name = String(err?.name || '');
  if (status === 401 || status === 403) return { status: 503, code: 'ai_auth' };
  if (status === 429) return { status: 503, code: 'ai_busy' };
  if (/timeout/i.test(name) || /timed? ?out/i.test(String(err?.message || ''))) {
    return { status: 503, code: 'ai_timeout' };
  }
  return { status: 503, code: 'ai_unavailable' };
}

export const AI_ERROR_TEXT = {
  ai_auth: 'AI service is not available right now.',
  ai_busy: 'AI service is busy. Please try again in a moment.',
  ai_timeout: 'AI took too long to answer. Please try again.',
  ai_unavailable: 'AI service had a problem. Please try again.',
};
