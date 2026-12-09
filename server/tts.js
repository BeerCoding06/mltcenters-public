/**
 * Text-to-speech via the OpenAI-compatible /audio/speech endpoint (Groq Orpheus / OpenAI).
 * Browsers' built-in speechSynthesis is unreliable (Chrome on macOS can hang with no sound),
 * so the assessment page plays audio from here and only falls back to speechSynthesis.
 */
import { classifyAiError, AI_ERROR_TEXT } from './ai-errors.js';

/** Groq Orpheus accepts at most 200 characters per request; the client sends sentence chunks. */
export const TTS_MAX_CHARS = 200;
const CACHE_MAX_ENTRIES = 300;

export function resolveTtsConfig(baseUrl, env = process.env) {
  const onGroq = /groq\.com/i.test(String(baseUrl || ''));
  const model = env.TTS_MODEL || (onGroq ? 'canopylabs/orpheus-v1-english' : 'tts-1');
  const voice = env.TTS_VOICE || (onGroq ? 'hannah' : 'nova');
  const format = env.TTS_FORMAT || (onGroq ? 'wav' : 'mp3');
  const enabled = env.TTS_ENABLED !== 'false';
  return { model, voice, format, enabled };
}

/** Split text into chunks of at most `max` chars, preferring sentence then word boundaries. */
export function splitForTts(text, max = TTS_MAX_CHARS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [clean];
  const chunks = [];
  let current = '';
  const push = (s) => {
    const t = s.trim();
    if (t) chunks.push(t);
  };
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (sentence.length > max) {
      push(current);
      current = '';
      let rest = sentence;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(' ', max);
        if (cut < max / 2) cut = max;
        push(rest.slice(0, cut));
        rest = rest.slice(cut).trim();
      }
      current = rest;
      continue;
    }
    if (current && current.length + 1 + sentence.length > max) {
      push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  push(current);
  return chunks;
}

export function createTtsHandler(openai, config) {
  const cache = new Map();
  const mime = config.format === 'mp3' ? 'audio/mpeg' : `audio/${config.format}`;

  return async function ttsHandler(req, res) {
    if (!openai || !config.enabled) {
      return res.status(503).json({ error: 'Text-to-speech is not available.', code: 'tts_disabled' });
    }
    const text = String(req.body?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    if (text.length > TTS_MAX_CHARS) {
      return res.status(413).json({ error: `text must be at most ${TTS_MAX_CHARS} characters` });
    }

    const key = `${config.model}|${config.voice}|${text}`;
    let audio = cache.get(key);
    try {
      if (!audio) {
        const response = await openai.audio.speech.create({
          model: config.model,
          voice: config.voice,
          input: text,
          response_format: config.format,
        });
        audio = Buffer.from(await response.arrayBuffer());
        cache.set(key, audio);
        if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
      } else {
        // refresh LRU position
        cache.delete(key);
        cache.set(key, audio);
      }
      res.set('Content-Type', mime);
      res.set('Cache-Control', 'public, max-age=86400');
      return res.send(audio);
    } catch (err) {
      const { status, code } = classifyAiError(err);
      console.error(`[tts] ${code}:`, err?.status || '', err?.message || err);
      return res.status(status).json({ error: AI_ERROR_TEXT[code], code });
    }
  };
}
