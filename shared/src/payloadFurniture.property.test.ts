import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import type { DocumentSpec, SiteConfig } from './config.js';
import { validateSubmissionPayload } from './payload.js';

const t = (s: string) => ({ fr: s, en: s });
const types: DocumentSpec['acceptedTypes'] = ['application/pdf'];
const docs: DocumentSpec[] = [
  { id: 'application-form', label: t('a'), description: t('a'), acceptedTypes: types, maxFiles: 1, scope: 'party' },
  { id: 'payslips', label: t('p'), description: t('p'), acceptedTypes: types, maxFiles: 3, scope: 'party' },
];
const f = (docId: string) => ({ docId, name: 'x', type: 'application/pdf', size: 1000 });
const party = () => ({
  fullName: 'Jane Doe',
  email: 'jane@example.ch',
  phone: '+41 22 123 45 67',
  declaredMonthlyIncomeChf: 9000,
  files: [f('application-form'), f('payslips'), f('payslips'), f('payslips')],
});
const basePayload = (furnitureIds: string[]) => ({
  moveInDate: '2026-01-01',
  lang: 'fr',
  parties: [party()],
  furnitureIds,
});

const scenario = fc
  .uniqueArray(fc.uuid(), { maxLength: 10 })
  .chain((catalogIds) =>
    fc.record({
      catalogIds: fc.constant(catalogIds),
      known: fc.subarray(catalogIds),
      unknown: fc.uniqueArray(
        fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !catalogIds.includes(s)),
        { minLength: 1, maxLength: 5 },
      ),
    }),
  )
  .chain(
    (s) =>
      fc.record({
        ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, fc.constant(v)])),
        ids: fc.shuffledSubarray([...s.known, ...s.unknown], {
          minLength: s.unknown.length,
          maxLength: s.known.length + s.unknown.length,
        }),
      }) as fc.Arbitrary<typeof s & { ids: string[] }>,
  )
  .filter((s) => s.ids.some((id) => !s.catalogIds.includes(id)));

describe('validateSubmissionPayload furniture ids', () => {
  // Feature: apartment-lease-takeover, Property 4: Unknown furniture ids are rejected
  it('Feature: apartment-lease-takeover, Property 4: rejects any payload with an id outside the catalog', () => {
    // **Validates: Requirements 10.11**
    fc.assert(
      fc.property(scenario, ({ catalogIds, ids }) => {
        const cfg = {
          requiredDocuments: docs,
          furnitureCatalog: catalogIds.map((id) => ({ id, name: t(id), priceChf: 10 })),
          moveInDates: ['2026-01-01'],
        } as unknown as SiteConfig;
        const r = validateSubmissionPayload(basePayload(ids), cfg);
        expect(r.ok).toBe(false);
        if (!r.ok) {
          const unknownIds = ids.filter((id) => !catalogIds.includes(id));
          for (const id of unknownIds) {
            expect(r.errors).toContainEqual({ field: id, code: 'UNKNOWN_FURNITURE' });
          }
        }
      }),
      { numRuns: 100 },
    );
  });
});
