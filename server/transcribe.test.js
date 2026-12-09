import { describe, expect, it } from 'vitest';
import { isLikelyHallucination, speechTextFromVerbose } from './transcribe.js';

describe('speechTextFromVerbose', () => {
  it('drops segments Whisper marks as non-speech', () => {
    const text = speechTextFromVerbose({
      text: 'My name is Tom. Thank you.',
      segments: [
        { text: ' My name is Tom.', no_speech_prob: 0.02, avg_logprob: -0.2, compression_ratio: 1.1 },
        { text: ' Thank you.', no_speech_prob: 0.9, avg_logprob: -0.3, compression_ratio: 1 },
      ],
    });
    expect(text.trim()).toBe('My name is Tom.');
  });
  it('falls back to text when there are no segments', () => {
    expect(speechTextFromVerbose({ text: 'Hello' })).toBe('Hello');
  });
});

describe('isLikelyHallucination', () => {
  it('flags caption-style phrases from noise', () => {
    for (const t of ['Thanks for watching!', 'Thank you for watching.', 'you', '[Music]', 'Subtitles by the Amara.org community']) {
      expect(isLikelyHallucination(t)).toBe(true);
    }
  });
  it('keeps real answers', () => {
    for (const t of ['You are my friend.', 'Thank you, I like pizza.', 'I watch movies']) {
      expect(isLikelyHallucination(t)).toBe(false);
    }
  });
});
