import type { RecommendedAction, UrgencyDisplayLevel, UrgencyLevel } from './types';

/** L0 baseline → L1 low → L2 medium → L3 high → L4 immediate escalation */
export function urgencyToDisplayLevel(
  urgency: UrgencyLevel,
  recommended_action?: RecommendedAction,
): UrgencyDisplayLevel {
  if (recommended_action === 'escalate_now') return 'L4';
  if (urgency === 'high') return 'L3';
  if (urgency === 'medium') return 'L2';
  if (urgency === 'low') return 'L1';
  return 'L0';
}

export function levelRank(level: UrgencyDisplayLevel): number {
  if (level === 'L4') return 4;
  if (level === 'L3') return 3;
  if (level === 'L2') return 2;
  if (level === 'L1') return 1;
  return 0;
}

export const URGENCY_LEVEL_ORDER: UrgencyDisplayLevel[] = ['L4', 'L3', 'L2', 'L1', 'L0'];
