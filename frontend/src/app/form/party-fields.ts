import { Component, computed, inject, input } from '@angular/core';
import { FormField } from '@angular/forms/signals';
import { LanguageService } from '../i18n/language.service';
import { TranslationKey } from '../i18n/dictionary';
import { DocumentUploadField, errorKey } from './document-upload-field';
import { FormStore, PartyTextField } from './form.store';

interface TextFieldDef {
  field: PartyTextField;
  label: TranslationKey;
  type: string;
  autocomplete: string;
}

const TEXT_FIELDS: readonly TextFieldDef[] = [
  { field: 'fullName', label: 'form.fullName', type: 'text', autocomplete: 'name' },
  { field: 'email', label: 'form.email', type: 'email', autocomplete: 'email' },
  { field: 'phone', label: 'form.phone', type: 'tel', autocomplete: 'tel' },
];

/** Details, declared income and one upload field per Required_Document for one Party. */
@Component({
  selector: 'app-party-fields',
  imports: [DocumentUploadField, FormField],
  template: `
    <fieldset class="party card mb-4">
      <legend class="card-header fs-5 mb-0 py-3 px-4">{{ i18n.t(legend()) }}</legend>
      <div class="card-body p-4">
        <div class="row g-4">
          @for (def of textFields; track def.field) {
            <div class="field" [class]="def.field === 'fullName' ? 'col-12' : 'col-md-6'">
              <label class="form-label fw-medium" [for]="id(def.field)"
                >{{ i18n.t(def.label)
                }}<span class="required-mark" aria-hidden="true">*</span></label
              >
              <input
                class="form-control"
                [id]="id(def.field)"
                [type]="def.type"
                [attr.autocomplete]="def.autocomplete"
                [formField]="party()[def.field]"
                [attr.aria-invalid]="error(def.field) ? 'true' : null"
                [attr.aria-describedby]="error(def.field) ? id(def.field) + '-error' : null"
              />
              @if (error(def.field); as text) {
                <p class="error field-error" [id]="id(def.field) + '-error'">{{ text }}</p>
              }
            </div>
          }
          <div class="field col-md-6">
            <label class="form-label fw-medium" [for]="id('income')"
              >{{ i18n.t('form.income')
              }}<span class="required-mark" aria-hidden="true">*</span></label
            >
            <input
              class="form-control"
              [id]="id('income')"
              type="number"
              step="1"
              inputmode="numeric"
              [formField]="party().income"
              [attr.aria-invalid]="error('declaredMonthlyIncomeChf') ? 'true' : null"
              [attr.aria-describedby]="
                error('declaredMonthlyIncomeChf') ? id('income') + '-error' : null
              "
            />
            @if (error('declaredMonthlyIncomeChf'); as text) {
              <p class="error field-error" [id]="id('income') + '-error'">{{ text }}</p>
            }
          </div>
        </div>
        <h3 class="h6 text-uppercase text-secondary fw-semibold mt-5 mb-3">
          {{ i18n.t('form.documents') }}
        </h3>
        <div class="d-grid gap-3">
          @for (spec of perPersonDocs; track spec.id) {
            <app-document-upload-field [partyIndex]="partyIndex()" [spec]="spec" />
          }
        </div>
      </div>
    </fieldset>
  `,
})
export class PartyFields {
  protected readonly i18n = inject(LanguageService);
  protected readonly store = inject(FormStore);
  protected readonly textFields = TEXT_FIELDS;
  /** The household régie form is shown once, in the household card of the form. */
  protected readonly perPersonDocs = this.store.config.requiredDocuments.filter(
    (d) => d.scope === 'party',
  );

  readonly partyIndex = input.required<number>();

  protected readonly legend = computed<TranslationKey>(() =>
    this.partyIndex() === 0 ? 'form.party.applicant' : 'form.party.coApplicant',
  );

  protected readonly party = computed(() => this.store.fields.parties[this.partyIndex()]!);
  protected id(name: string): string {
    return `party-${this.partyIndex()}-${name}`;
  }

  protected error(field: string): string | null {
    const code = this.store.errorFor(this.partyIndex(), field);
    return code ? this.i18n.t(errorKey(code)) : null;
  }
}
