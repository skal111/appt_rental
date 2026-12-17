import { TestBed } from '@angular/core/testing';
import type { DocumentSpec } from '@appart/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { LanguageService } from '../i18n/language.service';
import { DocumentUploadField, errorKey } from './document-upload-field';
import { FormStore } from './form.store';

/**
 * Simulates the user picking files in a file input.
 * @param input The file input element.
 * @param files The files to pick.
 */
function pick(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change'));
}

describe('DocumentUploadField', () => {
  beforeEach(() => sessionStorage.clear());

  /**
   * Renders the upload field for one Required_Document.
   * @param spec The Required_Document the field is for.
   * @param partyIndex 0 for the Applicant, 1 for the Co_Applicant.
   * @returns The rendered fixture and its root element.
   */
  function render(spec: DocumentSpec, partyIndex = 0) {
    const fixture = TestBed.createComponent(DocumentUploadField);
    fixture.componentRef.setInput('partyIndex', partyIndex);
    fixture.componentRef.setInput('spec', spec);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  /**
   * Picks one single-file and one multi-file Required_Document from the configuration.
   * @returns The multi-file and single-file Required_Document specs.
   */
  function specs() {
    const all = TestBed.inject(FormStore).config.requiredDocuments;
    const multi = all.find((d) => d.maxFiles > 1);
    const single = all.find((d) => d.maxFiles <= 1);
    if (!multi || !single)
      throw new Error('config needs one single-file and one multi-file document');
    return { multi, single };
  }

  const okFile = (spec: DocumentSpec, name = 'a.pdf') =>
    new File(['x'], name, { type: spec.acceptedTypes[0] ?? 'application/pdf' });

  it('shows the label and description in the current language', async () => {
    const { single } = specs();
    const { fixture, el } = render(single);
    expect(el.querySelector('legend')?.textContent).toContain(single.label.fr);
    expect(el.querySelector('.description')?.textContent).toContain(single.description.fr);
    TestBed.inject(LanguageService).setLang('en');
    await fixture.whenStable();
    expect(el.querySelector('legend')?.textContent).toContain(single.label.en);
  });

  it('uses a stable id and accepts only the configured types', () => {
    const { single } = specs();
    const { el } = render(single, 1);
    const input = el.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input?.id).toBe(`doc-1-${single.id}`);
    expect(input?.accept).toBe(single.acceptedTypes.join(','));
    expect(el.querySelector('.hint')?.textContent).toContain('PDF');
    expect(el.querySelector('.hint')?.textContent).not.toMatch(/JPEG|PNG/);
    expect(el.querySelector('input[type=file]')?.getAttribute('accept')).toBe('application/pdf');
  });

  it('allows several files only when the document allows them', () => {
    const { multi, single } = specs();
    expect(render(multi).el.querySelector<HTMLInputElement>('input[type="file"]')?.multiple).toBe(
      true,
    );
    expect(render(single).el.querySelector<HTMLInputElement>('input[type="file"]')?.multiple).toBe(
      false,
    );
  });

  it('stores a picked file, lists it and offers to remove it', async () => {
    const store = TestBed.inject(FormStore);
    const { single } = specs();
    const { fixture, el } = render(single);
    pick(el.querySelector('input[type="file"]')!, [okFile(single, 'id.pdf')]);
    await fixture.whenStable();
    expect(store.parties()[0]?.files[single.id]?.map((f) => f.name)).toEqual(['id.pdf']);
    expect(el.querySelector('.file-name')?.textContent).toBe('id.pdf');

    el.querySelector<HTMLButtonElement>('.files button')!.click();
    await fixture.whenStable();
    expect(store.parties()[0]?.files[single.id]).toEqual([]);
    expect(el.querySelector('.files')).toBeNull();
  });

  it('reports a rejected file with its name and keeps it out of the store', async () => {
    const store = TestBed.inject(FormStore);
    const { single } = specs();
    const { fixture, el } = render(single);
    pick(el.querySelector('input[type="file"]')!, [
      new File(['x'], 'notes.txt', { type: 'text/plain' }),
    ]);
    await fixture.whenStable();
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('notes.txt');
    expect(store.parties()[0]?.files[single.id]).toBeUndefined();
  });

  it('changes the picker label once a file is selected', async () => {
    const { multi } = specs();
    const i18n = TestBed.inject(LanguageService);
    const { fixture, el } = render(multi);
    expect(el.querySelector('.file-picker span')?.textContent).toContain(
      i18n.t('form.file.choose'),
    );
    pick(el.querySelector('input[type="file"]')!, [okFile(multi)]);
    await fixture.whenStable();
    expect(el.querySelector('.file-picker span')?.textContent).toContain(i18n.t('form.file.add'));
  });

  it('shows the blocking error for a missing document and links it to the input', () => {
    const { single } = specs();
    const { el } = render(single);
    const error = el.querySelector('p.error[id]');
    expect(error?.id).toBe(`doc-0-${single.id}-error`);
    expect(el.querySelector('input[type="file"]')?.getAttribute('aria-describedby')).toBe(
      error?.id,
    );
  });

  it('ignores a change event with no files', async () => {
    const store = TestBed.inject(FormStore);
    const { single } = specs();
    const { fixture, el } = render(single);
    pick(el.querySelector('input[type="file"]')!, []);
    await fixture.whenStable();
    expect(store.parties()[0]?.files[single.id]).toBeUndefined();
  });
});

describe('errorKey', () => {
  it('prefixes the error code', () => {
    expect(errorKey('REQUIRED')).toBe('form.error.REQUIRED');
  });
});
