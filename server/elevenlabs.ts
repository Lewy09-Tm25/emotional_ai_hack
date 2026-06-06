import { config, requireEnv } from './config.js';
import { logger } from './logger.js';
import { MAYA_SYSTEM_PROMPT } from '../shared/prompts.js';
import { redis } from './redis.js';

const ELEVENLABS_BASE = 'https://api.elevenlabs.io/v1';
const MAYA_AGENT_ID_KEY = 'app:maya:elevenlabs_agent_id';

const MAYA_CLIENT_EVENTS = [
  'audio',
  'interruption',
  'user_transcript',
  'agent_response',
  'agent_response_correction',
  'agent_response_complete',
  'vad_score',
] as const;

const AGENT_CONFIG_VERSION = 3;

let cachedAgentId = config.ELEVENLABS_AGENT_ID || '';
let syncedAgentConfigFor: string | null = null;

const MAYA_LANGUAGE_PRESETS = {
  es: {
    overrides: {
      agent: {
        first_message: "Hola, has llegado a la línea de apoyo. Soy Maya. Estoy aquí. ¿Qué está pasando?",
      },
    },
  },
  fr: {
    overrides: {
      agent: {
        first_message: "Bonjour, vous avez joint la ligne d'écoute. Je suis Maya. Je suis là. Qu'est-ce qui se passe ?",
      },
    },
  },
} as const;

function buildMayaConversationConfig() {
  return {
    agent: {
      first_message: "Hi, you've reached the support line. I'm Maya. I'm here. What's going on?",
      language: 'en',
      disable_first_message_interruptions: false,
      prompt: {
        prompt: MAYA_SYSTEM_PROMPT,
        llm: config.ELEVENLABS_LLM,
        temperature: 0.35,
        max_tokens: 220,
        built_in_tools: {
          language_detection: {
            name: 'language_detection',
            description:
              'Switch whenever the caller speaks a different supported language or asks to change language.',
          },
        },
      },
    },
    tts: {
      voice_id: config.ELEVENLABS_VOICE_ID,
      model_id: config.ELEVENLABS_TTS_MODEL,
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.8,
      },
    },
    turn: {
      turn_timeout: 9,
      silence_end_call_timeout: -1,
      turn_eagerness: 'patient',
    },
    conversation: {
      client_events: [...MAYA_CLIENT_EVENTS],
    },
    language_presets: MAYA_LANGUAGE_PRESETS,
  };
}

async function syncMayaAgentConfig(agentId: string) {
  const syncKey = `${agentId}:v${AGENT_CONFIG_VERSION}`;
  if (syncedAgentConfigFor === syncKey) return;

  await elevenFetch(`/convai/agents/${agentId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      conversation_config: buildMayaConversationConfig(),
    }),
  });

  syncedAgentConfigFor = syncKey;
  logger.info({ agentId }, 'synced elevenlabs agent voice settings');
}

async function elevenFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const apiKey = requireEnv('ELEVENLABS_API_KEY');
  const response = await fetch(`${ELEVENLABS_BASE}${path}`, {
    ...init,
    headers: {
      'xi-api-key': apiKey,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });

  const text = await response.text();
  if (!response.ok) {
    logger.error({ status: response.status, body: text, path }, 'elevenlabs api error');
    throw new Error(`ElevenLabs API error ${response.status}: ${text}`);
  }

  return text ? (JSON.parse(text) as T) : ({} as T);
}

export async function ensureMayaAgent() {
  if (cachedAgentId) {
    logger.info({ agentId: cachedAgentId }, 'using configured elevenlabs agent');
    await syncMayaAgentConfig(cachedAgentId);
    return cachedAgentId;
  }

  const storedAgentId = await redis.get(MAYA_AGENT_ID_KEY);
  if (storedAgentId) {
    cachedAgentId = storedAgentId;
    logger.info({ agentId: cachedAgentId }, 'using redis-stored elevenlabs agent');
    await syncMayaAgentConfig(cachedAgentId);
    return cachedAgentId;
  }

  logger.info(
    {
      voiceId: config.ELEVENLABS_VOICE_ID,
      agentName: config.ELEVENLABS_AGENT_NAME,
      llm: config.ELEVENLABS_LLM,
    },
    'creating elevenlabs conversational agent',
  );

  const result = await elevenFetch<{ agent_id: string }>('/convai/agents/create', {
    method: 'POST',
    body: JSON.stringify({
      name: config.ELEVENLABS_AGENT_NAME,
      conversation_config: buildMayaConversationConfig(),
      platform_settings: {
        auth: {
          enable_auth: true,
        },
      },
    }),
  });

  cachedAgentId = result.agent_id;
  await redis.set(MAYA_AGENT_ID_KEY, cachedAgentId);
  syncedAgentConfigFor = `${cachedAgentId}:v${AGENT_CONFIG_VERSION}`;
  logger.info({ agentId: cachedAgentId }, 'created elevenlabs conversational agent');
  return cachedAgentId;
}

export async function getConversationToken() {
  const agentId = await ensureMayaAgent();
  const params = new URLSearchParams({ agent_id: agentId });

  const result = await elevenFetch<{ token: string }>(
    `/convai/conversation/token?${params.toString()}`,
    { method: 'GET', headers: { 'content-type': 'application/json' } },
  );

  logger.info({ agentId }, 'issued elevenlabs conversation token');
  return { conversation_token: result.token, agent_id: agentId };
}
