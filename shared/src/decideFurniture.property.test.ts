import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { decide, type Confidence, type PartyScan, type ScanResult } from './scan.js';

const NOW = new Date(Date.UTC(2025, 5, 15));
const confidence: fc.Arbitrary<Confidence> = fc.constantFrom('high', 'medium', 'low');
const cfgArb = fc.record({
  rentChf: fc.integer({ min: 1, max: 5000 }),
  chargesChf: fc.integer({ min: 0, max: 1000 }),
  incomeMultiplier: fc.integer({ min: 1, max: 5 }),
});
const dateArb = fc
  .integer({ min: 0, max: 700 })
  .map((d) => new Date(Date.UTC(2025, 5, 15 - d)).toISOString().slice(0, 10));
const partyArb = (idx: 0 | 1): fc.Arbitrary<PartyScan> =>
  fc.record({
    partyIndex: fc.constant(idx),
    documents: fc
      .array(
        fc.record({
          detectedType: fc.string(),
          matchesDeclaredType: fc.boolean(),
          confidence,
          nameCheck: fc.constant('match' as const),
        }),
        { maxLength: 3 },
      )
      .map((ds) => ds.map((d, i) => ({ ...d, docId: `p${idx}-d${i}` }))),
    monthlyGrossIncomeChf: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }),
    incomeConfidence: confidence,
    certificateIssueDate: fc.option(dateArb, { nil: null }),
    certificateShowsProsecutions: fc.option(fc.boolean(), { nil: null }),
    certificateConfidence: confidence,
    incomeDiscrepancyFlag: fc.boolean(),
  });
const scanArb: fc.Arbitrary<ScanResult> = fc
  .boolean()
  .chain((two) => (two ? fc.tuple(partyArb(0), partyArb(1)).map((t) => [...t]) : partyArb(0).map((p) => [p])))
  .map((parties) => ({ parties, reasonText: '' }));
const selectionArb = fc.uniqueArray(fc.string({ minLength: 1 }), { maxLength: 10 });

describe('decide: independence from furniture', () => {
  // Feature: apartment-lease-takeover, Property 12: Decision is independent of furniture
  // **Validates: Requirements 10.12**
  it('returns the same decision for any two furniture selections', () => {
    fc.assert(
      fc.property(scanArb, cfgArb, selectionArb, selectionArb, (scan, cfg, selA, selB) => {
        // decide takes no furniture input; extra arguments must have no effect.
        const withFurniture = decide as unknown as (...a: unknown[]) => unknown;
        const a = withFurniture(scan, cfg, NOW, selA);
        const b = withFurniture(scan, cfg, NOW, selB);
        expect(a).toEqual(b);
        expect(a).toEqual(decide(scan, cfg, NOW));
      }),
      { numRuns: 100 },
    );
  });

  it('has no furniture parameter in its signature', () => {
    expect(decide.length).toBe(3);
  });
});
