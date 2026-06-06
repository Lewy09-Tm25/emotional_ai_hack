import type { RecommendedAction, UrgencyLevel } from '../shared/types.js';

export function computeSessionPriority(input: {
  urgency: UrgencyLevel;
  trajectory: string;
  recommended_action: RecommendedAction;
  safety_flags: string[];
  status: 'active' | 'ended';
  started_at: string;
}): number {
  let score = 0;
  if (input.recommended_action === 'escalate_now') score += 1000;
  if (input.urgency === 'high') score += 500;
  else if (input.urgency === 'medium') score += 250;
  score += input.safety_flags.length * 100;
  if (input.trajectory === 'escalating') score += 50;
  if (input.status === 'active') score += 75;
  score += new Date(input.started_at).getTime() / 1e12;
  return score;
}
