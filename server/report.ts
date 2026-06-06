import OpenAI from 'openai';
import { config, requireEnv } from './config.js';
import { analyzeSession, formatTranscript, getTranscriptEntries } from './analysis.js';
import { expireCallKeys, redis, reportKey } from './redis.js';
import { getUrgencyHistory } from './urgency-history.js';
import { logger, transcriptForLog } from './logger.js';
import { REPORT_PROMPT } from '../shared/prompts.js';
import type { CallerReport, CounselorAction, KeyMoment } from '../shared/types.js';

let openai: OpenAI | null = null;

function getOpenAI() {
  if (!openai) {
    openai = new OpenAI({ apiKey: requireEnv('OPENAI_API_KEY') });
  }
  return openai;
}

export async function buildReport(sessionId: string, durationSeconds?: number): Promise<CallerReport> {
  const entries = await getTranscriptEntries(sessionId);
  const analysis = await analyzeSession(sessionId);
  const transcript = formatTranscript(entries);
  const inferredDuration =
    durationSeconds ??
    Math.max(0, ...entries.map((entry) => Math.floor(entry.elapsedSeconds ?? 0)), 0);

  logger.info({ sessionId, transcript: transcriptForLog(transcript), analysis }, 'report generation started');

  const completion = await getOpenAI().chat.completions.create({
    model: config.OPENAI_ANALYSIS_MODEL,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: 'You write concise, factual crisis-line counselor handoff notes. Return valid JSON only.',
      },
      {
        role: 'user',
        content: `${REPORT_PROMPT}\n\nLatest analysis:\n${JSON.stringify(analysis)}\n\nTranscript:\n${transcript}`,
      },
    ],
  });

  const content = completion.choices[0]?.message.content ?? '{}';
  const aiReport = normalizeAiReport(JSON.parse(content));
  const prankFlag = analysis.prank_likelihood === 'high';
  const safetyOverride = prankFlag && analysis.safety_flags.length > 0;

  const urgencyTimeline = await getUrgencyHistory(sessionId);

  const report: CallerReport = {
    session_id: sessionId,
    timestamp: new Date().toISOString(),
    duration_seconds: inferredDuration,
    caller: aiReport.caller,
    urgency_level: analysis.urgency,
    emotional_trajectory: analysis.trajectory,
    narrative_coherence: analysis.narrative_coherence,
    safety_flags: analysis.safety_flags,
    prank_flag: prankFlag,
    prank_confidence: analysis.prank_likelihood,
    safety_override: safetyOverride,
    key_moments: aiReport.key_moments,
    verbal_vocal_contradiction_detected: analysis.verbal_vocal_contradiction,
    transcript_summary: aiReport.transcript_summary,
    recommended_action: toCounselorAction(analysis.recommended_action),
    full_transcript: transcript,
    urgency_timeline: urgencyTimeline,
  };

  await redis.set(reportKey(sessionId), JSON.stringify(report));
  await expireCallKeys(sessionId);
  logger.info({ sessionId, report }, 'report generation completed');
  return report;
}

export async function getReport(sessionId: string): Promise<CallerReport | null> {
  const raw = await redis.get(reportKey(sessionId));
  return raw ? (JSON.parse(raw) as CallerReport) : null;
}

function toCounselorAction(action: string): CounselorAction {
  if (action === 'escalate_now') return 'immediate_counselor';
  if (action === 'flag' || action === 'pause' || action === 'route') return 'flag';
  return 'continue';
}

function normalizeAiReport(value: {
  caller?: Partial<CallerReport['caller']>;
  key_moments?: KeyMoment[];
  transcript_summary?: string;
}) {
  return {
    caller: {
      name: value.caller?.name ?? null,
      age: typeof value.caller?.age === 'number' ? value.caller.age : null,
      location: value.caller?.location ?? null,
      presenting_issue: value.caller?.presenting_issue || 'Support call; presenting issue not yet clear.',
    },
    key_moments: Array.isArray(value.key_moments)
      ? value.key_moments
          .filter((moment) =>
            ['distress_spike', 'safety_flag', 'de-escalation'].includes(moment.type),
          )
          .map((moment) => ({
            timestamp_in_call: moment.timestamp_in_call || '00:00',
            type: moment.type,
            note: moment.note || 'Noted during call.',
          }))
      : [],
    transcript_summary:
      value.transcript_summary ||
      'The call ended before there was enough transcript to generate a meaningful counselor summary.',
  };
}
