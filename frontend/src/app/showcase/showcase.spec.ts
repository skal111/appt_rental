import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LanguageService } from '../i18n/language.service';
import { Showcase, INTEREST_FORM_PATH } from './showcase';
import { PHOTO_GROUPS, SHOWCASE_DOCUMENTS } from './showcase-data.generated';

describe('Showcase', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    await TestBed.configureTestingModule({
      imports: [Showcase],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  /**
   * Renders the showcase once it is stable.
   * @returns The rendered fixture.
   */
  async function render() {
    const fixture = TestBed.createComponent(Showcase);
    await fixture.whenStable();
    return fixture;
  }

  it('shows the facts, threshold and required documents', async () => {
    const el = (await render()).nativeElement as HTMLElement;
    const text = el.textContent ?? '';
    // fr-CH inserts a thousands separator (narrow space or apostrophe).
    const digits = text.replace(/(\d)[\s\u00a0\u202f’']+(?=\d{3})/g, '$1');
    expect(digits).toContain('1950');
    expect(digits).toContain('150');
    expect(text).toContain('61 m²');
    expect(text).toContain('Plainpalais');
    expect(text).toContain('Cave');
    expect(digits).toContain('6300');
    expect(el.querySelectorAll('.documents li').length).toBe(SHOWCASE_DOCUMENTS.length);
  });

  it('groups photos by room and links the call to action to the form', async () => {
    const el = (await render()).nativeElement as HTMLElement;
    expect(el.querySelectorAll('.room').length).toBe(PHOTO_GROUPS.length);
    const rooms = Array.from(el.querySelectorAll('.room')).map((r) => r.getAttribute('data-room'));
    expect(rooms).toEqual(['living-room', 'kitchen', 'bathroom', 'hallway', 'room']);
    const ctas = el.querySelectorAll<HTMLAnchorElement>('a.cta');
    expect(ctas.length).toBeGreaterThan(0);
    expect(ctas[0]?.getAttribute('href')).toBe(INTEREST_FORM_PATH);
  });

  it('opens an enlarged photo and closes it with Escape', async () => {
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.lightbox')).toBeNull();
    el.querySelector<HTMLButtonElement>('.thumb')!.click();
    await fixture.whenStable();
    const big = el.querySelector<HTMLImageElement>('.lightbox img');
    expect(big?.getAttribute('src')).toMatch(/^photos\/.+-1600\.webp$/);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();
    expect(el.querySelector('.lightbox')).toBeNull();
  });

  it('switches the text to English', async () => {
    const fixture = await render();
    TestBed.inject(LanguageService).setLang('en');
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('h1')?.textContent).toContain(
      'near Plainpalais',
    );
  });
});
