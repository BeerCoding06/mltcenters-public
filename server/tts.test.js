import { describe, expect, it, vi } from 'vitest';
import { createTtsHandler, resolveTtsConfig, splitForTts, TTS_MAX_CHARS } from './tts.js';

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  res.send = (b) => ((res.body = b), res);
  res.set = (k, v) => ((res.headers[k] = v), res);
  return res;
}

describe('splitForTts', () => {
  it('keeps short text as one chunk', () => {
    expect(splitForTts('Hello, friend! What is your name?')).toEqual(['Hello, friend! What is your name?']);
  });
  it('splits long text at sentence boundaries under the limit', () => {
    const s = 'This is a sentence that is fairly long and keeps going for a while. ';
    const chunks = splitForTts(s.repeat(6));
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(TTS_MAX_CHARS);
    expect(chunks.join(' ')).toBe(s.repeat(6).trim());
  });
  it('splits a single overlong sentence at word boundaries', () => {
    const chunks = splitForTts('word '.repeat(80));
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(TTS_MAX_CHARS);
  });
});

describe('resolveTtsConfig', () => {
  it('uses Orpheus on Groq', () => {
    expect(resolveTtsConfig('https://api.groq.com/openai/v1', {})).toMatchObject({
      model: 'canopylabs/orpheus-v1-english',
      voice: 'hannah',
      format: 'wav',
      enabled: true,
    });
  });
});

describe('createTtsHandler', () => {
  const config = { model: 'm', voice: 'v', format: 'wav', enabled: true };

  it('returns audio and caches repeated text', async () => {
    const create = vi.fn(async () => ({ arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }));
    const handler = createTtsHandler({ audio: { speech: { create } } }, config);
    for (let i = 0; i < 2; i++) {
      const res = mockRes();
      await handler({ body: { text: 'Hello there!' } }, res);
      expect(res.headers['Content-Type']).toBe('audio/wav');
      expect([...res.body]).toEqual([1, 2, 3]);
    }
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('rejects text over the limit', async () => {
    const res = mockRes();
    await createTtsHandler({ audio: { speech: { create: vi.fn() } } }, config)(
      { body: { text: 'a'.repeat(TTS_MAX_CHARS + 1) } },
      res
    );
    expect(res.statusCode).toBe(413);
  });

  it('maps provider errors to a code', async () => {
    const create = vi.fn(async () => {
      throw Object.assign(new Error('Invalid API Key'), { status: 401 });
    });
    const res = mockRes();
    await createTtsHandler({ audio: { speech: { create } } }, config)({ body: { text: 'Hi' } }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ai_auth');
  });
});
