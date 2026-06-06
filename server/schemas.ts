import { z } from 'zod';

export const transcriptEntrySchema = z.object({
  sessionId: z.string().min(1),
  conversationId: z.string().optional(),
  role: z.enum(['caller', 'maya', 'system']),
  text: z.string().min(1),
  isFinal: z.boolean().default(true),
  source: z.enum(['elevenlabs', 'manual', 'server']).default('elevenlabs'),
  timestamp: z.string().datetime().default(() => new Date().toISOString()),
  elapsedSeconds: z.number().optional(),
});

export const endCallSchema = z.object({
  conversationId: z.string().optional(),
  durationSeconds: z.number().int().nonnegative().optional(),
});

export const chatTurnSchema = z.object({
  session_id: z.string().min(1),
  message: z.string().min(1),
});
