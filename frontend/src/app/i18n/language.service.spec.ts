import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LANG, STORAGE_KEY } from './dictionary';
import { LanguageService } from './language.service';

describe('LanguageService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('defaults to French when nothing is stored', () => {
    sessionStorage.clear();
    expect(TestBed.inject(LanguageService).lang()).toBe(DEFAULT_LANG);
    expect(DEFAULT_LANG).toBe('fr');
  });

  it('restores a stored language', () => {
    sessionStorage.setItem(STORAGE_KEY, 'en');
    expect(TestBed.inject(LanguageService).lang()).toBe('en');
  });

  it('ignores an unknown stored value', () => {
    sessionStorage.setItem(STORAGE_KEY, 'de');
    expect(TestBed.inject(LanguageService).lang()).toBe('fr');
  });

  it('stores the choice and translates in the chosen language', () => {
    const service = TestBed.inject(LanguageService);
    service.setLang('en');
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe('en');
    expect(service.t('app.title')).toBe('Lease takeover');
    service.setLang('fr');
    expect(service.t('app.title')).toBe('Reprise de bail');
  });

  it('keeps the choice in memory when storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const service = TestBed.inject(LanguageService);
    expect(() => service.setLang('en')).not.toThrow();
    expect(service.lang()).toBe('en');
  });

  it('falls back to French when reading storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(TestBed.inject(LanguageService).lang()).toBe('fr');
  });
});
