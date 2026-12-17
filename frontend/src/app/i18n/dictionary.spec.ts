import { describe, expect, it } from 'vitest';
import { DICTIONARY, LANGS, isLang } from './dictionary';

describe('dictionary', () => {
  it('has the same keys in French and English', () => {
    expect(Object.keys(DICTIONARY.en).sort()).toEqual(Object.keys(DICTIONARY.fr).sort());
  });

  it('has no empty translation', () => {
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(DICTIONARY[lang])) {
        expect(value.trim(), `${lang}:${key}`).not.toBe('');
      }
    }
  });

  it('recognises only supported languages', () => {
    expect(isLang('fr')).toBe(true);
    expect(isLang('en')).toBe(true);
    expect(isLang('de')).toBe(false);
    expect(isLang(null)).toBe(false);
    expect(isLang(undefined)).toBe(false);
  });
});
