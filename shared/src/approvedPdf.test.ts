import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { approvedPdfKey, mergedPdfKeys } from './approvedPdf.js';
import type { Submission } from './emails.js';

const ORDER = ['application-form', 'identity', 'non-prosecution', 'payslips'];
const cfg = { mergedPdfOrder: ORDER };
const doc = (docId: string, keys: string[]) => ({ docId, s3Keys: keys, contentTypes: [], sizes: [] });
const party = (documents: ReturnType<typeof doc>[]) => ({
  fullName: 'x',
  email: 'x@x.ch',
  phone: '1',
  declaredMonthlyIncomeChf: 1,
  documents,
});
const sub = (parties: ReturnType<typeof party>[]): Submission => ({
  id: '01HZX3Y5N7Q8R9S0T1V2W3X4Y5',
  status: 'PASSED',
  lang: 'fr',
  moveInDate: '2030-01-01',
  parties,
  furniture: { items: [], totalChf: 0 },
});

describe('mergedPdfKeys', () => {
  it('orders a couple: régie form, then the IDs, the debt extracts, and the payslips, Applicant first', () => {
    const s = sub([
      party([
        doc('application-form', ['p0/form']),
        doc('payslips', ['p0/slip0', 'p0/slip1', 'p0/slip2']),
        doc('identity', ['p0/id']),
        doc('non-prosecution', ['p0/np']),
      ]),
      party([doc('payslips', ['p1/slip']), doc('identity', ['p1/id']), doc('non-prosecution', ['p1/np'])]),
    ]);
    expect(mergedPdfKeys(s, cfg)).toEqual([
      'p0/form',
      'p0/id',
      'p1/id',
      'p0/np',
      'p1/np',
      'p0/slip0',
      'p0/slip1',
      'p0/slip2',
      'p1/slip',
    ]);
  });

  it('keeps every uploaded file exactly once, whatever the order of the stored documents', () => {
    const keysArb = (prefix: string) =>
      fc.array(fc.constant(0), { maxLength: 3 }).map((xs) => xs.map((_, i) => `${prefix}/${i}`));
    const partyArb = (p: number) =>
      fc
        .tuple(...ORDER.map((id) => keysArb(`p${p}/${id}`).map((keys) => doc(id, keys))))
        .chain((docs) => fc.shuffledSubarray(docs, { minLength: docs.length }))
        .map((docs) => party(docs.filter((d) => d.s3Keys.length > 0)));
    fc.assert(
      fc.property(fc.oneof(fc.tuple(partyArb(0)), fc.tuple(partyArb(0), partyArb(1))), (parties) => {
        const s = sub([...parties]);
        const all = s.parties.flatMap((p) => p.documents.flatMap((d) => d.s3Keys));
        const merged = mergedPdfKeys(s, cfg);
        expect([...merged].sort()).toEqual([...all].sort());
        // Documents of an earlier type always come before those of a later type.
        const rank = merged.map((k) => ORDER.findIndex((id) => k.includes(`/${id}/`)));
        expect(rank).toEqual([...rank].sort((a, b) => a - b));
      }),
      { numRuns: 100 },
    );
  });
});

describe('approvedPdfKey', () => {
  it('names the combined file after the submission id, to link it to the record and the documents folder', () => {
    expect(approvedPdfKey('01HZX3Y5N7Q8R9S0T1V2W3X4Y5')).toBe('01HZX3Y5N7Q8R9S0T1V2W3X4Y5.pdf');
  });
});
