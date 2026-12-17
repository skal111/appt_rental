import { incomeThreshold, type SiteConfig } from './config.js';
import { bestNameCheck, nameMatch, worstNameCheck, type NameCheck } from './names.js';
import { incomeDiscrepancy } from './pricing.js';
import { isPayslipSpec, PAYSLIP_FILE_COUNT } from './validation.js';

export type Confidence = 'high' | 'medium' | 'low';

/** Stored verdict for one document. Holds no name read on the document. */
export interface DocumentScan {
  docId: string;
  detectedType: string;
  matchesDeclaredType: boolean;
  confidence: Confidence;
  /** Whether the name(s) on the document are those of the person who submitted it (decided in code). */
  nameCheck: NameCheck;
}

export interface PartyScan {
  partyIndex: 0 | 1;
  documents: DocumentScan[];
  monthlyGrossIncomeChf: number | null;
  incomeConfidence: Confidence;
  certificateIssueDate: string | null;
  certificateShowsProsecutions: boolean | null;
  certificateConfidence: Confidence;
  incomeDiscrepancyFlag: boolean;
}

export interface ScanResult {
  parties: PartyScan[];
  reasonText: string;
}

/**
 * What the model returns for one document: the facts plus the names printed on it.
 * The names only live in Lambda memory: `finalizePartyScan` turns them into a
 * `nameCheck` verdict and drops them, so they are never stored or logged.
 */
export interface RawDocumentScan extends Omit<DocumentScan, 'nameCheck'> {
  names: string[];
  nameConfidence: Confidence;
}

/** One payslip as read by the model: the employee name and the gross pay of that month. */
export interface RawPayslip {
  name: string | null;
  grossChf: number | null;
  confidence: Confidence;
}

/** What the model returns for one Party. The income is computed in code from `payslips`. */
export interface RawPartyScan {
  partyIndex: 0 | 1;
  documents: RawDocumentScan[];
  payslips: RawPayslip[];
  certificateIssueDate: string | null;
  certificateShowsProsecutions: boolean | null;
  certificateConfidence: Confidence;
}

export interface RawScanResult {
  parties: RawPartyScan[];
  reasonText: string;
}

/** What the Party declared on the form, against which its documents are checked. */
export interface PartyClaims {
  /** Declared full name of this Party. */
  fullName: string;
  /** Declared names of every Party; the household documents (régie form) must carry all of them. */
  householdNames: string[];
  declaredMonthlyIncomeChf: number;
  /** Number of payslip files this Party uploaded; 0 for a person without income. */
  payslipFiles: number;
}

export interface ParseError {
  error: 'PARSE_ERROR';
  message: string;
}

export type RejectReason =
  | { code: 'INCOME_BELOW_THRESHOLD'; combinedIncome: number; threshold: number }
  | { code: 'DOCUMENT_MISMATCH'; partyIndex: number; docId: string }
  | { code: 'NAME_MISMATCH'; partyIndex: number; docId: string }
  | { code: 'CERTIFICATE_TOO_OLD'; partyIndex: number; issueDate: string }
  | { code: 'PROSECUTIONS_RECORDED'; partyIndex: number };

export type Decision =
  | { status: 'REJECTED'; reasons: RejectReason[] }
  | { status: 'NEEDS_REVIEW'; reasons: string[] }
  | { status: 'PASSED' };

const CONFIDENCES: readonly string[] = ['high', 'medium', 'low'];

/**
 * Type guard for a plain object (not null, not an array).
 * @param v Value to test.
 * @returns True when the value is a plain object.
 */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Type guard for a confidence level.
 * @param v Value to test.
 * @returns True when the value is a valid confidence.
 */
function isConfidence(v: unknown): v is Confidence {
  return typeof v === 'string' && CONFIDENCES.includes(v);
}

/**
 * Strict ISO calendar date (YYYY-MM-DD) that exists.
 * @param s Date string to parse.
 * @returns Year, month and day, or null when the date is invalid.
 */
function parseIsoDate(s: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { y, m, d };
}

/**
 * Parses one document entry of the model output.
 * @param v Untrusted value from the model JSON.
 * @returns The document scan, or null when malformed.
 */
function parseDocument(v: unknown): RawDocumentScan | null {
  if (!isRecord(v)) return null;
  if (typeof v['docId'] !== 'string' || typeof v['detectedType'] !== 'string') return null;
  if (typeof v['matchesDeclaredType'] !== 'boolean' || !isConfidence(v['confidence'])) return null;
  const names = v['names'];
  if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) return null;
  if (!isConfidence(v['nameConfidence'])) return null;
  return {
    docId: v['docId'],
    detectedType: v['detectedType'],
    matchesDeclaredType: v['matchesDeclaredType'],
    confidence: v['confidence'],
    names: names as string[],
    nameConfidence: v['nameConfidence'],
  };
}

/**
 * Parses one payslip entry of the model output.
 * @param v Untrusted value from the model JSON.
 * @returns The payslip, or null when malformed.
 */
function parsePayslip(v: unknown): RawPayslip | null {
  if (!isRecord(v)) return null;
  const name = v['name'];
  if (name !== null && typeof name !== 'string') return null;
  const gross = v['grossChf'];
  if (gross !== null && (typeof gross !== 'number' || !Number.isFinite(gross) || gross < 0)) return null;
  if (!isConfidence(v['confidence'])) return null;
  return { name, grossChf: gross, confidence: v['confidence'] };
}

/**
 * Parses one Party entry of the model output.
 * @param v Untrusted value from the model JSON.
 * @returns The Party scan, or null when malformed.
 */
function parseParty(v: unknown): RawPartyScan | null {
  if (!isRecord(v)) return null;
  const idx = v['partyIndex'];
  if (idx !== 0 && idx !== 1) return null;
  if (!Array.isArray(v['documents']) || !Array.isArray(v['payslips'])) return null;
  const documents: RawDocumentScan[] = [];
  for (const d of v['documents']) {
    const doc = parseDocument(d);
    if (!doc) return null;
    documents.push(doc);
  }
  const payslips: RawPayslip[] = [];
  for (const x of v['payslips']) {
    const slip = parsePayslip(x);
    if (!slip) return null;
    payslips.push(slip);
  }
  const date = v['certificateIssueDate'];
  if (date !== null && (typeof date !== 'string' || parseIsoDate(date) === null)) return null;
  const pros = v['certificateShowsProsecutions'];
  if (pros !== null && typeof pros !== 'boolean') return null;
  if (!isConfidence(v['certificateConfidence'])) return null;
  return {
    partyIndex: idx,
    documents,
    payslips,
    certificateIssueDate: date,
    certificateShowsProsecutions: pros,
    certificateConfidence: v['certificateConfidence'],
  };
}

/**
 * Parses the model's JSON output. Never throws.
 * @param modelText Raw text returned by the model.
 * @returns The parsed scan result, or a parse error.
 */
export function parseScanResult(modelText: string): RawScanResult | ParseError {
  const fail = (message: string): ParseError => ({ error: 'PARSE_ERROR', message });
  let raw: unknown;
  try {
    raw = JSON.parse(modelText);
  } catch {
    return fail('Not valid JSON');
  }
  if (!isRecord(raw)) return fail('Result is not an object');
  const partiesRaw = raw['parties'];
  if (!Array.isArray(partiesRaw) || partiesRaw.length < 1 || partiesRaw.length > 2) {
    return fail('"parties" must have one or two entries');
  }
  const parties: RawPartyScan[] = [];
  for (const p of partiesRaw) {
    const party = parseParty(p);
    if (!party) return fail('Invalid party entry');
    parties.push(party);
  }
  if (typeof raw['reasonText'] !== 'string') return fail('"reasonText" must be a string');
  return { parties, reasonText: raw['reasonText'] };
}

/**
 * A name verdict is only a `mismatch` when the name was read clearly; otherwise it is `unknown`.
 * @param check Verdict of the comparison.
 * @param confidence How clearly the model read the name.
 * @returns The verdict to keep.
 */
function trusted(check: NameCheck, confidence: Confidence): NameCheck {
  return check === 'mismatch' && confidence !== 'high' ? 'unknown' : check;
}

/**
 * Turns the model output for one Party into the stored scan. Code, not the model, decides:
 * - every name read on a document is compared with what was declared (`nameMatch`): the
 *   payslips and the per-person documents with this Party's name, the household régie form
 *   with every declared name;
 * - the monthly income is the average gross pay of the individual payslips, trusted only
 *   when exactly three payslips were read clearly; a person without income and without
 *   payslips counts as a certain 0.
 * The names read on the documents are dropped here: the result holds verdicts only.
 * @param raw Model output for the Party.
 * @param claims What the Party declared on the form.
 * @param cfg Site configuration with the Required_Documents and their scope.
 * @returns The stored scan of the Party.
 */
export function finalizePartyScan(
  raw: RawPartyScan,
  claims: PartyClaims,
  cfg: Pick<SiteConfig, 'requiredDocuments'>,
): PartyScan {
  const specs = new Map(cfg.requiredDocuments.map((d) => [d.id, d]));
  const documents: DocumentScan[] = raw.documents.map((d) => {
    const spec = specs.get(d.docId);
    let nameCheck: NameCheck;
    if (spec && isPayslipSpec(spec)) {
      nameCheck = worstNameCheck(
        raw.payslips.map((p) =>
          trusted(p.name === null ? 'unknown' : nameMatch(claims.fullName, p.name), p.confidence),
        ),
      );
    } else if (spec?.scope === 'household') {
      nameCheck = worstNameCheck(
        claims.householdNames.map((n) => trusted(bestNameCheck(n, d.names), d.nameConfidence)),
      );
    } else {
      nameCheck = trusted(bestNameCheck(claims.fullName, d.names), d.nameConfidence);
    }
    return {
      docId: d.docId,
      detectedType: d.detectedType,
      matchesDeclaredType: d.matchesDeclaredType,
      confidence: d.confidence,
      nameCheck,
    };
  });

  let income: number | null;
  let incomeConfidence: Confidence;
  if (claims.payslipFiles === 0 && claims.declaredMonthlyIncomeChf === 0) {
    income = 0;
    incomeConfidence = 'high';
  } else {
    const amounts = raw.payslips.flatMap((p) => (p.grossChf === null ? [] : [p.grossChf]));
    income = amounts.length > 0 ? Math.round((sum(amounts) / amounts.length) * 100) / 100 : null;
    const clear =
      raw.payslips.length === PAYSLIP_FILE_COUNT &&
      amounts.length === PAYSLIP_FILE_COUNT &&
      raw.payslips.every((p) => p.confidence === 'high');
    incomeConfidence = clear ? 'high' : amounts.length > 0 ? 'medium' : 'low';
  }

  return {
    partyIndex: raw.partyIndex,
    documents,
    monthlyGrossIncomeChf: income,
    incomeConfidence,
    certificateIssueDate: raw.certificateIssueDate,
    certificateShowsProsecutions: raw.certificateShowsProsecutions,
    certificateConfidence: raw.certificateConfidence,
    incomeDiscrepancyFlag: income !== null && incomeDiscrepancy(claims.declaredMonthlyIncomeChf, income),
  };
}

/**
 * True if the certificate is dated more than three calendar months before `now` (UTC dates).
 * @param issueDate Certificate issue date, YYYY-MM-DD.
 * @param now Current time.
 * @returns True when the certificate is too old.
 */
export function certificateTooOld(issueDate: string, now: Date): boolean {
  const d = parseIsoDate(issueDate);
  if (!d) return false;
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth() + 1 - 3;
  if (m < 1) {
    m += 12;
    y -= 1;
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cutoff = Date.UTC(y, m - 1, Math.min(now.getUTCDate(), lastDay));
  return Date.UTC(d.y, d.m - 1, d.d) < cutoff;
}

/**
 * Sums numbers.
 * @param xs Numbers to add.
 * @returns The total.
 */
function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

/**
 * Applies the deterministic decision rule. The furniture selection is not an input.
 * @param r Scan result extracted by the model.
 * @param cfg Site configuration with the income threshold inputs.
 * @param now Current time.
 * @returns The decision with its status and reasons.
 */
export function decide(
  r: ScanResult,
  cfg: Pick<SiteConfig, 'incomeMultiplier' | 'rentChf' | 'chargesChf'>,
  now: Date,
): Decision {
  const rejects: RejectReason[] = [];
  const review: string[] = [];
  const threshold = incomeThreshold(cfg);

  for (const p of r.parties) {
    const who = `Party ${p.partyIndex}`;
    for (const doc of p.documents) {
      if (doc.confidence !== 'high') {
        review.push(`${who}: document ${doc.docId} verdict is not high confidence`);
      } else if (!doc.matchesDeclaredType) {
        rejects.push({ code: 'DOCUMENT_MISMATCH', partyIndex: p.partyIndex, docId: doc.docId });
      }
      // A clearly read name of somebody else rejects; an unclear or partial name needs a human.
      if (doc.nameCheck === 'mismatch') {
        rejects.push({ code: 'NAME_MISMATCH', partyIndex: p.partyIndex, docId: doc.docId });
      } else if (doc.nameCheck !== 'match') {
        review.push(`${who}: the name on document ${doc.docId} could not be matched with certainty`);
      }
    }

    if (p.certificateConfidence !== 'high') {
      review.push(`${who}: certificate verdict is not high confidence`);
    } else {
      if (p.certificateIssueDate === null) {
        review.push(`${who}: certificate date is missing`);
      } else if (certificateTooOld(p.certificateIssueDate, now)) {
        rejects.push({
          code: 'CERTIFICATE_TOO_OLD',
          partyIndex: p.partyIndex,
          issueDate: p.certificateIssueDate,
        });
      }
      if (p.certificateShowsProsecutions === null) {
        review.push(`${who}: prosecutions could not be determined`);
      } else if (p.certificateShowsProsecutions) {
        rejects.push({ code: 'PROSECUTIONS_RECORDED', partyIndex: p.partyIndex });
      }
    }
  }

  const certain: number[] = [];
  let allCertain = true;
  for (const p of r.parties) {
    if (p.monthlyGrossIncomeChf !== null && p.incomeConfidence === 'high') {
      certain.push(p.monthlyGrossIncomeChf);
    } else {
      allCertain = false;
    }
  }
  const certainSum = sum(certain);
  if (allCertain) {
    if (certainSum < threshold) {
      rejects.push({ code: 'INCOME_BELOW_THRESHOLD', combinedIncome: certainSum, threshold });
    }
  } else if (certainSum < threshold) {
    review.push('Income could not be determined with high confidence for every Party');
  }

  if (rejects.length > 0) return { status: 'REJECTED', reasons: rejects };
  if (review.length > 0) return { status: 'NEEDS_REVIEW', reasons: review };
  return { status: 'PASSED' };
}
