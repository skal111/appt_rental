import { describe, expect, it } from 'vitest';
import type { DocumentSpec, SiteConfig } from './config.js';
import { validateSubmissionPayload } from './payload.js';

const t = (s: string) => ({ fr: s, en: s });
const types: DocumentSpec['acceptedTypes'] = ['application/pdf'];
const docs: DocumentSpec[] = [
  { id: 'application-form', label: t('a'), description: t('a'), acceptedTypes: types, maxFiles: 1, scope: 'household' },
  { id: 'payslips', label: t('p'), description: t('p'), acceptedTypes: types, maxFiles: 3, scope: 'party' },
];
const cfg = {
  requiredDocuments: docs,
  furnitureCatalog: [{ id: 'sofa', name: t('s'), priceChf: 300 }],
  moveInDates: ['2026-01-01', '2026-02-01'],
} as unknown as SiteConfig;
const f = (docId: string, size = 1000) => ({ docId, name: 'x', type: 'application/pdf', size });
// The Applicant (index 0) carries the household documents.
const party = (i = 0) => ({
  fullName: 'Jane Doe',
  email: 'jane@example.ch',
  phone: '+41 22 123 45 67',
  declaredMonthlyIncomeChf: 9000,
  files: [...(i === 0 ? [f('application-form')] : []), f('payslips'), f('payslips'), f('payslips')],
});
const payload = (n = 1): Record<string, unknown> => ({
  moveInDate: '2026-01-01',
  lang: 'fr',
  parties: Array.from({ length: n }, (_, i) => party(i)),
  furnitureIds: ['sofa'],
  furnitureTotalChf: 1,
});
const errs = (p: unknown) => {
  const r = validateSubmissionPayload(p, cfg);
  return r.ok ? [] : r.errors;
};

describe('validateSubmissionPayload', () => {
  it('accepts one and two Parties and drops client totals', () => {
    for (const n of [1, 2]) {
      const r = validateSubmissionPayload(payload(n), cfg);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value).not.toHaveProperty('furnitureTotalChf');
    }
  });
  it('names the missing document and Party', () => {
    const p = payload(2);
    (p.parties as { files: unknown[] }[])[1]!.files = [];
    expect(errs(p)).toEqual([{ partyIndex: 1, field: 'payslips', code: 'MISSING_DOCUMENT' }]);
  });
  it('reports incomplete Co_Applicant data', () => {
    const p = payload(2);
    (p.parties as Record<string, unknown>[])[1] = { files: [] };
    const e = errs(p);
    expect(e).toContainEqual({ partyIndex: 1, field: 'fullName', code: 'REQUIRED' });
    expect(e).toContainEqual({ partyIndex: 1, field: 'declaredMonthlyIncomeChf', code: 'REQUIRED' });
    expect(e.some((x) => x.field === 'application-form')).toBe(false);
  });
  it('rejects unknown and duplicate furniture ids', () => {
    expect(errs({ ...payload(), furnitureIds: ['nope'] })).toContainEqual({
      field: 'nope',
      code: 'UNKNOWN_FURNITURE',
    });
    expect(errs({ ...payload(), furnitureIds: ['sofa', 'sofa'] })[0]?.code).toBe('DUPLICATE_FURNITURE');
  });
  it('needs no consent field and keeps none in the sanitized submission', () => {
    for (const n of [1, 2]) {
      const r = validateSubmissionPayload(payload(n), cfg);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value).not.toHaveProperty('consent');
        expect(r.value).not.toHaveProperty('coApplicantConsentConfirmed');
      }
    }
  });
  it('rejects bad files, wrong payslip count, and oversize totals', () => {
    const p = payload();
    (p.parties as { files: unknown[] }[])[0]!.files = [
      { ...f('application-form'), type: 'text/plain' },
      f('payslips'),
      f('payslips'),
    ];
    const e = errs(p);
    expect(e).toContainEqual({ field: 'application-form', code: 'BAD_TYPE' });
    expect(e).toContainEqual({ partyIndex: 0, field: 'payslips', code: 'PAYSLIP_COUNT' });
    const big = payload(2);
    for (const [i, pt] of (big.parties as { files: unknown[] }[]).entries()) {
      pt.files = [
        ...(i === 0 ? [f('application-form', 10 * 1024 * 1024)] : []),
        ...Array(3).fill(f('payslips', 10 * 1024 * 1024)),
      ];
    }
    expect(errs(big).some((x) => x.code === 'TOTAL_TOO_LARGE')).toBe(true);
  });
  it('accepts a couple where the person without income sends no payslips', () => {
    const p = payload(2);
    const co = (p.parties as Record<string, unknown>[])[1]!;
    co['declaredMonthlyIncomeChf'] = 0;
    co['files'] = [];
    expect(errs(p)).toEqual([]);
  });
  it('requires payslips from at least one person of the household', () => {
    const p = payload(2);
    for (const pt of p.parties as Record<string, unknown>[]) {
      pt['declaredMonthlyIncomeChf'] = 0;
      pt['files'] = (pt['files'] as { docId: string }[]).filter((x) => x.docId !== 'payslips');
    }
    expect(errs(p)).toEqual([{ partyIndex: 0, field: 'payslips', code: 'PAYSLIPS_REQUIRED' }]);
  });
  it('accepts the household régie form only from the Applicant', () => {
    const p = payload(2);
    (p.parties as { files: unknown[] }[])[1]!.files.push(f('application-form'));
    expect(errs(p)).toEqual([{ partyIndex: 1, field: 'application-form', code: 'UNKNOWN_DOCUMENT' }]);
  });
  it('accepts only one of the configured move-in dates', () => {
    expect(errs({ ...payload(), moveInDate: '2026-02-01' })).toEqual([]);
    expect(errs({ ...payload(), moveInDate: '2026-03-01' })).toEqual([{ field: 'moveInDate', code: 'INVALID' }]);
    expect(errs({ ...payload(), moveInDate: '' })).toEqual([{ field: 'moveInDate', code: 'REQUIRED' }]);
  });
  it('does not throw on garbage', () => {
    for (const g of [null, 1, 'x', [], {}, { parties: 'x' }]) {
      expect(errs(g).length).toBeGreaterThan(0);
    }
  });
});
