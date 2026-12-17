import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import type { SiteConfig } from './config.js';
import { canSubmit, type FileInfo, type FormState, type PartyFormState } from './validation.js';

const ALL_TYPES = ['application/pdf'] as const;
const lbl = { fr: 'x', en: 'x' };
const cfg = {
  requiredDocuments: [
    { id: 'identity', label: lbl, description: lbl, acceptedTypes: [...ALL_TYPES], maxFiles: 2 },
    { id: 'payslips', label: lbl, description: lbl, acceptedTypes: [...ALL_TYPES], maxFiles: 3 },
    { id: 'extract', label: lbl, description: lbl, acceptedTypes: [...ALL_TYPES], maxFiles: 1 },
  ],
  furnitureCatalog: [],
  moveInDates: ['2025-09-01', '2026-01-15'],
} as unknown as SiteConfig;

const goodFile: fc.Arbitrary<FileInfo> = fc.record({
  type: fc.constantFrom(...ALL_TYPES),
  size: fc.integer({ min: 0, max: 10 * 1024 * 1024 }),
});
const badFile: fc.Arbitrary<FileInfo> = fc.oneof(
  fc.record({
    type: fc.constantFrom('text/plain', 'image/gif', 'application/zip'),
    size: fc.integer({ min: 0, max: 1000 }),
  }),
  fc.record({ type: fc.constantFrom(...ALL_TYPES), size: fc.integer({ min: 10 * 1024 * 1024 + 1, max: 100_000_000 }) }),
);

/** Each Required_Document is either valid, missing, or contains an invalid file. */
type DocKind = 'ok' | 'missing' | 'bad';
const docFiles = (id: string, kind: DocKind): fc.Arbitrary<FileInfo[]> => {
  if (kind === 'missing') return fc.constant([]);
  const counts = id === 'payslips' ? [1, 3] : id === 'identity' ? [1, 2] : [1];
  if (kind === 'ok') return fc.constantFrom(...counts).chain((n) => fc.array(goodFile, { minLength: n, maxLength: n }));
  return fc.tuple(badFile, fc.array(goodFile, { minLength: 0, maxLength: 0 })).map(([b]) => [b]);
};

interface PartyCase {
  party: PartyFormState;
  valid: boolean;
}

const partyArb: fc.Arbitrary<PartyCase> = fc
  .record({
    nameOk: fc.boolean(),
    emailOk: fc.boolean(),
    phoneOk: fc.boolean(),
    incomeOk: fc.boolean(),
    docs: fc.tuple(
      fc.constantFrom<DocKind>('ok', 'ok', 'ok', 'missing', 'bad'),
      fc.constantFrom<DocKind>('ok', 'ok', 'ok', 'missing', 'bad'),
      fc.constantFrom<DocKind>('ok', 'ok', 'ok', 'missing', 'bad'),
    ),
    name: fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,20}$/),
    email: fc.constantFrom('a@b.ch', 'jean.dupont@example.com', 'x+y@mail.org'),
    badEmail: fc.constantFrom('', '   ', 'nope', 'a@b', '@x.ch'),
    phone: fc.constantFrom('+41 79 123 45 67', '0791234567', '+33 (1) 23-45-67-89'),
    badPhone: fc.constantFrom('', '12', 'abc', '+41'),
    income: fc.integer({ min: 0, max: 50_000 }),
    badIncome: fc.constantFrom<number | null | undefined>(null, undefined, -1, Number.NaN),
  })
  .chain((r) =>
    fc
      .tuple(docFiles('identity', r.docs[0]), docFiles('payslips', r.docs[1]), docFiles('extract', r.docs[2]))
      .map(([a, b, c]): PartyCase => {
        const files: Record<string, FileInfo[]> = { identity: a, payslips: b, extract: c };
        return {
          party: {
            fullName: r.nameOk ? r.name : '  ',
            email: r.emailOk ? r.email : r.badEmail,
            phone: r.phoneOk ? r.phone : r.badPhone,
            declaredMonthlyIncomeChf: r.incomeOk ? r.income : r.badIncome,
            files,
          },
          valid: r.nameOk && r.emailOk && r.phoneOk && r.incomeOk && r.docs.every((d) => d === 'ok'),
        };
      }),
  );

// Bias towards valid parties so the "ok" branch is exercised often.
const validPartyArb: fc.Arbitrary<PartyCase> = partyArb.filter((p) => p.valid);
const anyPartyArb = fc.oneof({ weight: 2, arbitrary: validPartyArb }, { weight: 1, arbitrary: partyArb });

const stateArb = fc.record({
  parties: fc.array(anyPartyArb, { minLength: 1, maxLength: 2 }),
  moveInDate: fc.constantFrom('2025-09-01', '2026-01-15'),
  furnitureIds: fc.array(fc.uuid(), { maxLength: 10 }),
});

describe('canSubmit', () => {
  // Feature: apartment-lease-takeover, Property 5: Submit gating
  // **Validates: Requirements 4.1, 4.2, 4.3, 10.1, 11.4, 11.10**
  it('Feature: apartment-lease-takeover, Property 5: ok iff all parties are valid; furniture ignored', () => {
    fc.assert(
      fc.property(stateArb, ({ parties, moveInDate, furnitureIds }) => {
        const state: FormState = { moveInDate, parties: parties.map((p) => p.party) };
        const expected = parties.every((p) => p.valid);

        const result = canSubmit(state, cfg);
        expect(result.ok).toBe(expected);
        expect(result.ok).toBe(result.reasons.length === 0);

        // Furniture selection never influences the result.
        const withFurniture = canSubmit({ ...state, furnitureIds }, cfg);
        expect(withFurniture.ok).toBe(result.ok);
        expect(withFurniture.reasons).toEqual(result.reasons);
        expect(canSubmit({ ...state, furnitureIds: [] }, cfg).ok).toBe(result.ok);
      }),
      { numRuns: 200 },
    );
  });
});
