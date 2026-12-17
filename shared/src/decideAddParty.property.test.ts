import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { incomeThreshold } from './config.js';
import { decide, type Confidence, type Decision, type DocumentScan, type PartyScan, type ScanResult } from './scan.js';

const NOW = new Date(Date.UTC(2025, 5, 15));
const INCOME_REVIEW = 'Income could not be determined with high confidence for every Party';
const confidence: fc.Arbitrary<Confidence> = fc.constantFrom('high', 'medium', 'low');

const cfgArb = fc.record({
  rentChf: fc.integer({ min: 1, max: 5000 }),
  chargesChf: fc.integer({ min: 0, max: 1000 }),
  incomeMultiplier: fc.integer({ min: 1, max: 5 }),
});

/**
 * "reaches threshold" means decide neither rejects nor flags review on income.
 * @param d Decision to inspect.
 * @returns True when the decision does not fail on income.
 */
function reachesThreshold(d: Decision): boolean {
  if (d.status === 'REJECTED') return !d.reasons.some((r) => r.code === 'INCOME_BELOW_THRESHOLD');
  if (d.status === 'NEEDS_REVIEW') return !d.reasons.includes(INCOME_REVIEW);
  return true;
}

const otherFields = fc.record({
  documents: fc.constant<DocumentScan[]>([]),
  incomeConfidence: confidence,
  certificateIssueDate: fc.constant('2025-06-01'),
  certificateShowsProsecutions: fc.constant(false),
  certificateConfidence: fc.constant<Confidence>('high'),
  incomeDiscrepancyFlag: fc.boolean(),
});

describe('Feature: apartment-lease-takeover, Property 19', () => {
  it('adding a Party with non-negative income never lowers the income verdict', () => {
    fc.assert(
      fc.property(
        cfgArb,
        fc.nat({ max: 50_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        otherFields,
        otherFields,
        (cfg, extra, secondIncome, f0, f1) => {
          const threshold = incomeThreshold(cfg);
          const first: PartyScan = {
            partyIndex: 0,
            ...f0,
            monthlyGrossIncomeChf: threshold + extra,
            incomeConfidence: 'high',
          };
          const second: PartyScan = { partyIndex: 1, ...f1, monthlyGrossIncomeChf: secondIncome };
          const before: ScanResult = { parties: [first], reasonText: '' };
          const after: ScanResult = { parties: [first, second], reasonText: '' };
          expect(reachesThreshold(decide(before, cfg, NOW))).toBe(true);
          expect(reachesThreshold(decide(after, cfg, NOW))).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});
