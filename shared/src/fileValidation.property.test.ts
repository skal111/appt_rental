import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import type { DocumentSpec } from './config.js';
import { MAX_FILE_BYTES, validateFile } from './validation.js';

const spec: DocumentSpec = {
  id: 'doc',
  label: { fr: 'Doc', en: 'Doc' } as DocumentSpec['label'],
  description: { fr: '', en: '' } as DocumentSpec['description'],
  // A misconfigured spec listing images must still accept PDF only.
  acceptedTypes: ['application/pdf', 'image/jpeg', 'image/png'] as DocumentSpec['acceptedTypes'],
  maxFiles: 1,
  scope: 'party',
};

const allowed = ['application/pdf'];
const type = fc.oneof(
  fc.constantFrom(...allowed),
  fc.constantFrom(
    'image/jpeg',
    'image/png',
    'image/gif',
    'text/plain',
    'application/zip',
    '',
    'APPLICATION/PDF',
    'application/pdf ',
  ),
  fc.string(),
);
const size = fc.oneof(
  fc.integer({ min: 0, max: 2 * MAX_FILE_BYTES }),
  fc.constantFrom(0, 1, MAX_FILE_BYTES - 1, MAX_FILE_BYTES, MAX_FILE_BYTES + 1),
);

describe('File validation', () => {
  // Feature: apartment-lease-takeover, Property 7: File validation
  // **Validates: Requirements 4.6, 4.7**
  it('Feature: apartment-lease-takeover, Property 7: accepted iff type is PDF and size <= 10 MB', () => {
    fc.assert(
      fc.property(type, size, (t, s) => {
        const result = validateFile({ type: t, size: s }, spec);
        const typeOk = allowed.includes(t);
        const sizeOk = s <= MAX_FILE_BYTES;
        if (typeOk && sizeOk) return result === null;
        if (!typeOk) return result?.code === 'BAD_TYPE';
        return result?.code === 'TOO_LARGE';
      }),
      { numRuns: 200 },
    );
  });

  it('Property 7: boundary at exactly 10 MB', () => {
    expect(validateFile({ type: 'application/pdf', size: MAX_FILE_BYTES }, spec)).toBeNull();
    expect(validateFile({ type: 'application/pdf', size: MAX_FILE_BYTES + 1 }, spec)?.code).toBe('TOO_LARGE');
  });
});
