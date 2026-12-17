import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import type { FurnitureItem } from './config.js';
import { furnitureTotal } from './pricing.js';

const catalogArb = fc
  .uniqueArray(fc.record({ id: fc.uuid(), priceChf: fc.integer({ min: 0, max: 100_000 }) }), {
    selector: (f) => f.id,
    maxLength: 30,
  })
  .map((items): FurnitureItem[] => items.map((f) => ({ ...f, name: { fr: `item-${f.id}`, en: `item-${f.id}` } })));

const catalogAndSubset = catalogArb.chain((catalog) =>
  fc.record({
    catalog: fc.constant(catalog),
    subset: fc.subarray(catalog),
  }),
);

describe('furnitureTotal', () => {
  // Feature: apartment-lease-takeover, Property 2: Furniture total is the sum of selected prices
  // **Validates: Requirements 10.4, 10.5**
  it('Feature: apartment-lease-takeover, Property 2: equals the sum of selected prices, 0 when empty, order independent', () => {
    fc.assert(
      fc.property(catalogAndSubset, ({ catalog, subset }) => {
        const ids = subset.map((f) => f.id);
        const expected = subset.reduce((acc, f) => acc + f.priceChf, 0);
        expect(furnitureTotal(catalog, ids)).toBe(expected);
        expect(furnitureTotal(catalog, [])).toBe(0);
        expect(furnitureTotal(catalog, [...ids].reverse())).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });

  it('Feature: apartment-lease-takeover, Property 2: independent of selection order (shuffled)', () => {
    fc.assert(
      fc.property(
        catalogAndSubset.chain(({ catalog, subset }) =>
          fc.record({
            catalog: fc.constant(catalog),
            ids: fc.shuffledSubarray(
              subset.map((f) => f.id),
              { minLength: subset.length, maxLength: subset.length },
            ),
            subset: fc.constant(subset),
          }),
        ),
        ({ catalog, ids, subset }) => {
          expect(furnitureTotal(catalog, ids)).toBe(subset.reduce((a, f) => a + f.priceChf, 0));
        },
      ),
      { numRuns: 100 },
    );
  });
});
