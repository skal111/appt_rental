import type { SiteConfig } from './config.js';
import type { Submission } from './emails.js';

/**
 * Key of the combined PDF of a positive application in the approved bucket: the
 * submission id, so it links back to the DynamoDB record and the `{id}/` documents folder.
 * @param submissionId The submission ULID.
 * @returns The object key, `<id>.pdf`.
 */
export function approvedPdfKey(submissionId: string): string {
  return `${submissionId}.pdf`;
}

/**
 * S3 keys of every uploaded file, in the order of the combined PDF: grouped by document
 * type in `mergedPdfOrder` (régie form, IDs, debt extracts, payslips), Applicant before
 * Co_Applicant within a type, files in upload order.
 * @param s The stored submission.
 * @param cfg Site configuration with the merge order.
 * @returns The keys to merge, each file once.
 */
export function mergedPdfKeys(s: Pick<Submission, 'parties'>, cfg: Pick<SiteConfig, 'mergedPdfOrder'>): string[] {
  return cfg.mergedPdfOrder.flatMap((docId) =>
    s.parties.flatMap((p) => p.documents.filter((d) => d.docId === docId).flatMap((d) => d.s3Keys)),
  );
}
