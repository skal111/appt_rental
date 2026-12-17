import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { incomeThreshold } from './config.js';
import { decide, type Confidence, type DocumentScan, type PartyScan, type ScanResult } from './scan.js';

const NOW = new Date(Date.UTC(2025, 5, 15)); // 2025-06-15; cutoff is 2025-03-15

const confidence: fc.Arbitrary<Confidence> = fc.constantFrom('high', 'medium', 'low');
const cfgArb = fc.record({
  rentChf: fc.integer({ min: 1, max: 5000 }),
  chargesChf: fc.integer({ min: 0, max: 1000 }),
  incomeMultiplier: fc.integer({ min: 1, max: 5 }),
});
const oldDate = fc
  .integer({ min: 1, max: 700 })
  .map((d) => new Date(Date.UTC(2025, 2, 14 - d)).toISOString().slice(0, 10));
const freshDate = fc
  .integer({ min: 0, max: 90 })
  .map((d) => new Date(Date.UTC(2025, 5, 15 - d)).toISOString().slice(0, 10));

const docArb = (i: number): fc.Arbitrary<DocumentScan> =>
  fc.record({
    docId: fc.constant(`doc-${i}`),
    detectedType: fc.string(),
    matchesDeclaredType: fc.boolean(),
    confidence,
    nameCheck: fc.constant('match' as const),
  });

const partyArb = (idx: 0 | 1): fc.Arbitrary<PartyScan> =>
  fc.record({
    partyIndex: fc.constant(idx),
    documents: fc.array(docArb(0), { maxLength: 3 }).map((ds) => ds.map((d, i) => ({ ...d, docId: `p${idx}-d${i}` }))),
    monthlyGrossIncomeChf: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }),
    incomeConfidence: confidence,
    certificateIssueDate: fc.option(fc.oneof(oldDate, freshDate), { nil: null }),
    certificateShowsProsecutions: fc.option(fc.boolean(), { nil: null }),
    certificateConfidence: confidence,
    incomeDiscrepancyFlag: fc.boolean(),
  });

const partiesArb = fc
  .boolean()
  .chain((two) => (two ? fc.tuple(partyArb(0), partyArb(1)).map((t) => [...t]) : partyArb(0).map((p) => [p])));

const scanArb = (parties: PartyScan[]): ScanResult => ({ parties, reasonText: '' });

describe('decide: high-confidence rejection', () => {
  // Feature: apartment-lease-takeover, Property 10: High-confidence failures lead to rejection
  // **Validates: Requirements 6.4, 6.6, 6.7, 6.8, 6.9, 11.7**
  const tag = 'Feature: apartment-lease-takeover, Property 10: High-confidence failures lead to rejection';

  it(`${tag} (document mismatch)`, () => {
    fc.assert(
      fc.property(partiesArb, cfgArb, fc.nat(1), fc.string(), (parties, cfg, pSel, detected) => {
        const p = parties[pSel % parties.length]!;
        const docId = `bad-${p.partyIndex}`;
        p.documents = [
          ...p.documents,
          { docId, detectedType: detected, matchesDeclaredType: false, confidence: 'high', nameCheck: 'match' },
        ];
        const d = decide(scanArb(parties), cfg, NOW);
        expect(d.status).toBe('REJECTED');
        if (d.status === 'REJECTED') {
          expect(d.reasons).toContainEqual({ code: 'DOCUMENT_MISMATCH', partyIndex: p.partyIndex, docId });
        }
      }),
      { numRuns: 100 },
    );
  });

  it(`${tag} (certificate too old)`, () => {
    fc.assert(
      fc.property(partiesArb, cfgArb, fc.nat(1), oldDate, (parties, cfg, pSel, date) => {
        const p = parties[pSel % parties.length]!;
        p.certificateConfidence = 'high';
        p.certificateIssueDate = date;
        const d = decide(scanArb(parties), cfg, NOW);
        expect(d.status).toBe('REJECTED');
        if (d.status === 'REJECTED') {
          expect(d.reasons).toContainEqual({ code: 'CERTIFICATE_TOO_OLD', partyIndex: p.partyIndex, issueDate: date });
        }
      }),
      { numRuns: 100 },
    );
  });

  it(`${tag} (prosecutions recorded)`, () => {
    fc.assert(
      fc.property(partiesArb, cfgArb, fc.nat(1), (parties, cfg, pSel) => {
        const p = parties[pSel % parties.length]!;
        p.certificateConfidence = 'high';
        p.certificateShowsProsecutions = true;
        const d = decide(scanArb(parties), cfg, NOW);
        expect(d.status).toBe('REJECTED');
        if (d.status === 'REJECTED') {
          expect(d.reasons).toContainEqual({ code: 'PROSECUTIONS_RECORDED', partyIndex: p.partyIndex });
        }
      }),
      { numRuns: 100 },
    );
  });

  it(`${tag} (combined income below threshold)`, () => {
    fc.assert(
      fc.property(partiesArb, cfgArb, fc.nat(), (parties, cfg, seed) => {
        const threshold = incomeThreshold(cfg);
        // Distribute a total strictly below the threshold across the parties.
        const total = seed % threshold; // 0 .. threshold-1
        const first = parties.length === 2 ? Math.floor(total / 2) : total;
        const incomes = parties.length === 2 ? [first, total - first] : [total];
        parties.forEach((p, i) => {
          p.monthlyGrossIncomeChf = incomes[i]!;
          p.incomeConfidence = 'high';
        });
        const d = decide(scanArb(parties), cfg, NOW);
        expect(d.status).toBe('REJECTED');
        if (d.status === 'REJECTED') {
          expect(d.reasons).toContainEqual({ code: 'INCOME_BELOW_THRESHOLD', combinedIncome: total, threshold });
        }
      }),
      { numRuns: 100 },
    );
  });
});
