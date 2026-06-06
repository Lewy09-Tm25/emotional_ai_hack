import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { appendTranscript, analyzeSession, getLatestAnalysis, maybeScheduleAnalysis } from './analysis.js';
import { urgencyToDisplayLevel } from '../shared/urgency-levels.js';
import { listCounselorSessions, refreshSessionPriority } from './counselor.js';
import { ensureBaselineSnapshot, getUrgencyHistory } from './urgency-history.js';
import { getConversationToken } from './elevenlabs.js';
import { COUNSELOR_ALERTS_CHANNEL, metaKey, redis, registerCounselorSession } from './redis.js';
import { buildReport, getReport } from './report.js';
import { chatTurnSchema, endCallSchema, transcriptEntrySchema } from './schemas.js';
import { logger } from './logger.js';

export const router = Router();

router.get('/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

router.post('/session', async (_req, res, next) => {
  try {
    const sessionId = uuidv4();
    await redis.hset(metaKey(sessionId), {
      started_at: new Date().toISOString(),
      status: 'active',
    });
    await registerCounselorSession(sessionId);
    await ensureBaselineSnapshot(sessionId);
    logger.info({ sessionId }, 'session created');
    res.json({ sessionId, session_id: sessionId });
  } catch (error) {
    next(error);
  }
});

router.get('/elevenlabs/conversation-token', async (_req, res, next) => {
  try {
    const session = await getConversationToken();
    res.json(session);
  } catch (error) {
    next(error);
  }
});

router.post('/chat', async (req, res, next) => {
  try {
    const body = chatTurnSchema.parse(req.body);
    const meta = await redis.hgetall(metaKey(body.session_id));
    const elapsedSeconds = meta.started_at
      ? Math.max(0, Math.floor((Date.now() - Date.parse(meta.started_at)) / 1000))
      : 0;

    await appendTranscript({
      sessionId: body.session_id,
      role: 'caller',
      text: body.message,
      isFinal: true,
      source: 'server',
      timestamp: new Date().toISOString(),
      elapsedSeconds,
    });

    const analysis = await analyzeSession(body.session_id);
    const level = urgencyToDisplayLevel(analysis.urgency, analysis.recommended_action);
    const response =
      analysis.urgency === 'high'
        ? "Thank you for telling me that. I want to make sure you're safe — I'm connecting you with a counselor in just a moment."
        : analysis.urgency === 'medium'
          ? "I'm here with you. Take your time — we can go at your pace."
          : "Thanks for sharing that. What's been weighing on you most?";

    res.json({
      session_id: body.session_id,
      response: `[${level}] ${response}`,
      urgency: analysis.urgency,
      level,
      recommended_action: analysis.recommended_action,
      safety_flags: analysis.safety_flags,
      reasoning: analysis.reasoning,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/transcript', async (req, res, next) => {
  try {
    const entry = transcriptEntrySchema.parse(req.body);
    await appendTranscript(entry);
    if (entry.role === 'caller' && entry.isFinal) {
      await maybeScheduleAnalysis(entry.sessionId);
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

router.post('/analysis/:sessionId/run', async (req, res, next) => {
  try {
    const analysis = await analyzeSession(req.params.sessionId);
    res.json(analysis);
  } catch (error) {
    next(error);
  }
});

router.get('/analysis/:sessionId', async (req, res, next) => {
  try {
    res.json(await getLatestAnalysis(req.params.sessionId));
  } catch (error) {
    next(error);
  }
});

router.post('/calls/:sessionId/end', async (req, res, next) => {
  try {
    const body = endCallSchema.parse(req.body);
    await redis.hset(metaKey(req.params.sessionId), {
      status: 'ended',
      ended_at: new Date().toISOString(),
      conversation_id: body.conversationId || '',
    });
    const report = await buildReport(req.params.sessionId, body.durationSeconds);
    await refreshSessionPriority(req.params.sessionId);
    res.json(report);
  } catch (error) {
    next(error);
  }
});

router.get('/counselor/sessions', async (_req, res, next) => {
  try {
    res.json({ sessions: await listCounselorSessions() });
  } catch (error) {
    next(error);
  }
});

router.get('/counselor/sessions/:sessionId/urgency-timeline', async (req, res, next) => {
  try {
    const meta = await redis.hgetall(metaKey(req.params.sessionId));
    const snapshots = await getUrgencyHistory(req.params.sessionId);
    const durationSeconds = meta.ended_at && meta.started_at
      ? Math.max(0, Math.floor((Date.parse(meta.ended_at) - Date.parse(meta.started_at)) / 1000))
      : Math.max(0, ...snapshots.map((snapshot) => snapshot.elapsed_seconds), 0);

    res.json({ session_id: req.params.sessionId, duration_seconds: durationSeconds, snapshots });
  } catch (error) {
    next(error);
  }
});

router.get('/report/:sessionId', async (req, res, next) => {
  try {
    const existing = await getReport(req.params.sessionId);
    if (existing) {
      res.json(existing);
      return;
    }
    res.json(await buildReport(req.params.sessionId));
  } catch (error) {
    next(error);
  }
});

router.get('/events/stream', async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  res.write(`event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);

  const subscriber = redis.duplicate();
  await subscriber.subscribe(COUNSELOR_ALERTS_CHANNEL);
  logger.info('counselor sse client connected');

  const heartbeat = setInterval(() => {
    res.write(`event: heartbeat\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
  }, 25000);

  subscriber.on('message', (_channel: string, message: string) => {
    res.write(`event: counselor_alert\ndata: ${message}\n\n`);
  });

  req.on('close', async () => {
    clearInterval(heartbeat);
    await subscriber.unsubscribe(COUNSELOR_ALERTS_CHANNEL);
    subscriber.disconnect();
    logger.info('counselor sse client disconnected');
  });
});
