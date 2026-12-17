import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DocumentSpec, SiteConfig } from './config.js';
import { validateSubmissionPayload } from './payload.js';

const t = (s: string) => ({ fr: s, en: s });
const types: DocumentSpec['acceptedTypes'] = ['application/pdf'];

const docIdsArb = fc
  .uniqueArray(fc.stringMatching(/^[a-z]{3,10}$/), { minLength: 1, maxLength: 6 })
  .filter((ids) => !ids.includes('payslips'));

const cfgFor = (ids: string[]): SiteConfig =>
  ({
    requiredDocuments: ids.map((id) => ({
      id,
      label: t(id),
      description: t(id),
      acceptedTypes: types,
      maxFiles: 1,
    })),
    furnitureCatalog: [],
    moveInDates: ['2026-01-01'],
  }) as unknown as SiteConfig;

const files = (ids: string[]) => ids.map((docId) => ({ docId, name: 'x', type: 'application/pdf', size: 1000 }));

const party = (ids: string[]) => ({
  fullName: 'Jane Doe',
  email: 'jane@example.ch',
  phone: '+41 22 123 45 67',
  declaredMonthlyIncomeChf: 9000,
  files: files(ids),
});

const payload = (ids: string[], n: number): Record<string, unknown> => ({
  moveInDate: '2026-01-01',
  lang: 'fr',
  parties: Array.from({ length: n }, () => party(ids)),
  furnitureIds: [],
});

const errorsOf = (p: unknown, cfg: SiteConfig) => {
  const r = validateSubmissionPayload(p, cfg);
  return r.ok ? null : r.errors;
};

describe('Feature: apartment-lease-takeover, Property 6', () => {
  it('rejects a payload with a Required_Document omitted, naming the document and Party', () => {
    // **Validates: Requirements 4.5, 11.5**
    fc.assert(
      fc.property(docIdsArb, fc.constantFrom(1, 2), fc.nat(), fc.nat(), (ids, n, partySeed, docSeed) => {
        const cfg = cfgFor(ids);
        const p = payload(ids, n);
        expect(validateSubmissionPayload(p, cfg).ok).toBe(true);
        const partyIndex = partySeed % n;
        const missing = ids[docSeed % ids.length]!;
        const parties = p.parties as { files: { docId: string }[] }[];
        parties[partyIndex]!.files = parties[partyIndex]!.files.filter((f) => f.docId !== missing);
        const errs = errorsOf(p, cfg);
        expect(errs).not.toBeNull();
        expect(errs).toContainEqual({ partyIndex, field: missing, code: 'MISSING_DOCUMENT' });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a couple with incomplete Co_Applicant data, naming the field and Party 1', () => {
    // **Validates: Requirements 4.5, 11.5**
    const fieldArb = fc.constantFrom('fullName', 'email', 'phone', 'declaredMonthlyIncomeChf');
    fc.assert(
      fc.property(docIdsArb, fieldArb, (ids, field) => {
        const cfg = cfgFor(ids);
        const p = payload(ids, 2);
        const co = (p.parties as Record<string, unknown>[])[1]!;
        if (field === 'declaredMonthlyIncomeChf') co[field] = null;
        else co[field] = '';
        const errs = errorsOf(p, cfg);
        expect(errs).not.toBeNull();
        expect(errs).toContainEqual({ partyIndex: 1, field, code: 'REQUIRED' });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a couple whose Co_Applicant has no documents, naming every missing document', () => {
    // **Validates: Requirements 4.5, 11.5**
    fc.assert(
      fc.property(docIdsArb, (ids) => {
        const cfg = cfgFor(ids);
        const p = payload(ids, 2);
        (p.parties as { files: unknown[] }[])[1]!.files = [];
        const errs = errorsOf(p, cfg);
        expect(errs).not.toBeNull();
        for (const id of ids) {
          expect(errs).toContainEqual({ partyIndex: 1, field: id, code: 'MISSING_DOCUMENT' });
        }
      }),
      { numRuns: 100 },
    );
  });
});
