import { Component, computed, inject, input } from '@angular/core';
import { DocumentSpec, FieldErrorCode, FileError, isPayslipSpec } from '@appart/shared';
import { TranslationKey } from '../i18n/dictionary';
import { LanguageService } from '../i18n/language.service';
import { FormStore } from './form.store';

const TYPE_LABELS: Record<string, string> = { 'application/pdf': 'PDF' };

/** One upload field, generated from a Required_Document entry of the configuration. */
@Component({
  selector: 'app-document-upload-field',
  styles:
    '.file-picker:focus-within { outline: 0.2rem solid rgb(79 70 229 / 40%); outline-offset: 2px; }',
  // prettier-ignore on the legend: a line break between the label and the marker renders as a space before "*".
  template: `
    @let s = spec();
    @let files = selected();
    <fieldset class="doc border rounded-3 bg-body p-3 p-md-4" [class.border-danger]="errorText()">
      <!-- prettier-ignore -->
      <legend class="float-none w-100 fs-6 fw-semibold mb-1 p-0">{{
        s.label[i18n.lang()]
      }}@if (required()) {<span class="required-mark" aria-hidden="true">*</span>}</legend>
      <p class="description mb-1">{{ s.description[i18n.lang()] }}</p>
      @if (coupleHint()) {
        <p class="payslips-hint small mb-1">{{ i18n.t('form.payslips.coupleHint') }}</p>
      }
      <p class="hint small text-secondary mb-3">
        {{ i18n.t('form.accepted') }}: {{ accepted() }}. {{ i18n.t('form.maxSize') }}
      </p>
      @if (files.length > 0) {
        <ul class="files list-group mb-3">
          @for (f of files; track $index) {
            <li class="list-group-item d-flex justify-content-between align-items-center gap-3">
              <span class="file-name text-truncate">{{ f.name }}</span>
              <button
                type="button"
                class="btn btn-sm btn-outline-danger"
                (click)="store.removeFile(partyIndex(), s.id, $index)"
              >
                {{ i18n.t('form.file.remove') }}
              </button>
            </li>
          }
        </ul>
      }
      <label class="file-picker btn btn-outline-primary">
        <span>{{ pickerLabel() }}</span>
        <input
          class="visually-hidden"
          type="file"
          [attr.aria-required]="required() ? 'true' : null"
          [id]="inputId()"
          [accept]="s.acceptedTypes.join(',')"
          [multiple]="s.maxFiles > 1"
          [attr.aria-describedby]="errorId()"
          (change)="onPick($event)"
        />
      </label>
      @for (r of rejected(); track $index) {
        <p class="error field-error" role="alert">
          {{ i18n.t('form.file.rejected') }}: {{ r.name }}. {{ rejectionText(r.error) }}
        </p>
      }
      @if (errorText(); as text) {
        <p class="error field-error" [id]="errorId()">{{ text }}</p>
      }
    </fieldset>
  `,
})
export class DocumentUploadField {
  protected readonly i18n = inject(LanguageService);
  protected readonly store = inject(FormStore);

  readonly partyIndex = input.required<number>();
  readonly spec = input.required<DocumentSpec>();

  protected readonly inputId = computed(() => `doc-${this.partyIndex()}-${this.spec().id}`);
  protected readonly errorId = computed(() => `${this.inputId()}-error`);
  protected readonly selected = computed(
    () => this.store.parties()[this.partyIndex()]?.files[this.spec().id] ?? [],
  );
  protected readonly accepted = computed(() =>
    this.spec()
      .acceptedTypes.map((t) => TYPE_LABELS[t] ?? t)
      .join(', '),
  );
  protected readonly rejected = computed(
    () => this.store.rejected()[`${this.partyIndex()}:${this.spec().id}`] ?? [],
  );
  protected readonly pickerLabel = computed(() => {
    if (this.selected().length === 0) return this.i18n.t('form.file.choose');
    return this.i18n.t(this.spec().maxFiles > 1 ? 'form.file.add' : 'form.file.replace');
  });
  /** In a couple, payslips are optional for a person without income (one of the two must add them). */
  protected readonly coupleHint = computed(
    () =>
      this.spec().scope === 'party' && isPayslipSpec(this.spec()) && this.store.mode() === 'couple',
  );
  protected readonly required = computed(() => {
    if (!this.coupleHint()) return true;
    return (this.store.parties()[this.partyIndex()]?.income ?? 0) > 0;
  });
  protected readonly errorText = computed(() => {
    // Household documents (the régie form) report their errors at form level.
    const owner = this.spec().scope === 'household' ? undefined : this.partyIndex();
    const code = this.store.errorFor(owner, this.spec().id);
    return code ? this.i18n.t(errorKey(code)) : null;
  });

  protected rejectionText(e: FileError): string {
    return this.i18n.t(e.code === 'BAD_TYPE' ? 'form.error.BAD_TYPE' : 'form.error.TOO_LARGE');
  }

  protected onPick(event: Event): void {
    const input = event.target as HTMLInputElement;
    const picked = Array.from(input.files ?? []);
    if (picked.length > 0) this.store.addFiles(this.partyIndex(), this.spec().id, picked);
    input.value = '';
  }
}

/**
 * Maps a field error code to its translation key.
 * @param code The field error code.
 * @returns The translation key of the error message.
 */
export function errorKey(code: FieldErrorCode): TranslationKey {
  return `form.error.${code}`;
}
