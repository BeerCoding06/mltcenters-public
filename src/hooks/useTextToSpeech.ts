import { useCallback, useEffect, useRef, useState } from 'react';
import { ANALYTICS_EVENTS } from '@/analytics/analytics-context';
import { track } from '@/analytics/track';

/** ความเร็วพูดช้า ชัด (สำหรับเด็ก) */
const CHILD_SPEECH_RATE = 0.72;
const CHILD_SPEECH_PITCH = 1.08;
/** Chrome speechSynthesis sometimes never fires onend — force settle */
const TTS_WATCHDOG_MIN_MS = 8_000;
const TTS_WATCHDOG_MS_PER_CHAR = 90;
/** Chrome drops an utterance queued in the same tick as cancel() — wait a beat */
const CANCEL_SETTLE_MS = 60;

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
    if (!synth || unlockedRef.current) return;
    unlockedRef.current = true;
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
  }, [synth]);

  const stop = useCallback(() => {
    clearWatchdog();
    genRef.current += 1;
    utteranceRef.current = null;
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
  }, [synth, clearWatchdog]);

  const speak = useCallback(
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

  return { speak, stop, unlockAudio, isSpeaking, audioBlocked };
}
