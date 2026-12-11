export type Severity = 'info' | 'low' | 'medium' | 'high';

export const SEVERITY_ORDER: Record<Severity, number> = {
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};
