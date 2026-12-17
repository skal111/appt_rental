import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { LanguageService } from '../i18n/language.service';
import { FormStore } from './form.store';
import { PartyFields } from './party-fields';

/**
 * Simulates the user typing into a text input.
 * @param input The input element.
 * @param value The text to enter.
 */
function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

describe('PartyFields', () => {
  beforeEach(() => sessionStorage.clear());

  /**
   * Renders the fields of one Party.
   * @param partyIndex 0 for the Applicant, 1 for the Co_Applicant.
   * @returns The rendered fixture and its root element.
   */
  function render(partyIndex = 0) {
    const fixture = TestBed.createComponent(PartyFields);
    fixture.componentRef.setInput('partyIndex', partyIndex);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('renders the text fields with the right input types and autocomplete hints', () => {
    const { el } = render();
    const name = el.querySelector<HTMLInputElement>('#party-0-fullName');
    const email = el.querySelector<HTMLInputElement>('#party-0-email');
    const phone = el.querySelector<HTMLInputElement>('#party-0-phone');
    expect([name?.type, email?.type, phone?.type]).toEqual(['text', 'email', 'tel']);
    expect([name?.autocomplete, email?.autocomplete, phone?.autocomplete]).toEqual([
      'name',
      'email',
      'tel',
    ]);
  });

  it('renders one upload field per per-person document, without the household régie form', () => {
    const store = TestBed.inject(FormStore);
    const { el } = render();
    const perPerson = store.config.requiredDocuments.filter((d) => d.scope === 'party');
    expect(el.querySelectorAll('app-document-upload-field').length).toBe(perPerson.length);
    expect(el.querySelector('#doc-0-application-form')).toBeNull();
  });

  it('couple: marks payslips as required only for a person who declares an income', async () => {
    const store = TestBed.inject(FormStore);
    store.setMode('couple');
    const { fixture, el } = render(1);
    const payslipLegend = () =>
      el.querySelector('#doc-1-payslips')?.closest('fieldset')?.querySelector('legend');
    expect(payslipLegend()?.querySelector('.required-mark')).toBeNull();
    expect(
      el.querySelector('#doc-1-payslips')?.closest('fieldset')?.querySelector('.payslips-hint'),
    ).not.toBeNull();
    store.setIncome(1, 4000);
    await fixture.whenStable();
    expect(payslipLegend()?.querySelector('.required-mark')).not.toBeNull();
  });

  it('writes typed text into the store for its own party only', async () => {
    const store = TestBed.inject(FormStore);
    store.setMode('couple');
    const { fixture, el } = render(1);
    type(el.querySelector<HTMLInputElement>('#party-1-fullName')!, 'Alex Martin');
    await fixture.whenStable();
    expect(store.parties()[1]?.fullName).toBe('Alex Martin');
    expect(store.parties()[0]?.fullName).toBe('');
  });

  it('shows an error until a valid value is entered', async () => {
    const { fixture, el } = render();
    const email = el.querySelector<HTMLInputElement>('#party-0-email')!;
    expect(email.getAttribute('aria-invalid')).toBe('true');
    type(email, 'jane@example.com');
    await fixture.whenStable();
    expect(email.getAttribute('aria-invalid')).toBeNull();
  });

  it('stores income as a number, and null when cleared', async () => {
    const store = TestBed.inject(FormStore);
    const { fixture, el } = render();
    const income = el.querySelector<HTMLInputElement>('#party-0-income')!;
    type(income, '6500');
    await fixture.whenStable();
    expect(store.parties()[0]?.income).toBe(6500);
    type(income, '  ');
    await fixture.whenStable();
    expect(store.parties()[0]?.income).toBeNull();
  });

  it('labels the first party applicant and the second co-applicant', async () => {
    const i18n = TestBed.inject(LanguageService);
    TestBed.inject(FormStore).setMode('couple');
    const first = render(0);
    const second = render(1);
    expect(first.el.querySelector('legend')?.textContent).toContain(i18n.t('form.party.applicant'));
    expect(second.el.querySelector('legend')?.textContent).toContain(
      i18n.t('form.party.coApplicant'),
    );
  });

  it('follows the language toggle without losing entered data', async () => {
    const store = TestBed.inject(FormStore);
    const i18n = TestBed.inject(LanguageService);
    const { fixture, el } = render();
    type(el.querySelector<HTMLInputElement>('#party-0-fullName')!, 'Jane Doe');
    i18n.setLang('en');
    await fixture.whenStable();
    expect(el.querySelector('label[for="party-0-fullName"]')?.textContent).toContain(
      i18n.t('form.fullName'),
    );
    expect(store.parties()[0]?.fullName).toBe('Jane Doe');
  });
  it('marks every required field with an asterisk and the required attribute', () => {
    const { el } = render();
    for (const name of ['fullName', 'email', 'phone', 'income']) {
      const input = el.querySelector<HTMLInputElement>(`#party-0-${name}`)!;
      expect(input.required, name).toBe(true);
      expect(el.querySelector(`label[for="party-0-${name}"] .required-mark`)?.textContent).toBe(
        '*',
      );
    }
    // Alone, every per-person document is required, payslips included.
    expect(el.querySelectorAll('legend .required-mark').length).toBe(
      TestBed.inject(FormStore).config.requiredDocuments.filter((d) => d.scope === 'party').length,
    );
  });
});
