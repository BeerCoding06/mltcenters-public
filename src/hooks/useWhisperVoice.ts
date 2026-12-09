import { useCallback, useEffect, useRef, useState } from 'react';
import { ANALYTICS_EVENTS } from '@/analytics/analytics-context';
import { track } from '@/analytics/track';
import { dedupeSpeechTranscript, shouldIgnoreTranscript } from '@/lib/speechTranscript';

export type VoicePhase = 'idle' | 'listening' | 'transcribing';

type Options = {
  onUtterance: (text: string) => void;
  onPreview?: (text: string) => void;
  onNoSpeech?: () => void;
  /** Transcription service failed (not a mic problem). */
  onServiceError?: (code: string | undefined) => void;
  silenceThreshold?: number;
  silenceMs?: number;
  maxUtteranceMs?: number;
  minSpeechMs?: number;
};

const MAX_UPLOAD_BYTES = 6_000_000;

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

/** Listen to the room this long before detecting speech, to learn the noise floor */
const CALIBRATE_MS = 350;
/** Speech must be this many times louder than the room noise */
const NOISE_FLOOR_FACTOR = 3;
const MAX_DYNAMIC_THRESHOLD = 0.08;
/** Speech has syllables: at least one unbroken loud stretch this long (noise is spiky) */
const MIN_CONTINUOUS_MS = 220;
/** Share of the utterance that must be loud; scattered noise over seconds stays far below */
const MIN_VOICED_RATIO = 0.3;
/** How fast the noise floor follows the room while nobody is speaking */
const FLOOR_ADAPT = 0.03;

/**
 * MediaRecorder + WebAudio VAD → Whisper (/api/transcribe) as raw audio body.
 * Only sends audio with enough real voiced time: a click or cough followed by
 * silence is dropped instead of being sent to Whisper, which invents text for noise.
 */
export function useWhisperVoice({
  onUtterance,
  onPreview,
  onNoSpeech,
  onServiceError,
  silenceThreshold = 0.018,
  silenceMs = 1200,
  maxUtteranceMs = 15_000,
  minSpeechMs = 450,
}: Options) {
  const [supported, setSupported] = useState(false);
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [error, setError] = useState<string | null>(null);

  const onUtteranceRef = useRef(onUtterance);
  const onPreviewRef = useRef(onPreview);
  const onNoSpeechRef = useRef(onNoSpeech);
  const onServiceErrorRef = useRef(onServiceError);
  const phaseRef = useRef<VoicePhase>('idle');
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const speechStartedAtRef = useRef<number | null>(null);
  const lastLoudAtRef = useRef<number>(0);
  const listeningStartedAtRef = useRef<number>(0);
  /** Total time the level was above threshold (not wall time since first loud frame) */
  const voicedMsRef = useRef(0);
  const lastFrameAtRef = useRef(0);
  const noiseSumRef = useRef(0);
  const noiseFramesRef = useRef(0);
  const runMsRef = useRef(0);
  const maxRunMsRef = useRef(0);
  const floorRef = useRef(0);
  const thresholdRef = useRef(silenceThreshold);
  const stoppingRef = useRef(false);
  const mutedRef = useRef(false);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const stopRef = useRef<() => Promise<void>>(async () => undefined);
  /** True while getUserMedia is pending, so a second start() can't open a second mic */
  const startingRef = useRef(false);
  /** Bumped by cancel(); a start() that was waiting on the mic prompt checks it afterwards */
  const cancelGenRef = useRef(0);

  useEffect(() => {
    onUtteranceRef.current = onUtterance;
    onPreviewRef.current = onPreview;
    onNoSpeechRef.current = onNoSpeech;
    onServiceErrorRef.current = onServiceError;
  }, [onUtterance, onPreview, onNoSpeech, onServiceError]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    mountedRef.current = true;
    const ok =
      typeof window !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined' &&
      !!pickMimeType();
    setSupported(ok);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const cleanupAudioGraph = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    analyserRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
  }, []);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const setPhaseSafe = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    if (mountedRef.current) setPhase(next);
  }, []);

  const transcribeBlob = useCallback(async (blob: Blob): Promise<string> => {
    if (blob.size < 800) return '';
    if (blob.size > MAX_UPLOAD_BYTES) {
      throw new Error('Audio too large — please speak a shorter sentence');
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 40_000);

    try {
      const mime = blob.type || 'audio/webm';
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: {
          'Content-Type': mime,
          'X-Speech-Language': 'en',
        },
        body: blob,
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => null)) as
        | { text?: string; error?: string; code?: string }
        | null;
      if (!res.ok) {
        const err = new Error(data?.error || 'Transcription failed') as Error & { code?: string };
        err.code = data?.code || `http_${res.status}`;
        throw err;
      }
      return dedupeSpeechTranscript(data?.text || '');
    } finally {
      window.clearTimeout(timeout);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, []);

  const finishUtterance = useCallback(
    async (blob: Blob) => {
      setPhaseSafe('transcribing');
      if (mountedRef.current) setError(null);
      try {
        const text = await transcribeBlob(blob);
        if (!mountedRef.current) return;
        track(ANALYTICS_EVENTS.SPEECH_COMPLETED, { chars: text.length, engine: 'whisper' });
        if (!text || shouldIgnoreTranscript(text)) {
          onPreviewRef.current?.('');
          onNoSpeechRef.current?.();
          return;
        }
        onPreviewRef.current?.(text);
        onUtteranceRef.current(text);
      } catch (e) {
        if (!mountedRef.current) return;
        if ((e as Error).name === 'AbortError') return;
        // Service failure, not a mic problem: leave `error` (mic state) alone.
        const code = (e as Error & { code?: string }).code;
        track(ANALYTICS_EVENTS.SPEECH_FAILED, { error: 'whisper_failed', code });
        onPreviewRef.current?.('');
        if (onServiceErrorRef.current) onServiceErrorRef.current(code);
        else onNoSpeechRef.current?.();
      } finally {
        if (phaseRef.current === 'transcribing') setPhaseSafe('idle');
      }
    },
    [setPhaseSafe, transcribeBlob]
  );

  const stopRecorder = useCallback(async (): Promise<Blob | null> => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      cleanupAudioGraph();
      stopTracks();
      recorderRef.current = null;
      return null;
    }
    return new Promise((resolve) => {
      recorder.onstop = () => {
        cleanupAudioGraph();
        stopTracks();
        recorderRef.current = null;
        const mime = recorder.mimeType || pickMimeType() || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mime });
        chunksRef.current = [];
        resolve(blob);
      };
      try {
        recorder.stop();
      } catch {
        cleanupAudioGraph();
        stopTracks();
        recorderRef.current = null;
        resolve(null);
      }
    });
  }, [cleanupAudioGraph, stopTracks]);

  const stop = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    try {
      const blob = await stopRecorder();
      if (blob && blob.size > 800 && !mutedRef.current) {
        await finishUtterance(blob);
      } else {
        setPhaseSafe('idle');
        if (!mutedRef.current) onNoSpeechRef.current?.();
      }
    } finally {
      stoppingRef.current = false;
    }
  }, [finishUtterance, setPhaseSafe, stopRecorder]);

  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const monitorLevels = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser || phaseRef.current !== 'listening') return;

    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    const now = performance.now();
    const dt = Math.min(100, Math.max(0, now - (lastFrameAtRef.current || now)));
    lastFrameAtRef.current = now;
    const elapsed = now - listeningStartedAtRef.current;

    if (elapsed < CALIBRATE_MS) {
      noiseSumRef.current += rms;
      noiseFramesRef.current += 1;
      lastLoudAtRef.current = now;
      rafRef.current = requestAnimationFrame(monitorLevels);
      return;
    }
    if (noiseFramesRef.current > 0) {
      floorRef.current = noiseSumRef.current / noiseFramesRef.current;
      noiseFramesRef.current = 0;
    }
    // Keep learning the room while nobody talks, so a fan/AC/TV getting louder
    // raises the bar instead of slowly piling up fake "speech"
    if (speechStartedAtRef.current == null && rms < thresholdRef.current * 1.5) {
      floorRef.current += (rms - floorRef.current) * FLOOR_ADAPT;
    }
    thresholdRef.current = Math.max(
      silenceThreshold,
      Math.min(MAX_DYNAMIC_THRESHOLD, floorRef.current * NOISE_FLOOR_FACTOR)
    );

    if (rms >= thresholdRef.current) {
      lastLoudAtRef.current = now;
      voicedMsRef.current += dt;
      runMsRef.current += dt;
      if (runMsRef.current > maxRunMsRef.current) maxRunMsRef.current = runMsRef.current;
      if (speechStartedAtRef.current == null) speechStartedAtRef.current = now;
    } else {
      runMsRef.current = 0;
    }

    const silentFor = now - lastLoudAtRef.current;
    const span = speechStartedAtRef.current != null ? lastLoudAtRef.current - speechStartedAtRef.current + 1 : 0;
    const looksLikeSpeech =
      voicedMsRef.current >= minSpeechMs &&
      maxRunMsRef.current >= MIN_CONTINUOUS_MS &&
      voicedMsRef.current / span >= MIN_VOICED_RATIO;

    if (speechStartedAtRef.current != null && silentFor >= silenceMs && !looksLikeSpeech) {
      // Blip or scattered background noise: drop it locally (no upload, no API cost)
      speechStartedAtRef.current = null;
      voicedMsRef.current = 0;
      maxRunMsRef.current = 0;
      runMsRef.current = 0;
    }

    const shouldCutForSilence =
      speechStartedAtRef.current != null && looksLikeSpeech && silentFor >= silenceMs;

    // Length cap counts from when the user started talking, not from when the mic opened
    const shouldCutForMax =
      speechStartedAtRef.current != null &&
      now - speechStartedAtRef.current >= maxUtteranceMs &&
      looksLikeSpeech;

    if (shouldCutForSilence || shouldCutForMax) {
      void stopRef.current();
      return;
    }

    // Nobody spoke for a while: close this recording and let the page decide to listen again
    if (speechStartedAtRef.current == null && elapsed >= maxUtteranceMs) {
      void stopRecorder().then(() => {
        setPhaseSafe('idle');
        if (!mutedRef.current) onNoSpeechRef.current?.();
      });
      return;
    }

    rafRef.current = requestAnimationFrame(monitorLevels);
  }, [
    maxUtteranceMs,
    minSpeechMs,
    setPhaseSafe,
    silenceMs,
    silenceThreshold,
    stopRecorder,
  ]);

  const start = useCallback(async () => {
    if (!supported || stoppingRef.current || startingRef.current) return false;
    if (phaseRef.current === 'listening' || phaseRef.current === 'transcribing') return false;
    startingRef.current = true;
    const myGen = cancelGenRef.current;

    if (mountedRef.current) setError(null);
    mutedRef.current = false;
    speechStartedAtRef.current = null;
    voicedMsRef.current = 0;
    runMsRef.current = 0;
    maxRunMsRef.current = 0;
    floorRef.current = 0;
    lastFrameAtRef.current = 0;
    noiseSumRef.current = 0;
    noiseFramesRef.current = 0;
    thresholdRef.current = silenceThreshold;
    lastLoudAtRef.current = performance.now();
    listeningStartedAtRef.current = performance.now();
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      // Unmounted or cancelled (e.g. user typed and sent) while the permission prompt was open
      if (!mountedRef.current || cancelGenRef.current !== myGen) {
        stream.getTracks().forEach((t) => t.stop());
        startingRef.current = false;
        return false;
      }
      streamRef.current = stream;

      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunksRef.current.push(e.data);
      };
      recorder.start(250);

      const AudioCtx =
        window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        if (ctx.state === 'suspended') await ctx.resume();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        analyserRef.current = analyser;
      }

      startingRef.current = false;
      setPhaseSafe('listening');
      track(ANALYTICS_EVENTS.SPEECH_STARTED, { engine: 'whisper' });
      rafRef.current = requestAnimationFrame(monitorLevels);
      return true;
    } catch (e) {
      startingRef.current = false;
      stopTracks();
      cleanupAudioGraph();
      setPhaseSafe('idle');
      if (mountedRef.current) {
        setError(e instanceof Error ? e.message : 'Microphone blocked');
      }
      track(ANALYTICS_EVENTS.SPEECH_FAILED, { error: 'mic_blocked' });
      return false;
    }
  }, [cleanupAudioGraph, monitorLevels, setPhaseSafe, stopTracks, supported]);

  const cancel = useCallback(async () => {
    cancelGenRef.current += 1;
    mutedRef.current = true;
    stoppingRef.current = true;
    abortRef.current?.abort();
    try {
      await stopRecorder();
      setPhaseSafe('idle');
    } finally {
      stoppingRef.current = false;
      mutedRef.current = false;
    }
  }, [setPhaseSafe, stopRecorder]);

  useEffect(
    () => () => {
      mutedRef.current = true;
      abortRef.current?.abort();
      void stopRecorder();
    },
    [stopRecorder]
  );

  return {
    supported,
    phase,
    isListening: phase === 'listening',
    isTranscribing: phase === 'transcribing',
    error,
    start,
    stop,
    cancel,
  };
}
