import pino from 'pino';
import { config } from './config.js';

export const logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.apiKey',
      '*.api_key',
      '*.ELEVENLABS_API_KEY',
      '*.OPENAI_API_KEY',
    ],
    censor: '[redacted]',
  },
  base: {
    service: 'maya-pretriage',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export function transcriptForLog(text: string) {
  return config.LOG_TRANSCRIPTS ? text : `[transcript hidden: ${text.length} chars]`;
}
