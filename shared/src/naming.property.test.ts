import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resourceName, ResourceNameError, type ResourceType } from './naming.js';

const PREFIX: Record<ResourceType, string> = {
  cloudfront: 'cfn',
  role: 'rol',
  policy: 'pol',
  lambda: 'lam',
  table: 'ddb',
  api: 'api',
  bucket: 's3',
  queue: 'sqs',
  topic: 'sns',
  budget: 'bgt',
  logGroup: 'cwl',
  stack: 'stk',
};
const MAX: Record<ResourceType, number> = {
  cloudfront: 256,
  role: 64,
  policy: 128,
  lambda: 64,
  table: 255,
  api: 128,
  bucket: 63,
  queue: 80,
  topic: 256,
  budget: 100,
  logGroup: 512,
  stack: 128,
};
const ACCEPTED: Record<ResourceType, RegExp> = {
  cloudfront: /^[A-Za-z0-9_-]+$/,
  role: /^[A-Za-z0-9_-]+$/,
  policy: /^[A-Za-z0-9_-]+$/,
  lambda: /^[A-Za-z0-9_-]+$/,
  table: /^[A-Za-z0-9_-]{3,}$/,
  api: /^[A-Za-z0-9_-]+$/,
  bucket: /^[a-z0-9][a-z0-9-]*[a-z0-9]$/,
  queue: /^[A-Za-z0-9_-]+$/,
  topic: /^[A-Za-z0-9_-]+$/,
  budget: /^[A-Za-z0-9_-]+$/,
  logGroup: /^[A-Za-z0-9_-]+$/,
  stack: /^[A-Za-z][A-Za-z0-9-]*$/,
};

const typeArb = fc.constantFrom(...(Object.keys(PREFIX) as ResourceType[]));
const wordChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const shortNameArb = fc
  .array(fc.constantFrom(...(wordChars + '_').split('')), { minLength: 1, maxLength: 60 })
  .map((a) => a.join(''));
const purposeArb = fc
  .array(fc.constantFrom(...(wordChars + '_-').split('')), { minLength: 1, maxLength: 60 })
  .map((a) => a.join(''));
const accountArb = fc.stringMatching(/^\d{12}$/);
const regionArb = fc.constantFrom('eu-central-1', 'eu-west-1', 'us-east-1', 'ap-southeast-2');

describe('resourceName', () => {
  // Feature: apartment-lease-takeover, Property 20: Resource names follow the convention
  // **Validates: Requirements 13.1, 13.3, 13.5, 13.6**
  it('Feature: apartment-lease-takeover, Property 20: names follow prefix, charset and length rules or throw naming the resource', () => {
    fc.assert(
      fc.property(
        typeArb,
        shortNameArb,
        purposeArb,
        accountArb,
        regionArb,
        (type, shortName, purpose, accountId, region) => {
          const isBucket = type === 'bucket';
          const hyphenate = isBucket || type === 'stack';
          const short = hyphenate ? shortName.replaceAll('_', '-') : shortName;
          const purposeNorm = hyphenate ? purpose.replaceAll('_', '-') : purpose;
          let expected = `${PREFIX[type]}-${short}-${purposeNorm}`;
          if (isBucket) expected = `${expected}-${accountId}-${region}`.toLowerCase();

          let result: string | undefined;
          let error: unknown;
          try {
            result = resourceName(type, shortName, purpose, { accountId, region });
          } catch (e) {
            error = e;
          }

          if (expected.length > MAX[type]) {
            expect(error).toBeInstanceOf(ResourceNameError);
            expect((error as ResourceNameError).message).toContain(PREFIX[type]);
            expect((error as ResourceNameError).message).toContain(short);
            return;
          }
          if (error !== undefined) {
            // Only a charset rejection of the type is acceptable (e.g. a bucket ending in a hyphen).
            expect(error).toBeInstanceOf(ResourceNameError);
            expect(ACCEPTED[type].test(expected)).toBe(false);
            expect((error as ResourceNameError).message).toContain(expected);
            return;
          }
          expect(result).toBe(expected);
          const head = `${PREFIX[type]}-${short}`;
          expect(result!.startsWith(isBucket ? head.toLowerCase() : head)).toBe(true);
          expect(result!.length).toBeLessThanOrEqual(MAX[type]);
          expect(ACCEPTED[type].test(result!)).toBe(true);
          if (hyphenate) expect(result).not.toContain('_');
          if (isBucket) {
            expect(result).toBe(result!.toLowerCase());
            expect(result!.endsWith(`-${accountId}-${region}`)).toBe(true);
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});
