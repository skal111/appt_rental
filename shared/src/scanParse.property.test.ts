import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseScanResult, type ParseError, type RawScanResult } from './scan.js';

const confidence = fc.constantFrom('high' as const, 'medium' as const, 'low' as const);

const isoDate = fc
  .integer({ min: Date.UTC(1990, 0, 1), max: Date.UTC(2100, 11, 31) })
  .map((ms) => new Date(ms).toISOString().slice(0, 10));

const document = fc.record({
  docId: fc.string(),
  detectedType: fc.string(),
  matchesDeclaredType: fc.boolean(),
  confidence,
  names: fc.array(fc.string(), { maxLength: 3 }),
  nameConfidence: confidence,
});

const income = fc.oneof(
  fc.constant(null),
  fc.double({ min: 0, max: 1e7, noNaN: true, noDefaultInfinity: true }).map((n) => (n === 0 ? 0 : n)),
);

const party = (partyIndex: 0 | 1) =>
  fc.record({
    partyIndex: fc.constant(partyIndex),
    documents: fc.array(document, { maxLength: 5 }),
    payslips: fc.array(fc.record({ name: fc.oneof(fc.constant(null), fc.string()), grossChf: income, confidence }), {
      maxLength: 6,
    }),
    certificateIssueDate: fc.oneof(fc.constant(null), isoDate),
    certificateShowsProsecutions: fc.oneof(fc.constant(null), fc.boolean()),
    certificateConfidence: confidence,
  });

const scanResult: fc.Arbitrary<RawScanResult> = fc
  .oneof(
    fc.tuple(party(0)).map((p) => p),
    fc.tuple(party(0), party(1)).map((p) => p),
  )
  .chain((parties) => fc.string().map((reasonText) => ({ parties, reasonText })));

function isParseError(r: RawScanResult | ParseError): r is ParseError {
  return 'error' in r;
}

describe('parseScanResult', () => {
  // Feature: apartment-lease-takeover, Property 14: Scan result parsing round trip
  // **Validates: Requirements 6.5**
  it('Feature: apartment-lease-takeover, Property 14: parsing the JSON serialization returns an equal value', () => {
    fc.assert(
      fc.property(scanResult, (r) => {
        expect(parseScanResult(JSON.stringify(r))).toEqual(r);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: apartment-lease-takeover, Property 14: Scan result parsing round trip
  // **Validates: Requirements 6.5**
  it('Feature: apartment-lease-takeover, Property 14: strings that are not valid JSON yield a ParseError and never throw', () => {
    const notJson = fc.string().filter((s) => {
      try {
        JSON.parse(s);
        return false;
      } catch {
        return true;
      }
    });
    fc.assert(
      fc.property(notJson, (s) => {
        const out = parseScanResult(s);
        expect(isParseError(out)).toBe(true);
        expect((out as ParseError).error).toBe('PARSE_ERROR');
      }),
      { numRuns: 200 },
    );
  });

  // Feature: apartment-lease-takeover, Property 14: Scan result parsing round trip
  // **Validates: Requirements 6.5**
  it('Feature: apartment-lease-takeover, Property 14: valid JSON of the wrong shape yields a ParseError and never throws', () => {
    const wrongShape = fc.oneof(
      fc.jsonValue().filter((v) => typeof v !== 'object' || v === null || Array.isArray(v) || !('parties' in v)),
      scanResult.map((r) => ({ ...r, parties: [] })),
      scanResult.map((r) => ({ ...r, reasonText: 42 })),
      scanResult.map((r) => ({
        parties: r.parties.map((p) => ({ ...p, certificateConfidence: 'certain' })),
        reasonText: r.reasonText,
      })),
      scanResult.map((r) => ({
        parties: r.parties.map((p) => ({ ...p, certificateIssueDate: '2024-02-30' })),
        reasonText: r.reasonText,
      })),
      scanResult.map((r) => ({ parties: r.parties.map((p) => ({ ...p, partyIndex: 2 })), reasonText: r.reasonText })),
      scanResult.map((r) => ({
        parties: r.parties.map((p) => ({ ...p, payslips: 'none' })),
        reasonText: r.reasonText,
      })),
      scanResult.map((r) => ({
        parties: r.parties.map((p) => ({ ...p, payslips: [{ name: 1, grossChf: 1, confidence: 'high' }] })),
        reasonText: r.reasonText,
      })),
    );
    fc.assert(
      fc.property(wrongShape, (v) => {
        const out = parseScanResult(JSON.stringify(v));
        expect(isParseError(out)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
