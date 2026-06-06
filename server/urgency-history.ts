import { urgencyToDisplayLevel } from '../shared/urgency-levels.js';
import { redis, urgencyHistoryKey } from './redis.js';
import type { RecommendedAction, UrgencyLevel, UrgencySnapshot } from '../shared/types.js';

export async function getUrgencyHistory(sessionId: string): Promise<UrgencySnapshot[]> {
  const raw = await redis.lrange(urgencyHistoryKey(sessionId), 0, -1);
  return raw.map((item) => JSON.parse(item) as UrgencySnapshot);
}

export async function ensureBaselineSnapshot(sessionId: string) {
  const key = urgencyHistoryKey(sessionId);
  const existing = await redis.llen(key);
  if (existing > 0) return;

  await redis.rpush(
    key,
    JSON.stringify({
      timestamp: new Date().toISOString(),
      elapsed_seconds: 0,
      level: 'L0',
      urgency: 'low',
      reasoning: 'Call started — building baseline.',
    } satisfies UrgencySnapshot),
  );
}

export async function recordUrgencySnapshot(
  sessionId: string,
  input: {
    urgency: UrgencyLevel;
    recommended_action: RecommendedAction;
    reasoning: string;
    elapsedSeconds: number;
  },
) {
  const level = urgencyToDisplayLevel(input.urgency, input.recommended_action);
  const raw = await redis.lrange(urgencyHistoryKey(sessionId), 0, -1);
  const history = raw.map((item) => JSON.parse(item) as UrgencySnapshot);
  const last = history[history.length - 1];

  if (last?.level === level) return;

  await redis.rpush(
    urgencyHistoryKey(sessionId),
    JSON.stringify({
      timestamp: new Date().toISOString(),
      elapsed_seconds: Math.max(0, Math.floor(input.elapsedSeconds)),
      level,
      urgency: input.urgency,
      reasoning: input.reasoning,
    } satisfies UrgencySnapshot),
  );
}

export function formatSnapshotTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const min = String(Math.floor(safeSeconds / 60)).padStart(2, '0');
  const sec = String(safeSeconds % 60).padStart(2, '0');
  return `${min}:${sec}`;
}
