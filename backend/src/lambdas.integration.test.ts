/**
 * Lambda integration tests with mocked AWS clients (task 8.9).
 *
 * Chains the real handlers (create -> upload -> complete -> scan -> delete) against
 * small in-memory fakes of DynamoDB, S3, and SQS installed with aws-sdk-client-mock.
 * Bedrock and SES are scripted per test.
 *
 * Validates: Requirements 5.1, 5.4, 6.1, 6.11, 7.1, 7.2, 7.3, 8.6, 11.9
 */
import { readFileSync } from 'node:fs';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import {
  DeleteItemCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { PDFDocument } from '@cantoo/pdf-lib';
import { loadConfig } from '@appart/shared';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleCompleteSubmission } from './completeSubmission.js';
import { handleCreateSubmission } from './createSubmission.js';
import { deleteSubmission } from './deleteSubmission.js';
import { createLogger } from './logger.js';
import { handleScanEvent } from './scanSubmission.js';

const ID = '01HZX3Y5N7Q8R9S0T1V2W3X4Y5';
const SCAN_QUEUE = 'https://sqs/scan';
const DLQ = 'https://sqs/dlq';
const config = loadConfig(JSON.parse(readFileSync(new URL('../../config/site.json', import.meta.url), 'utf8')));

const creds = { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' };
const s3 = new S3Client({ region: 'eu-central-2', credentials: creds });
const ddb = new DynamoDBClient({ region: 'eu-central-2' });
const sqs = new SQSClient({ region: 'eu-central-2' });
const ses = new SESv2Client({ region: 'eu-central-2' });
const bedrock = new BedrockRuntimeClient({ region: 'eu-central-2' });
const s3Mock = mockClient(s3);
const ddbMock = mockClient(ddb);
const sqsMock = mockClient(sqs);
const sesMock = mockClient(ses);
const bedrockMock = mockClient(bedrock);

const lines: string[] = [];
const logger = createLogger((l) => lines.push(l));
const base = { s3, ddb, sqs, ses, bucket: 'bkt', table: 'tbl', config, logger, sleep: async () => {} };
const createDeps = { ...base, now: () => new Date('2025-01-01T00:00:00Z'), newId: () => ID };
const completeDeps = { ...base, scanQueueUrl: SCAN_QUEUE, dlqUrl: DLQ, from: 'noreply@example.com' };
const scanDeps = {
  ...base,
  approvedBucket: 'approved',
  bedrock,
  dlqUrl: DLQ,
  from: 'noreply@example.com',
  modelId: 'eu.model',
  now: () => new Date('2025-01-15T00:00:00Z'),
};

// ---- in-memory fakes -------------------------------------------------------
let table: Map<string, Record<string, unknown>>;
let objects: Map<string, { size: number; type: string }>;
/** Combined PDFs written to the approved bucket, by `bucket/key`. */
let approved: Map<string, Uint8Array>;
let onePagePdf: Uint8Array;
beforeAll(async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([100, 100]);
  onePagePdf = await pdf.save();
});
let queued: { url: string; body: string }[];

function installFakes(): void {
  ddbMock.on(PutItemCommand).callsFake((i) => {
    const item = unmarshall(i.Item);
    table.set(item['id'] as string, item);
    return {};
  });
  ddbMock.on(GetItemCommand).callsFake((i) => {
    const item = table.get(i.Key.id.S);
    return item ? { Item: marshall(item) } : {};
  });
  ddbMock.on(DeleteItemCommand).callsFake((i) => {
    table.delete(i.Key.id.S);
    return {};
  });
  ddbMock.on(UpdateItemCommand).callsFake((i) => {
    const id: string = i.Key.id.S;
    const expr: string = i.UpdateExpression;
    const vals = i.ExpressionAttributeValues ? unmarshall(i.ExpressionAttributeValues) : {};
    const item = table.get(id) ?? { id };
    if (expr.startsWith('ADD spentUsd')) {
      item['spentUsd'] = ((item['spentUsd'] as number | undefined) ?? 0) + Number(vals[':v']);
    } else if (expr.startsWith('SET emailFailures')) {
      item['emailFailures'] = [...((item['emailFailures'] as string[] | undefined) ?? []), ...vals[':entry']];
    } else {
      const cond = i.ConditionExpression as string | undefined;
      if (cond) {
        const expected = cond.includes(':awaiting') ? vals[':awaiting'] : vals[':r'];
        if (item['status'] !== expected) {
          throw Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });
        }
      }
      if (expr.startsWith('SET #s =')) {
        item['status'] = vals[':received'] ?? vals[':awaiting'];
      } else {
        item['status'] = vals[':s'];
        item['decision'] = vals[':d'];
        if (vals[':scan']) item['scan'] = vals[':scan'];
      }
    }
    table.set(id, item);
    return {};
  });

  s3Mock.on(HeadObjectCommand).callsFake((i) => {
    const o = objects.get(i.Key);
    if (!o) throw Object.assign(new Error('nf'), { name: 'NotFound' });
    return { ContentLength: o.size, ContentType: o.type };
  });
  s3Mock.on(DeleteObjectCommand).callsFake((i) => {
    objects.delete(i.Key);
    return {};
  });
  // Every uploaded file reads back as a one-page PDF, so a positive scan can build the combined PDF.
  s3Mock.on(GetObjectCommand).resolves({
    Body: { transformToByteArray: async () => onePagePdf } as never,
  });
  s3Mock.on(PutObjectCommand).callsFake((i) => {
    approved.set(`${i.Bucket}/${i.Key}`, i.Body as Uint8Array);
    return {};
  });
  s3Mock.on(ListObjectsV2Command).callsFake((i) => ({
    Contents: [...objects.keys()].filter((k) => k.startsWith(i.Prefix)).map((Key) => ({ Key })),
    IsTruncated: false,
  }));
  s3Mock.on(DeleteObjectsCommand).callsFake((i) => {
    for (const o of i.Delete.Objects) objects.delete(o.Key);
    return {};
  });

  sqsMock.on(SendMessageCommand).callsFake((i) => {
    queued.push({ url: i.QueueUrl, body: i.MessageBody });
    return {};
  });
  sesMock.on(SendEmailCommand).resolves({});
}

// ---- fixtures --------------------------------------------------------------
const DOC_IDS = ['application-form', 'payslips', 'identity', 'non-prosecution'];
// The Applicant carries the household régie form; a person without income sends no payslips.
const files = (applicant: boolean, payslips: boolean) =>
  [
    { docId: 'application-form', name: 'form.pdf', type: 'application/pdf', size: 1000 },
    { docId: 'payslips', name: 'a.pdf', type: 'application/pdf', size: 1000 },
    { docId: 'payslips', name: 'b.pdf', type: 'application/pdf', size: 1000 },
    { docId: 'payslips', name: 'c.pdf', type: 'application/pdf', size: 1000 },
    { docId: 'identity', name: 'id.pdf', type: 'application/pdf', size: 1000 },
    { docId: 'non-prosecution', name: 'np.pdf', type: 'application/pdf', size: 1000 },
  ].filter((f) => (applicant || f.docId !== 'application-form') && (payslips || f.docId !== 'payslips'));
const party = (fullName: string, email: string, applicant = true, income = 7000) => ({
  fullName,
  email,
  phone: '+41 79 123 45 67',
  declaredMonthlyIncomeChf: income,
  files: files(applicant, income > 0),
});
const payload = (parties: ReturnType<typeof party>[]) => ({
  moveInDate: '2027-02-15',
  lang: 'en',
  parties,
  furnitureIds: [config.furnitureCatalog[0]!.id],
});
const jane = () => party('Jane Doe', 'jane@example.com');
const john = (income = 7000) => party('John Roe', 'john@example.com', false, income);

/**
 * Model output for one person: the names printed on each document and each payslip.
 * @param income Gross pay read on each of the three payslips (0: no payslips).
 * @param name Name printed on the person's documents.
 * @param formNames Names printed on the régie form (Applicant only); omitted for the Co_Applicant.
 * @returns The JSON text Bedrock would return.
 */
const modelJson = (income: number, name = 'Jane Doe', formNames: string[] | null = [name]) =>
  JSON.stringify({
    parties: [
      {
        partyIndex: 0,
        documents: DOC_IDS.filter(
          (d) => (formNames || d !== 'application-form') && (income > 0 || d !== 'payslips'),
        ).map((docId) => ({
          docId,
          detectedType: docId,
          matchesDeclaredType: true,
          confidence: 'high',
          names: docId === 'application-form' ? formNames : docId === 'payslips' ? [] : [name],
          nameConfidence: 'high',
        })),
        payslips: income > 0 ? [1, 2, 3].map(() => ({ name, grossChf: income, confidence: 'high' })) : [],
        certificateIssueDate: '2025-01-01',
        certificateShowsProsecutions: false,
        certificateConfidence: 'high',
      },
    ],
    reasonText: 'ok',
  });
const converse = (text: string) => ({
  output: { message: { role: 'assistant' as const, content: [{ text }] } },
  usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
});

const post = (body: unknown) => ({ body: JSON.stringify(body) });
const idEvent = { pathParameters: { id: ID } };
const mails = () => sesMock.commandCalls(SendEmailCommand).map((c) => c.args[0].input);
const recipients = () => mails().map((m) => m.Destination!.ToAddresses![0]);

/**
 * Creates a submission and simulates the browser uploading every file.
 * @param parties The parties of the submission to create.
 * @returns The parsed create response with the submission id and upload targets.
 */
async function createAndUpload(parties: ReturnType<typeof party>[]) {
  const res = await handleCreateSubmission(createDeps, post(payload(parties)));
  expect(res.statusCode).toBe(201);
  const body = JSON.parse(res.body) as {
    submissionId: string;
    uploads: { partyIndex: number; docId: string; fields: Record<string, string> }[];
  };
  const sizes = new Map(parties[0]!.files.map((f) => [f.docId, f.size]));
  for (const u of body.uploads) {
    objects.set(u.fields['key']!, { size: sizes.get(u.docId)!, type: u.fields['Content-Type']! });
  }
  return body;
}

async function runScan() {
  const msg = queued.find((q) => q.url === SCAN_QUEUE);
  expect(msg).toBeDefined();
  return handleScanEvent(scanDeps, { Records: [{ messageId: 'm1', body: msg!.body }] });
}

beforeEach(() => {
  s3Mock.reset();
  ddbMock.reset();
  sqsMock.reset();
  sesMock.reset();
  bedrockMock.reset();
  table = new Map();
  objects = new Map();
  approved = new Map();
  queued = [];
  lines.length = 0;
  installFakes();
});

describe('Lambda integration: happy path', () => {
  it('one Party: create, upload, complete, scan, PASSED', async () => {
    const created = await createAndUpload([jane()]);
    expect(created.uploads).toHaveLength(6);
    expect(table.get(ID)!['status']).toBe('AWAITING_UPLOAD');

    const done = await handleCompleteSubmission(completeDeps, idEvent);
    expect(done.statusCode).toBe(200);
    expect(table.get(ID)!['status']).toBe('RECEIVED');
    expect(queued.filter((q) => q.url === SCAN_QUEUE)).toHaveLength(1);
    expect(recipients()).toEqual([config.tenantEmail]); // received email, no attachments (5.2)

    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000)));
    const out = await runScan();
    expect(out.batchItemFailures).toEqual([]);
    expect(bedrockMock.commandCalls(ConverseCommand)).toHaveLength(1);
    expect(table.get(ID)!['status']).toBe('PASSED');
    // One combined PDF with the 6 uploaded files (form, ID, extract, 3 payslips), named after the submission.
    const combined = await PDFDocument.load(approved.get(`approved/${ID}.pdf`)!);
    expect(combined.getPageCount()).toBe(6);
    expect(mails().at(-1)!.Content!.Simple!.Body!.Text!.Data!).toContain(`s3://approved/${ID}.pdf`);
    expect(table.get('usage#ai-spend')!['spentUsd']).toBeGreaterThan(0);
    expect(recipients()).toEqual([config.tenantEmail, config.tenantEmail]);
  });

  it('two Parties: one Bedrock call per Party and a Tenant email listing both', async () => {
    const created = await createAndUpload([jane(), john()]);
    expect(created.uploads).toHaveLength(11); // one régie form for the household
    expect(new Set(created.uploads.map((u) => u.partyIndex))).toEqual(new Set([0, 1]));

    expect((await handleCompleteSubmission(completeDeps, idEvent)).statusCode).toBe(200);
    bedrockMock
      .on(ConverseCommand)
      .resolvesOnce(converse(modelJson(7000, 'Jane Doe', ['Jane Doe', 'John Roe'])))
      .resolvesOnce(converse(modelJson(7000, 'John Roe', null)));
    await runScan();

    expect(bedrockMock.commandCalls(ConverseCommand)).toHaveLength(2);
    expect(table.get(ID)!['status']).toBe('PASSED');
    const passed = mails().at(-1)!;
    const text = passed.Content!.Simple!.Body!.Text!.Data!;
    expect(text).toContain('Jane Doe');
    expect(text).toContain('John Roe');
  });

  it('couple: a partner without income sends no payslips and counts as 0 income', async () => {
    const created = await createAndUpload([jane(), john(0)]);
    expect(created.uploads).toHaveLength(8);
    expect((await handleCompleteSubmission(completeDeps, idEvent)).statusCode).toBe(200);
    bedrockMock
      .on(ConverseCommand)
      .resolvesOnce(converse(modelJson(7000, 'Jane Doe', ['Jane Doe', 'John Roe'])))
      .resolvesOnce(converse(modelJson(0, 'John Roe', null)));
    await runScan();
    expect(table.get(ID)!['status']).toBe('PASSED');
  });

  it('couple: a régie form naming only one of the two is rejected', async () => {
    await createAndUpload([jane(), john()]);
    await handleCompleteSubmission(completeDeps, idEvent);
    bedrockMock
      .on(ConverseCommand)
      .resolvesOnce(converse(modelJson(7000, 'Jane Doe', ['Jane Doe'])))
      .resolvesOnce(converse(modelJson(7000, 'John Roe', null)));
    await runScan();
    expect(table.get(ID)!['status']).toBe('REJECTED');
    expect(JSON.stringify(table.get(ID)!['decision'] ?? table.get(ID))).toContain('NAME_MISMATCH');
  });

  it('a repeated complete call sends no second email or scan message', async () => {
    await createAndUpload([jane()]);
    await handleCompleteSubmission(completeDeps, idEvent);
    const again = await handleCompleteSubmission(completeDeps, idEvent);
    expect(again.statusCode).toBe(200);
    expect(mails()).toHaveLength(1);
    expect(queued.filter((q) => q.url === SCAN_QUEUE)).toHaveLength(1);
  });

  it('rejection emails only the Tenant and never any Party', async () => {
    await createAndUpload([jane(), john()]);
    await handleCompleteSubmission(completeDeps, idEvent);
    bedrockMock
      .on(ConverseCommand)
      .resolvesOnce(converse(modelJson(500, 'Jane Doe', ['Jane Doe', 'John Roe'])))
      .resolvesOnce(converse(modelJson(500, 'John Roe', null)));
    await runScan();
    expect(table.get(ID)!['status']).toBe('REJECTED');
    expect(recipients()).toEqual([config.tenantEmail, config.tenantEmail]);
  });
});

describe('Lambda integration: Bedrock failure', () => {
  it('yields NEEDS_REVIEW, still notifies the Tenant, and logs no personal data', async () => {
    await createAndUpload([jane()]);
    await handleCompleteSubmission(completeDeps, idEvent);
    bedrockMock
      .on(ConverseCommand)
      .rejects(Object.assign(new Error('jane@example.com'), { name: 'ThrottlingException' }));

    const out = await runScan();
    expect(out.batchItemFailures).toEqual([]);
    expect(table.get(ID)!['status']).toBe('NEEDS_REVIEW');
    expect(mails()).toHaveLength(2);
    expect(recipients().at(-1)).toBe(config.tenantEmail);
    const log = lines.join('\n');
    expect(log).toContain('ThrottlingException');
    expect(log).not.toContain('jane@example.com');
  });
});

describe('Lambda integration: SES failure and retry', () => {
  it('retries a transient failure and succeeds without touching the DLQ', async () => {
    await createAndUpload([jane()]);
    sesMock
      .on(SendEmailCommand)
      .rejectsOnce(Object.assign(new Error('x'), { name: 'Throttling' }))
      .rejectsOnce(Object.assign(new Error('x'), { name: 'Throttling' }))
      .resolves({});

    const res = await handleCompleteSubmission(completeDeps, idEvent);
    expect(res.statusCode).toBe(200);
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(3);
    expect(queued.filter((q) => q.url === DLQ)).toHaveLength(0);
    expect(table.get(ID)!['emailFailures']).toBeUndefined();
  });

  it('after 3 failed attempts records a PII-free DLQ message and emailFailures entry, and the Applicant still gets 200', async () => {
    await createAndUpload([jane()]);
    sesMock.on(SendEmailCommand).rejects(Object.assign(new Error('jane@example.com'), { name: 'MessageRejected' }));

    const res = await handleCompleteSubmission(completeDeps, idEvent);
    expect(res.statusCode).toBe(200);
    expect(table.get(ID)!['status']).toBe('RECEIVED');
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(3);

    const dlq = queued.filter((q) => q.url === DLQ);
    expect(dlq).toHaveLength(1);
    expect(JSON.parse(dlq[0]!.body)).toMatchObject({
      submissionId: ID,
      kind: 'received',
      role: 'tenant',
      errorCode: 'MessageRejected',
    });
    const failures = table.get(ID)!['emailFailures'] as string[];
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('MessageRejected');

    const leaked = [dlq[0]!.body, ...failures, ...lines].join('\n');
    expect(leaked).not.toContain('jane@example.com');
    expect(leaked).not.toContain('Jane');
  });
});

describe('Lambda integration: deletion', () => {
  it('removes the record and every object of all Parties, and nothing else', async () => {
    await createAndUpload([jane(), john()]);
    objects.set('01HZX3Y5N7Q8R9S0T1V2W3X4Z9/p0/payslips/0.png', { size: 1, type: 'image/png' });
    expect(objects.size).toBe(12);

    const res = await deleteSubmission({ s3, ddb, bucket: 'bkt', approvedBucket: 'approved', table: 'tbl' }, ID);
    expect(res).toEqual({ submissionId: ID, deletedObjects: 11 });
    expect(table.has(ID)).toBe(false);
    expect([...objects.keys()]).toEqual(['01HZX3Y5N7Q8R9S0T1V2W3X4Z9/p0/payslips/0.png']);
  });
});
