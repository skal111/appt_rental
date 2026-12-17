/**
 * scanSubmission (Requirements 14.9, 14.10, 14.13, 6.1-6.12, 7.1-7.3, 8.2-8.4, 11.7, 11.8).
 *
 * SQS-triggered. For each Party it calls the Bedrock Converse API (configured
 * Swiss or EU-limited inference profile, 60 s timeout), parses the JSON with
 * `parseScanResult`, and turns it into verdicts with `finalizePartyScan`: the
 * names Bedrock read on each document and payslip are compared in code with the
 * declared names, and the income is computed from the individual payslips. Then
 * it applies `decide`. A positive decision first stores the combined PDF of the
 * application (`storeApprovedPdf`); if that fails the result becomes NEEDS_REVIEW,
 * so a positive email never points to a missing file. Then it stores the result
 * and emails the Tenant. Bedrock failures,
 * timeouts, parse errors, too many pages, and an exhausted AI budget all yield
 * NEEDS_REVIEW; the scan never rejects on uncertainty.
 *
 * AI spend guard: `usage#ai-spend` is read before each call (skip when
 * `aiSpendAllows` is false) and `estimateAiSpend` of the token usage is added
 * atomically after each call. At most `maxPagesPerDocument` pages are sent per
 * document and output tokens are bounded.
 *
 * Personal data: Bedrock receives the documents only, never the declared names.
 * The names it reads are dropped by `finalizePartyScan` before anything is
 * stored or logged; only the match verdicts are kept. Do not store `raw`.
 */
import { SYSTEM_PROMPT } from './prompts/scanSystemPrompt.js';
import { BedrockRuntimeClient, ConverseCommand, type ContentBlock } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { SESv2Client } from '@aws-sdk/client-sesv2';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import {
  aiSpendAllows,
  buildTenantEmail,
  decide,
  estimateAiSpend,
  finalizePartyScan,
  incomeThreshold,
  isPayslipSpec,
  parseScanResult,
  type Decision,
  type DocumentLink,
  type PartyScan,
  type ScanResult,
  type SiteConfig,
  type Submission,
  type TenantEmailKind,
} from '@appart/shared';
import { storeApprovedPdf } from './approvedPdf.js';
import { sendEmail, type SendEmailDeps } from './email.js';
import { createLogger, type Logger } from './logger.js';

export const AI_SPEND_ITEM_ID = 'usage#ai-spend';
export const BEDROCK_TIMEOUT_MS = 60_000;
export const MAX_OUTPUT_TOKENS = 1500;
export const DOWNLOAD_LINK_SECONDS = 7 * 24 * 3600;
export const AI_BUDGET_REASON = 'AI budget reached';
export const MERGE_FAILED_REASON = 'The combined PDF could not be built';

export interface ScanSubmissionDeps {
  readonly s3: S3Client;
  readonly ddb: DynamoDBClient;
  readonly bedrock: BedrockRuntimeClient;
  readonly ses: SESv2Client;
  readonly sqs: SQSClient;
  readonly bucket: string;
  /** Bucket of the combined PDFs of positive applications. */
  readonly approvedBucket: string;
  readonly table: string;
  readonly dlqUrl: string;
  readonly from: string;
  /** Swiss or EU-limited inference profile id or ARN (from CDK environment). */
  readonly modelId: string;
  readonly config: SiteConfig;
  readonly logger?: Logger;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type ScanOutcome = 'PASSED' | 'REJECTED' | 'NEEDS_REVIEW' | 'SKIPPED';

type StoredSubmission = Submission & { id: string };

/** Thrown inside the scan to force NEEDS_REVIEW with a safe code; never carries content. */
class ScanAbort extends Error {
  readonly code: string;
  readonly reason: string;
  constructor(code: string, reason: string) {
    super(code);
    this.code = code;
    this.reason = reason;
  }
}

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const safeCode = (err: unknown, fallback: string): string =>
  err instanceof Error && CODE_PATTERN.test(err.name) ? err.name : fallback;

/**
 * Counts the page objects of a PDF.
 * @param bytes The PDF content.
 * @returns The number of pages found.
 */
function pdfPageCount(bytes: Uint8Array): number {
  const text = Buffer.from(bytes).toString('latin1');
  return (text.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
}

/**
 * Reads an S3 object into memory.
 * @param deps S3 client and bucket name.
 * @param key The S3 object key.
 * @returns The object bytes.
 */
async function readObject(deps: ScanSubmissionDeps, key: string): Promise<Uint8Array> {
  const res = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: key }));
  if (!res.Body) throw new ScanAbort('S3_EMPTY_BODY', 'A document could not be read');
  return res.Body.transformToByteArray();
}

/**
 * Builds the Bedrock content blocks for one Party, enforcing the page limit.
 * @param deps AWS clients, bucket name and site configuration.
 * @param sub The stored submission.
 * @param partyIndex The index of the Party to scan.
 * @returns The text and PDF document blocks for the model request.
 */
async function buildContent(
  deps: ScanSubmissionDeps,
  sub: StoredSubmission,
  partyIndex: number,
): Promise<ContentBlock[]> {
  const party = sub.parties[partyIndex];
  if (!party) throw new ScanAbort('NO_PARTY', 'Party missing');
  const max = deps.config.maxPagesPerDocument;
  const blocks: ContentBlock[] = [];
  for (const doc of party.documents) {
    // Every file counts as at least one page.
    if (doc.s3Keys.length > max) {
      throw new ScanAbort('TOO_MANY_PAGES', `Document ${doc.docId} exceeds ${max} pages`);
    }
    let pages = 0;
    for (const [n, key] of doc.s3Keys.entries()) {
      // Documents are PDF only; anything else is not even read, and never reaches the model.
      if (doc.contentTypes[n] !== 'application/pdf') {
        throw new ScanAbort('UNSUPPORTED_TYPE', `Document ${doc.docId} has an unsupported type`);
      }
      const bytes = await readObject(deps, key);
      blocks.push({ text: `Document docId="${doc.docId}" (declared type: ${doc.docId}), file ${n + 1}:` });
      pages += Math.max(1, pdfPageCount(bytes));
      blocks.push({ document: { format: 'pdf', name: `${doc.docId}-${n + 1}`, source: { bytes } } });
      if (pages > max) {
        throw new ScanAbort('TOO_MANY_PAGES', `Document ${doc.docId} exceeds ${max} pages`);
      }
    }
  }
  blocks.push({ text: `This applicant has partyIndex ${partyIndex}. Return the JSON object.` });
  return blocks;
}

/**
 * Reads the AI spend recorded so far.
 * @param deps DynamoDB client and table name.
 * @returns The amount spent in USD, 0 when none is recorded.
 */
async function readSpent(deps: ScanSubmissionDeps): Promise<number> {
  const res = await deps.ddb.send(
    new GetItemCommand({
      TableName: deps.table,
      Key: { id: { S: AI_SPEND_ITEM_ID } },
      ConsistentRead: true,
    }),
  );
  const spent = res.Item ? (unmarshall(res.Item)['spentUsd'] as unknown) : 0;
  return typeof spent === 'number' && Number.isFinite(spent) ? spent : 0;
}

/**
 * Adds an amount to the recorded AI spend.
 * @param deps DynamoDB client and table name.
 * @param usd The amount to add, in USD.
 * @returns A promise that resolves once the counter is updated.
 */
async function addSpend(deps: ScanSubmissionDeps, usd: number): Promise<void> {
  await deps.ddb.send(
    new UpdateItemCommand({
      TableName: deps.table,
      Key: { id: { S: AI_SPEND_ITEM_ID } },
      UpdateExpression: 'ADD spentUsd :v',
      ExpressionAttributeValues: { ':v': { N: String(usd) } },
    }),
  );
}

/**
 * Removes a surrounding Markdown code fence from the model output.
 * @param text The raw model output.
 * @returns The text without the fence.
 */
function stripFences(text: string): string {
  const t = text.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(t);
  return m?.[1] ?? t;
}

/**
 * Asks Bedrock to extract facts from the documents of one Party, within the AI spend cap.
 * @param deps AWS clients, bucket and table names, model id and site configuration.
 * @param sub The stored submission.
 * @param partyIndex The index of the Party to scan.
 * @returns The extracted facts for the Party and the model reason text.
 */
async function scanParty(
  deps: ScanSubmissionDeps,
  sub: StoredSubmission,
  partyIndex: number,
): Promise<{ party: PartyScan; reasonText: string }> {
  const spent = await readSpent(deps);
  if (!aiSpendAllows(spent, deps.config.aiSpendCapUsd)) {
    throw new ScanAbort('AI_BUDGET_REACHED', AI_BUDGET_REASON);
  }
  const content = await buildContent(deps, sub, partyIndex);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? BEDROCK_TIMEOUT_MS);
  let res;
  try {
    res = await deps.bedrock.send(
      new ConverseCommand({
        modelId: deps.modelId,
        system: [{ text: SYSTEM_PROMPT }],
        messages: [{ role: 'user', content }],
        inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS, temperature: 0 },
      }),
      { abortSignal: ac.signal },
    );
  } catch (err) {
    const code = ac.signal.aborted ? 'BEDROCK_TIMEOUT' : safeCode(err, 'BEDROCK_ERROR');
    throw new ScanAbort(code, 'The document scan failed');
  } finally {
    clearTimeout(timer);
  }

  const usage = res.usage;
  if (usage) {
    await addSpend(
      deps,
      estimateAiSpend(
        { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 },
        deps.config.bedrockPrices,
      ),
    );
  }

  const text = (res.output?.message?.content ?? []).map((b) => b.text ?? '').join('');
  const parsed = parseScanResult(stripFences(text));
  if ('error' in parsed) throw new ScanAbort('PARSE_ERROR', 'The scan output could not be parsed');
  const raw = parsed.parties[0];
  if (!raw) throw new ScanAbort('PARSE_ERROR', 'The scan output could not be parsed');

  const me = sub.parties[partyIndex];
  const payslipDocs = new Set(deps.config.requiredDocuments.filter(isPayslipSpec).map((d) => d.id));
  const party: PartyScan = finalizePartyScan(
    { ...raw, partyIndex: partyIndex === 1 ? 1 : 0 },
    {
      fullName: me?.fullName ?? '',
      householdNames: sub.parties.map((p) => p.fullName),
      declaredMonthlyIncomeChf: me?.declaredMonthlyIncomeChf ?? 0,
      payslipFiles: (me?.documents ?? [])
        .filter((d) => payslipDocs.has(d.docId))
        .reduce((n, d) => n + d.s3Keys.length, 0),
    },
    deps.config,
  );
  return { party, reasonText: parsed.reasonText };
}

/**
 * Stores the decision, and the scan when present, on a submission still in status RECEIVED.
 * @param deps DynamoDB client and table name.
 * @param id The submission id.
 * @param decision The decision to store.
 * @param scan The extracted facts, if any.
 * @returns A promise that resolves once the record is updated.
 */
async function storeResult(
  deps: ScanSubmissionDeps,
  id: string,
  decision: Decision,
  scan: ScanResult | undefined,
): Promise<void> {
  const values: Record<string, unknown> = { ':s': decision.status, ':d': decision, ':r': 'RECEIVED' };
  let expr = 'SET #st = :s, decision = :d';
  if (scan) {
    expr += ', scan = :scan';
    values[':scan'] = scan;
  }
  await deps.ddb.send(
    new UpdateItemCommand({
      TableName: deps.table,
      Key: { id: { S: id } },
      UpdateExpression: expr,
      ConditionExpression: '#st = :r',
      ExpressionAttributeNames: { '#st': 'status' },
      ExpressionAttributeValues: marshall(values, { removeUndefinedValues: true }),
    }),
  );
}

/**
 * Builds presigned download links for every uploaded document of the submission.
 * @param deps AWS clients, bucket name and site configuration.
 * @param sub The stored submission whose documents are linked.
 * @returns One link per file, labelled in the Tenant language.
 */
async function buildLinks(deps: ScanSubmissionDeps, sub: StoredSubmission): Promise<DocumentLink[]> {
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
 * Scans one submission. Idempotent: only a record in status RECEIVED is processed.
 * @param deps AWS clients, queue and table names, model id and site configuration.
 * @param submissionId The submission ULID from the queue message.
 * @returns The outcome, SKIPPED when the record was not in status RECEIVED.
 */
export async function scanSubmission(deps: ScanSubmissionDeps, submissionId: string): Promise<ScanOutcome> {
  const logger = deps.logger ?? createLogger();
  const now = (deps.now ?? (() => new Date()))();
  if (!ULID_PATTERN.test(submissionId)) {
    logger.error('scan.invalid_id', { errorCode: 'INVALID_SUBMISSION_ID' });
    return 'SKIPPED';
  }
  const got = await deps.ddb.send(
    new GetItemCommand({ TableName: deps.table, Key: { id: { S: submissionId } }, ConsistentRead: true }),
  );
  if (!got.Item) {
    logger.error('scan.not_found', { submissionId, errorCode: 'NOT_FOUND' });
    return 'SKIPPED';
  }
  const sub = unmarshall(got.Item) as StoredSubmission;
  if (sub.status !== 'RECEIVED') {
    logger.info('scan.skipped', { submissionId, status: sub.status });
    return 'SKIPPED';
  }

  let decision: Decision;
  let scan: ScanResult | undefined;
  try {
    const parties: PartyScan[] = [];
    const reasons: string[] = [];
    for (let i = 0; i < sub.parties.length; i++) {
      const r = await scanParty(deps, sub, i);
      parties.push(r.party);
      if (r.reasonText) reasons.push(r.reasonText);
    }
    scan = { parties, reasonText: reasons.join(' ') };
    decision = decide(scan, deps.config, now);
  } catch (err) {
    const abort =
      err instanceof ScanAbort ? err : new ScanAbort(safeCode(err, 'SCAN_ERROR'), 'The document scan failed');
    logger.warn('scan.needs_review', { submissionId, errorCode: abort.code });
    decision = { status: 'NEEDS_REVIEW', reasons: [abort.reason] };
    scan = undefined;
  }

  let approvedPdf: { bucket: string; key: string } | undefined;
  if (decision.status === 'PASSED') {
    try {
      approvedPdf = await storeApprovedPdf(deps, sub);
    } catch (err) {
      logger.warn('scan.merge_failed', { submissionId, errorCode: safeCode(err, 'MERGE_FAILED') });
      decision = { status: 'NEEDS_REVIEW', reasons: [MERGE_FAILED_REASON] };
    }
  }

  try {
    await storeResult(deps, submissionId, decision, scan);
  } catch (err) {
    // Conditional failure means another delivery already processed the record.
    logger.warn('scan.store_failed', { submissionId, errorCode: safeCode(err, 'STORE_FAILED') });
    return 'SKIPPED';
  }
  logger.info('scan.done', { submissionId, status: decision.status });

  const stored: StoredSubmission = { ...sub, status: decision.status, ...(scan ? { scan } : {}) };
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
  const kind: TenantEmailKind =
    decision.status === 'REJECTED' ? 'rejected' : decision.status === 'PASSED' ? 'passed' : 'needsReview';
  let links: DocumentLink[] = [];
  try {
    links = await buildLinks(deps, stored);
  } catch (err) {
    logger.warn('scan.links_failed', { submissionId, errorCode: safeCode(err, 'PRESIGN_FAILED') });
  }
  const tenantEmail = buildTenantEmail(stored, decision, deps.config.tenantLang, {
    kind,
    links,
    incomeThresholdChf: incomeThreshold(deps.config),
    ...(approvedPdf ? { approvedPdf } : {}),
  });
  await sendEmail(emailDeps, tenantEmail, { submissionId, kind, role: 'tenant' });

  return decision.status;
}

/** Minimal SQS event shape. */
export interface SqsEvent {
  readonly Records: { readonly messageId: string; readonly body: string }[];
}

/**
 * SQS handler. Messages are `{ "submissionId": "<ULID>" }`. Returns partial batch failures.
 * @param deps AWS clients, queue and table names, model id and site configuration.
 * @param event The SQS event carrying submission ids.
 * @returns The ids of the messages that failed.
 */
export async function handleScanEvent(
  deps: ScanSubmissionDeps,
  event: SqsEvent,
): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const logger = deps.logger ?? createLogger();
  const failures: { itemIdentifier: string }[] = [];
  for (const rec of event.Records) {
    try {
      const body = JSON.parse(rec.body) as { submissionId?: unknown };
      if (typeof body.submissionId !== 'string') throw new Error('BAD_MESSAGE');
      await scanSubmission(deps, body.submissionId);
    } catch (err) {
      logger.error('scan.failed', { errorCode: safeCode(err, 'SCAN_ERROR') });
      failures.push({ itemIdentifier: rec.messageId });
    }
  }
  return { batchItemFailures: failures };
}
