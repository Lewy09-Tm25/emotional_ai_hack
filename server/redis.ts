import { Redis } from 'ioredis';
import { config } from './config.js';
import { logger } from './logger.js';

export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: 2,
  retryStrategy(times: number) {
    return Math.min(times * 200, 2000);
  },
});

redis.on('connect', () => logger.info({ redisUrl: config.REDIS_URL }, 'redis connected'));
redis.on('error', (error: Error) => logger.error({ error }, 'redis error'));

export function transcriptKey(sessionId: string) {
  return `call:${sessionId}:transcript`;
}

export function stateKey(sessionId: string) {
  return `call:${sessionId}:state`;
}

export function reportKey(sessionId: string) {
  return `call:${sessionId}:report`;
}

export function metaKey(sessionId: string) {
  return `call:${sessionId}:meta`;
}

export function urgencyHistoryKey(sessionId: string) {
  return `call:${sessionId}:urgency_history`;
}

export const COUNSELOR_ALERTS_CHANNEL = 'counselor_alerts';
export const COUNSELOR_SESSIONS_KEY = 'counselor:sessions';

export async function registerCounselorSession(sessionId: string, priorityScore = 0) {
  const score = priorityScore > 0 ? priorityScore : Date.now() / 1000;
  await redis.zadd(COUNSELOR_SESSIONS_KEY, score, sessionId);
  await redis.expire(COUNSELOR_SESSIONS_KEY, 60 * 60 * 8);
}

export async function updateCounselorSessionPriority(sessionId: string, priorityScore: number) {
  await redis.zadd(COUNSELOR_SESSIONS_KEY, priorityScore, sessionId);
  await redis.expire(COUNSELOR_SESSIONS_KEY, 60 * 60 * 8);
}

export async function expireCallKeys(sessionId: string) {
  const ttlSeconds = 60 * 60 * 8;
  await Promise.all([
    redis.expire(transcriptKey(sessionId), ttlSeconds),
    redis.expire(stateKey(sessionId), ttlSeconds),
    redis.expire(reportKey(sessionId), ttlSeconds),
    redis.expire(metaKey(sessionId), ttlSeconds),
    redis.expire(urgencyHistoryKey(sessionId), ttlSeconds),
  ]);
}
