import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { nameMatch, worstNameCheck } from './names.js';

describe('nameMatch', () => {
  it('matches the same person whatever the case, accents, order or punctuation', () => {
    expect(nameMatch('John Doe', 'DOE John')).toBe('match');
    expect(nameMatch('Jérôme Müller', 'JEROME MULLER')).toBe('match');
    expect(nameMatch('Jean-Pierre Dupont', 'DUPONT Jean Pierre')).toBe('match');
  });

  it('matches when one name only adds words to the other (middle or double names)', () => {
    expect(nameMatch('John Doe', 'John Michael Doe')).toBe('match');
    expect(nameMatch('Marie Dupont Martin', 'Marie Martin')).toBe('match');
  });

  it('rejects a document of somebody else', () => {
    expect(nameMatch('John Doe', 'Elon Musk')).toBe('mismatch');
  });

  it('flags a shared surname or an initial as partial, never as a match', () => {
    expect(nameMatch('John Doe', 'Jane Doe')).toBe('partial');
    expect(nameMatch('John Doe', 'J. Doe')).toBe('partial');
    expect(nameMatch('Marie Martin', 'Marie Dupont')).toBe('partial');
  });

  it('treats an empty name as no evidence', () => {
    expect(nameMatch('John Doe', '')).toBe('unknown');
    expect(nameMatch('', '  ')).toBe('unknown');
  });
});

describe('worstNameCheck', () => {
  it('keeps the most serious verdict', () => {
    expect(worstNameCheck(['match', 'partial'])).toBe('partial');
    expect(worstNameCheck(['partial', 'unknown'])).toBe('unknown');
    expect(worstNameCheck(['match', 'mismatch', 'unknown'])).toBe('mismatch');
    expect(worstNameCheck([])).toBe('unknown');
  });
});

const word = fc.stringMatching(/^[A-Za-z]{2,10}$/);
const name = fc.array(word, { minLength: 1, maxLength: 4 }).map((ws) => ws.join(' '));

describe('nameMatch properties', () => {
  it('is symmetric', () => {
    fc.assert(
      fc.property(name, name, (a, b) => nameMatch(a, b) === nameMatch(b, a)),
      { numRuns: 200 },
    );
  });

  it('matches any reordering and change of case of the same name', () => {
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), (ws) => {
        const shuffled = [...ws].reverse().map((w, i) => (i % 2 ? w.toUpperCase() : w.toLowerCase()));
        return nameMatch(ws.join(' '), shuffled.join(', ')) === 'match';
      }),
      { numRuns: 200 },
    );
  });

  it('never matches names that share no word', () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-m]{2,8}$/), { minLength: 1, maxLength: 3 }),
        fc.array(fc.stringMatching(/^[n-z]{2,8}$/), { minLength: 1, maxLength: 3 }),
        (a, b) => nameMatch(a.join(' '), b.join(' ')) === 'mismatch',
      ),
      { numRuns: 200 },
    );
  });
});
