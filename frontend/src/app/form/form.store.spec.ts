import { TestBed } from '@angular/core/testing';
import { MAX_FILE_BYTES } from '@appart/shared';
import { InterestForm } from './interest-form';
import { APPLICATION_FORM_TEMPLATE_URL } from './form-config';
import { FormStore } from './form.store';
import { LanguageService } from '../i18n/language.service';

const pdf = (name = 'a.pdf') => new File(['x'], name, { type: 'application/pdf' });

/**
 * Fills one Party with valid details and the required documents.
 * @param store The form store to fill.
 * @param i 0 for the Applicant, 1 for the Co_Applicant.
 */
function fillParty(store: FormStore, i: number) {
  store.setText(i, 'fullName', 'Jane Doe');
  store.setText(i, 'email', 'jane@example.com');
  store.setText(i, 'phone', '+41 79 123 45 67');
  store.setIncome(i, 6000);
  for (const d of store.config.requiredDocuments) {
    const n = d.id === 'payslips' ? 3 : 1;
    store.addFiles(
      i,
      d.id,
      Array.from({ length: n }, (_, k) => pdf(`${d.id}${k}.pdf`)),
    );
  }
}

describe('FormStore', () => {
  beforeEach(() => sessionStorage.clear());

  it('starts alone with the first move-in date selected, and returns to it on reset', () => {
    const s = TestBed.inject(FormStore);
    expect(s.moveInDate()).toBe(s.config.moveInDates[0]);
    s.moveInDate.set(s.config.moveInDates[1]!);
    s.reset();
    expect(s.moveInDate()).toBe(s.config.moveInDates[0]);
  });

  it('starts alone with submit blocked', () => {
    const s = TestBed.inject(FormStore);
    expect(s.mode()).toBe('alone');
    expect(s.parties().length).toBe(1);
    expect(s.canSubmit()).toBe(false);
  });

  it('enables submit when complete, alone', () => {
    const s = TestBed.inject(FormStore);
    fillParty(s, 0);
    s.moveInDate.set('2027-02-15');
    expect(s.reasons()).toEqual([]);
    expect(s.canSubmit()).toBe(true);
  });

  it('requires Co_Applicant data as a couple, and discards it when switching back', () => {
    const s = TestBed.inject(FormStore);
    fillParty(s, 0);
    s.moveInDate.set('2027-02-15');
    s.setMode('couple');
    expect(s.parties().length).toBe(2);
    expect(s.canSubmit()).toBe(false);
    fillParty(s, 1);
    expect(s.canSubmit()).toBe(true);
    s.setMode('alone');
    expect(s.parties().length).toBe(1);
    s.setMode('couple');
    expect(s.parties()[1]?.fullName).toBe('');
    expect(s.parties()[1]?.files).toEqual({});
  });

  it('rejects bad type and oversize files, replaces single files, and removes files', () => {
    const s = TestBed.inject(FormStore);
    s.addFiles(0, 'identity', [new File(['x'], 'a.txt', { type: 'text/plain' })]);
    expect(s.rejectedFor(0, 'identity')[0]?.error.code).toBe('BAD_TYPE');
    const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 });
    s.addFiles(0, 'identity', [big]);
    expect(s.rejectedFor(0, 'identity')[0]?.error.code).toBe('TOO_LARGE');
    s.addFiles(0, 'identity', [pdf('1.pdf')]);
    s.addFiles(0, 'identity', [pdf('2.pdf')]);
    expect(s.parties()[0]?.files['identity']?.map((f) => f.name)).toEqual(['2.pdf']);
    s.removeFile(0, 'identity', 0);
    expect(s.errorFor(0, 'identity')).toBe('MISSING_DOCUMENT');
  });

  it('payslips: one or three files are valid, two or four are not', () => {
    const s = TestBed.inject(FormStore);
    const count = (n: number) => {
      while ((s.parties()[0]?.files['payslips'] ?? []).length > 0) s.removeFile(0, 'payslips', 0);
      s.addFiles(
        0,
        'payslips',
        Array.from({ length: n }, (_, k) => pdf(`${k}.pdf`)),
      );
      return s.errorFor(0, 'payslips');
    };
    expect(count(1)).toBeNull();
    expect(count(2)).toBe('PAYSLIP_COUNT');
    expect(count(3)).toBeNull();
    expect(count(4)).toBe('PAYSLIP_COUNT');
  });

  it('keeps form data when the language changes', () => {
    const s = TestBed.inject(FormStore);
    s.setText(0, 'fullName', 'Jane');
    TestBed.inject(LanguageService).setLang('en');
    expect(s.parties()[0]?.fullName).toBe('Jane');
  });
});

describe('InterestForm', () => {
  beforeEach(() => sessionStorage.clear());

  it('renders one upload field per configured document', async () => {
    const fixture = TestBed.createComponent(InterestForm);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const n = TestBed.inject(FormStore).config.requiredDocuments.length;
    expect(el.querySelectorAll('app-document-upload-field').length).toBe(n);
    expect((el.querySelector('button.submit') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the Co_Applicant block when switching to couple', async () => {
    const fixture = TestBed.createComponent(InterestForm);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    TestBed.inject(FormStore).setMode('couple');
    await fixture.whenStable();
    expect(el.querySelectorAll('app-party-fields').length).toBe(2);
  });

  it('shows the template link when provided', async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: APPLICATION_FORM_TEMPLATE_URL, useValue: '/form.pdf' }],
    });
    const fixture = TestBed.createComponent(InterestForm);
    await fixture.whenStable();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('a.template-link')?.getAttribute('href'),
    ).toBe('/form.pdf');
  });
});

describe('FormStore furniture', () => {
  beforeEach(() => sessionStorage.clear());
  it('renders localized names and CHF prices, and keeps the selection across language toggles', () => {
    const fixture = TestBed.createComponent(InterestForm);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const boxes = el.querySelectorAll<HTMLInputElement>('.furniture input[type=checkbox]');
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    boxes.forEach((b) => expect(b.checked).toBe(false));
    expect(el.querySelector('.furniture-total')?.textContent).toContain('0');
    boxes[0].click();
    fixture.detectChanges();
    const store = TestBed.inject(FormStore);
    const first = store.config.furnitureCatalog[0];
    expect(store.furnitureTotal()).toBe(first.priceChf);
    TestBed.inject(LanguageService).setLang('en');
    fixture.detectChanges();
    expect(el.querySelector<HTMLInputElement>('.furniture input[type=checkbox]')?.checked).toBe(
      true,
    );
    expect(el.querySelector('.furniture-item')?.textContent).toContain(first.name.en);
    expect(el.querySelector('.furniture-item')?.textContent).toContain('CHF');
    expect(store.furnitureTotal()).toBe(first.priceChf);
  });
  it('starts empty with a total of 0, tracks toggles, ignores unknown ids', () => {
    const store = TestBed.inject(FormStore);
    expect(store.furnitureIds()).toEqual([]);
    expect(store.furnitureTotal()).toBe(0);
    const [a, b] = store.config.furnitureCatalog;
    store.setFurniture(a.id, true);
    store.setFurniture(b.id, true);
    store.setFurniture(a.id, true);
    expect(store.furnitureTotal()).toBe(a.priceChf + b.priceChf);
    store.setFurniture(a.id, false);
    store.setFurniture('nope', true);
    expect(store.furnitureTotal()).toBe(b.priceChf);
  });
  it('exposes the form as a signal-forms tree that mirrors the store', () => {
    const s = TestBed.inject(FormStore);
    s.moveInDate.set('2030-01-01');
    s.setText(0, 'fullName', 'Jane Doe');
    expect(s.fields.moveInDate().value()).toBe('2030-01-01');
    expect(s.fields.parties[0]!.fullName().value()).toBe('Jane Doe');
    s.fields.parties[0]!.email().value.set('jane@example.com');
    expect(s.parties()[0]?.email).toBe('jane@example.com');
  });
  it('keeps the household régie form on the Applicant only', () => {
    const s = TestBed.inject(FormStore);
    s.setMode('couple');
    s.addFiles(1, 'application-form', [pdf()]);
    expect(s.parties()[1]?.files['application-form']).toBeUndefined();
    s.addFiles(0, 'application-form', [pdf()]);
    expect(s.parties()[0]?.files['application-form']).toHaveLength(1);
  });
});
