import type { Lang, SiteConfig } from './config.js';
import { validateDocuments, type DocumentHolder, type FieldError, type FieldErrorCode } from './validation.js';

/** Maximum total size of all files of one submission: 50 MB. */
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export type PayloadErrorCode =
  FieldErrorCode | 'UNKNOWN_DOCUMENT' | 'UNKNOWN_FURNITURE' | 'DUPLICATE_FURNITURE' | 'TOTAL_TOO_LARGE' | 'MALFORMED';

/**
 * One validation problem. `partyIndex` (0 = Applicant, 1 = Co_Applicant) is set for
 * Party-level items; `field` names the missing or invalid item (field name,
 * Required_Document id, or furniture id for furniture errors).
 */
export interface PayloadError extends Omit<FieldError, 'code'> {
  code: PayloadErrorCode;
}

export interface PayloadFile {
  docId: string;
  name: string;
  type: string;
  size: number;
}

export interface ValidParty {
  fullName: string;
  email: string;
  phone: string;
  declaredMonthlyIncomeChf: number;
  files: PayloadFile[];
}

/** Sanitized payload: only known fields, no client-supplied prices or totals. */
export interface ValidSubmission {
  moveInDate: string;
  lang: Lang;
  parties: ValidParty[];
  furnitureIds: string[];
}

export type PayloadResult = { ok: true; value: ValidSubmission } | { ok: false; errors: PayloadError[] };

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ().\-/]{6,25}$/;
const blank = (v: unknown): boolean => typeof v !== 'string' || v.trim() === '';

/**
 * Server-side validation of the `POST /submissions` payload. Checks fields, the
 * Required_Documents with the same rule as the browser (`validateDocuments`),
 * Co_Applicant completeness and furniture ids against the catalog. Never throws.
 * @param p Untrusted request body.
 * @param cfg Site configuration with the required documents and furniture catalog.
 * @returns The sanitized submission, or the list of errors.
 */
export function validateSubmissionPayload(p: unknown, cfg: SiteConfig): PayloadResult {
  const errors: PayloadError[] = [];
  if (!isRec(p)) {
    return { ok: false, errors: [{ field: 'payload', code: 'MALFORMED' }] };
  }
  const top = (field: string, code: PayloadErrorCode) => errors.push({ field, code });

  if (blank(p.moveInDate)) top('moveInDate', 'REQUIRED');
  else if (!cfg.moveInDates.includes((p.moveInDate as string).trim())) top('moveInDate', 'INVALID');
  if (p.lang !== 'fr' && p.lang !== 'en') top('lang', 'INVALID');

  // Parties
  const rawParties = Array.isArray(p.parties) ? p.parties : null;
  if (!rawParties || rawParties.length < 1 || rawParties.length > 2) top('parties', 'PARTY_COUNT');
  const parties: ValidParty[] = [];
  const holders: DocumentHolder[] = [];
  let totalBytes = 0;
  (rawParties ?? []).slice(0, 2).forEach((rp, i) => {
    const push = (field: string, code: PayloadErrorCode) => errors.push({ partyIndex: i, field, code });
    if (!isRec(rp)) {
      push('party', 'MALFORMED');
      holders.push({ declaredMonthlyIncomeChf: 0, files: {} }); // keeps party indexes aligned
      return;
    }
    if (blank(rp.fullName)) push('fullName', 'REQUIRED');
    if (blank(rp.email)) push('email', 'REQUIRED');
    else if (!EMAIL_RE.test((rp.email as string).trim())) push('email', 'INVALID');
    if (blank(rp.phone)) push('phone', 'REQUIRED');
    else {
      const ph = (rp.phone as string).trim();
      if (!PHONE_RE.test(ph) || (ph.match(/[0-9]/g) ?? []).length < 6) push('phone', 'INVALID');
    }
    const inc = rp.declaredMonthlyIncomeChf;
    if (inc === null || inc === undefined) push('declaredMonthlyIncomeChf', 'REQUIRED');
    else if (typeof inc !== 'number' || !Number.isFinite(inc) || inc < 0) {
      push('declaredMonthlyIncomeChf', 'INVALID');
    }

    // Files grouped per Required_Document
    const byDoc = new Map<string, PayloadFile[]>();
    const rawFiles = Array.isArray(rp.files) ? rp.files : [];
    if (rp.files !== undefined && !Array.isArray(rp.files)) push('files', 'MALFORMED');
    const files: PayloadFile[] = [];
    for (const rf of rawFiles) {
      if (!isRec(rf) || typeof rf.docId !== 'string' || typeof rf.type !== 'string' || typeof rf.size !== 'number') {
        push('files', 'MALFORMED');
        continue;
      }
      const f: PayloadFile = {
        docId: rf.docId,
        name: typeof rf.name === 'string' ? rf.name : '',
        type: rf.type,
        size: rf.size,
      };
      const spec = cfg.requiredDocuments.find((d) => d.id === f.docId);
      // Household documents (the régie form) are accepted from the Applicant only.
      if (!spec || (spec.scope === 'household' && i > 0)) {
        push(f.docId, 'UNKNOWN_DOCUMENT');
        continue;
      }
      byDoc.set(f.docId, [...(byDoc.get(f.docId) ?? []), f]);
      files.push(f);
      if (Number.isFinite(f.size) && f.size > 0) totalBytes += f.size;
    }
    for (const [docId, list] of byDoc) {
      // Zero-byte files are only detectable on the server (the browser sends real files).
      if (list.some((x) => x.size === 0)) push(docId, 'INVALID');
    }
    holders.push({
      declaredMonthlyIncomeChf: typeof inc === 'number' ? inc : 0,
      files: Object.fromEntries(byDoc),
    });
    parties.push({
      fullName: typeof rp.fullName === 'string' ? rp.fullName.trim() : '',
      email: typeof rp.email === 'string' ? rp.email.trim() : '',
      phone: typeof rp.phone === 'string' ? rp.phone.trim() : '',
      declaredMonthlyIncomeChf: typeof inc === 'number' ? inc : 0,
      files,
    });
  });
  if (rawParties && rawParties.length >= 1 && rawParties.length <= 2) {
    errors.push(...validateDocuments(holders, cfg));
  }
  if (totalBytes > MAX_TOTAL_BYTES) top('files', 'TOTAL_TOO_LARGE');

  // Furniture ids against the server catalog
  const furnitureIds: string[] = [];
  if (p.furnitureIds !== undefined && !Array.isArray(p.furnitureIds)) {
    top('furnitureIds', 'MALFORMED');
  } else {
    const known = new Set(cfg.furnitureCatalog.map((f) => f.id));
    const seen = new Set<string>();
    for (const id of (p.furnitureIds as unknown[] | undefined) ?? []) {
      if (typeof id !== 'string' || !known.has(id)) {
        top(typeof id === 'string' ? id : 'furnitureIds', 'UNKNOWN_FURNITURE');
      } else if (seen.has(id)) {
        top(id, 'DUPLICATE_FURNITURE');
      } else {
        seen.add(id);
        furnitureIds.push(id);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      moveInDate: (p.moveInDate as string).trim(),
      lang: p.lang as Lang,
      parties,
      furnitureIds,
    },
  };
}
