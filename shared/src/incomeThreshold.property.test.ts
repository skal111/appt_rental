import fc from 'fast-check';
import { describe, it } from 'vitest';
import { incomeThreshold } from './config.js';

describe('incomeThreshold', () => {
  // Feature: apartment-lease-takeover, Property 1: Income threshold formula
  // **Validates: Requirements 9.2, 1.5**
  it('Feature: apartment-lease-takeover, Property 1: equals multiplier * (rent + charges)', () => {
    const positive = fc.integer({ min: 1, max: 1_000_000 });
    fc.assert(
      fc.property(positive, positive, positive, (rentChf, chargesChf, incomeMultiplier) => {
        return incomeThreshold({ rentChf, chargesChf, incomeMultiplier }) === incomeMultiplier * (rentChf + chargesChf);
      }),
      { numRuns: 100 },
    );
  });
});
