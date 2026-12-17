import type { Lang } from './config.js';
import { combinedIncome } from './pricing.js';
import type { Decision, RejectReason, ScanResult } from './scan.js';

export type SubmissionStatus = 'AWAITING_UPLOAD' | 'RECEIVED' | 'REJECTED' | 'NEEDS_REVIEW' | 'PASSED';

export interface SubmissionParty {
  fullName: string;
  email: string;
  phone: string;
  declaredMonthlyIncomeChf: number;
  documents: { docId: string; s3Keys: string[]; contentTypes: string[]; sizes: number[] }[];
}

/** The part of the stored Submission record that the email builders need. */
export interface Submission {
  id: string;
  status: SubmissionStatus;
  lang: Lang;
  moveInDate: string;
  parties: SubmissionParty[];
  furniture: {
    items: { id: string; name: Record<Lang, string>; priceChf: number }[];
    totalChf: number;
  };
  scan?: ScanResult;
}

/** A time-limited presigned download link. Links are included as text, never as attachments. */
export interface DocumentLink {
  partyIndex: number;
  docId: string;
  /** Human-readable document label; falls back to docId. */
  label?: string;
  url: string;
}

/** What the tenant email is about. `received` is sent when a Submission is stored (before scanning). */
export type TenantEmailKind = 'received' | 'rejected' | 'needsReview' | 'passed';

/** An email to the Tenant. It has no recipient field: nothing is ever sent to an Applicant. */
export interface Email {
  subject: string;
  text: string;
  html: string;
}

export interface TenantEmailOptions {
  /** Which email to build. Defaults to the kind derived from the decision, or `received` without one. */
  kind?: TenantEmailKind;
  links?: DocumentLink[];
  incomeThresholdChf?: number;
  /** Where the combined PDF of a positive application is stored; shown in the `passed` email only. */
  approvedPdf?: { bucket: string; key: string };
}

type Dict = Record<string, string>;
const T: Record<Lang, Dict> = {
  fr: {
    subjReceived: 'Nouvelle candidature',
    subjRejected: 'Candidature rejetée',
    subjNeedsReview: 'Candidature à vérifier manuellement',
    subjPassed: 'Candidature prête à transmettre à la régie',
    introReceived: 'Une nouvelle candidature a été reçue.',
    introRejected: 'La candidature suivante a été rejetée automatiquement.',
    introNeedsReview: 'La candidature suivante nécessite une vérification manuelle.',
    introPassed: 'La candidature suivante a passé tous les contrôles et peut être transmise à la régie.',
    ref: 'Référence',
    moveIn: 'Date d\u2019emménagement souhaitée',
    party: 'Personne',
    applicant: 'Candidat',
    coApplicant: 'Co-candidat',
    name: 'Nom',
    email: 'E-mail',
    phone: 'Téléphone',
    declaredIncome: 'Revenu mensuel brut déclaré',
    extractedIncome: 'Revenu mensuel brut extrait',
    unknown: 'inconnu',
    discrepancy: 'Écart de plus de 10 % avec le revenu déclaré',
    combinedIncome: 'Revenu cumulé déclaré',
    combinedExtracted: 'Revenu cumulé extrait',
    threshold: 'Seuil de revenu',
    reasons: 'Motifs',
    furniture: 'Mobilier',
    furnitureNone: 'Aucun meuble sélectionné',
    furnitureTotal: 'Total mobilier',
    links: 'Liens de téléchargement (limités dans le temps)',
    approvedPdf: 'Dossier complet (un seul PDF)',
    approvedPdfHow: 'Console AWS > S3 > compartiment {bucket} > fichier {key}',
    noLinks: 'Aucun lien disponible',
    reasonIncome: 'Revenu insuffisant',
    reasonIncomeDetail: 'revenu cumulé',
    reasonMismatch: 'Document non conforme',
    reasonName: 'Nom sur le document différent de celui déclaré',
    reasonOld: 'Attestation de non-poursuites trop ancienne',
    reasonProsecutions: 'Poursuites enregistrées',
    scanSummary: 'Résumé de l\u2019analyse',
  },
  en: {
    subjReceived: 'New application',
    subjRejected: 'Application rejected',
    subjNeedsReview: 'Application needs manual review',
    subjPassed: 'Application ready to forward to the agency',
    introReceived: 'A new application has been received.',
    introRejected: 'The following application was rejected automatically.',
    introNeedsReview: 'The following application needs manual review.',
    introPassed: 'The following application passed all checks and is ready to forward to the agency.',
    ref: 'Reference',
    moveIn: 'Desired move-in date',
    party: 'Person',
    applicant: 'Applicant',
    coApplicant: 'Co-applicant',
    name: 'Name',
    email: 'Email',
    phone: 'Phone',
    declaredIncome: 'Declared gross monthly income',
    extractedIncome: 'Extracted gross monthly income',
    unknown: 'unknown',
    discrepancy: 'More than 10% difference from the declared income',
    combinedIncome: 'Declared combined income',
    combinedExtracted: 'Extracted combined income',
    threshold: 'Income threshold',
    reasons: 'Reasons',
    furniture: 'Furniture',
    furnitureNone: 'No furniture selected',
    furnitureTotal: 'Furniture total',
    links: 'Download links (time-limited)',
    approvedPdf: 'Complete application file (single PDF)',
    approvedPdfHow: 'AWS console > S3 > bucket {bucket} > file {key}',
    noLinks: 'No links available',
    reasonIncome: 'Income below threshold',
    reasonIncomeDetail: 'combined income',
    reasonMismatch: 'Document does not match its declared type',
    reasonName: 'Name on the document differs from the declared name',
    reasonOld: 'Non-prosecution certificate too old',
    reasonProsecutions: 'Prosecutions recorded',
    scanSummary: 'Scan summary',
  },
};

/**
 * Escapes the characters that are special in HTML.
 * @param s Text to escape.
 * @returns The escaped text.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const chf = (n: number): string => `CHF ${Number.isInteger(n) ? n : n.toFixed(2)}`;

interface Block {
  heading?: string;
  lines: string[];
}

/**
 * Renders an email as plain text and HTML.
 * @param title Email title.
 * @param intro Introductory paragraph.
 * @param blocks Sections with an optional heading and lines.
 * @returns The text and HTML bodies.
 */
function render(title: string, intro: string, blocks: Block[]): { text: string; html: string } {
  const text = [
    intro,
    ...blocks.map((b) =>
      [b.heading ? `\n${b.heading}` : '', ...b.lines.map((l) => (b.heading ? `- ${l}` : l))].filter(Boolean).join('\n'),
    ),
  ].join('\n');
  const html =
    `<html><body><h2>${escapeHtml(title)}</h2><p>${escapeHtml(intro)}</p>` +
    blocks
      .map(
        (b) =>
          (b.heading ? `<h3>${escapeHtml(b.heading)}</h3>` : '') +
          `<ul>${b.lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
      )
      .join('') +
    '</body></html>';
  return { text, html };
}

/**
 * Maps a decision to the kind of Tenant email.
 * @param d Decision, or undefined when no scan has run.
 * @returns The Tenant email kind.
 */
function kindFromDecision(d: Decision | undefined): TenantEmailKind {
  if (!d) return 'received';
  if (d.status === 'REJECTED') return 'rejected';
  if (d.status === 'NEEDS_REVIEW') return 'needsReview';
  return 'passed';
}

/**
 * Formats one rejection reason as a line of text.
 * @param t Dictionary for the email language.
 * @param s Submission the reason belongs to.
 * @param r Rejection reason.
 * @returns The reason as a sentence.
 */
function reasonLine(t: Dict, s: Submission, r: RejectReason): string {
  const who = (i: number): string => s.parties[i]?.fullName ?? `#${i + 1}`;
  switch (r.code) {
    case 'INCOME_BELOW_THRESHOLD':
      return `${t['reasonIncome']} (${t['reasonIncomeDetail']} ${chf(r.combinedIncome)} < ${chf(r.threshold)})`;
    case 'DOCUMENT_MISMATCH':
      return `${t['reasonMismatch']}: ${r.docId} (${who(r.partyIndex)})`;
    case 'NAME_MISMATCH':
      return `${t['reasonName']}: ${r.docId} (${who(r.partyIndex)})`;
    case 'CERTIFICATE_TOO_OLD':
      return `${t['reasonOld']}: ${who(r.partyIndex)} (${r.issueDate})`;
    case 'PROSECUTIONS_RECORDED':
      return `${t['reasonProsecutions']}: ${who(r.partyIndex)}`;
  }
}

/**
 * Builds the email sent to the Tenant, in `lang` (the Tenant's configured language).
 * @param s Submission to report on.
 * @param d Decision, or undefined when no scan has run.
 * @param lang Language of the email.
 * @param opts Optional email settings.
 * @returns The email to send to the Tenant.
 */
export function buildTenantEmail(
  s: Submission,
  d: Decision | undefined,
  lang: Lang,
  opts: TenantEmailOptions = {},
): Email {
  const t = T[lang];
  const kind = opts.kind ?? kindFromDecision(d);
  const subjKey = {
    received: 'subjReceived',
    rejected: 'subjRejected',
    needsReview: 'subjNeedsReview',
    passed: 'subjPassed',
  }[kind];
  const introKey = {
    received: 'introReceived',
    rejected: 'introRejected',
    needsReview: 'introNeedsReview',
    passed: 'introPassed',
  }[kind];

  const blocks: Block[] = [{ lines: [`${t['ref']}: ${s.id}`, `${t['moveIn']}: ${s.moveInDate}`] }];

  s.parties.forEach((p, i) => {
    const lines = [
      `${t['name']}: ${p.fullName}`,
      `${t['email']}: ${p.email}`,
      `${t['phone']}: ${p.phone}`,
      `${t['declaredIncome']}: ${chf(p.declaredMonthlyIncomeChf)}`,
    ];
    const scan = s.scan?.parties.find((x) => x.partyIndex === i);
    if (scan && kind !== 'received') {
      lines.push(
        `${t['extractedIncome']}: ${scan.monthlyGrossIncomeChf === null ? t['unknown'] : chf(scan.monthlyGrossIncomeChf)}`,
      );
      if (scan.incomeDiscrepancyFlag) lines.push(t['discrepancy'] as string);
    }
    blocks.push({ heading: `${t['party']} ${i + 1} (${i === 0 ? t['applicant'] : t['coApplicant']})`, lines });
  });

  const incomeLines = [
    `${t['combinedIncome']}: ${chf(combinedIncome(s.parties.map((p) => p.declaredMonthlyIncomeChf)))}`,
  ];
  if (s.scan && kind !== 'received') {
    const extracted = s.scan.parties.map((x) => x.monthlyGrossIncomeChf);
    incomeLines.push(
      `${t['combinedExtracted']}: ${extracted.some((x) => x === null) ? t['unknown'] : chf(combinedIncome(extracted as number[]))}`,
    );
  }
  if (opts.incomeThresholdChf !== undefined) incomeLines.push(`${t['threshold']}: ${chf(opts.incomeThresholdChf)}`);
  blocks.push({ lines: incomeLines });

  if (d && d.status === 'REJECTED') {
    blocks.push({ heading: t['reasons'] as string, lines: d.reasons.map((r) => reasonLine(t, s, r)) });
  } else if (d && d.status === 'NEEDS_REVIEW') {
    blocks.push({ heading: t['reasons'] as string, lines: d.reasons });
  }
  if (s.scan && kind !== 'received' && s.scan.reasonText) {
    blocks.push({ heading: t['scanSummary'] as string, lines: [s.scan.reasonText] });
  }

  blocks.push({
    heading: t['furniture'] as string,
    lines: [
      ...(s.furniture.items.length === 0
        ? [t['furnitureNone'] as string]
        : s.furniture.items.map((f) => `${f.name[lang]}: ${chf(f.priceChf)}`)),
      `${t['furnitureTotal']}: ${chf(s.furniture.totalChf)}`,
    ],
  });

  if (kind === 'passed' && opts.approvedPdf) {
    const { bucket, key } = opts.approvedPdf;
    blocks.push({
      heading: t['approvedPdf'] as string,
      lines: [
        `${t['ref']}: ${s.id}`,
        `s3://${bucket}/${key}`,
        (t['approvedPdfHow'] as string).replace('{bucket}', bucket).replace('{key}', key),
      ],
    });
  }
  const links = opts.links ?? [];
  blocks.push({
    heading: t['links'] as string,
    lines:
      links.length === 0
        ? [t['noLinks'] as string]
        : links.map(
            (l) => `${s.parties[l.partyIndex]?.fullName ?? `#${l.partyIndex + 1}`} / ${l.label ?? l.docId}: ${l.url}`,
          ),
  });

  const subject = t[subjKey] as string;
  return { subject, ...render(subject, t[introKey] as string, blocks) };
}
