import { describe, it, expect } from 'vitest';
import { admissibilityFor } from './admissibility.js';

describe('admissibilityFor', () => {
  it.each([
    [0, 'low'], [24, 'low'],
    [25, 'normal'], [49, 'normal'],
    [50, 'needs-evidence'], [74, 'needs-evidence'],
    [75, 'high'], [100, 'high'],
  ])('score %i → %s', (score, expected) => {
    expect(admissibilityFor(score)).toBe(expected);
  });
});
