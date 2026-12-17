import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FormStore } from './form/form.store';
import { InterestForm } from './form/interest-form';
import { LanguageService } from './i18n/language.service';
import { PHOTO_GROUPS } from './showcase/showcase-data.generated';
import { Showcase } from './showcase/showcase';

const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });
const chfDigits = (s: string) => s.replace(/[\s\u00a0\u202f’']/g, '');

describe('Frontend component tests', () => {
  beforeEach(() => sessionStorage.clear());

  describe('Gallery and lightbox (Req 1.3, 1.4)', () => {
    beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

    it('groups every photo under its room and opens the clicked photo enlarged', async () => {
      const fixture = TestBed.createComponent(Showcase);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      for (const group of PHOTO_GROUPS) {
        const room = el.querySelector(`.room[data-room="${group.room}"]`)!;
        expect(room.querySelectorAll('.thumb').length).toBe(group.photos.length);
      }
      const rooms = Array.from(el.querySelectorAll('.room'));
      const lastRoom = rooms[rooms.length - 1]!;
      lastRoom.querySelector<HTMLButtonElement>('.thumb')!.click();
      await fixture.whenStable();
      const src = el.querySelector('.lightbox img')?.getAttribute('src');
      expect(src).toMatch(/-1600\.webp$/);
    });
  });

  describe('Couple toggle (Req 8.8)', () => {
    it('is alone by default, shows Co_Applicant fields for a couple, and discards them when switching back', async () => {
      const fixture = TestBed.createComponent(InterestForm);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      const radios = el.querySelectorAll<HTMLInputElement>('input[name=mode]');
      expect(radios[0]!.checked).toBe(true);
      expect(el.querySelectorAll('app-party-fields').length).toBe(1);

      radios[1]!.click();
      await fixture.whenStable();
      expect(el.querySelectorAll('app-party-fields').length).toBe(2);
      const store = TestBed.inject(FormStore);
      store.setText(1, 'fullName', 'Co Applicant');
      store.addFiles(1, 'identity', [pdf('id.pdf')]);

      radios[0]!.click();
      await fixture.whenStable();
      expect(el.querySelectorAll('app-party-fields').length).toBe(1);

      radios[1]!.click();
      await fixture.whenStable();
      expect(store.parties()[1]?.fullName).toBe('');
      expect(store.parties()[1]?.files).toEqual({});
    });
  });

  describe('Payslip rule (Req 4.8)', () => {
    it.each([
      [1, false],
      [2, true],
      [3, false],
      [4, true],
    ])('with %i file(s) the error is shown: %s', async (n, shown) => {
      const fixture = TestBed.createComponent(InterestForm);
      await fixture.whenStable();
      const store = TestBed.inject(FormStore);
      store.addFiles(
        0,
        'payslips',
        Array.from({ length: n }, (_, k) => pdf(`p${k}.pdf`)),
      );
      await fixture.whenStable();
      expect(store.errorFor(0, 'payslips')).toBe(shown ? 'PAYSLIP_COUNT' : null);
      const field = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('app-document-upload-field'),
      ).find((f) => f.querySelector('#doc-0-payslips'))!;
      expect(field.querySelectorAll('.files li').length).toBe(n);
      expect(field.querySelector('.error:not([role=alert])') !== null).toBe(shown);
    });
  });

  describe('Furniture display (Req 10.2, 10.3)', () => {
    it('lists every catalog item with a localized name and CHF price, unchecked, and updates the total', async () => {
      const fixture = TestBed.createComponent(InterestForm);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      const store = TestBed.inject(FormStore);
      const catalog = store.config.furnitureCatalog;
      const items = el.querySelectorAll('.furniture-item');
      expect(items.length).toBe(catalog.length);
      for (const lang of ['fr', 'en'] as const) {
        TestBed.inject(LanguageService).setLang(lang);
        await fixture.whenStable();
        catalog.forEach((c, i) => {
          const text = items[i]!.textContent ?? '';
          expect(text).toContain(c.name[lang]);
          expect(text).toContain('CHF');
          expect(chfDigits(text)).toContain(String(c.priceChf));
        });
      }
      el.querySelectorAll<HTMLInputElement>('.furniture input').forEach((b) =>
        expect(b.checked).toBe(false),
      );
      const boxes = el.querySelectorAll<HTMLInputElement>('.furniture input');
      boxes[0]!.click();
      boxes[1]!.click();
      await fixture.whenStable();
      const expected = catalog[0]!.priceChf + catalog[1]!.priceChf;
      expect(chfDigits(el.querySelector('.furniture-total strong')!.textContent!)).toContain(
        String(expected),
      );
      boxes[0]!.click();
      await fixture.whenStable();
      expect(store.furnitureTotal()).toBe(catalog[1]!.priceChf);
    });
  });
});
