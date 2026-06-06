import type {
  AnalysisResult,
  CallerReport,
  CounselorAlert,
  CounselorSessionSummary,
  TranscriptEntry,
  UrgencySnapshot,
} from '../shared/types';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `Request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export function createSession() {
  return apiFetch<{ sessionId: string }>('/api/session', { method: 'POST' });
}

export function getConversationToken() {
  return apiFetch<{ conversation_token: string; agent_id: string }>('/api/elevenlabs/conversation-token');
}

export function postTranscript(entry: TranscriptEntry) {
  return apiFetch<{ ok: true }>('/api/transcript', {
    method: 'POST',
    body: JSON.stringify(entry),
  });
}

export function endCall(sessionId: string, body: { conversationId?: string; durationSeconds?: number }) {
  return apiFetch<CallerReport>(`/api/calls/${sessionId}/end`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function runAnalysis(sessionId: string) {
  return apiFetch<AnalysisResult>(`/api/analysis/${sessionId}/run`, { method: 'POST' });
}

export function counselorEventSource() {
  return new EventSource(`${API_BASE}/api/events/stream`);
}

export function getCounselorSessions() {
  return apiFetch<{ sessions: CounselorSessionSummary[] }>('/api/counselor/sessions');
}

export function getReport(sessionId: string) {
  return apiFetch<CallerReport>(`/api/report/${sessionId}`);
}

export function getUrgencyTimeline(sessionId: string) {
  return apiFetch<{ session_id: string; duration_seconds: number; snapshots: UrgencySnapshot[] }>(
    `/api/counselor/sessions/${sessionId}/urgency-timeline`,
  );
}

export type { CallerReport, CounselorAlert, CounselorSessionSummary, TranscriptEntry };
