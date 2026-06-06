import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ override: true });

const envSchema = z.object({
  PORT: z.coerce.number().default(8787),
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_AGENT_ID: z.string().optional(),
  ELEVENLABS_VOICE_ID: z.string().default('QeKcckTBICc3UuWL7ETc'),
  ELEVENLABS_AGENT_NAME: z.string().default('Maya Crisis Pre-Triage'),
  ELEVENLABS_LLM: z.string().default('gpt-4o-mini'),
  ELEVENLABS_TTS_MODEL: z.string().default('eleven_turbo_v2'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_ANALYSIS_MODEL: z.string().default('gpt-4o-mini'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  LOG_LEVEL: z.string().default('debug'),
  LOG_TRANSCRIPTS: z.coerce.boolean().default(true),
  LOG_PRETTY: z.coerce.boolean().default(false),
  ANALYSIS_TURN_INTERVAL: z.coerce.number().default(1),
  ANALYSIS_DEBOUNCE_MS: z.coerce.number().default(1200),
});

export const config = envSchema.parse(process.env);

export function requireEnv(name: 'ELEVENLABS_API_KEY' | 'OPENAI_API_KEY') {
  const value = config[name];
  if (!value) {
    throw new Error(`${name} is required for this operation. Add it to .env.`);
  }
  return value;
}
