/**
 * createSubmission (Requirements 4.5, 4.6, 4.7, 5.1, 8.5, 8.10, 8.11, 8.12,
 * 10.8, 10.10, 10.11, 11.5, 11.11, 14.11).
 *
 * `POST /submissions`: validates the payload (including the 50 MB total), recomputes
 * the Furniture_Total from the server catalog, writes the record as AWAITING_UPLOAD
 * with `expiresAt`, and returns one presigned POST per Party and file.
 * `POST /submissions/{id}/uploads`: returns fresh presigned POSTs for given file
 * references while the status is AWAITING_UPLOAD.
 *
 * S3 keys are `{id}/p{party}/{docId}/{n}.{ext}`; the original file name is never
 * used in a key and is stored for display only.
 */
import { DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import type { S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import {
  MAX_FILE_BYTES,
  furnitureTotal,
  validateSubmissionPayload,
  type PayloadError,
  type SiteConfig,
} from '@appart/shared';
import { ulid } from 'ulid';

/** Presigned POST validity: 15 minutes. */
export const PRESIGN_EXPIRES_SECONDS = 15 * 60;

export interface CreateSubmissionDeps {
  readonly s3: S3Client;
  readonly ddb: DynamoDBClient;
  readonly bucket: string;
  readonly table: string;
  readonly config: SiteConfig;
  /** Injectable for tests. */
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export interface UploadTarget {
  /** `p{party}/{docId}/{n}`, stable reference used to request fresh URLs. */
  readonly fileRef: string;
  readonly partyIndex: number;
  readonly docId: string;
  readonly url: string;
  readonly fields: Record<string, string>;
}

export interface CreateSubmissionResult {
  readonly submissionId: string;
  readonly uploads: UploadTarget[];
}

export class SubmissionValidationError extends Error {
  readonly errors: PayloadError[];
  constructor(errors: PayloadError[]) {
    super('VALIDATION_FAILED');
    this.name = 'SubmissionValidationError';
    this.errors = errors;
  }
}

export class SubmissionNotFoundError extends Error {
  constructor() {
    super('NOT_FOUND');
    this.name = 'SubmissionNotFoundError';
  }
}

export class SubmissionNotAwaitingUploadError extends Error {
  constructor() {
    super('NOT_AWAITING_UPLOAD');
    this.name = 'SubmissionNotAwaitingUploadError';
  }
}

export class UnknownFileRefError extends Error {
  readonly fileRefs: string[];
  constructor(fileRefs: string[]) {
    super('UNKNOWN_FILE_REF');
    this.name = 'UnknownFileRefError';
    this.fileRefs = fileRefs;
  }
}

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const EXT_BY_TYPE: Record<string, string> = { 'application/pdf': 'pdf' };

interface StoredDocument {
  docId: string;
  s3Keys: string[];
  contentTypes: string[];
  sizes: number[];
  names: string[];
}

/**
 * Creates a presigned POST for one file, limited to its content type and the maximum file size.
 * @param deps S3 client and bucket name.
 * @param key The S3 object key the browser may write.
 * @param contentType The only content type the upload may declare.
 * @returns The presigned POST URL and its form fields.
 */
async function presign(
  deps: CreateSubmissionDeps,
  key: string,
  contentType: string,
): Promise<{ url: string; fields: Record<string, string> }> {
  return createPresignedPost(deps.s3, {
    Bucket: deps.bucket,
    Key: key,
    Expires: PRESIGN_EXPIRES_SECONDS,
    Fields: { 'Content-Type': contentType },
    Conditions: [
      ['eq', '$Content-Type', contentType],
      ['content-length-range', 1, MAX_FILE_BYTES],
    ],
  });
}

/**
 * Validates the payload, stores the submission and issues presigned POSTs for every file.
 * @param deps AWS clients, table and bucket names, and site configuration.
 * @param payload The untrusted request body, validated here.
 * @returns The new submission id and the upload targets.
 */
export async function createSubmission(deps: CreateSubmissionDeps, payload: unknown): Promise<CreateSubmissionResult> {
  const result = validateSubmissionPayload(payload, deps.config);
  if (!result.ok) throw new SubmissionValidationError(result.errors);
  const v = result.value;

  const now = (deps.now ?? (() => new Date()))();
  const id = (deps.newId ?? ulid)();
  const catalog = deps.config.furnitureCatalog;
  const items = v.furnitureIds.map((fid) => {
    const item = catalog.find((c) => c.id === fid);
    if (!item) throw new SubmissionValidationError([{ field: fid, code: 'UNKNOWN_FURNITURE' }]);
    return { id: item.id, name: item.name, priceChf: item.priceChf };
  });
  const totalChf = furnitureTotal(catalog, v.furnitureIds);

  const uploads: UploadTarget[] = [];
  const parties = [];
  for (const [partyIndex, party] of v.parties.entries()) {
    const documents = new Map<string, StoredDocument>();
    for (const f of party.files) {
      const doc = documents.get(f.docId) ?? { docId: f.docId, s3Keys: [], contentTypes: [], sizes: [], names: [] };
      documents.set(f.docId, doc);
      const n = doc.s3Keys.length;
      const key = `${id}/p${partyIndex}/${f.docId}/${n}.${EXT_BY_TYPE[f.type] ?? 'bin'}`;
      doc.s3Keys.push(key);
      doc.contentTypes.push(f.type);
      doc.sizes.push(f.size);
      doc.names.push(f.name);
      const post = await presign(deps, key, f.type);
      uploads.push({
        fileRef: `p${partyIndex}/${f.docId}/${n}`,
        partyIndex,
        docId: f.docId,
        ...post,
      });
    }
    parties.push({
      fullName: party.fullName,
      email: party.email,
      phone: party.phone,
      declaredMonthlyIncomeChf: party.declaredMonthlyIncomeChf,
      documents: [...documents.values()],
    });
  }

  const record = {
    id,
    status: 'AWAITING_UPLOAD',
    createdAt: now.toISOString(),
    expiresAt: Math.floor(now.getTime() / 1000) + deps.config.retentionDays * 86400,
    lang: v.lang,
    moveInDate: v.moveInDate,
    parties,
    furniture: { items, totalChf },
  };
  await deps.ddb.send(
    new PutItemCommand({
      TableName: deps.table,
      Item: marshall(record, { removeUndefinedValues: true }),
      ConditionExpression: 'attribute_not_exists(id)',
    }),
  );
  return { submissionId: id, uploads };
}

/**
 * `POST /submissions/{id}/uploads`: fresh presigned POSTs for the given file references.
 * @param deps AWS clients, table and bucket names, and site configuration.
 * @param submissionId The submission ULID taken from the request path.
 * @param fileRefs The untrusted `p{party}/{docId}/{n}` references to upload again.
 * @returns A fresh presigned POST for each requested file reference.
 */
export async function reissueUploads(
  deps: CreateSubmissionDeps,
  submissionId: string,
  fileRefs: unknown,
): Promise<{ uploads: UploadTarget[] }> {
  if (!ULID_PATTERN.test(submissionId)) throw new SubmissionNotFoundError();
  if (!Array.isArray(fileRefs) || fileRefs.some((r) => typeof r !== 'string')) {
    throw new UnknownFileRefError([]);
  }
  const res = await deps.ddb.send(
    new GetItemCommand({
      TableName: deps.table,
      Key: { id: { S: submissionId } },
      ConsistentRead: true,
    }),
  );
  if (!res.Item) throw new SubmissionNotFoundError();
  const rec = unmarshall(res.Item) as {
    status: string;
    parties: { documents: StoredDocument[] }[];
  };
  if (rec.status !== 'AWAITING_UPLOAD') throw new SubmissionNotAwaitingUploadError();

  const unknown: string[] = [];
  const uploads: UploadTarget[] = [];
  for (const ref of new Set(fileRefs as string[])) {
    const m = /^p(\d+)\/([^/]+)\/(\d+)$/.exec(ref);
    const partyIndex = m ? Number(m[1]) : -1;
    const n = m ? Number(m[3]) : -1;
    const doc = rec.parties[partyIndex]?.documents.find((d) => d.docId === m?.[2]);
    const key = doc?.s3Keys[n];
    const type = doc?.contentTypes[n];
    if (!doc || !key || !type) {
      unknown.push(ref);
      continue;
    }
    uploads.push({ fileRef: ref, partyIndex, docId: doc.docId, ...(await presign(deps, key, type)) });
  }
  if (unknown.length > 0) throw new UnknownFileRefError(unknown);
  return { uploads };
}

/** Minimal API Gateway HTTP API (v2) shapes used by the handlers. */
export interface HttpEvent {
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
  readonly pathParameters?: Record<string, string | undefined> | null;
}
export interface HttpResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const json = (statusCode: number, body: unknown): HttpResponse => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * Parses the JSON body of an HTTP event.
 * @param e The API Gateway HTTP event.
 * @returns The parsed JSON, or undefined when the body is missing or invalid.
 */
function parseBody(e: HttpEvent): unknown {
  if (!e.body) return undefined;
  const raw = e.isBase64Encoded ? Buffer.from(e.body, 'base64').toString('utf8') : e.body;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Maps errors to HTTP responses. Never echoes personal data.
 * @param err The error thrown while handling the request.
 * @returns The HTTP response matching the error.
 */
function toResponse(err: unknown): HttpResponse {
  if (err instanceof SubmissionValidationError) return json(400, { error: 'VALIDATION_FAILED', errors: err.errors });
  if (err instanceof SubmissionNotFoundError) return json(404, { error: 'NOT_FOUND' });
  if (err instanceof SubmissionNotAwaitingUploadError) return json(409, { error: 'NOT_AWAITING_UPLOAD' });
  if (err instanceof UnknownFileRefError) return json(400, { error: 'UNKNOWN_FILE_REF', fileRefs: err.fileRefs });
  return json(500, { error: 'INTERNAL' });
}

/**
 * Handler for `POST /submissions`.
 * @param deps AWS clients, table and bucket names, and site configuration.
 * @param event The API Gateway HTTP event.
 * @returns The HTTP response for API Gateway.
 */
export async function handleCreateSubmission(deps: CreateSubmissionDeps, event: HttpEvent): Promise<HttpResponse> {
  try {
    return json(201, await createSubmission(deps, parseBody(event)));
  } catch (err) {
    return toResponse(err);
  }
}

/**
 * Handler for `POST /submissions/{id}/uploads` with body `{ fileRefs: string[] }`.
 * @param deps AWS clients, table and bucket names, and site configuration.
 * @param event The API Gateway HTTP event.
 * @returns The HTTP response for API Gateway.
 */
export async function handleReissueUploads(deps: CreateSubmissionDeps, event: HttpEvent): Promise<HttpResponse> {
  try {
    const body = parseBody(event) as { fileRefs?: unknown } | undefined;
    const id = event.pathParameters?.id ?? '';
    return json(200, await reissueUploads(deps, id, body?.fileRefs));
  } catch (err) {
    return toResponse(err);
  }
}
