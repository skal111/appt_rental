import type { FurnitureItem } from './config.js';

/**
 * Sum of the prices of the selected items. Throws on an unknown or duplicate id.
 * @param catalog Furniture items offered, with prices.
 * @param ids Ids of the selected items.
 * @returns Total price in CHF.
 */
export function furnitureTotal(catalog: FurnitureItem[], ids: string[]): number {
  const prices = new Map(catalog.map((f) => [f.id, f.priceChf]));
  const seen = new Set<string>();
  let total = 0;
  for (const id of ids) {
    const price = prices.get(id);
    if (price === undefined) throw new Error(`Unknown furniture id "${id}"`);
    if (seen.has(id)) throw new Error(`Duplicate furniture id "${id}"`);
    seen.add(id);
    total += price;
  }
  return total;
}

/**
 * Sum of the Party incomes.
 * @param incomes Monthly income of each Party in CHF.
 * @returns Combined_Income in CHF.
 */
export function combinedIncome(incomes: number[]): number {
  return incomes.reduce((a, b) => a + b, 0);
}

/**
 * True iff |declared - extracted| exceeds 10 percent of the declared income.
 * @param declared Income declared by the Party in CHF.
 * @param extracted Income extracted from the documents in CHF.
 * @returns True when the difference is more than 10 percent of the declared income.
 */
export function incomeDiscrepancy(declared: number, extracted: number): boolean {
  return Math.abs(declared - extracted) > 0.1 * declared;
}
