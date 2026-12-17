/**
 * completeSubmission (Requirements 4.5, 5.2, 5.3, 11.9).
 *
 * `POST /submissions/{id}/complete`: does not trust the browser. It reads the
 * record, runs `HeadObject` for every expected key of every Party and checks
 * existence, size, and content type. Problem files yield a 409 listing them
 * (as `p{party}/{docId}/{n}` references) and invalid objects are deleted so the
 * browser can upload them again. When everything is in place the status moves
 * AWAITING_UPLOAD -> RECEIVED with a conditional update, the Tenant email with
 * presigned download links (7 days, no attachments) is sent, and the scan
 * message is enqueued. A repeated call finds a status other than
 * AWAITING_UPLOAD and returns 200 without a second email or scan message.
 *
 * Logs carry only ids, statuses, and error codes.
 */
import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { SESv2Client } from '@aws-sdk/client-sesv2';
import { SendMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { buildTenantEmail, incomeThreshold, type DocumentLink, type SiteConfig, type Submission } from '@appart/shared';
import { SubmissionNotFoundError, type HttpEvent, type HttpResponse } from './createSubmission.js';
import { sendEmail, type SendEmailDeps } from './email.js';
import { createLogger, type Logger } from './logger.js';
import { DOWNLOAD_LINK_SECONDS } from './scanSubmission.js';

export interface CompleteSubmissionDeps {
  readonly s3: S3Client;
  readonly ddb: DynamoDBClient;
  readonly sqs: SQSClient;
  readonly ses: SESv2Client;
  readonly bucket: string;
  readonly table: string;
  /** Scan queue URL. */
  readonly scanQueueUrl: string;
  readonly dlqUrl: string;
  /** Verified SES sender address. */
  readonly from: string;
  readonly config: SiteConfig;
  readonly logger?: Logger;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type FileProblemReason = 'MISSING' | 'SIZE_MISMATCH' | 'TYPE_MISMATCH';

export interface FileProblem {
  /** `p{party}/{docId}/{n}`, same format as the upload references. */
  readonly fileRef: string;
  readonly reason: FileProblemReason;
}

export type CompleteResult =
  { readonly outcome: 'COMPLETED' } | { readonly outcome: 'ALREADY_COMPLETED'; readonly status: string };

export class IncompleteUploadError extends Error {
  readonly problems: FileProblem[];
  constructor(problems: FileProblem[]) {
    super('INCOMPLETE_UPLOAD');
    this.name = 'IncompleteUploadError';
    this.problems = problems;
  }
}

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const safeCode = (err: unknown, fallback: string): string =>
  err instanceof Error && CODE_PATTERN.test(err.name) ? err.name : fallback;

type StoredSubmission = Submission & {
  id: string;
  parties: (Submission['parties'][number] & { documents: { sizes: number[] }[] })[];
};

/**
 * Tells whether an S3 error means the object does not exist.
 * @param err The error thrown by the S3 client.
 * @returns True for a NotFound or NoSuchKey error.
 */
function isMissing(err: unknown): boolean {
  const name = err instanceof Error ? err.name : '';
  return name === 'NotFound' || name === 'NoSuchKey';
}

/**
 * Checks every expected object; deletes the ones that exist but are invalid.
 * @param deps AWS clients, bucket name and site configuration.
 * @param sub The stored submission whose expected objects are checked.
 * @returns The problems found, empty when every object is valid.
 */
async function verifyObjects(deps: CompleteSubmissionDeps, sub: StoredSubmission): Promise<FileProblem[]> {
  const problems: FileProblem[] = [];
  for (const [partyIndex, party] of sub.parties.entries()) {
    for (const doc of party.documents) {
      for (const [n, key] of doc.s3Keys.entries()) {
        const fileRef = `p${partyIndex}/${doc.docId}/${n}`;
        let head;
        try {
          head = await deps.s3.send(new HeadObjectCommand({ Bucket: deps.bucket, Key: key }));
        } catch (err) {
          if (isMissing(err)) {
            problems.push({ fileRef, reason: 'MISSING' });
            continue;
          }
          throw err;
        }
        let reason: FileProblemReason | undefined;
        if (head.ContentLength !== doc.sizes[n]) reason = 'SIZE_MISMATCH';
        else if (head.ContentType !== doc.contentTypes[n]) reason = 'TYPE_MISMATCH';
        if (reason) {
          problems.push({ fileRef, reason });
          await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: key }));
        }
      }
    }
  }
  return problems;
}

/**
 * Builds presigned download links for every uploaded document of the submission.
 * @param deps AWS clients, bucket name and site configuration.
 * @param sub The stored submission whose documents are linked.
 * @returns One link per file, labelled in the Tenant language.
 */
async function buildLinks(deps: CompleteSubmissionDeps, sub: StoredSubmission): Promise<DocumentLink[]> {
  const links: DocumentLink[] = [];
  const labels = new Map(deps.config.requiredDocuments.map((d) => [d.id, d.label[deps.config.tenantLang]]));
  for (const [partyIndex, party] of sub.parties.entries()) {
    for (const doc of party.documents) {
      for (const [n, key] of doc.s3Keys.entries()) {
        const url = await getSignedUrl(deps.s3, new GetObjectCommand({ Bucket: deps.bucket, Key: key }), {
          expiresIn: DOWNLOAD_LINK_SECONDS,
        });
        const base = labels.get(doc.docId) ?? doc.docId;
        links.push({
          partyIndex,
          docId: doc.docId,
          label: doc.s3Keys.length > 1 ? `${base} ${n + 1}` : base,
          url,
        });
      }
    }
  }
  return links;
}

/**
 * Verifies the uploads of a submission and moves it from AWAITING_UPLOAD to RECEIVED.
 * @param deps AWS clients, table, bucket and queue names, and site configuration.
 * @param submissionId The submission ULID taken from the request path.
 * @returns COMPLETED, or ALREADY_COMPLETED with the current status when the call was repeated.
 */
export async function completeSubmission(deps: CompleteSubmissionDeps, submissionId: string): Promise<CompleteResult> {
  const logger = deps.logger ?? createLogger();
  if (!ULID_PATTERN.test(submissionId)) throw new SubmissionNotFoundError();
  const got = await deps.ddb.send(
    new GetItemCommand({ TableName: deps.table, Key: { id: { S: submissionId } }, ConsistentRead: true }),
  );
  if (!got.Item) throw new SubmissionNotFoundError();
  const sub = unmarshall(got.Item) as StoredSubmission;

  if (sub.status !== 'AWAITING_UPLOAD') {
    logger.info('complete.repeated', { submissionId, status: sub.status });
    return { outcome: 'ALREADY_COMPLETED', status: sub.status };
  }

  const problems = await verifyObjects(deps, sub);
  if (problems.length > 0) {
    logger.warn('complete.incomplete', { submissionId, errorCode: 'INCOMPLETE_UPLOAD' });
    throw new IncompleteUploadError(problems);
  }

  try {
    await deps.ddb.send(
      new UpdateItemCommand({
        TableName: deps.table,
        Key: { id: { S: submissionId } },
        UpdateExpression: 'SET #s = :received',
        ConditionExpression: '#s = :awaiting',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':received': { S: 'RECEIVED' },
          ':awaiting': { S: 'AWAITING_UPLOAD' },
        },
      }),
    );
  } catch (err) {
    if (err instanceof Error && err.name === 'ConditionalCheckFailedException') {
      // A concurrent call won the transition; it sends the email and the scan message.
      logger.info('complete.repeated', { submissionId, status: 'RECEIVED' });
      return { outcome: 'ALREADY_COMPLETED', status: 'RECEIVED' };
    }
    throw err;
  }

  try {
    await deps.sqs.send(
      new SendMessageCommand({ QueueUrl: deps.scanQueueUrl, MessageBody: JSON.stringify({ submissionId }) }),
    );
  } catch (err) {
    // Without a scan message the record would stay RECEIVED forever: put it back so a retry works.
    logger.error('complete.enqueue_failed', { submissionId, errorCode: safeCode(err, 'SQS_ERROR') });
    await deps.ddb.send(
      new UpdateItemCommand({
        TableName: deps.table,
        Key: { id: { S: submissionId } },
        UpdateExpression: 'SET #s = :awaiting',
        ConditionExpression: '#s = :received',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':received': { S: 'RECEIVED' },
          ':awaiting': { S: 'AWAITING_UPLOAD' },
        },
      }),
    );
    throw err;
  }
  logger.info('complete.received', { submissionId, status: 'RECEIVED' });

  let links: DocumentLink[] = [];
  try {
    links = await buildLinks(deps, sub);
  } catch (err) {
    logger.warn('complete.links_failed', { submissionId, errorCode: safeCode(err, 'PRESIGN_FAILED') });
  }
  const email = buildTenantEmail({ ...sub, status: 'RECEIVED' }, undefined, deps.config.tenantLang, {
    kind: 'received',
    links,
    incomeThresholdChf: incomeThreshold(deps.config),
  });
  const emailDeps: SendEmailDeps = {
    ses: deps.ses,
    ddb: deps.ddb,
    sqs: deps.sqs,
    table: deps.table,
    dlqUrl: deps.dlqUrl,
    from: deps.from,
    tenantEmail: deps.config.tenantEmail,
    logger,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  };
  // Failures are recorded by sendEmail (DLQ, emailFailures); the Applicant still gets a 200.
  await sendEmail(emailDeps, email, { submissionId, kind: 'received', role: 'tenant' });
  return { outcome: 'COMPLETED' };
}

const json = (statusCode: number, body: unknown): HttpResponse => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * Handler for `POST /submissions/{id}/complete`. Never echoes personal data.
 * @param deps AWS clients, table, bucket and queue names, and site configuration.
 * @param event The API Gateway HTTP event.
 * @returns The HTTP response for API Gateway.
 */
export async function handleCompleteSubmission(deps: CompleteSubmissionDeps, event: HttpEvent): Promise<HttpResponse> {
  const logger = deps.logger ?? createLogger();
  try {
    await completeSubmission(deps, event.pathParameters?.id ?? '');
    return json(200, { status: 'RECEIVED' });
  } catch (err) {
    if (err instanceof SubmissionNotFoundError) return json(404, { error: 'NOT_FOUND' });
    if (err instanceof IncompleteUploadError) {
      return json(409, { error: 'INCOMPLETE_UPLOAD', files: err.problems });
    }
    logger.error('complete.failed', { errorCode: safeCode(err, 'INTERNAL') });
    return json(500, { error: 'INTERNAL' });
  }
}
