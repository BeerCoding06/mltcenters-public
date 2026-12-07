import { describe, expect, it, vi } from 'vitest';
import {
  adaptChatParams,
  defaultFallbackModel,
  isModelUnavailable,
  withModelFallback,
} from './ai-model.js';

const retired = Object.assign(
  new Error('404 The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.'),
  { status: 404 }
);

function fakeClient(impl) {
  const create = vi.fn(impl);
  return { client: { chat: { completions: { create } } }, create };
}

describe('adaptChatParams', () => {
  it('leaves non-reasoning models untouched', () => {
    const p = { model: 'llama-3.1-8b-instant', max_tokens: 220, frequency_penalty: 0.5 };
    expect(adaptChatParams(p)).toBe(p);
  });
  it('gives reasoning models token headroom and drops penalties', () => {
    const out = adaptChatParams({ model: 'openai/gpt-oss-120b', max_tokens: 220, presence_penalty: 0.4 });
    expect(out).toEqual({ model: 'openai/gpt-oss-120b', reasoning_effort: 'low', max_completion_tokens: 1020 });
  });
});

describe('isModelUnavailable', () => {
  it('detects a retired model', () => expect(isModelUnavailable(retired)).toBe(true));
  it('ignores auth errors', () => expect(isModelUnavailable({ status: 401, message: 'Invalid API Key' })).toBe(false));
});

describe('defaultFallbackModel', () => {
  it('uses gpt-oss on Groq only', () => {
    expect(defaultFallbackModel('https://api.groq.com/openai/v1')).toBe('openai/gpt-oss-120b');
    expect(defaultFallbackModel(undefined)).toBe('');
  });
});

describe('withModelFallback', () => {
  it('switches to the fallback once and keeps using it', async () => {
    const { client, create } = fakeClient(async (p) => {
      if (p.model === 'llama-3.3-70b-versatile') throw retired;
      return { model: p.model };
    });
    withModelFallback(client, { fallbackModel: 'openai/gpt-oss-120b', log: { warn() {} } });
    const params = { model: 'llama-3.3-70b-versatile', messages: [], max_tokens: 100 };
    expect((await client.chat.completions.create(params)).model).toBe('openai/gpt-oss-120b');
    expect((await client.chat.completions.create(params)).model).toBe('openai/gpt-oss-120b');
    expect(create).toHaveBeenCalledTimes(3);
  });
  it('rethrows other errors', async () => {
    const { client } = fakeClient(async () => {
      throw Object.assign(new Error('Invalid API Key'), { status: 401 });
    });
    withModelFallback(client, { fallbackModel: 'openai/gpt-oss-120b' });
    await expect(client.chat.completions.create({ model: 'x', messages: [] })).rejects.toThrow('Invalid API Key');
  });
});
