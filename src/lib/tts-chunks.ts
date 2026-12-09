/** Mirror of server/tts.js splitForTts — Groq Orpheus takes at most 200 chars per request. */
export const TTS_MAX_CHARS = 200;

/** Split text into chunks of at most `max` chars, preferring sentence then word boundaries. */
export function splitForTts(text: string, max = TTS_MAX_CHARS): string[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [clean];
  const chunks: string[] = [];
  let current = '';
  const push = (s: string) => {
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
