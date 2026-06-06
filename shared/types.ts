export type UrgencyLevel = 'low' | 'medium' | 'high';
export type UrgencyDisplayLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

export interface UrgencySnapshot {
  timestamp: string;
  elapsed_seconds: number;
  level: UrgencyDisplayLevel;
  urgency: UrgencyLevel;
  reasoning: string;
}
export type EmotionalTrajectory = 'escalating' | 'flat' | 'de-escalating';
export type NarrativeCoherence = 'coherent' | 'fragmented' | 'incoherent';
export type PrankLikelihood = 'low' | 'medium' | 'high';
export type RecommendedAction = 'continue' | 'flag' | 'pause' | 'route' | 'escalate_now';
export type CounselorAction = 'continue' | 'flag' | 'immediate_counselor';

export interface TranscriptEntry {
  sessionId: string;
  conversationId?: string;
  role: 'caller' | 'maya' | 'system';
  text: string;
  isFinal: boolean;
  source: 'elevenlabs' | 'manual' | 'server';
  timestamp: string;
  elapsedSeconds?: number;
}

export interface AnalysisResult {
  urgency: UrgencyLevel;
  trajectory: EmotionalTrajectory;
  narrative_coherence: NarrativeCoherence;
  safety_flags: string[];
  prank_likelihood: PrankLikelihood;
  prank_signals: string[];
  verbal_vocal_contradiction: boolean;
  reasoning: string;
  recommended_action: RecommendedAction;
}

export interface KeyMoment {
  timestamp_in_call: string;
  type: 'distress_spike' | 'safety_flag' | 'de-escalation';
  note: string;
}

export interface CallerReport {
  session_id: string;
  duration_seconds: number;
  timestamp: string;
  caller: {
    name: string | null;
    age: number | null;
    location: string | null;
    presenting_issue: string;
  };
  urgency_level: UrgencyLevel;
  emotional_trajectory: EmotionalTrajectory;
  narrative_coherence: NarrativeCoherence;
  safety_flags: string[];
  prank_flag: boolean;
  prank_confidence: PrankLikelihood;
  safety_override: boolean;
  key_moments: KeyMoment[];
  verbal_vocal_contradiction_detected: boolean;
  transcript_summary: string;
  recommended_action: CounselorAction;
  full_transcript: string;
  urgency_timeline?: UrgencySnapshot[];
}

export interface CounselorAlert {
  session_id: string;
  timestamp: string;
  urgency: UrgencyLevel;
  trajectory: EmotionalTrajectory;
  prank_likelihood: PrankLikelihood;
  safety_flags: string[];
  recommended_action: RecommendedAction;
  reasoning: string;
}

export interface CounselorSessionSummary {
  session_id: string;
  status: 'active' | 'ended';
  started_at: string;
  ended_at?: string;
  urgency: UrgencyLevel;
  trajectory: EmotionalTrajectory;
  prank_likelihood: PrankLikelihood;
  recommended_action: RecommendedAction;
  safety_flags: string[];
  reasoning: string;
  has_report: boolean;
  transcript_summary?: string;
  recommended_counselor_action?: CounselorAction;
  priority_score: number;
  duration_seconds?: number;
  urgency_timeline?: UrgencySnapshot[];
}
