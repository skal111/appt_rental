import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { combinedIncome } from './pricing.js';
import { decide, type PartyScan, type ScanResult } from './scan.js';

const income = fc.integer({ min: 0, max: 1_000_000 });
const incomes = fc.array(income, { minLength: 1, maxLength: 2 });

function cleanParty(partyIndex: 0 | 1, monthlyGrossIncomeChf: number): PartyScan {
  return {
    partyIndex,
    documents: [],
    monthlyGrossIncomeChf,
    incomeConfidence: 'high',
    certificateIssueDate: '2024-06-01',
    certificateShowsProsecutions: false,
    certificateConfidence: 'high',
    incomeDiscrepancyFlag: false,
  };
}

describe('combinedIncome', () => {
  // Feature: apartment-lease-takeover, Property 18: Combined income is the sum over Parties
  // **Validates: Requirements 11.6, 11.7**
  it('Feature: apartment-lease-takeover, Property 18: equals the sum, order independent, single Party equals its income', () => {
    fc.assert(
      fc.property(incomes, (xs) => {
        const sum = xs.reduce((a, b) => a + b, 0);
        expect(combinedIncome(xs)).toBe(sum);
        expect(combinedIncome([...xs].reverse())).toBe(combinedIncome(xs));
        if (xs.length === 1) expect(combinedIncome(xs)).toBe(xs[0]);
      }),
      { numRuns: 100 },
    );
  });

  it('Feature: apartment-lease-takeover, Property 18: decide rejects for income iff the high-confidence sum is below the threshold', () => {
    const cfgArb = fc.record({
      incomeMultiplier: fc.integer({ min: 1, max: 5 }),
      rentChf: fc.integer({ min: 1, max: 5000 }),
      chargesChf: fc.integer({ min: 1, max: 1000 }),
    });
    const now = new Date(Date.UTC(2024, 6, 1));
    fc.assert(
      fc.property(cfgArb, incomes, (cfg, xs) => {
        const threshold = cfg.incomeMultiplier * (cfg.rentChf + cfg.chargesChf);
        const result: ScanResult = {
          parties: xs.map((x, i) => cleanParty(i === 0 ? 0 : 1, x)),
          reasonText: '',
        };
        const d = decide(result, cfg, now);
        const rejectedForIncome = d.status === 'REJECTED' && d.reasons.some((r) => r.code === 'INCOME_BELOW_THRESHOLD');
        expect(rejectedForIncome).toBe(combinedIncome(xs) < threshold);
      }),
      { numRuns: 100 },
    );
  });
});
