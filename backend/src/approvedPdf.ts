/**
 * Combined PDF of a positive application (the landlord accepts a single file).
 *
 * Merges every uploaded PDF of the submission in the configured order (régie form,
 * IDs, debt extracts, payslips; Applicant first) into one new document, and stores
 * it in the approved bucket as `<submissionId>.pdf`. The new document copies the
 * pages only: no metadata of the source files (titles, authors) is carried over.
 * Nothing is logged here; a failure throws and the caller decides what to do.
 */
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { PDFDocument } from '@cantoo/pdf-lib';
import { approvedPdfKey, mergedPdfKeys, type SiteConfig, type Submission } from '@appart/shared';

export interface ApprovedPdfDeps {
  readonly s3: S3Client;
  /** Bucket of the uploaded documents. */
  readonly bucket: string;
  /** Bucket of the combined PDFs of positive applications. */
  readonly approvedBucket: string;
  readonly config: Pick<SiteConfig, 'mergedPdfOrder'>;
}

/**
 * Builds and stores the combined PDF of a submission.
 * @param deps S3 client, both bucket names and the merge order.
 * @param sub The stored submission (id and documents).
 * @returns Where the combined PDF was stored.
 */
export async function storeApprovedPdf(
  deps: ApprovedPdfDeps,
  sub: Pick<Submission, 'id' | 'parties'>,
): Promise<{ bucket: string; key: string }> {
  const out = await PDFDocument.create();
  for (const key of mergedPdfKeys(sub, deps.config)) {
    const res = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: key }));
    if (!res.Body) throw new Error('EMPTY_BODY');
    // Encrypted or unreadable PDFs throw here; the application then goes to manual review.
    const src = await PDFDocument.load(await res.Body.transformToByteArray());
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page);
  }
  const key = approvedPdfKey(sub.id);
  await deps.s3.send(
    new PutObjectCommand({
      Bucket: deps.approvedBucket,
      Key: key,
      Body: await out.save(),
      ContentType: 'application/pdf',
    }),
  );
  return { bucket: deps.approvedBucket, key };
}
