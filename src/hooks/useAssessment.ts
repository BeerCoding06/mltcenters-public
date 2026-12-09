import { useState, useCallback, useRef } from 'react';
import type { ChatMessage, AIAssessmentResponse, Scores, AssessmentResult } from '@/types/assessment';
import {
  type AssessmentScenarioId,
  welcomeForScenario,
} from '@/constants/assessmentScenarios';
import { buildOutgoingMessages, logClientAssessDebug } from '@/lib/assessmentConversation';
import {
  CONTINUE_PROMPT,
  dedupeSpeechTranscript,
  filterSpeechAlternatives,
  looksIncompleteUtterance,
  shouldIgnoreTranscript,
} from '@/lib/speechTranscript';
import { ANALYTICS_EVENTS } from '@/analytics/analytics-context';
import { track } from '@/analytics/track';

const API_BASE = '/api';
const XP_PER_ANSWER = 20;
const COMBO_MULTIPLIER = 1.2;
const BADGES = ['First Response', '5 Answers Completed', 'Advanced Vocabulary Used', 'Confident Speaker'] as const;

const SCORE_KEYS = ['grammar', 'vocabulary', 'fluency', 'coherence'] as const;

/** Only accept 4 finite numbers 0–100; anything else counts as "no score" for this turn. */
function sanitizeScores(raw: unknown): Scores | null {
  if (!raw || typeof raw !== 'object') return null;
  const out = {} as Scores;
  for (const k of SCORE_KEYS) {
    const n = Number((raw as Record<string, unknown>)[k]);
    if (!Number.isFinite(n)) return null;
    out[k] = Math.max(0, Math.min(100, Math.round(n)));
  }
  return out;
}

function getLevel(avg: number): 'Beginner' | 'Intermediate' | 'Advanced' {
  if (avg >= 80) return 'Advanced';
  if (avg >= 60) return 'Intermediate';
  return 'Beginner';
}

function buildResult(scoresList: Scores[], totalXP: number, answerCount: number): AssessmentResult {
  const n = scoresList.length;
  const scores: Scores = n
    ? {
        grammar: Math.round(scoresList.reduce((a, s) => a + s.grammar, 0) / n),
        vocabulary: Math.round(scoresList.reduce((a, s) => a + s.vocabulary, 0) / n),
        fluency: Math.round(scoresList.reduce((a, s) => a + s.fluency, 0) / n),
        coherence: Math.round(scoresList.reduce((a, s) => a + s.coherence, 0) / n),
      }
    : { grammar: 0, vocabulary: 0, fluency: 0, coherence: 0 };
  const avg = n ? (scores.grammar + scores.vocabulary + scores.fluency + scores.coherence) / 4 : 0;
  const level = getLevel(avg);
  const badges: string[] = [];
  if (answerCount >= 1) badges.push(BADGES[0]);
  if (answerCount >= 5) badges.push(BADGES[1]);
  if (scores.vocabulary >= 75) badges.push(BADGES[2]);
  if (scores.fluency >= 70) badges.push(BADGES[3]);
  const strengths: string[] = [];
  const weaknesses: string[] = [];
  (['grammar', 'vocabulary', 'fluency', 'coherence'] as const).forEach((k) => {
    if (scores[k] >= 75) strengths.push(k);
    else if (scores[k] < 60) weaknesses.push(k);
  });
  return {
    scores,
    level,
    strengths,
    weaknesses,
    tips: weaknesses.map((w) => `Practice ${w} more.`),
    totalXP,
    badges,
  };
}

const WELCOME_MESSAGE: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content: welcomeForScenario('free_talk'),
};

export function useAssessment(onComplete: (result: AssessmentResult) => void) {
  const [scenarioId, setScenarioId] = useState<AssessmentScenarioId>('free_talk');
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MESSAGE]);
  const [input, setInput] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  const [scoresHistory, setScoresHistory] = useState<Scores[]>([]);
  const [xp, setXp] = useState(0);
  const [answerCount, setAnswerCount] = useState(0);
  const [progress, setProgress] = useState(0);
  const maxTurns = 6;
  const abortRef = useRef<AbortController | null>(null);
  const inFlightKeyRef = useRef<string | null>(null);
  const lastUserSentRef = useRef('');
  const lastAssistantReplyRef = useRef('');
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;

  const selectScenario = useCallback((id: AssessmentScenarioId) => {
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightKeyRef.current = null;
    lastUserSentRef.current = '';
    lastAssistantReplyRef.current = '';
    setScenarioId(id);
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        content: welcomeForScenario(id),
      },
    ]);
    setInput('');
    setScoresHistory([]);
    setXp(0);
    setAnswerCount(0);
    setProgress(0);
  }, []);

  const appendLocalAssistant = useCallback((reply: string, failure?: { errorCode: string }) => {
    if (lastAssistantReplyRef.current === reply) {
      return failure ? { reply: '', scores: null, level: null, messageId: '', failed: true as const, ...failure } : null;
    }
    lastAssistantReplyRef.current = reply;
    const assistantId = crypto.randomUUID();
    setMessages((prev) => [
      ...prev,
      {
        id: assistantId,
        role: 'assistant',
        content: reply,
      },
    ]);
    return failure
      ? { reply, scores: null, level: null, messageId: assistantId, failed: true as const, ...failure }
      : { reply, scores: null, level: null, messageId: assistantId };
  }, []);

  const sendToAPI = useCallback(async (
    userText: string,
    speechContext?: { raw: string; alternatives: string[] }
  ) => {
    const trimmed = dedupeSpeechTranscript(userText);
    if (!trimmed) return null;

    // Ignore filler-only / isolated conjunctions — never hit the LLM
    if (shouldIgnoreTranscript(trimmed)) {
      logClientAssessDebug('ignored filler transcript', trimmed);
      setInput('');
      return null;
    }

    // Incomplete utterances → local continue prompt (no guessing)
    if (looksIncompleteUtterance(trimmed)) {
      logClientAssessDebug('incomplete transcript → continue prompt', trimmed);
      if (lastUserSentRef.current === trimmed && lastAssistantReplyRef.current === CONTINUE_PROMPT) {
        setInput('');
        return null;
      }
      lastUserSentRef.current = trimmed;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'user' && last.content.trim() === trimmed) return prev;
        return [...prev, { id: crypto.randomUUID(), role: 'user', content: trimmed }];
      });
      setInput('');
      return appendLocalAssistant(CONTINUE_PROMPT);
    }

    // Prevent duplicate API requests for the same user text while in flight
    const requestKey = trimmed.toLowerCase();
    if (inFlightKeyRef.current === requestKey) {
      logClientAssessDebug('blocked duplicate in-flight request', trimmed);
      return null;
    }
    if (lastUserSentRef.current === trimmed && isThinking) {
      return null;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
    inFlightKeyRef.current = requestKey;
    lastUserSentRef.current = trimmed;

    if (answerCount === 0 && !messagesRef.current.some((m) => m.role === 'user')) {
      track(ANALYTICS_EVENTS.ASSESSMENT_STARTED);
      track(ANALYTICS_EVENTS.CHAT_STARTED);
    }
    track(ANALYTICS_EVENTS.CHAT_MESSAGE_SENT);

    const historyForApi = buildOutgoingMessages(messagesRef.current, trimmed);
    const userTurnsBefore = messagesRef.current.filter((m) => m.role === 'user').length;
    const alts = filterSpeechAlternatives(
      speechContext?.raw || trimmed,
      speechContext?.alternatives || []
    );

    logClientAssessDebug('final transcript', trimmed);
    logClientAssessDebug('outgoing history', historyForApi);

    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last?.role === 'user' && last.content.trim() === trimmed) return prev;
      return [...prev, { id: crypto.randomUUID(), role: 'user', content: trimmed }];
    });
    setInput('');
    setIsThinking(true);

    try {
      const res = await fetch(`${API_BASE}/assess`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: historyForApi,
          speech_context: speechContext
            ? { raw: speechContext.raw || trimmed, alternatives: alts }
            : undefined,
          scenario: scenarioId,
          greeting_already_spoken: welcomeForScenario(scenarioId),
        }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as AIAssessmentResponse & { error?: string; code?: string };
      if (!res.ok) {
        const err = new Error(data.error || 'Request failed') as Error & { code?: string };
        err.code = data.code || `http_${res.status}`;
        throw err;
      }

      let reply = data.reply || CONTINUE_PROMPT;
      if (lastAssistantReplyRef.current && reply === lastAssistantReplyRef.current) {
        reply = CONTINUE_PROMPT;
      }
      lastAssistantReplyRef.current = reply;

      const scores = sanitizeScores(data.scores);
      const level = data.level || null;

      logClientAssessDebug('final response', reply);
      track(ANALYTICS_EVENTS.CHAT_RESPONSE_RECEIVED);

      const assistantId = crypto.randomUUID();
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && last.content === reply) return prev;
        return [
          ...prev,
          {
            id: assistantId,
            role: 'assistant',
            content: reply,
            scores: scores || undefined,
            level: level || undefined,
          },
        ];
      });

      const addedXP = scores
        ? Math.round(
            (XP_PER_ANSWER + Math.min(trimmed.split(/\s/).length * 2, 15)) *
              (answerCount >= 2 ? COMBO_MULTIPLIER : 1)
          )
        : 0;
      if (scores) {
        setScoresHistory((h) => [...h, scores]);
        setAnswerCount((c) => c + 1);
        setXp((prev) => prev + addedXP);
      }
      const nextScores = scores ? [...scoresHistory, scores] : scoresHistory;
      const nextCount = scores ? answerCount + 1 : answerCount;
      // Count turns from the full conversation (the API history is trimmed to the last 10
      // messages, which capped progress at 83% and meant the session never finished).
      const turnsSoFar = userTurnsBefore + 1;
      setProgress(Math.min(turnsSoFar / maxTurns, 1));
      // End only on turn count: phrases like "Great job!" are normal mid-chat praise.
      if (turnsSoFar >= maxTurns) {
        const result = buildResult(nextScores, xp + addedXP, nextCount);
        track(ANALYTICS_EVENTS.ASSESSMENT_COMPLETED, {
          level: result.level,
          score_avg: Math.round(
            (result.scores.grammar +
              result.scores.vocabulary +
              result.scores.fluency +
              result.scores.coherence) /
              4
          ),
        });
        onComplete(result);
      }
      return { reply, scores, level, messageId: assistantId };
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        // Timed out or superseded — recover with a soft prompt so voice mode can continue
        if (abortRef.current === controller) {
          track(ANALYTICS_EVENTS.ASSESSMENT_FAILED, { reason: 'timeout_or_abort' });
          return appendLocalAssistant(
            "Hmm, that took too long. Please say that again—I'm listening!",
            { errorCode: 'client_timeout' }
          );
        }
        return null;
      }
      const errorCode = (e as Error & { code?: string }).code || 'network';
      track(ANALYTICS_EVENTS.ASSESSMENT_FAILED, { reason: errorCode });
      return appendLocalAssistant(
        "Oops, something went wrong. No worries—just try again or type your answer!",
        { errorCode }
      );
    } finally {
      window.clearTimeout(timeoutId);
      if (abortRef.current === controller) abortRef.current = null;
      if (inFlightKeyRef.current === requestKey) inFlightKeyRef.current = null;
      setIsThinking(false);
    }
  }, [answerCount, scoresHistory, xp, maxTurns, onComplete, scenarioId, isThinking, appendLocalAssistant]);

  const completeWithCurrent = useCallback(() => {
    // A reply still in flight must not finish the session a second time
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightKeyRef.current = null;
    const result = buildResult(scoresHistory, xp, answerCount);
    track(ANALYTICS_EVENTS.ASSESSMENT_COMPLETED, {
      level: result.level,
      score_avg: Math.round(
        (result.scores.grammar +
          result.scores.vocabulary +
          result.scores.fluency +
          result.scores.coherence) /
          4
      ),
    });
    onComplete(result);
  }, [scoresHistory, xp, answerCount, onComplete]);

  return {
    messages,
    input,
    setInput,
    sendToAPI,
    isThinking,
    xp,
    answerCount,
    progress,
    completeWithCurrent,
    scoresHistory,
    scenarioId,
    selectScenario,
  };
}
