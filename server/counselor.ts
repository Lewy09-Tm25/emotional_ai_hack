import { getLatestAnalysis } from './analysis.js';
import { logger } from './logger.js';
import { computeSessionPriority } from './priority.js';
import {
  COUNSELOR_SESSIONS_KEY,
  metaKey,
  redis,
  registerCounselorSession,
  reportKey,
  stateKey,
  updateCounselorSessionPriority,
} from './redis.js';
import { getUrgencyHistory } from './urgency-history.js';
import type { CallerReport, CounselorSessionSummary, RecommendedAction, UrgencyLevel } from '../shared/types.js';

async function discoverSessionIds(): Promise<string[]> {
  const indexed = await redis.zrevrange(COUNSELOR_SESSIONS_KEY, 0, -1);
  if (indexed.length) return [...new Set(indexed)];

  const keys = await redis.keys('call:*:meta');
  const discovered = keys
    .map((key) => key.split(':')[1])
    .filter((sessionId): sessionId is string => Boolean(sessionId));

  await Promise.all(discovered.map((sessionId) => registerCounselorSession(sessionId)));
  return discovered;
}

async function loadSessionSummary(sessionId: string): Promise<CounselorSessionSummary | null> {
  const [meta, state, reportRaw] = await Promise.all([
    redis.hgetall(metaKey(sessionId)),
    redis.hgetall(stateKey(sessionId)),
    redis.get(reportKey(sessionId)),
  ]);

  if (!meta.started_at) return null;

  const report = reportRaw ? (JSON.parse(reportRaw) as CallerReport) : null;
  const analysis = state.urgency
    ? {
        urgency: state.urgency as UrgencyLevel,
        trajectory: state.trajectory,
        prank_likelihood: state.prank_likelihood,
        recommended_action: state.recommended_action as RecommendedAction,
        safety_flags: JSON.parse(state.safety_flags || '[]') as string[],
        reasoning: state.reasoning || '',
      }
    : await getLatestAnalysis(sessionId);

  const status = meta.status === 'ended' ? 'ended' : 'active';
  const urgencyTimeline = await getUrgencyHistory(sessionId);
  const durationSeconds =
    report?.duration_seconds ??
    (meta.ended_at && meta.started_at
      ? Math.max(0, Math.floor((Date.parse(meta.ended_at) - Date.parse(meta.started_at)) / 1000))
      : Math.max(0, ...urgencyTimeline.map((snapshot) => snapshot.elapsed_seconds), 0));
  const urgency = report?.urgency_level ?? analysis.urgency;
  const trajectory = report?.emotional_trajectory ?? analysis.trajectory;
  const recommended_action = analysis.recommended_action;
  const safety_flags = report?.safety_flags ?? analysis.safety_flags;

  return {
    session_id: sessionId,
    status,
    started_at: meta.started_at,
    ended_at: meta.ended_at || undefined,
    urgency,
    trajectory,
    prank_likelihood: report?.prank_confidence ?? analysis.prank_likelihood,
    recommended_action,
    safety_flags,
    reasoning: analysis.reasoning,
    has_report: Boolean(report),
    transcript_summary: report?.transcript_summary,
    recommended_counselor_action: report?.recommended_action,
    priority_score: computeSessionPriority({
      urgency,
      trajectory,
      recommended_action,
      safety_flags,
      status,
      started_at: meta.started_at,
    }),
    duration_seconds: durationSeconds,
    urgency_timeline: urgencyTimeline,
  };
}

export async function listCounselorSessions(): Promise<CounselorSessionSummary[]> {
  const sessionIds = await discoverSessionIds();
  const summaries = await Promise.all(sessionIds.map((sessionId) => loadSessionSummary(sessionId)));
  const sessions = summaries.filter((session): session is CounselorSessionSummary => session !== null);

  await Promise.all(
    sessions.map((session) => updateCounselorSessionPriority(session.session_id, session.priority_score)),
  );

  sessions.sort((a, b) => b.priority_score - a.priority_score);
  logger.debug({ count: sessions.length }, 'listed counselor sessions');
  return sessions;
}

export async function refreshSessionPriority(sessionId: string) {
  const summary = await loadSessionSummary(sessionId);
  if (!summary) return;
  await updateCounselorSessionPriority(sessionId, summary.priority_score);
}
