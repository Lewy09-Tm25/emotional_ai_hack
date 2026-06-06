import OpenAI from 'openai';
import { config, requireEnv } from './config.js';
import { computeSessionPriority } from './priority.js';
import { COUNSELOR_ALERTS_CHANNEL, expireCallKeys, metaKey, redis, stateKey, transcriptKey, updateCounselorSessionPriority } from './redis.js';
import { recordUrgencySnapshot } from './urgency-history.js';
import { logger, transcriptForLog } from './logger.js';
import { ANALYSIS_PROMPT } from '../shared/prompts.js';
import type { AnalysisResult, CounselorAlert, TranscriptEntry } from '../shared/types.js';

const DEFAULT_ANALYSIS: AnalysisResult = {
  urgency: 'low',
  trajectory: 'flat',
  narrative_coherence: 'coherent',
  safety_flags: [],
  prank_likelihood: 'low',
  prank_signals: [],
  verbal_vocal_contradiction: false,
  reasoning: 'Insufficient transcript for a confident assessment.',
  recommended_action: 'continue',
};

let openai: OpenAI | null = null;
const pendingTimers = new Map<string, NodeJS.Timeout>();

function getOpenAI() {
  if (!openai) {
    openai = new OpenAI({ apiKey: requireEnv('OPENAI_API_KEY') });
  }
  return openai;
}

export async function appendTranscript(entry: TranscriptEntry) {
  const serialized = JSON.stringify(entry);
  await redis.rpush(transcriptKey(entry.sessionId), serialized);
  await expireCallKeys(entry.sessionId);
  logger.info(
    {
      sessionId: entry.sessionId,
      role: entry.role,
      isFinal: entry.isFinal,
      elapsedSeconds: entry.elapsedSeconds,
      text: transcriptForLog(entry.text),
    },
    'transcript appended',
  );
}

export async function maybeScheduleAnalysis(sessionId: string) {
  const entries = await getTranscriptEntries(sessionId);
  const finalCallerTurns = entries.filter((entry) => entry.role === 'caller' && entry.isFinal).length;
  if (finalCallerTurns === 0 || finalCallerTurns % config.ANALYSIS_TURN_INTERVAL !== 0) {
    logger.debug({ sessionId, finalCallerTurns }, 'analysis skipped until turn interval');
    return;
  }

  const existing = pendingTimers.get(sessionId);
  if (existing) clearTimeout(existing);

  pendingTimers.set(
    sessionId,
    setTimeout(() => {
      pendingTimers.delete(sessionId);
      analyzeSession(sessionId).catch((error) => logger.error({ error, sessionId }, 'analysis failed'));
    }, config.ANALYSIS_DEBOUNCE_MS),
  );
  logger.debug({ sessionId, finalCallerTurns }, 'analysis scheduled');
}

export async function getTranscriptEntries(sessionId: string): Promise<TranscriptEntry[]> {
  const raw = await redis.lrange(transcriptKey(sessionId), 0, -1);
  return raw.map((item: string) => JSON.parse(item) as TranscriptEntry);
}

export function formatTranscript(entries: TranscriptEntry[]) {
  return entries
    .filter((entry) => entry.isFinal)
    .map((entry) => {
      const time = entry.elapsedSeconds === undefined ? '' : `[${formatCallTime(entry.elapsedSeconds)}] `;
      const speaker = entry.role === 'caller' ? 'Caller' : entry.role === 'maya' ? 'Maya' : 'System';
      return `${time}${speaker}: ${entry.text}`;
    })
    .join('\n');
}

export function formatCallTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const min = String(Math.floor(safeSeconds / 60)).padStart(2, '0');
  const sec = String(safeSeconds % 60).padStart(2, '0');
  return `${min}:${sec}`;
}

export async function analyzeSession(sessionId: string): Promise<AnalysisResult> {
  const entries = await getTranscriptEntries(sessionId);
  const transcript = formatTranscript(entries);
  if (!transcript.trim()) {
    return DEFAULT_ANALYSIS;
  }

  logger.info({ sessionId, transcript: transcriptForLog(transcript) }, 'analysis started');

  const completion = await getOpenAI().chat.completions.create({
    model: config.OPENAI_ANALYSIS_MODEL,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: 'You are a careful crisis-call triage analysis engine. Return valid JSON only.',
      },
      {
        role: 'user',
        content: ANALYSIS_PROMPT.replace('{transcript}', transcript),
      },
    ],
  });

  const content = completion.choices[0]?.message.content ?? '{}';
  const parsed = normalizeAnalysis(JSON.parse(content));
  const previous = await redis.hgetall(stateKey(sessionId));

  await redis.hset(stateKey(sessionId), {
    urgency: parsed.urgency,
    trajectory: parsed.trajectory,
    narrative_coherence: parsed.narrative_coherence,
    prank_likelihood: parsed.prank_likelihood,
    recommended_action: parsed.recommended_action,
    safety_flags: JSON.stringify(parsed.safety_flags),
    prank_signals: JSON.stringify(parsed.prank_signals),
    verbal_vocal_contradiction: String(parsed.verbal_vocal_contradiction),
    reasoning: parsed.reasoning,
    updated_at: new Date().toISOString(),
  });
  await expireCallKeys(sessionId);

  const alert: CounselorAlert = {
    session_id: sessionId,
    timestamp: new Date().toISOString(),
    urgency: parsed.urgency,
    trajectory: parsed.trajectory,
    prank_likelihood: parsed.prank_likelihood,
    safety_flags: parsed.safety_flags,
    recommended_action: parsed.recommended_action,
    reasoning: parsed.reasoning,
  };

  const elapsedSeconds = Math.max(
    0,
    ...entries.filter((entry) => entry.isFinal).map((entry) => Math.floor(entry.elapsedSeconds ?? 0)),
  );
  await recordUrgencySnapshot(sessionId, {
    urgency: parsed.urgency,
    recommended_action: parsed.recommended_action,
    reasoning: parsed.reasoning,
    elapsedSeconds,
  });

  await redis.publish(COUNSELOR_ALERTS_CHANNEL, JSON.stringify(alert));
  const meta = await redis.hgetall(metaKey(sessionId));
  if (meta.started_at) {
    await updateCounselorSessionPriority(
      sessionId,
      computeSessionPriority({
        urgency: parsed.urgency,
        trajectory: parsed.trajectory,
        recommended_action: parsed.recommended_action,
        safety_flags: parsed.safety_flags,
        status: meta.status === 'ended' ? 'ended' : 'active',
        started_at: meta.started_at,
      }),
    );
  }
  logger.info({ sessionId, previous, analysis: parsed }, 'analysis completed and published');
  return parsed;
}

export async function getLatestAnalysis(sessionId: string): Promise<AnalysisResult> {
  const state = await redis.hgetall(stateKey(sessionId));
  if (!state.urgency) return DEFAULT_ANALYSIS;

  return normalizeAnalysis({
    urgency: state.urgency,
    trajectory: state.trajectory,
    narrative_coherence: state.narrative_coherence,
    safety_flags: JSON.parse(state.safety_flags || '[]'),
    prank_likelihood: state.prank_likelihood,
    prank_signals: JSON.parse(state.prank_signals || '[]'),
    verbal_vocal_contradiction: state.verbal_vocal_contradiction === 'true',
    reasoning: state.reasoning,
    recommended_action: state.recommended_action,
  } as Partial<AnalysisResult>);
}

function normalizeAnalysis(value: Partial<AnalysisResult>): AnalysisResult {
  return {
    urgency: value.urgency === 'medium' || value.urgency === 'high' ? value.urgency : 'low',
    trajectory:
      value.trajectory === 'escalating' || value.trajectory === 'de-escalating' ? value.trajectory : 'flat',
    narrative_coherence:
      value.narrative_coherence === 'fragmented' || value.narrative_coherence === 'incoherent'
        ? value.narrative_coherence
        : 'coherent',
    safety_flags: Array.isArray(value.safety_flags) ? value.safety_flags.map(String) : [],
    prank_likelihood:
      value.prank_likelihood === 'medium' || value.prank_likelihood === 'high'
        ? value.prank_likelihood
        : 'low',
    prank_signals: Array.isArray(value.prank_signals) ? value.prank_signals.map(String) : [],
    verbal_vocal_contradiction: Boolean(value.verbal_vocal_contradiction),
    reasoning: value.reasoning || DEFAULT_ANALYSIS.reasoning,
    recommended_action:
      value.recommended_action === 'flag' ||
      value.recommended_action === 'pause' ||
      value.recommended_action === 'route' ||
      value.recommended_action === 'escalate_now'
        ? value.recommended_action
        : 'continue',
  };
}
