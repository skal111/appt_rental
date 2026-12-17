import { Component, computed, inject, output } from '@angular/core';
import { TranslationKey } from '../i18n/dictionary';
import { LanguageService } from '../i18n/language.service';
import { DocumentUploadField, errorKey } from './document-upload-field';
import { APPLICATION_FORM_TEMPLATE_URL } from './form-config';
import { ApplyMode, FormStore } from './form.store';
import { FurnitureSection } from './furniture-section';
import { PartyFields } from './party-fields';
import { SUBMISSION_ERROR_KEYS, SubmissionClient } from './submission-client';

@Component({
  selector: 'app-interest-form',
  host: { class: 'd-block mx-auto', style: 'max-width: 46rem' },
  imports: [PartyFields, FurnitureSection, DocumentUploadField],
  template: `
    @if (client.state() === 'done') {
      <section class="confirmation card text-center p-5" role="status">
        <h1 class="h3">{{ i18n.t('submit.done.title') }}</h1>
        <p class="mb-0 text-secondary">{{ i18n.t('submit.done.text') }}</p>
      </section>
    } @else {
      <form class="interest-form" novalidate (submit)="onSubmit($event)">
        <h1 class="h2 fw-bold mb-2">{{ i18n.t('form.title') }}</h1>
        <p class="text-secondary mb-1">{{ i18n.t('form.requiredNote') }}</p>
        <p class="text-secondary mb-4">{{ i18n.t('form.documents.nameRule') }}</p>
        <section class="card mb-4">
          <div class="card-body p-4">
            <fieldset class="mode mb-4">
              <legend class="form-label fw-medium fs-6">{{ i18n.t('form.mode.legend') }}</legend>
              <div class="btn-group btn-group-equal w-100" role="group">
                @for (m of modes; track m.value) {
                  <input
                    type="radio"
                    class="btn-check"
                    name="mode"
                    [id]="'mode-' + m.value"
                    [value]="m.value"
                    [checked]="store.mode() === m.value"
                    (change)="store.setMode(m.value)"
                  />
                  <label class="btn btn-outline-primary" [for]="'mode-' + m.value">{{
                    i18n.t(m.label)
                  }}</label>
                }
              </div>
            </fieldset>
            <fieldset class="move-in">
              <legend class="form-label fw-medium fs-6">
                {{ i18n.t('form.moveInDate')
                }}<span class="required-mark" aria-hidden="true">*</span>
              </legend>
              <div class="btn-group btn-group-equal w-100" role="radiogroup">
                @for (d of store.config.moveInDates; track d) {
                  <input
                    type="radio"
                    class="btn-check"
                    name="moveInDate"
                    required
                    [id]="'move-in-' + d"
                    [value]="d"
                    [checked]="store.moveInDate() === d"
                    (change)="store.moveInDate.set(d)"
                  />
                  <label class="btn btn-outline-primary" [for]="'move-in-' + d">{{
                    formatDate(d)
                  }}</label>
                }
              </div>
              @if (store.errorFor(undefined, 'moveInDate'); as code) {
                <p class="error field-error">{{ i18n.t(errorKey(code)) }}</p>
              }
            </fieldset>
          </div>
        </section>
        @if (householdDocs.length > 0) {
          <section class="household-documents card mb-4" aria-labelledby="household-title">
            <div class="card-body p-4">
              <h2 id="household-title" class="h5 mb-2">{{ i18n.t('form.household.title') }}</h2>
              <p class="text-secondary mb-3">{{ i18n.t('form.household.intro') }}</p>
              @if (templateUrl) {
                <p class="mb-3">
                  <a
                    class="template-link btn btn-outline-secondary btn-sm"
                    [href]="templateUrl"
                    download
                    >{{ i18n.t('form.template.download') }}</a
                  >
                </p>
              }
              <div class="d-grid gap-3">
                @for (spec of householdDocs; track spec.id) {
                  <app-document-upload-field [partyIndex]="0" [spec]="spec" />
                }
              </div>
            </div>
          </section>
        }
        @for (p of store.parties(); track $index) {
          <app-party-fields [partyIndex]="$index" />
        }
        <app-furniture-section />
        @if (client.busy()) {
          <div class="submit-status alert alert-info mb-4" role="status" aria-live="polite">
            <p class="mb-2">{{ i18n.t(stateKey()) }}</p>
            <progress
              class="w-100"
              max="100"
              [value]="progressPercent()"
              [attr.aria-label]="i18n.t('submit.progress')"
            ></progress>
          </div>
        }
        @if (submitErrorKey(); as key) {
          <div class="error submit-error alert alert-danger mb-4" role="alert">
            <p class="fw-semibold mb-1">{{ i18n.t('submit.error.title') }}</p>
            <p class="mb-0">{{ i18n.t(key) }}</p>
          </div>
        }
        <p class="visit-note text-center mb-2">{{ i18n.t('form.visitNote') }}</p>
        <p class="data-note small text-secondary text-center mb-3">{{ dataNote() }}</p>
        <button
          type="submit"
          class="submit btn btn-primary btn-lg w-100 py-3 mb-5"
          [disabled]="!store.canSubmit() || client.busy()"
        >
          {{ i18n.t(client.state() === 'failed' ? 'submit.retry' : 'form.submit') }}
        </button>
      </form>
    }
  `,
})
export class InterestForm {
  protected readonly i18n = inject(LanguageService);
  protected readonly store = inject(FormStore);
  protected readonly templateUrl = inject(APPLICATION_FORM_TEMPLATE_URL);
  /** Documents sent once for the application (the régie form), held on the Applicant. */
  protected readonly householdDocs = this.store.config.requiredDocuments.filter(
    (d) => d.scope === 'household',
  );
  protected readonly errorKey = errorKey;
  protected readonly client = inject(SubmissionClient);
  protected readonly stateKey = computed<TranslationKey>(() => {
    const s = this.client.state();
    return s === 'declaring'
      ? 'submit.state.declaring'
      : s === 'confirming'
        ? 'submit.state.confirming'
        : 'submit.state.uploading';
  });
  protected readonly progressPercent = computed(() =>
    Math.round(this.client.overallProgress() * 100),
  );
  protected readonly submitErrorKey = computed<TranslationKey | null>(() => {
    const e = this.client.error();
    return e ? SUBMISSION_ERROR_KEYS[e] : null;
  });

  protected readonly modes: readonly { value: ApplyMode; label: TranslationKey }[] = [
    { value: 'alone', label: 'form.mode.alone' },
    { value: 'couple', label: 'form.mode.couple' },
  ];

  /**
   * Date with an abbreviated month in the current language ("15 févr. 2027", "15 Feb. 2027").
   * UTC so the day never shifts. The full month name is used to tell when English abbreviates.
   */
  private readonly dateFormats = computed(() => {
    const locale = this.i18n.lang() === 'fr' ? 'fr-CH' : 'en-CH';
    return {
      short: new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }),
      month: new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }),
    };
  });
  /** Where documents are kept, for how long, and who sees them; the period comes from the configuration. */
  protected readonly dataNote = computed(() =>
    this.i18n.t('form.dataNote').replace('{days}', String(this.store.config.retentionDays)),
  );
  /** Emitted when the visitor submits while `canSubmit` is true. */
  readonly submitRequested = output<void>();

  protected formatDate(isoDate: string): string {
    const date = new Date(`${isoDate}T00:00:00Z`);
    const { short, month } = this.dateFormats();
    // French already writes "févr." but "mars"; English writes "Feb", so add the period when shortened.
    return short
      .formatToParts(date)
      .map((p) =>
        p.type === 'month' && !p.value.endsWith('.') && p.value !== month.format(date)
          ? `${p.value}.`
          : p.value,
      )
      .join('');
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    if (!this.store.canSubmit()) return;
    this.submitRequested.emit();
    void this.client.submit();
  }
}
