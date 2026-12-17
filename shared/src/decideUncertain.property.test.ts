import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { incomeThreshold } from './config.js';
import { decide, type Confidence, type PartyScan, type ScanResult } from './scan.js';

const NOW = new Date(Date.UTC(2025, 5, 15)); // 2025-06-15; cutoff is 2025-03-15
const RUNS = { numRuns: 100 };
const notHigh: fc.Arbitrary<Confidence> = fc.constantFrom('medium', 'low');
const anyConf: fc.Arbitrary<Confidence> = fc.constantFrom('high', 'medium', 'low');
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
const income = fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null });

/**
 * A party where every check that would fail does so with less than high confidence.
 * @param idx Party index (0 = Applicant, 1 = Co_Applicant).
 * @param incomeOk Generator of income values and their confidence.
 * @returns A generator of Party scans.
 */
/** Name verdicts that are not a clear mismatch: they may send to review, never reject. */
const uncertainName = fc.constantFrom('match' as const, 'partial' as const, 'unknown' as const);

const uncertainParty = (
  idx: 0 | 1,
  incomeOk: fc.Arbitrary<Pick<PartyScan, 'monthlyGrossIncomeChf' | 'incomeConfidence'>>,
) =>
  fc
    .record({
      docs: fc.array(
        fc.oneof(
          fc.record({ matchesDeclaredType: fc.boolean(), confidence: notHigh, nameCheck: uncertainName }), // failing but uncertain
          fc.record({ matchesDeclaredType: fc.constant(true), confidence: anyConf, nameCheck: uncertainName }), // not failing
        ),
        { maxLength: 3 },
      ),
      cert: fc.oneof(
        fc.record({
          certificateConfidence: notHigh,
          certificateIssueDate: fc.option(fc.oneof(oldDate, freshDate), { nil: null }),
          certificateShowsProsecutions: fc.option(fc.boolean(), { nil: null }),
        }),
        fc.record({
          certificateConfidence: fc.constant<Confidence>('high'),
          certificateIssueDate: fc.option(freshDate, { nil: null }),
          certificateShowsProsecutions: fc.option(fc.constant(false), { nil: null }),
        }),
      ),
      inc: incomeOk,
      flag: fc.boolean(),
    })
    .map(({ docs, cert, inc, flag }): PartyScan => ({
      partyIndex: idx,
      documents: docs.map((d, i) => ({ docId: `p${idx}-d${i}`, detectedType: 'x', ...d })),
      ...cert,
      ...inc,
      incomeDiscrepancyFlag: flag,
    }));

const uncertainIncome = fc.oneof(
  fc.record({ monthlyGrossIncomeChf: income, incomeConfidence: notHigh }),
  fc.record({ monthlyGrossIncomeChf: fc.constant(null), incomeConfidence: anyConf }),
);
const anyIncome = fc.record({ monthlyGrossIncomeChf: income, incomeConfidence: anyConf });

const toScan = (parties: PartyScan[]): ScanResult => ({ parties, reasonText: '' });
const partiesOf = (inc: typeof anyIncome) =>
  fc
    .boolean()
    .chain((two) =>
      two
        ? fc.tuple(uncertainParty(0, inc), uncertainParty(1, inc)).map((t) => [...t])
        : uncertainParty(0, inc).map((p) => [p]),
    );

describe('decide: uncertain results never reject', () => {
  // Feature: apartment-lease-takeover, Property 11: Uncertain results never reject
  // **Validates: Requirements 6.10, 11.8**
  const tag = 'Feature: apartment-lease-takeover, Property 11: Uncertain results never reject';

  it(`${tag} (all failures below high confidence, income uncertain)`, () => {
    fc.assert(
      fc.property(partiesOf(uncertainIncome), cfgArb, (parties, cfg) => {
        expect(decide(toScan(parties), cfg, NOW).status).not.toBe('REJECTED');
      }),
      RUNS,
    );
  });

  it(`${tag} (income below threshold only counts when high confidence)`, () => {
    fc.assert(
      fc.property(partiesOf(anyIncome), cfgArb, (parties, cfg) => {
        const d = decide(toScan(parties), cfg, NOW);
        const allCertain = parties.every((p) => p.monthlyGrossIncomeChf !== null && p.incomeConfidence === 'high');
        if (!allCertain) {
          // missing or not-high-confidence income never rejects for income
          if (d.status === 'REJECTED') {
            expect(d.reasons.some((r) => r.code === 'INCOME_BELOW_THRESHOLD')).toBe(false);
          }
          expect(d.status).not.toBe('REJECTED');
        } else {
          const total = parties.reduce((a, p) => a + (p.monthlyGrossIncomeChf as number), 0);
          if (total >= incomeThreshold(cfg)) expect(d.status).not.toBe('REJECTED');
        }
      }),
      RUNS,
    );
  });

  it(`${tag} (any rejection reason is backed by high confidence)`, () => {
    const anyParty = (idx: 0 | 1) =>
      fc.record({
        partyIndex: fc.constant(idx),
        documents: fc
          .array(
            fc.record({
              detectedType: fc.constant('x'),
              matchesDeclaredType: fc.boolean(),
              confidence: anyConf,
              nameCheck: fc.constantFrom('match' as const, 'partial' as const, 'mismatch' as const, 'unknown' as const),
            }),
            {
              maxLength: 3,
            },
          )
          .map((ds) => ds.map((d, i) => ({ ...d, docId: `p${idx}-d${i}` }))),
        monthlyGrossIncomeChf: income,
        incomeConfidence: anyConf,
        certificateIssueDate: fc.option(fc.oneof(oldDate, freshDate), { nil: null }),
        certificateShowsProsecutions: fc.option(fc.boolean(), { nil: null }),
        certificateConfidence: anyConf,
        incomeDiscrepancyFlag: fc.boolean(),
      });
    const parties = fc
      .boolean()
      .chain((two) => (two ? fc.tuple(anyParty(0), anyParty(1)).map((t) => [...t]) : anyParty(0).map((p) => [p])));
    fc.assert(
      fc.property(parties, cfgArb, (ps, cfg) => {
        const d = decide(toScan(ps), cfg, NOW);
        if (d.status !== 'REJECTED') return;
        for (const r of d.reasons) {
          if (r.code === 'INCOME_BELOW_THRESHOLD') {
            expect(ps.every((p) => p.monthlyGrossIncomeChf !== null && p.incomeConfidence === 'high')).toBe(true);
          } else {
            const p = ps.find((x) => x.partyIndex === r.partyIndex)!;
            if (r.code === 'DOCUMENT_MISMATCH') {
              expect(p.documents.find((x) => x.docId === r.docId)?.confidence).toBe('high');
            } else if (r.code === 'NAME_MISMATCH') {
              // 'mismatch' is only set from a clearly read name (see finalizePartyScan).
              expect(p.documents.find((x) => x.docId === r.docId)?.nameCheck).toBe('mismatch');
            } else {
              expect(p.certificateConfidence).toBe('high');
            }
          }
        }
      }),
      RUNS,
    );
  });
});
