import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DocumentSpec, SiteConfig } from './config.js';
import {
  decide,
  finalizePartyScan,
  type PartyClaims,
  type RawDocumentScan,
  type RawPartyScan,
  type RawPayslip,
} from './scan.js';

const t = (s: string) => ({ fr: s, en: s });
const types = ['application/pdf'] as DocumentSpec['acceptedTypes'];
const spec = (id: string, maxFiles: number, scope: DocumentSpec['scope']): DocumentSpec => ({
  id,
  label: t(id),
  description: t(id),
  acceptedTypes: types,
  maxFiles,
  scope,
});
const cfg = {
  requiredDocuments: [
    spec('application-form', 1, 'household'),
    spec('payslips', 3, 'party'),
    spec('identity', 1, 'party'),
    spec('non-prosecution', 1, 'party'),
  ],
  rentChf: 1950,
  chargesChf: 150,
  incomeMultiplier: 3,
} as unknown as SiteConfig;
const NOW = new Date(Date.UTC(2025, 5, 15));

const doc = (docId: string, names: string[], nameConfidence: RawDocumentScan['nameConfidence'] = 'high') => ({
  docId,
  detectedType: docId,
  matchesDeclaredType: true,
  confidence: 'high' as const,
  names,
  nameConfidence,
});
const slip = (name: string | null, grossChf: number | null, confidence: RawPayslip['confidence'] = 'high') => ({
  name,
  grossChf,
  confidence,
});
const raw = (partyIndex: 0 | 1, over: Partial<RawPartyScan> = {}): RawPartyScan => ({
  partyIndex,
  documents: [doc('identity', ['John Doe']), doc('non-prosecution', ['DOE John']), doc('payslips', [])],
  payslips: [slip('John Doe', 7000), slip('John Doe', 7000), slip('Doe John', 7300)],
  certificateIssueDate: '2025-06-01',
  certificateShowsProsecutions: false,
  certificateConfidence: 'high',
  ...over,
});
const claims = (over: Partial<PartyClaims> = {}): PartyClaims => ({
  fullName: 'John Doe',
  householdNames: ['John Doe'],
  declaredMonthlyIncomeChf: 7100,
  payslipFiles: 3,
  ...over,
});
const check = (p: ReturnType<typeof finalizePartyScan>, docId: string) =>
  p.documents.find((d) => d.docId === docId)?.nameCheck;

describe('finalizePartyScan: names on every document must match the person who claims them', () => {
  it('accepts a coherent file and computes the income from the individual payslips', () => {
    const p = finalizePartyScan(raw(0), claims(), cfg);
    expect(p.documents.map((d) => d.nameCheck)).toEqual(['match', 'match', 'match']);
    expect(p.monthlyGrossIncomeChf).toBe(7100);
    expect(p.incomeConfidence).toBe('high');
    expect(p.incomeDiscrepancyFlag).toBe(false);
    expect(decide({ parties: [p], reasonText: '' }, cfg, NOW)).toEqual({ status: 'PASSED' });
  });

  it("rejects a payslip of somebody else (John Doe sending Elon Musk's payslip)", () => {
    const p = finalizePartyScan(
      raw(0, { payslips: [slip('John Doe', 7000), slip('Elon Musk', 90000), slip('John Doe', 7000)] }),
      claims(),
      cfg,
    );
    expect(check(p, 'payslips')).toBe('mismatch');
    expect(decide({ parties: [p], reasonText: '' }, cfg, NOW)).toEqual({
      status: 'REJECTED',
      reasons: [{ code: 'NAME_MISMATCH', partyIndex: 0, docId: 'payslips' }],
    });
  });

  it('rejects an identity document or debt extract in another name, but only when the name was read clearly', () => {
    const other = finalizePartyScan(raw(0, { documents: [doc('identity', ['Elon Musk'])] }), claims(), cfg);
    expect(check(other, 'identity')).toBe('mismatch');
    const unclear = finalizePartyScan(raw(0, { documents: [doc('identity', ['Elon Musk'], 'medium')] }), claims(), cfg);
    expect(check(unclear, 'identity')).toBe('unknown');
    const unread = finalizePartyScan(raw(0, { documents: [doc('non-prosecution', [])] }), claims(), cfg);
    expect(check(unread, 'non-prosecution')).toBe('unknown');
    expect(decide({ parties: [unclear], reasonText: '' }, cfg, NOW).status).toBe('NEEDS_REVIEW');
  });

  it('sends a shared surname or an initial to manual review instead of rejecting', () => {
    const p = finalizePartyScan(raw(0, { documents: [doc('identity', ['Jane Doe'])] }), claims(), cfg);
    expect(check(p, 'identity')).toBe('partial');
    expect(decide({ parties: [p], reasonText: '' }, cfg, NOW).status).toBe('NEEDS_REVIEW');
  });

  it('requires the household régie form to name every person of the couple', () => {
    const couple = claims({ householdNames: ['John Doe', 'Jane Roe'] });
    const both = raw(0, { documents: [doc('application-form', ['John Doe', 'ROE Jane'])] });
    expect(check(finalizePartyScan(both, couple, cfg), 'application-form')).toBe('match');
    const onlyJohn = raw(0, { documents: [doc('application-form', ['John Doe'])] });
    expect(check(finalizePartyScan(onlyJohn, couple, cfg), 'application-form')).toBe('mismatch');
  });

  it('counts a partner without income and without payslips as a certain 0', () => {
    const p = finalizePartyScan(
      raw(1, { documents: [doc('identity', ['Jane Roe'])], payslips: [] }),
      claims({ fullName: 'Jane Roe', declaredMonthlyIncomeChf: 0, payslipFiles: 0 }),
      cfg,
    );
    expect(p.monthlyGrossIncomeChf).toBe(0);
    expect(p.incomeConfidence).toBe('high');
    expect(p.incomeDiscrepancyFlag).toBe(false);
  });

  it('does not trust the income when fewer than three payslips or an unclear amount were read', () => {
    const two = finalizePartyScan(
      raw(0, { payslips: [slip('John Doe', 7000), slip('John Doe', 7000)] }),
      claims(),
      cfg,
    );
    expect(two.incomeConfidence).not.toBe('high');
    const unclear = finalizePartyScan(
      raw(0, { payslips: [slip('John Doe', 7000), slip('John Doe', null), slip('John Doe', 7000, 'low')] }),
      claims(),
      cfg,
    );
    expect(unclear.incomeConfidence).not.toBe('high');
  });

  it('never keeps a name read on a document in the stored result', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^ZQ[A-Z]{6}$/), fc.stringMatching(/^ZX[A-Z]{6}$/), (a, b) => {
        const p = finalizePartyScan(
          raw(0, {
            documents: [doc('identity', [`${a} ${b}`]), doc('application-form', [a])],
            payslips: [slip(`${b} ${a}`, 7000), slip(a, 7000), slip(null, 7000)],
          }),
          claims(),
          cfg,
        );
        const json = JSON.stringify(p);
        return !json.includes(a) && !json.includes(b);
      }),
      { numRuns: 100 },
    );
  });
});
