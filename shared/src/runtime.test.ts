import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { LAMBDA_RUNTIME, NODE_MAJOR } from './runtime.js';

describe('runtime targets', () => {
  it('targets Node.js 26 and nodejs26.x', () => {
    expect(NODE_MAJOR).toBe(26);
    expect(LAMBDA_RUNTIME).toBe('nodejs26.x');
  });

  it('runtime id embeds the major version (fast-check wired)', () => {
    fc.assert(
      fc.property(fc.constant(NODE_MAJOR), (m) => LAMBDA_RUNTIME === `nodejs${m}.x`),
      { numRuns: 100 },
    );
  });
});
