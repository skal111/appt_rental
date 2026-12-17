import type { DocumentSpec, SiteConfig } from './config.js';

/** Maximum size of one uploaded file: 10 MB. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Accepted MIME types for every uploaded file: PDF only, whatever a document spec lists. */
export const ALLOWED_FILE_TYPES = ['application/pdf'] as const;
/** Number of separate payslip files accepted (alternative: one combined file). */
export const PAYSLIP_FILE_COUNT = 3;

export interface FileInfo {
  type: string;
  size: number;
}

export type FileError = { code: 'BAD_TYPE'; accepted: readonly string[] } | { code: 'TOO_LARGE'; maxBytes: number };

export interface PartyFormState {
  fullName: string;
  email: string;
  phone: string;
  /** Declared gross monthly income in CHF. */
  declaredMonthlyIncomeChf: number | null | undefined;
  /** Files per Required_Document id. */
  files: Record<string, FileInfo[] | undefined>;
}

export interface FormState {
  moveInDate: string;
  parties: PartyFormState[];
  /** Present in the state but never influences validation. */
  furnitureIds?: string[];
}

export type FieldErrorCode =
  | 'REQUIRED'
  | 'INVALID'
  | 'MISSING_DOCUMENT'
  | 'BAD_TYPE'
  | 'TOO_LARGE'
  | 'TOO_MANY_FILES'
  | 'PAYSLIP_COUNT'
  | 'PAYSLIPS_REQUIRED'
  | 'PARTY_COUNT';

export interface FieldError {
  /** Index of the Party (0 = Applicant, 1 = Co_Applicant); absent for form-level fields. */
  partyIndex?: number;
  /** Field name, or the Required_Document id for document fields. */
  field: string;
  code: FieldErrorCode;
}

/**
 * Validates the type and size of one file. Returns null when accepted.
 * @param f Name, type and size of the file.
 * @param spec Required_Document the file belongs to.
 * @returns The file error, or null when accepted.
 */
export function validateFile(f: FileInfo, spec: DocumentSpec): FileError | null {
  const accepted: readonly string[] = spec.acceptedTypes.filter((t) =>
    (ALLOWED_FILE_TYPES as readonly string[]).includes(t),
  );
  if (!accepted.includes(f.type)) return { code: 'BAD_TYPE', accepted };
  if (!Number.isFinite(f.size) || f.size < 0 || f.size > MAX_FILE_BYTES) {
    return { code: 'TOO_LARGE', maxBytes: MAX_FILE_BYTES };
  }
  return null;
}

/**
 * Tells whether a Required_Document is the payslips document.
 * @param spec Required_Document to test.
 * @returns True for the payslips document.
 */
export function isPayslipSpec(spec: DocumentSpec): boolean {
  return spec.id === 'payslips' || spec.maxFiles === PAYSLIP_FILE_COUNT;
}

/**
 * Valid file counts for a document: 3 or 1 for payslips, 1..maxFiles otherwise.
 * @param n Number of files provided.
 * @param spec Required_Document the files belong to.
 * @returns The error code, or null when the count is valid.
 */
function checkCount(n: number, spec: DocumentSpec): FieldErrorCode | null {
  if (isPayslipSpec(spec)) return n === 1 || n === PAYSLIP_FILE_COUNT ? null : 'PAYSLIP_COUNT';
  return n >= 1 && n <= Math.max(1, spec.maxFiles) ? null : 'TOO_MANY_FILES';
}

/** What the document rules need to know about one person. */
export interface DocumentHolder {
  declaredMonthlyIncomeChf: number | null | undefined;
  files: Record<string, readonly FileInfo[] | undefined>;
}

/**
 * Checks the documents of the whole application, shared by the browser and the server.
 * - `household` documents (the régie form) come once, from the Applicant (index 0);
 *   their errors carry no `partyIndex`.
 * - `party` documents come from every person.
 * - Payslips: 1 combined file or 3 files per person. A person who declares an income
 *   must add them; a person without income may skip them, but at least one person of
 *   the household must add them (so a couple sends at most 6).
 * @param parties The persons applying, Applicant first.
 * @param cfg Site configuration with the Required_Documents.
 * @returns One error per missing or invalid document.
 */
export function validateDocuments(
  parties: readonly DocumentHolder[],
  cfg: Pick<SiteConfig, 'requiredDocuments'>,
): FieldError[] {
  const out: FieldError[] = [];
  const check = (files: readonly FileInfo[], spec: DocumentSpec, push: (code: FieldErrorCode) => void) => {
    const countErr = checkCount(files.length, spec);
    if (countErr) return push(countErr);
    for (const f of files) {
      const e = validateFile(f, spec);
      if (e) return push(e.code);
    }
  };
  for (const spec of cfg.requiredDocuments) {
    if (spec.scope === 'household') {
      const files = parties[0]?.files[spec.id] ?? [];
      const push = (code: FieldErrorCode) => out.push({ field: spec.id, code });
      if (files.length === 0) push('MISSING_DOCUMENT');
      else check(files, spec, push);
      continue;
    }
    const payslips = isPayslipSpec(spec);
    let anyFiles = false;
    let flagged = false;
    for (const [i, p] of parties.entries()) {
      const files = p.files[spec.id] ?? [];
      const push = (code: FieldErrorCode) => out.push({ partyIndex: i, field: spec.id, code });
      if (files.length > 0) {
        anyFiles = true;
        check(files, spec, push);
      } else if (!payslips || (p.declaredMonthlyIncomeChf ?? 0) > 0) {
        flagged = true;
        push('MISSING_DOCUMENT');
      }
    }
    // Nobody added payslips and nobody was asked for them yet (everyone declared 0).
    if (payslips && !anyFiles && !flagged && parties.length > 0) {
      out.push({
        partyIndex: 0,
        field: spec.id,
        code: parties.length === 1 ? 'MISSING_DOCUMENT' : 'PAYSLIPS_REQUIRED',
      });
    }
  }
  return out;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ().\-/]{6,25}$/;

/**
 * Validates the fields of one Party (documents are checked by `validateDocuments`).
 * @param p Form state of the Party.
 * @param index Party index (0 = Applicant, 1 = Co_Applicant).
 * @param out List that receives the errors.
 */
function validateParty(p: PartyFormState, index: number, out: FieldError[]): void {
  const push = (field: string, code: FieldErrorCode) => out.push({ partyIndex: index, field, code });
  if (!p.fullName || p.fullName.trim() === '') push('fullName', 'REQUIRED');
  if (!p.email || p.email.trim() === '') push('email', 'REQUIRED');
  else if (!EMAIL_RE.test(p.email.trim())) push('email', 'INVALID');
  if (!p.phone || p.phone.trim() === '') push('phone', 'REQUIRED');
  else if (!PHONE_RE.test(p.phone.trim()) || (p.phone.match(/[0-9]/g) ?? []).length < 6) {
    push('phone', 'INVALID');
  }
  const inc = p.declaredMonthlyIncomeChf;
  if (inc === null || inc === undefined || (typeof inc === 'number' && Number.isNaN(inc))) {
    push('declaredMonthlyIncomeChf', 'REQUIRED');
  } else if (typeof inc !== 'number' || !Number.isFinite(inc) || inc < 0) {
    push('declaredMonthlyIncomeChf', 'INVALID');
  }
}

/**
 * Decides whether the form can be submitted. Handles one or two Parties.
 * The furniture selection is ignored. Returns one reason per blocking field.
 * @param state Current form state.
 * @param cfg Site configuration with the Required_Documents.
 * @returns Whether the form can be submitted, and the blocking reasons.
 */
export function canSubmit(state: FormState, cfg: SiteConfig): { ok: boolean; reasons: FieldError[] } {
  const reasons: FieldError[] = [];
  const n = state.parties.length;
  if (n < 1 || n > 2) reasons.push({ field: 'parties', code: 'PARTY_COUNT' });
  if (!state.moveInDate || state.moveInDate.trim() === '') {
    reasons.push({ field: 'moveInDate', code: 'REQUIRED' });
  } else if (!cfg.moveInDates.includes(state.moveInDate.trim())) {
    reasons.push({ field: 'moveInDate', code: 'INVALID' });
  }
  const parties = state.parties.slice(0, 2);
  parties.forEach((p, i) => validateParty(p, i, reasons));
  reasons.push(...validateDocuments(parties, cfg));
  return { ok: reasons.length === 0, reasons };
}
