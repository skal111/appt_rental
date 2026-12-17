import { TestBed } from '@angular/core/testing';
import { loadConfig } from '@appart/shared';
import * as fc from 'fast-check';
import siteJson from '../../../../config/site.json';
import { Lang } from '../i18n/dictionary';
import { LanguageService } from '../i18n/language.service';
import { FORM_CONFIG } from './form-config';
import { FormStore } from './form.store';
import { InterestForm } from './interest-form';

const config = loadConfig(siteJson);
const text = fc.stringMatching(/^[A-Za-z0-9]{0,12}$/);

const partyArb = fc.record({
  fullName: text,
  email: text,
  phone: text,
  income: fc.option(fc.integer({ min: 0, max: 100000 }), { nil: null }),
  fileNames: fc.array(fc.stringMatching(/^[a-z]{1,8}\.pdf$/), { maxLength: 2 }),
});

const stateArb = fc.record({
  mode: fc.constantFrom<'alone' | 'couple'>('alone', 'couple'),
  moveInDate: fc.constantFrom('', '2026-01-01', '2026-06-15'),
  parties: fc.tuple(partyArb, partyArb),
  furniture: fc.subarray(config.furnitureCatalog.map((f) => f.id)),
});

/**
 * Plain, comparable view of everything the store holds.
 * @param store The form store to read.
 * @returns A JSON-serialisable copy of the store state.
 */
function snapshot(store: FormStore) {
  return JSON.parse(
    JSON.stringify({
      mode: store.mode(),
      moveInDate: store.moveInDate(),
      parties: store.parties().map((p) => ({
        ...p,
        files: Object.fromEntries(
          Object.entries(p.files).map(([k, fs]) => [k, fs.map((f) => f.name)]),
        ),
      })),
      furnitureIds: store.furnitureIds(),
      furnitureTotal: store.furnitureTotal(),
      formState: store.formState(),
    }),
  );
}

describe('Property 9: Language toggle preserves form state', () => {
  // Feature: apartment-lease-takeover, Property 9
  // **Validates: Requirements 2.2, 10.6**
  it('leaves the FormStore (including furniture selection) unchanged and labels in the last language', async () => {
    await fc.assert(
      fc.asyncProperty(
        stateArb,
        fc.array(fc.constantFrom<Lang>('fr', 'en'), { minLength: 1, maxLength: 10 }),
        async (state, toggles) => {
          sessionStorage.clear();
          TestBed.resetTestingModule();
          TestBed.configureTestingModule({
            providers: [{ provide: FORM_CONFIG, useValue: config }],
          });
          const store = TestBed.inject(FormStore);
          const language = TestBed.inject(LanguageService);

          store.setMode(state.mode);
          store.moveInDate.set(state.moveInDate);
          const count = state.mode === 'couple' ? 2 : 1;
          const doc = config.requiredDocuments[0];
          for (let i = 0; i < count; i++) {
            const p = state.parties[i]!;
            store.setText(i, 'fullName', p.fullName);
            store.setText(i, 'email', p.email);
            store.setText(i, 'phone', p.phone);
            store.setIncome(i, p.income);
            if (doc) {
              store.addFiles(
                i,
                doc.id,
                p.fileNames.map((n) => new File(['x'], n, { type: doc.acceptedTypes[0] })),
              );
            }
          }
          state.furniture.forEach((id) => store.setFurniture(id, true));

          const fixture = TestBed.createComponent(InterestForm);
          await fixture.whenStable();
          const before = snapshot(store);

          for (const lang of toggles) {
            language.setLang(lang);
            await fixture.whenStable();
          }

          expect(snapshot(store)).toEqual(before);
          const last = toggles[toggles.length - 1]!;
          expect(language.lang()).toBe(last);
          if (doc) {
            const legend = (fixture.nativeElement as HTMLElement).querySelector(
              'app-document-upload-field legend',
            );
            expect(legend?.textContent?.trim()).toBe(`${doc.label[last]}*`);
          }
          fixture.destroy();
        },
      ),
      { numRuns: 100 },
    );
  });
});
