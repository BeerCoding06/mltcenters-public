import { useCallback, useEffect, useRef, useState } from 'react';
import { ANALYTICS_EVENTS } from '@/analytics/analytics-context';
import { track } from '@/analytics/track';
import { splitForTts } from '@/lib/tts-chunks';

/** ความเร็วพูดช้า ชัด (สำหรับเด็ก) */
const CHILD_SPEECH_RATE = 0.72;
const CHILD_SPEECH_PITCH = 1.08;
/** Chrome speechSynthesis sometimes never fires onend — force settle */
const TTS_WATCHDOG_MIN_MS = 8_000;
const TTS_WATCHDOG_MS_PER_CHAR = 90;
/** Chrome drops an utterance queued in the same tick as cancel() — wait a beat */
const CANCEL_SETTLE_MS = 60;

/** Server voice is a little fast for young learners; preservesPitch keeps it natural */
const SERVER_PLAYBACK_RATE = 0.9;
const SERVER_TTS_FETCH_TIMEOUT_MS = 12_000;
/** Safety net if an audio chunk never fires ended/error */
const SERVER_CHUNK_MAX_MS = 30_000;
/** Codes meaning server TTS will not work this session: go straight to the browser voice */
const SERVER_TTS_OFF_CODES = new Set(['tts_disabled', 'ai_auth']);
const SILENT_WAV =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

/** No onstart within this time = the browser is not playing it */
const TTS_START_TIMEOUT_MS = 2_500;

const PREFERRED_VOICE_RE = /Samantha|Karen|Daniel|Aria|Jenny|Guy|Zira|David/i;

/**
 * Prefer voices built into the device: Chrome's "Google …" voices are fetched over
 * the network and often fail silently (no start, no error).
 */
export function pickEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const en = voices.filter((v) => /^en[-_]/i.test(v.lang) || v.lang === 'en');
  const local = en.filter((v) => v.localService);
  const us = (list: SpeechSynthesisVoice[]) => list.filter((v) => /^en[-_]US/i.test(v.lang));
  return (
    local.find((v) => PREFERRED_VOICE_RE.test(v.name)) ||
    us(local)[0] ||
    local[0] ||
    us(en)[0] ||
    en[0]
  );
}

export function useTextToSpeech() {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const unlockedRef = useRef(false);
  const watchdogRef = useRef<number | null>(null);
  /** Bumped on every speak/stop; callbacks from an older utterance are ignored */
  const genRef = useRef(0);
  /** Hold the live utterance so Chrome does not garbage-collect it before onend */
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const startTimerRef = useRef<number | null>(null);
  const noStartTimerRef = useRef<number | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  /** True after the browser refused to play speech even with the default voice */
  const [audioBlocked, setAudioBlocked] = useState(false);
  /** null = untried, false = server TTS unavailable this session */
  const serverTtsRef = useRef<boolean | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const audioDoneRef = useRef<((ok: boolean) => void) | null>(null);

  const getAudioEl = useCallback(() => {
    if (typeof Audio === 'undefined') return null;
    if (!audioElRef.current) {
      const el = new Audio();
      el.preload = 'auto';
      audioElRef.current = el;
    }
    return audioElRef.current;
  }, []);

  const stopServerAudio = useCallback(() => {
    const el = audioElRef.current;
    if (el) {
      el.onplaying = el.onended = el.onerror = null;
      try {
        el.pause();
      } catch {
        /* ignore */
      }
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    const done = audioDoneRef.current;
    audioDoneRef.current = null;
    done?.(false);
  }, []);

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current != null) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    if (startTimerRef.current != null) {
      window.clearTimeout(startTimerRef.current);
      startTimerRef.current = null;
    }
    if (noStartTimerRef.current != null) {
      window.clearTimeout(noStartTimerRef.current);
      noStartTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!synth) return;
    const load = () => {
      voicesRef.current = synth.getVoices();
    };
    load();
    synth.addEventListener?.('voiceschanged', load);
    // Safari / older Chrome
    synth.onvoiceschanged = load;
    return () => {
      clearWatchdog();
      try {
        synth.cancel();
      } catch {
        /* ignore */
      }
      synth.onvoiceschanged = null;
      synth.removeEventListener?.('voiceschanged', load);
    };
  }, [synth, clearWatchdog]);

  const unlockAudio = useCallback(() => {
    if (unlockedRef.current) return;
    unlockedRef.current = true;
    // iOS only lets an <audio> element play later if it first played inside a tap
    const el = getAudioEl();
    if (el && !audioUrlRef.current) {
      el.src = SILENT_WAV;
      el.play().catch(() => {
        /* ignore */
      });
    }
    if (!synth) return;
    const gen = genRef.current;
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0.01;
      u.rate = 2;
      synth.speak(u);
      window.setTimeout(() => {
        // Only clear the silent unlock — never a real reply queued since (that cut the greeting).
        if (genRef.current !== gen) return;
        try {
          synth.cancel();
        } catch {
          /* ignore */
        }
      }, 80);
    } catch {
      /* ignore */
    }
  }, [synth, getAudioEl]);

  const stop = useCallback(() => {
    clearWatchdog();
    genRef.current += 1;
    utteranceRef.current = null;
    stopServerAudio();
    if (!synth) {
      setIsSpeaking(false);
      return;
    }
    try {
      synth.cancel();
    } catch {
      /* ignore */
    }
    setIsSpeaking(false);
  }, [synth, clearWatchdog, stopServerAudio]);

  const speakWithBrowser = useCallback(
    (text: string, onEnd?: () => void) => {
      if (!synth) {
        onEnd?.();
        return;
      }
      const t = String(text || '').trim();
      if (!t) {
        onEnd?.();
        return;
      }

      clearWatchdog();
      const gen = ++genRef.current;
      const hadQueue = synth.speaking || synth.pending;
      try {
        synth.cancel();
      } catch {
        /* ignore */
      }

      if (voicesRef.current.length === 0) voicesRef.current = synth.getVoices();
      const preferredVoice = pickEnglishVoice(voicesRef.current) ?? null;

      let settled = false;
      const settle = () => {
        // A cancelled older utterance fires onerror late: it must not end this one.
        if (settled || genRef.current !== gen) return;
        settled = true;
        utteranceRef.current = null;
        clearWatchdog();
        setIsSpeaking(false);
        onEnd?.();
      };

      const watchdogMs = Math.max(
        TTS_WATCHDOG_MIN_MS,
        Math.ceil((t.length * TTS_WATCHDOG_MS_PER_CHAR) / CHILD_SPEECH_RATE)
      );

      /** attempt 0: preferred voice; attempt 1: browser default voice */
      const attempt = (n: 0 | 1, delayMs: number) => {
        let started = false;
        const u = new SpeechSynthesisUtterance(t);
        u.lang = 'en-US';
        u.rate = CHILD_SPEECH_RATE;
        u.pitch = CHILD_SPEECH_PITCH;
        u.volume = 1;
        if (n === 0 && preferredVoice) u.voice = preferredVoice;

        const giveUpOrRetry = () => {
          if (settled || genRef.current !== gen || started) return;
          clearWatchdog();
          try {
            synth.cancel();
          } catch {
            /* ignore */
          }
          if (n === 0) {
            attempt(1, CANCEL_SETTLE_MS);
          } else {
            setAudioBlocked(true);
            settle();
          }
        };

        u.onstart = () => {
          if (genRef.current !== gen) return;
          started = true;
          if (noStartTimerRef.current != null) {
            window.clearTimeout(noStartTimerRef.current);
            noStartTimerRef.current = null;
          }
          setAudioBlocked(false);
          setIsSpeaking(true);
          track(ANALYTICS_EVENTS.TTS_STARTED);
          watchdogRef.current = window.setTimeout(() => {
            watchdogRef.current = null;
            if (import.meta.env.DEV) console.warn('[tts] watchdog fired — forcing speech end');
            try {
              synth.cancel();
            } catch {
              /* ignore */
            }
            settle();
          }, watchdogMs);
        };
        u.onend = () => {
          if (!started) return giveUpOrRetry();
          track(ANALYTICS_EVENTS.TTS_COMPLETED);
          settle();
        };
        u.onerror = () => {
          if (!started) return giveUpOrRetry();
          settle();
        };

        utteranceRef.current = u;
        const start = () => {
          startTimerRef.current = null;
          if (genRef.current !== gen || settled) return;
          try {
            synth.speak(u);
            if (synth.paused) synth.resume();
          } catch {
            giveUpOrRetry();
            return;
          }
          noStartTimerRef.current = window.setTimeout(() => {
            noStartTimerRef.current = null;
            giveUpOrRetry();
          }, TTS_START_TIMEOUT_MS);
        };
        if (delayMs > 0) startTimerRef.current = window.setTimeout(start, delayMs);
        else start();
      };

      attempt(0, hadQueue ? CANCEL_SETTLE_MS : 0);
    },
    [synth, clearWatchdog]
  );

  const fetchTtsChunk = useCallback(async (chunk: string): Promise<Blob | null> => {
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunk }),
        signal: AbortSignal.timeout?.(SERVER_TTS_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (res.status === 404 || SERVER_TTS_OFF_CODES.has(data?.code)) serverTtsRef.current = false;
        return null;
      }
      const blob = await res.blob();
      if (!blob.size) return null;
      serverTtsRef.current = true;
      return blob;
    } catch {
      return null;
    }
  }, []);

  /** Resolves true when the chunk played to the end, false if it could not play */
  const playBlob = useCallback(
    (blob: Blob, gen: number) =>
      new Promise<boolean>((resolve) => {
        const el = getAudioEl();
        if (!el || genRef.current !== gen) return resolve(false);
        if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        let finished = false;
        const safety = window.setTimeout(() => finish(true), SERVER_CHUNK_MAX_MS);
        function finish(ok: boolean) {
          if (finished) return;
          finished = true;
          window.clearTimeout(safety);
          if (audioDoneRef.current === finish) audioDoneRef.current = null;
          if (el) el.onplaying = el.onended = el.onerror = null;
          resolve(ok);
        }
        audioDoneRef.current = finish;

        el.onplaying = () => {
          if (genRef.current !== gen) return;
          setAudioBlocked(false);
          setIsSpeaking(true);
        };
        el.onended = () => finish(true);
        el.onerror = () => finish(false);
        el.src = url;
        el.playbackRate = SERVER_PLAYBACK_RATE;
        el.play().catch(() => finish(false));
      }),
    [getAudioEl]
  );

  const speak = useCallback(
    (text: string, onEnd?: () => void) => {
      const t = String(text || '').trim();
      if (!t) {
        onEnd?.();
        return;
      }
      if (serverTtsRef.current === false || typeof Audio === 'undefined') {
        speakWithBrowser(t, onEnd);
        return;
      }

      clearWatchdog();
      stopServerAudio();
      try {
        synth?.cancel();
      } catch {
        /* ignore */
      }
      const gen = ++genRef.current;
      const chunks = splitForTts(t);

      void (async () => {
        let next: Promise<Blob | null> | null = fetchTtsChunk(chunks[0]);
        let startedTracking = false;
        for (let i = 0; i < chunks.length; i++) {
          const blob = await next;
          if (genRef.current !== gen) return;
          // Prefetch the next sentence while this one plays
          next = i + 1 < chunks.length ? fetchTtsChunk(chunks[i + 1]) : null;
          const ok = blob ? await playBlob(blob, gen) : false;
          if (genRef.current !== gen) return;
          if (!ok) {
            // Server voice failed: say the rest with the browser voice
            speakWithBrowser(chunks.slice(i).join(' '), onEnd);
            return;
          }
          if (!startedTracking) {
            startedTracking = true;
            track(ANALYTICS_EVENTS.TTS_STARTED);
          }
        }
        if (genRef.current !== gen) return;
        if (audioUrlRef.current) {
          URL.revokeObjectURL(audioUrlRef.current);
          audioUrlRef.current = null;
        }
        track(ANALYTICS_EVENTS.TTS_COMPLETED);
        setIsSpeaking(false);
        onEnd?.();
      })();
    },
    [synth, clearWatchdog, stopServerAudio, fetchTtsChunk, playBlob, speakWithBrowser]
  );

  return { speak, stop, unlockAudio, isSpeaking, audioBlocked };
}
