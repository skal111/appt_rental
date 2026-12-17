import { describe, expect, it } from 'vitest';
import type { DocumentSpec, SiteConfig } from './config.js';
import { canSubmit, validateFile, type FormState, type PartyFormState } from './validation.js';

const t = (s: string) => ({ fr: s, en: s });
const types: DocumentSpec['acceptedTypes'] = ['application/pdf'];
const spec = (id: string, maxFiles: number, scope: DocumentSpec['scope']): DocumentSpec => ({
  id,
  label: t(id),
  description: t(id),
  acceptedTypes: types,
  maxFiles,
  scope,
});
const docs: DocumentSpec[] = [
  spec('application-form', 1, 'household'),
  spec('payslips', 3, 'party'),
  spec('identity', 1, 'party'),
];
const form: DocumentSpec = docs[0] as DocumentSpec;
const cfg = {
  requiredDocuments: docs,
  furnitureCatalog: [],
  moveInDates: ['2026-01-01', '2026-02-01'],
} as unknown as SiteConfig;
const pdf = { type: 'application/pdf', size: 1000 };
// The Applicant carries the household documents (the régie form).
const applicant = (): PartyFormState => ({
  fullName: 'Jane Doe',
  email: 'jane@example.ch',
  phone: '+41 22 123 45 67',
  declaredMonthlyIncomeChf: 9000,
  files: { 'application-form': [pdf], payslips: [pdf, pdf, pdf], identity: [pdf] },
});
const coApplicant = (): PartyFormState => ({
  ...applicant(),
  fullName: 'John Doe',
  files: { payslips: [pdf, pdf, pdf], identity: [pdf] },
});
const state = (n = 1): FormState => ({
  moveInDate: '2026-01-01',
  parties: n === 2 ? [applicant(), coApplicant()] : [applicant()],
});

describe('validateFile', () => {
  it('accepts PDF up to 10 MB', () => {
    expect(validateFile({ type: 'application/pdf', size: 10 * 1024 * 1024 }, form)).toBeNull();
  });
  it('rejects images, even when a document spec lists them', () => {
    const lax = { ...form, acceptedTypes: ['application/pdf', 'image/jpeg', 'image/png'] } as DocumentSpec;
    expect(validateFile({ type: 'image/jpeg', size: 1000 }, lax)?.code).toBe('BAD_TYPE');
    expect(validateFile({ type: 'image/png', size: 1000 }, lax)?.code).toBe('BAD_TYPE');
  });
  it('rejects other types and oversize files', () => {
    expect(validateFile({ type: 'text/plain', size: 1 }, form)?.code).toBe('BAD_TYPE');
    expect(validateFile({ type: 'application/pdf', size: 10 * 1024 * 1024 + 1 }, form)?.code).toBe('TOO_LARGE');
  });
});

describe('canSubmit', () => {
  it('accepts alone and couple', () => {
    expect(canSubmit(state(1), cfg).ok).toBe(true);
    expect(canSubmit(state(2), cfg).ok).toBe(true);
  });

  it('payslips: 1 or 3 files per person', () => {
    for (const [n, ok] of [
      [0, false],
      [1, true],
      [2, false],
      [3, true],
      [4, false],
    ] as const) {
      const s = state();
      s.parties[0]!.files['payslips'] = Array(n).fill(pdf);
      expect(canSubmit(s, cfg).ok).toBe(ok);
    }
  });

  it('alone: payslips are required even with a declared income of 0', () => {
    const s = state();
    s.parties[0]!.declaredMonthlyIncomeChf = 0;
    s.parties[0]!.files['payslips'] = [];
    expect(canSubmit(s, cfg).reasons).toContainEqual({ partyIndex: 0, field: 'payslips', code: 'MISSING_DOCUMENT' });
  });

  it('couple: needs the régie form once, reported at household level', () => {
    const s = state(2);
    expect(canSubmit(s, cfg).ok).toBe(true);
    s.parties[0]!.files['application-form'] = [];
    const r = canSubmit(s, cfg);
    expect(r.reasons).toEqual([{ field: 'application-form', code: 'MISSING_DOCUMENT' }]);
  });

  it('couple: a person without income may skip payslips when the other provides them', () => {
    const s = state(2);
    s.parties[1]!.declaredMonthlyIncomeChf = 0;
    s.parties[1]!.files['payslips'] = [];
    expect(canSubmit(s, cfg).ok).toBe(true);
    s.parties[0]!.declaredMonthlyIncomeChf = 0;
    s.parties[0]!.files['payslips'] = [];
    s.parties[1]!.declaredMonthlyIncomeChf = 7000;
    s.parties[1]!.files['payslips'] = [pdf];
    expect(canSubmit(s, cfg).ok).toBe(true);
  });

  it('couple: a person who declares an income must add payslips', () => {
    const s = state(2);
    s.parties[1]!.files['payslips'] = [];
    expect(canSubmit(s, cfg).reasons).toEqual([{ partyIndex: 1, field: 'payslips', code: 'MISSING_DOCUMENT' }]);
  });

  it('couple: at least one person must add payslips', () => {
    const s = state(2);
    for (const p of s.parties) {
      p.declaredMonthlyIncomeChf = 0;
      p.files['payslips'] = [];
    }
    expect(canSubmit(s, cfg).reasons).toEqual([{ partyIndex: 0, field: 'payslips', code: 'PAYSLIPS_REQUIRED' }]);
  });

  it('couple: accepts up to 6 payslips for the household', () => {
    const s = state(2);
    expect(s.parties.flatMap((p) => p.files['payslips'] ?? [])).toHaveLength(6);
    expect(canSubmit(s, cfg).ok).toBe(true);
  });

  it('couple: each person still needs their own per-person documents', () => {
    const s = state(2);
    s.parties[1]!.files['identity'] = [];
    expect(canSubmit(s, cfg).reasons).toEqual([{ partyIndex: 1, field: 'identity', code: 'MISSING_DOCUMENT' }]);
  });

  it('accepts only one of the configured move-in dates', () => {
    const s = state();
    s.moveInDate = '2026-02-01';
    expect(canSubmit(s, cfg).ok).toBe(true);
    s.moveInDate = '2026-03-01';
    expect(canSubmit(s, cfg).reasons).toEqual([{ field: 'moveInDate', code: 'INVALID' }]);
    s.moveInDate = '';
    expect(canSubmit(s, cfg).reasons).toEqual([{ field: 'moveInDate', code: 'REQUIRED' }]);
  });

  it('ignores furniture selection', () => {
    const s = state();
    s.furnitureIds = ['x', 'unknown'];
    expect(canSubmit(s, cfg).ok).toBe(true);
  });
});
