import { Injectable, computed, inject, signal } from '@angular/core';
import { applyEach, form, min, required } from '@angular/forms/signals';
import {
  FieldError,
  FieldErrorCode,
  FileError,
  FormState,
  canSubmit,
  furnitureTotal,
  validateFile,
} from '@appart/shared';
import { FORM_CONFIG } from './form-config';

export type ApplyMode = 'alone' | 'couple';

export interface PartyState {
  fullName: string;
  email: string;
  phone: string;
  /** Declared gross monthly income in CHF; null while empty. */
  income: number | null;
  /** Selected files per Required_Document id. */
  files: Record<string, File[]>;
}

export type PartyTextField = 'fullName' | 'email' | 'phone';

export interface RejectedFile {
  name: string;
  error: FileError;
}

interface FormModel {
  moveInDate: string;
  parties: PartyState[];
}
const emptyParty = (): PartyState => ({
  fullName: '',
  email: '',
  phone: '',
  income: null,
  files: {},
});

/**
 * Key of a field in the error lookup: party index (or "form") and field name.
 * @param partyIndex 0 for the Applicant, 1 for the Co_Applicant, undefined for form-level fields.
 * @param field Name of the field.
 * @returns The lookup key, for example `0:email` or `form:moveInDate`.
 */
const fieldKey = (partyIndex: number | undefined, field: string) =>
  `${partyIndex ?? 'form'}:${field}`;

/**
 * Single source of truth for the Interest_Form. It does not depend on the
 * LanguageService, so toggling the language cannot reset the entered data.
 */
@Injectable({ providedIn: 'root' })
export class FormStore {
  readonly config = inject(FORM_CONFIG);

  readonly mode = signal<ApplyMode>('alone');
  private readonly model = signal<FormModel>({
    // The first configured date is preselected; the form offers no free date.
    moveInDate: this.config.moveInDates[0] ?? '',
    parties: [emptyParty()],
  });

  /**
   * Signal-forms tree bound to the inputs. It supplies the `required` markers; whether a
   * submission is allowed stays with `canSubmit` from `@appart/shared`, which the server shares.
   */
  readonly fields = form(this.model, (m) => {
    required(m.moveInDate);
    applyEach(m.parties, (p) => {
      required(p.fullName);
      required(p.email);
      required(p.phone);
      required(p.income);
      min(p.income, 0);
    });
  });
  readonly moveInDate = this.fields.moveInDate().value;
  readonly parties = computed(() => this.model().parties);

  private setParties(change: (parties: PartyState[]) => PartyState[]): void {
    this.model.update((m) => ({ ...m, parties: change(m.parties) }));
  }

  private readonly _furnitureIds = signal<string[]>([]);
  /** Ids of the checked Furniture_Items; unchecked by default and independent of the language. */
  readonly furnitureIds = this._furnitureIds.asReadonly();
  /** Furniture_Total in CHF; 0 when nothing is selected. */
  readonly furnitureTotal = computed(() =>
    furnitureTotal(this.config.furnitureCatalog, this._furnitureIds()),
  );

  setFurniture(id: string, checked: boolean): void {
    if (!this.config.furnitureCatalog.some((f) => f.id === id)) return;
    this._furnitureIds.update((ids) => {
      const without = ids.filter((x) => x !== id);
      return checked ? [...without, id] : without;
    });
  }

  private readonly _rejected = signal<Record<string, RejectedFile[]>>({});
  readonly rejected = this._rejected.asReadonly();

  /**
   * Switches between applying alone and as a couple; going back to alone discards the Co_Applicant.
   * @param mode The new application mode.
   */
  setMode(mode: ApplyMode): void {
    if (mode === this.mode()) return;
    this.mode.set(mode);
    if (mode === 'couple') {
      this.setParties((p) => [...p.slice(0, 1), emptyParty()]);
    } else {
      this.setParties((p) => p.slice(0, 1));
      this._rejected.update((r) =>
        Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('1:'))),
      );
    }
  }

  /** Clears everything. Called once a submission is confirmed. */
  reset(): void {
    this.mode.set('alone');
    this.moveInDate.set(this.config.moveInDates[0] ?? '');
    this.setParties(() => [emptyParty()]);
    this._furnitureIds.set([]);
    this._rejected.set({});
  }

  setText(partyIndex: number, field: PartyTextField, value: string): void {
    this.patchParty(partyIndex, { [field]: value });
  }

  setIncome(partyIndex: number, value: number | null): void {
    this.patchParty(partyIndex, { income: value === null || Number.isNaN(value) ? null : value });
  }

  /**
   * Adds picked files to a document field. Files with a wrong type or size are
   * rejected and reported. A single-file document is replaced by the new file.
   * @param partyIndex 0 for the Applicant, 1 for the Co_Applicant.
   * @param docId Id of the Required_Document.
   * @param picked Files chosen by the user.
   */
  addFiles(partyIndex: number, docId: string, picked: File[]): void {
    const spec = this.config.requiredDocuments.find((d) => d.id === docId);
    if (!spec || !this.parties()[partyIndex]) return;
    // The household régie form is carried by the Applicant only (the server refuses it from anyone else).
    if (spec.scope === 'household' && partyIndex !== 0) return;
    const accepted: File[] = [];
    const rejected: RejectedFile[] = [];
    for (const f of picked) {
      const error = validateFile({ type: f.type, size: f.size }, spec);
      if (error) rejected.push({ name: f.name, error });
      else accepted.push(f);
    }
    this._rejected.update((r) => ({ ...r, [`${partyIndex}:${docId}`]: rejected }));
    if (accepted.length === 0) return;
    const single = spec.maxFiles <= 1;
    this.setParties((parties) =>
      parties.map((p, i) =>
        i === partyIndex
          ? {
              ...p,
              files: {
                ...p.files,
                [docId]: single ? accepted.slice(0, 1) : [...(p.files[docId] ?? []), ...accepted],
              },
            }
          : p,
      ),
    );
  }

  removeFile(partyIndex: number, docId: string, fileIndex: number): void {
    this._rejected.update((r) => ({ ...r, [`${partyIndex}:${docId}`]: [] }));
    this.setParties((parties) =>
      parties.map((p, i) =>
        i === partyIndex
          ? {
              ...p,
              files: {
                ...p.files,
                [docId]: (p.files[docId] ?? []).filter((_, j) => j !== fileIndex),
              },
            }
          : p,
      ),
    );
  }

  rejectedFor(partyIndex: number, docId: string): RejectedFile[] {
    return this._rejected()[`${partyIndex}:${docId}`] ?? [];
  }

  /** The state in the shape expected by `canSubmit`. */
  readonly formState = computed<FormState>(() => ({
    moveInDate: this.moveInDate(),
    parties: this.parties().map((p) => ({
      fullName: p.fullName,
      email: p.email,
      phone: p.phone,
      declaredMonthlyIncomeChf: p.income,
      files: Object.fromEntries(
        Object.entries(p.files).map(([id, fs]) => [
          id,
          fs.map((f) => ({ type: f.type, size: f.size })),
        ]),
      ),
    })),
  }));

  readonly validation = computed(() => canSubmit(this.formState(), this.config));
  readonly canSubmit = computed(() => this.validation().ok);
  readonly reasons = computed<FieldError[]>(() => this.validation().reasons);

  private readonly reasonIndex = computed(() => {
    const m = new Map<string, FieldErrorCode>();
    for (const r of this.reasons()) m.set(fieldKey(r.partyIndex, r.field), r.code);
    return m;
  });

  /**
   * Reason blocking submission for one field, or null. `partyIndex` undefined for form-level fields.
   * @param partyIndex 0 for the Applicant, 1 for the Co_Applicant, undefined for form-level fields.
   * @param field Name of the field.
   * @returns The error code, or null when the field is valid.
   */
  errorFor(partyIndex: number | undefined, field: string): FieldErrorCode | null {
    return this.reasonIndex().get(fieldKey(partyIndex, field)) ?? null;
  }

  private patchParty(index: number, patch: Partial<PartyState>): void {
    this.setParties((parties) => parties.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }
}
