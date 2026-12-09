/**
 * Speech-to-text via OpenAI-compatible Whisper (Groq / OpenAI).
 * Accepts raw audio body (preferred) or JSON { audioBase64, mimeType, language }.
 */
import { toFile } from 'openai';
import { classifyAiError, AI_ERROR_TEXT } from './ai-errors.js';

function extFromMime(mimeType = '') {
  if (mimeType.includes('mp4')) return 'mp4';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  return 'webm';
}

/**
 * Whisper invents text for noise ("Thank you.", "Thanks for watching!").
 * Drop segments it marks as probably not speech, and known caption-style hallucinations.
 */
const HALLUCINATION_RE =
  /^(?:(?:thanks?|thank you) for watching|please subscribe|subtitles? by|subscribe to|.*amara\.org)\b.{0,60}$|^\[?(?:music|applause|silence|blank_audio)\]?\.?$|^you\.?$/i;

export function speechTextFromVerbose(result) {
  const segments = Array.isArray(result?.segments) ? result.segments : null;
  if (!segments) return String(result?.text || '');
  return segments
    .filter((seg) => {
      const noSpeech = Number(seg?.no_speech_prob) || 0;
      const logprob = Number(seg?.avg_logprob);
      const compression = Number(seg?.compression_ratio) || 0;
      if (noSpeech >= 0.85) return false;
      if (noSpeech >= 0.5 && Number.isFinite(logprob) && logprob <= -0.8) return false;
      if (compression > 2.6) return false;
      return true;
    })
    .map((seg) => String(seg?.text || ''))
    .join(' ');
}

export function isLikelyHallucination(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return !t || HALLUCINATION_RE.test(t);
}

async function transcribeBuffer(openai, buffer, mimeType, language, whisperModel) {
  if (!buffer || buffer.length < 256) {
    const err = new Error('Audio too short');
    err.status = 400;
    throw err;
  }
  if (buffer.length > 8_000_000) {
    const err = new Error('Audio too large');
    err.status = 413;
    throw err;
  }

  const ext = extFromMime(mimeType);
  const file = await toFile(buffer, `speech.${ext}`, {
    type: mimeType || `audio/${ext}`,
  });

  const result = await openai.audio.transcriptions.create({
    file,
    model: whisperModel,
    language: language === 'th' ? 'th' : 'en',
    response_format: 'verbose_json',
    temperature: 0,
  });

  const text = speechTextFromVerbose(result).replace(/\s+/g, ' ').trim();
  return isLikelyHallucination(text) ? '' : text;
}

export function createTranscribeHandler(openai, options = {}) {
  const whisperModel =
    options.whisperModel ||
    process.env.WHISPER_MODEL ||
    process.env.OPENAI_WHISPER_MODEL ||
    'whisper-large-v3';

  return async function transcribeHandler(req, res) {
    if (!openai) {
      return res.status(503).json({
        error: 'AI API key not configured. Set OPENAI_API_KEY or AI_GATEWAY_API_KEY.',
      });
    }

    try {
      let buffer;
      let mimeType = 'audio/webm';
      let language = 'en';

      if (Buffer.isBuffer(req.body)) {
        buffer = req.body;
        mimeType = String(req.headers['content-type'] || mimeType).split(';')[0].trim();
        language = String(req.headers['x-speech-language'] || language);
      } else if (req.body?.audioBase64) {
        // Legacy JSON fallback
        const { audioBase64, mimeType: mt, language: lang } = req.body;
        if (typeof audioBase64 !== 'string') {
          return res.status(400).json({ error: 'audioBase64 is required' });
        }
        if (audioBase64.length > 10_000_000) {
          return res.status(413).json({ error: 'Audio too large' });
        }
        buffer = Buffer.from(audioBase64, 'base64');
        mimeType = mt || mimeType;
        language = lang || language;
      } else {
        return res.status(400).json({
          error: 'Send raw audio body (audio/*) or JSON audioBase64',
        });
      }

      const text = await transcribeBuffer(openai, buffer, mimeType, language, whisperModel);
      return res.json({ text, model: whisperModel });
    } catch (err) {
      // Our own input checks (too short / too large) keep their 400/413 message.
      if ((err?.status === 400 || err?.status === 413) && !err?.headers) {
        return res.status(err.status).json({ error: err.message });
      }
      const { status, code } = classifyAiError(err);
      console.error(`[transcribe] ${code}:`, err?.status || '', err?.message || err);
      return res.status(status).json({ error: AI_ERROR_TEXT[code], code });
    }
  };
}
