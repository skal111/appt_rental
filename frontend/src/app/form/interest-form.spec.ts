import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAX_FILE_BYTES } from '@appart/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageService } from '../i18n/language.service';
import { APPLICATION_FORM_TEMPLATE_URL } from './form-config';
import { FormStore } from './form.store';
import { InterestForm } from './interest-form';
import {
  SubmissionClient,
  type SubmissionErrorKind,
  type SubmissionState,
} from './submission-client';

/**
 * Creates a fake SubmissionClient with signals and a mocked submit.
 * @returns The stub client.
 */
function stubClient() {
  const state = signal<SubmissionState>('idle');
  const error = signal<SubmissionErrorKind | null>(null);
  const overallProgress = signal(0);
  return {
    state,
    error,
    overallProgress,
    busy: computed(() => ['declaring', 'uploading', 'confirming'].includes(state())),
    submit: vi.fn(async () => undefined),
  };
}

/**
 * Fills one Party with valid details and one file per Required_Document.
 * @param store The form store to fill.
 * @param i 0 for the Applicant, 1 for the Co_Applicant.
 */
function fillParty(store: FormStore, i: number): void {
  store.setText(i, 'fullName', 'Jane Doe');
  store.setText(i, 'email', 'jane@example.com');
  store.setText(i, 'phone', '+41 79 123 45 67');
  store.setIncome(i, 6000);
  // One file per document is valid for every document, payslips included (1 combined or 3 separate).
  for (const d of store.config.requiredDocuments) {
    const type = d.acceptedTypes[0] ?? 'application/pdf';
    store.addFiles(i, d.id, [new File(['x'], `${d.id}.pdf`, { type })]);
  }
}

describe('InterestForm', () => {
  let client: ReturnType<typeof stubClient>;

  beforeEach(() => {
    sessionStorage.clear();
    client = stubClient();
    TestBed.configureTestingModule({
      providers: [{ provide: SubmissionClient, useValue: client }],
    });
  });

  /**
   * Renders the interest form.
   * @returns The rendered fixture and its root element.
   */
  function render() {
    const fixture = TestBed.createComponent(InterestForm);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  /**
   * Fills the Applicant so the form can be submitted.
   */
  function complete(): void {
    const store = TestBed.inject(FormStore);
    fillParty(store, 0);
    store.moveInDate.set('2027-02-15');
  }

  it('starts with submit disabled, shows every blocking reason at its own field, and no recap', async () => {
    const store = TestBed.inject(FormStore);
    const { fixture, el } = render();
    expect(el.querySelectorAll('app-party-fields').length).toBe(1);
    expect(el.querySelector<HTMLButtonElement>('button.submit')?.disabled).toBe(true);
    for (const mode of ['alone', 'couple'] as const) {
      store.setMode(mode);
      await fixture.whenStable();
      // One inline message per blocking reason: nothing is left for a recap to add.
      expect(el.querySelectorAll('.field-error').length).toBe(store.reasons().length);
    }
    expect(el.querySelector('#submit-reasons')).toBeNull();
    expect(el.querySelector('button.submit')?.hasAttribute('aria-describedby')).toBe(false);
  });

  it('adds a co-applicant in couple mode, and removes it again', async () => {
    const { fixture, el } = render();
    const radios = el.querySelectorAll<HTMLInputElement>('input[name="mode"]');
    radios[1]!.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.querySelectorAll('app-party-fields').length).toBe(2);

    radios[0]!.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.querySelectorAll('app-party-fields').length).toBe(1);
  });

  it('links to the bundled application form template by default', () => {
    const el = render().el;
    // Next to the upload of the régie form, in the household documents card.
    expect(el.querySelector('.household-documents .template-link')).not.toBeNull();
    const link = el.querySelector('.template-link');
    expect(link?.getAttribute('href')).toBe(
      '/documents/formulaire_de_demande_de_location_habitation.pdf',
    );
    expect(link?.hasAttribute('download')).toBe(true);
  });

  it('hides the template download link when no template URL is provided', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SubmissionClient, useValue: client },
        { provide: APPLICATION_FORM_TEMPLATE_URL, useValue: null },
      ],
    });
    expect(render().el.querySelector('.template-link')).toBeNull();
  });

  it('shows no income total: only the backend can check income, from the payslips', () => {
    const { el } = render();
    expect(el.querySelector('.income-summary')).toBeNull();
  });

  it('enables submit when the form is complete and calls the client once', async () => {
    complete();
    const { fixture, el } = render();
    const button = el.querySelector<HTMLButtonElement>('button.submit')!;
    expect(button.disabled).toBe(false);
    const emitted = vi.fn();
    fixture.componentInstance.submitRequested.subscribe(emitted);
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(client.submit).toHaveBeenCalledTimes(1);
    expect(emitted).toHaveBeenCalledTimes(1);
  });

  it('does not submit an incomplete form', () => {
    const { fixture, el } = render();
    const emitted = vi.fn();
    fixture.componentInstance.submitRequested.subscribe(emitted);
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(client.submit).not.toHaveBeenCalled();
    expect(emitted).not.toHaveBeenCalled();
  });

  it('prevents the browser from reloading the page on submit', () => {
    const { el } = render();
    const event = new Event('submit', { cancelable: true });
    el.querySelector('form')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('shows progress and disables submit while busy', async () => {
    complete();
    const { fixture, el } = render();
    client.state.set('uploading');
    client.overallProgress.set(0.5);
    await fixture.whenStable();
    expect(el.querySelector<HTMLButtonElement>('button.submit')?.disabled).toBe(true);
    expect(el.querySelector<HTMLProgressElement>('.submit-status progress')?.value).toBe(50);
  });

  it('shows a localized error and a retry label after a failure', async () => {
    complete();
    const i18n = TestBed.inject(LanguageService);
    const { fixture, el } = render();
    client.state.set('failed');
    client.error.set('network');
    await fixture.whenStable();
    expect(el.querySelector('.submit-error')?.textContent).toContain(
      i18n.t('submit.error.network'),
    );
    expect(el.querySelector('button.submit')?.textContent).toContain(i18n.t('submit.retry'));
  });

  it('replaces the form with a confirmation when done', async () => {
    const i18n = TestBed.inject(LanguageService);
    const { fixture, el } = render();
    client.state.set('done');
    await fixture.whenStable();
    expect(el.querySelector('form')).toBeNull();
    expect(el.querySelector('.confirmation h1')?.textContent).toContain(
      i18n.t('submit.done.title'),
    );
  });

  it('shows field errors in the current language and keeps data across a language toggle', async () => {
    const store = TestBed.inject(FormStore);
    const i18n = TestBed.inject(LanguageService);
    store.setText(0, 'fullName', 'Jane Doe');
    const { fixture, el } = render();
    expect(el.querySelector('#party-0-email-error')?.textContent).toContain(
      i18n.t('form.error.REQUIRED'),
    );
    i18n.setLang('en');
    await fixture.whenStable();
    expect(el.querySelector('#party-0-email-error')?.textContent).toContain(
      i18n.t('form.error.REQUIRED'),
    );
    expect(i18n.lang()).toBe('en');
    expect(store.parties()[0]?.fullName).toBe('Jane Doe');
  });

  it('keeps an oversized file out of the form state', () => {
    const store = TestBed.inject(FormStore);
    const doc = store.config.requiredDocuments[0]!;
    const big = new File(['x'], 'big.pdf', { type: doc.acceptedTypes[0] ?? 'application/pdf' });
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 });
    store.addFiles(0, doc.id, [big]);
    expect(store.parties()[0]?.files[doc.id]).toBeUndefined();
    expect(store.rejectedFor(0, doc.id).length).toBe(1);
  });
  it('asks for no consent and states where documents are kept, for how long, and who sees them', async () => {
    const i18n = TestBed.inject(LanguageService);
    const store = TestBed.inject(FormStore);
    const { fixture, el } = render();
    expect(el.querySelector('.move-in legend .required-mark')?.textContent).toBe('*');
    store.setMode('couple');
    await fixture.whenStable();
    expect(el.querySelectorAll('input[type="checkbox"]:not([id^="furniture-"])').length).toBe(0);
    expect(el.querySelector('a[href="/privacy"]')).toBeNull();
    const expected = {
      fr: ['Suisse', '180 jours', 'locataire', 'régie'],
      en: ['Switzerland', '180 days', 'tenant', 'property manager'],
    } as const;
    for (const lang of ['fr', 'en'] as const) {
      i18n.setLang(lang);
      await fixture.whenStable();
      const note = el.querySelector('.data-note')?.textContent ?? '';
      expected[lang].forEach((s) => expect(note).toContain(s));
    }
  });
  it('shows the household régie form once, in its own card, alone and as a couple', async () => {
    const store = TestBed.inject(FormStore);
    const { fixture, el } = render();
    const formFields = () => el.querySelectorAll('[id$="-application-form"]');
    expect(el.querySelector('.household-documents #doc-0-application-form')).not.toBeNull();
    expect(formFields().length).toBe(1);
    store.setMode('couple');
    await fixture.whenStable();
    expect(formFields().length).toBe(1);
  });

  it('couple: lets a partner without income submit without payslips, but not a household without any', async () => {
    const store = TestBed.inject(FormStore);
    store.setMode('couple');
    complete();
    fillParty(store, 1);
    store.setIncome(1, 0);
    store.removeFile(1, 'payslips', 0);
    const { fixture, el } = render();
    expect(el.querySelector<HTMLButtonElement>('button.submit')?.disabled).toBe(false);
    store.setIncome(0, 0);
    store.removeFile(0, 'payslips', 0);
    await fixture.whenStable();
    expect(el.querySelector<HTMLButtonElement>('button.submit')?.disabled).toBe(true);
    expect(el.querySelector('#doc-0-payslips-error')?.textContent).toContain(
      TestBed.inject(LanguageService).t('form.error.PAYSLIPS_REQUIRED'),
    );
  });
  it('offers the configured move-in dates as a choice, written out in the current language', async () => {
    const store = TestBed.inject(FormStore);
    const i18n = TestBed.inject(LanguageService);
    const { fixture, el } = render();
    expect(el.querySelector('input[type="date"]')).toBeNull();
    const options = () =>
      Array.from(el.querySelectorAll<HTMLInputElement>('input[name="moveInDate"]'));
    expect(options().map((o) => o.value)).toEqual(store.config.moveInDates);
    expect(options()[0]!.checked).toBe(true); // the first date is selected by default
    const labels = () =>
      options().map((o) => el.querySelector(`label[for="${o.id}"]`)?.textContent?.trim());
    expect(labels()).toEqual(['15 févr. 2027', '1 mars 2027']);
    i18n.setLang('en');
    await fixture.whenStable();
    expect(labels()).toEqual(['15 Feb. 2027', '1 Mar. 2027']);
    options()[1]!.click();
    await fixture.whenStable();
    expect(store.moveInDate()).toBe('2027-03-01');
    expect(options()[1]!.checked).toBe(true);
  });

  it('splits both toggles, mode and move-in date, into equal halves', () => {
    const { el } = render();
    const groups = [
      el.querySelector('input[name="mode"]')!.closest('.btn-group'),
      el.querySelector('input[name="moveInDate"]')!.closest('.btn-group'),
    ];
    // .btn-group-equal (styles.css) gives every button flex: 1 1 0, whatever its text length.
    for (const g of groups) expect(g?.classList.contains('btn-group-equal')).toBe(true);
  });

  it('tells applicants they will be contacted for a visit, before the note on documents', () => {
    const { el } = render();
    const visit = el.querySelector('.visit-note');
    expect(visit?.textContent).toContain('visite');
    expect(visit?.compareDocumentPosition(el.querySelector('.data-note')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  it('keeps card titles inside their card, and document titles on their box border', async () => {
    const store = TestBed.inject(FormStore);
    store.setMode('couple');
    const { el } = render();
    // Bootstrap floats a legend inside its fieldset; float-none puts it on the border line.
    const cardTitles = Array.from(el.querySelectorAll('legend.card-header'));
    const docTitles = Array.from(el.querySelectorAll('app-document-upload-field legend'));
    expect(cardTitles.length).toBeGreaterThan(0);
    expect(cardTitles.filter((l) => l.classList.contains('float-none'))).toEqual([]);
    expect(docTitles.length).toBeGreaterThan(0);
    // Chosen look: the document title sits on the box border.
    expect(docTitles.every((l) => l.classList.contains('float-none'))).toBe(true);
  });
});
