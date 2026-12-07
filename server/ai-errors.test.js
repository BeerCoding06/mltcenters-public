import { describe, expect, it } from 'vitest';
import { classifyAiError } from './ai-errors.js';

describe('classifyAiError', () => {
  it('maps auth failures to ai_auth without leaking the provider message', () => {
    expect(classifyAiError({ status: 401, message: '401 Invalid API Key' })).toEqual({ status: 503, code: 'ai_auth' });
  });
  it('maps rate limits to ai_busy', () => {
    expect(classifyAiError({ status: 429 }).code).toBe('ai_busy');
  });
  it('maps timeouts to ai_timeout', () => {
    expect(classifyAiError({ name: 'APIConnectionTimeoutError', message: 'Request timed out.' }).code).toBe('ai_timeout');
  });
  it('maps anything else to ai_unavailable', () => {
    expect(classifyAiError(new Error('boom')).code).toBe('ai_unavailable');
  });
});
