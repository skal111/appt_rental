import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { LanguageService } from './i18n/language.service';
import { STORAGE_KEY } from './i18n/dictionary';

describe('App', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('shows French by default with the toggle on the page', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.site-title')?.textContent).toContain('Reprise de bail');
    expect(el.querySelectorAll('app-language-toggle button').length).toBe(2);
    expect(document.documentElement.lang).toBe('fr');
  });

  it('switches to English, updates the page, and stores the choice in sessionStorage', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('button[lang="en"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(el.querySelector('.site-title')?.textContent).toContain('Lease takeover');
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('restores the stored language and ignores the browser language', () => {
    sessionStorage.setItem(STORAGE_KEY, 'en');
    expect(TestBed.inject(LanguageService).lang()).toBe('en');
  });

  it('falls back to French for an invalid stored value', () => {
    sessionStorage.setItem(STORAGE_KEY, 'de');
    expect(TestBed.inject(LanguageService).lang()).toBe('fr');
  });
  it('names the browser tab after the apartment, in the current language', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(document.title).toBe('Appartement 3 pièces à Plainpalais, Genève · Reprise de bail');
    TestBed.inject(LanguageService).setLang('en');
    await fixture.whenStable();
    expect(document.title).toBe('3-room apartment near Plainpalais, Geneva · Lease takeover');
  });
});
