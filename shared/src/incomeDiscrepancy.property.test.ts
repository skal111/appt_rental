import fc from 'fast-check';
import { describe, it } from 'vitest';
import { incomeDiscrepancy } from './pricing.js';

describe('incomeDiscrepancy', () => {
  // Feature: apartment-lease-takeover, Property 13: Income discrepancy flag
  // **Validates: Requirements 6.12**
  it('Feature: apartment-lease-takeover, Property 13: true iff |declared - extracted| > 10% of declared', () => {
    const declared = fc.integer({ min: 0, max: 1_000_000 });
    const extracted = fc.integer({ min: 0, max: 2_000_000 });
    fc.assert(
      fc.property(declared, extracted, (d, e) => {
        // exact integer arithmetic oracle: |d - e| > d / 10  <=>  10 * |d - e| > d
        return incomeDiscrepancy(d, e) === 10 * Math.abs(d - e) > d;
      }),
      { numRuns: 200 },
    );
  });

  // Feature: apartment-lease-takeover, Property 13: Income discrepancy flag
  // **Validates: Requirements 6.12**
  it('Feature: apartment-lease-takeover, Property 13: boundary of exactly 10 percent is not flagged, one more is', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), fc.boolean(), (tenth, up) => {
        const d = tenth * 10;
        const sign = up ? 1 : -1;
        const atBoundary = incomeDiscrepancy(d, d + sign * tenth) === false;
        const beyond = incomeDiscrepancy(d, d + sign * (tenth + 1)) === true;
        return atBoundary && beyond;
      }),
      { numRuns: 200 },
    );
  });
});
