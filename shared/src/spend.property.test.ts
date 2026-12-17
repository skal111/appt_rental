import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { aiSpendAllows, estimateAiSpend } from './spend.js';

const tokens = fc.integer({ min: 0, max: 10_000_000 });
const price = fc.double({ min: 0, max: 1000, noNaN: true });
const amount = fc.double({ min: 0, max: 1e6, noNaN: true });

describe('AI spend estimate and gate', () => {
  // Feature: apartment-lease-takeover, Property 21: AI spend estimate and gate
  // **Validates: Requirements 14.9, 14.10**
  it('Feature: apartment-lease-takeover, Property 21: estimate equals formula and is non-negative', () => {
    fc.assert(
      fc.property(tokens, tokens, price, price, (inputTokens, outputTokens, inputPer1k, outputPer1k) => {
        const est = estimateAiSpend({ inputTokens, outputTokens }, { inputPer1k, outputPer1k });
        const expected = (inputTokens / 1000) * inputPer1k + (outputTokens / 1000) * outputPer1k;
        return est === expected && est >= 0;
      }),
      { numRuns: 100 },
    );
  });

  it('Feature: apartment-lease-takeover, Property 21: gate allows iff spent is below cap', () => {
    fc.assert(
      fc.property(amount, amount, (spent, cap) => aiSpendAllows(spent, cap) === spent < cap),
      { numRuns: 100 },
    );
  });

  it('Feature: apartment-lease-takeover, Property 21: cumulative spend never decreases', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(tokens, tokens), { maxLength: 30 }),
        price,
        price,
        (calls, inputPer1k, outputPer1k) => {
          let total = 0;
          for (const [inputTokens, outputTokens] of calls) {
            const next = total + estimateAiSpend({ inputTokens, outputTokens }, { inputPer1k, outputPer1k });
            if (next < total) return false;
            total = next;
          }
          return true;
        },
      ),
      { numRuns: 100 },
    );
    expect(aiSpendAllows(0, 0)).toBe(false);
  });
});
