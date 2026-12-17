import { TestBed } from '@angular/core/testing';
import { AcceptedType, DocumentSpec, isPayslipSpec, loadConfig } from '@appart/shared';
import * as fc from 'fast-check';
import siteJson from '../../../../config/site.json';
import { LanguageService } from '../i18n/language.service';
import { FORM_CONFIG } from './form-config';
import { FormStore } from './form.store';
import { InterestForm } from './interest-form';

const TYPE_LABELS: Record<AcceptedType, string> = { 'application/pdf': 'PDF' };

const text = fc.stringMatching(/^[A-Za-z0-9]+( [A-Za-z0-9]+){0,3}$/);

const typesArb = fc.uniqueArray(fc.constantFrom<AcceptedType>('application/pdf'), {
  minLength: 1,
  maxLength: 3,
});

const specArb = (id: string): fc.Arbitrary<DocumentSpec> =>
  fc.record({
    id: fc.constant(id),
    label: fc.record({ fr: text, en: text }),
    description: fc.record({ fr: text, en: text }),
    acceptedTypes: typesArb,
    maxFiles: fc.integer({ min: 1, max: 5 }),
    scope: fc.constantFrom<DocumentSpec['scope']>('household', 'party'),
  });

const specsArb = fc
  .uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/), { minLength: 0, maxLength: 8 })
  .chain((ids) => fc.tuple(...ids.map(specArb)));

describe('Property 8: Form fields mirror configuration', () => {
  // Feature: apartment-lease-takeover, Property 8
  // **Validates: Requirements 3.3, 3.5**
  it('renders each household document once and each per-person document per Party, in config order, with label, description and accepted types', async () => {
    const base = loadConfig(siteJson);
    await fc.assert(
      fc.asyncProperty(
        specsArb,
        fc.constantFrom('alone', 'couple'),
        fc.constantFrom('fr', 'en'),
        async (specs, mode, lang) => {
          sessionStorage.clear();
          TestBed.resetTestingModule();
          TestBed.configureTestingModule({
            providers: [{ provide: FORM_CONFIG, useValue: { ...base, requiredDocuments: specs } }],
          });
          TestBed.inject(LanguageService).setLang(lang);
          TestBed.inject(FormStore).setMode(mode);
          const fixture = TestBed.createComponent(InterestForm);
          await fixture.whenStable();
          const el = fixture.nativeElement as HTMLElement;

          /**
           * Checks a rendered upload field against its spec.
           * @param field The rendered upload field.
           * @param spec The document it must show.
           * @param p Index of the Party whose files it holds.
           * @param required Whether the field must carry the required marker.
           */
          const expectField = (
            field: Element,
            spec: DocumentSpec,
            p: number,
            required: boolean,
          ) => {
            expect(field.querySelector('legend')?.textContent?.trim()).toBe(
              `${spec.label[lang]}${required ? '*' : ''}`,
            );
            expect(field.querySelector('.description')?.textContent?.trim()).toBe(
              spec.description[lang],
            );
            const hint = field.querySelector('.hint')?.textContent ?? '';
            expect(hint).toContain(spec.acceptedTypes.map((t) => TYPE_LABELS[t]).join(', '));
            const input = field.querySelector('input[type=file]') as HTMLInputElement;
            expect(input.id).toBe(`doc-${p}-${spec.id}`);
            expect(input.getAttribute('accept')).toBe(spec.acceptedTypes.join(','));
            expect(input.multiple).toBe(spec.maxFiles > 1);
          };
          const household = specs.filter((s) => s.scope === 'household');
          const perParty = specs.filter((s) => s.scope === 'party');

          const shared = Array.from(
            el.querySelectorAll('.household-documents app-document-upload-field'),
          );
          expect(shared.length).toBe(household.length);
          shared.forEach((field, i) => expectField(field, household[i]!, 0, true));

          const parties = el.querySelectorAll('app-party-fields');
          expect(parties.length).toBe(mode === 'couple' ? 2 : 1);
          parties.forEach((party, p) => {
            const fields = Array.from(party.querySelectorAll('app-document-upload-field'));
            expect(fields.length).toBe(perParty.length);
            // No income is declared yet: in a couple, payslips are only required from someone with an income.
            fields.forEach((field, i) =>
              expectField(field, perParty[i]!, p, mode === 'alone' || !isPayslipSpec(perParty[i]!)),
            );
          });
          fixture.destroy();
        },
      ),
      { numRuns: 100 },
    );
  });
});
