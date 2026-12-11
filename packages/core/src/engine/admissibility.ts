import type { Admissibility } from '../types/report.js';

export function admissibilityFor(score: number): Admissibility {
  if (score <= 24) return 'low';
  if (score <= 49) return 'normal';
  if (score <= 74) return 'needs-evidence';
  return 'high';
}
