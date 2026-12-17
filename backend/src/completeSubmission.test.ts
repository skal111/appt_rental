import { readFileSync } from 'node:fs';
import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { DeleteObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { marshall } from '@aws-sdk/util-dynamodb';
import { loadConfig } from '@appart/shared';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { completeSubmission, handleCompleteSubmission } from './completeSubmission.js';
import { createLogger } from './logger.js';

const ID = '01HZX3Y5N7Q8R9S0T1V2W3X4Y5';
const config = loadConfig(JSON.parse(readFileSync(new URL('../../config/site.json', import.meta.url), 'utf8')));
const s3 = new S3Client({
  region: 'eu-central-2',
  credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' },
});
const ddb = new DynamoDBClient({ region: 'eu-central-2' });
const sqs = new SQSClient({ region: 'eu-central-2' });
const ses = new SESv2Client({ region: 'eu-central-2' });
const s3Mock = mockClient(s3);
const ddbMock = mockClient(ddb);
const sqsMock = mockClient(sqs);
const sesMock = mockClient(ses);

const lines: string[] = [];
const deps = {
  s3,
  ddb,
  sqs,
  ses,
  bucket: 'bkt',
  table: 'tbl',
  scanQueueUrl: 'https://sqs/scan',
  dlqUrl: 'https://sqs/dlq',
  from: 'noreply@example.com',
  config,
  logger: createLogger((l) => lines.push(l)),
  sleep: async () => {},
};

const record = (status = 'AWAITING_UPLOAD') => ({
  id: ID,
  status,
  lang: 'en',
  moveInDate: '2025-03-01',
  parties: [
    {
      fullName: 'Jane Doe',
      email: 'jane@example.com',
      phone: '+41 79 123 45 67',
      declaredMonthlyIncomeChf: 7000,
      documents: [
        {
          docId: 'payslips',
          s3Keys: [`${ID}/p0/payslips/0.pdf`, `${ID}/p0/payslips/1.pdf`],
          contentTypes: ['application/pdf', 'application/pdf'],
          sizes: [100, 200],
          names: ['secret-a.pdf', 'secret-b.pdf'],
        },
      ],
    },
  ],
  furniture: { items: [], totalChf: 0 },
});

const heads: Record<string, { ContentLength: number; ContentType: string } | 'missing'> = {};
const okHeads = () => {
  heads[`${ID}/p0/payslips/0.pdf`] = { ContentLength: 100, ContentType: 'application/pdf' };
  heads[`${ID}/p0/payslips/1.pdf`] = { ContentLength: 200, ContentType: 'application/pdf' };
};

beforeEach(() => {
  s3Mock.reset();
  ddbMock.reset();
  sqsMock.reset();
  sesMock.reset();
  lines.length = 0;
  for (const k of Object.keys(heads)) delete heads[k];
  okHeads();
  s3Mock.on(HeadObjectCommand).callsFake((input: { Key: string }) => {
    const h = heads[input.Key];
    if (!h || h === 'missing') throw Object.assign(new Error('nf'), { name: 'NotFound' });
    return h;
  });
  ddbMock.on(GetItemCommand).resolves({ Item: marshall(record()) });
  ddbMock.on(UpdateItemCommand).resolves({});
  sqsMock.on(SendMessageCommand).resolves({});
  sesMock.on(SendEmailCommand).resolves({});
});

describe('completeSubmission', () => {
  it('sets RECEIVED, enqueues the scan, and sends the Tenant email with links', async () => {
    const res = await completeSubmission(deps, ID);
    expect(res.outcome).toBe('COMPLETED');
    const update = ddbMock.commandCalls(UpdateItemCommand)[0]!.args[0].input;
    expect(update.ConditionExpression).toBe('#s = :awaiting');
    const msgs = sqsMock.commandCalls(SendMessageCommand);
    expect(msgs).toHaveLength(1);
    expect(JSON.parse(msgs[0]!.args[0].input.MessageBody!)).toEqual({ submissionId: ID });
    const mails = sesMock.commandCalls(SendEmailCommand);
    expect(mails).toHaveLength(1);
    const body = mails[0]!.args[0].input.Content!.Simple!.Body!.Text!.Data!;
    expect(body).toContain('X-Amz-Expires=604800');
    expect(body).toContain(`${ID}/p0/payslips/0.pdf`);
  });

  it('is idempotent: a repeated call sends nothing', async () => {
    ddbMock.on(GetItemCommand).resolves({ Item: marshall(record('RECEIVED')) });
    const res = await completeSubmission(deps, ID);
    expect(res.outcome).toBe('ALREADY_COMPLETED');
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0);
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(UpdateItemCommand)).toHaveLength(0);
  });

  it('sends nothing when a concurrent call wins the conditional update', async () => {
    ddbMock.on(UpdateItemCommand).rejects(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }));
    const res = await completeSubmission(deps, ID);
    expect(res.outcome).toBe('ALREADY_COMPLETED');
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0);
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
  });

  it('returns 404 for an unknown or malformed id', async () => {
    ddbMock.on(GetItemCommand).resolves({});
    expect((await handleCompleteSubmission(deps, { pathParameters: { id: ID } })).statusCode).toBe(404);
    expect((await handleCompleteSubmission(deps, { pathParameters: { id: '../x' } })).statusCode).toBe(404);
  });

  it('returns 409 listing missing and invalid files, and deletes invalid objects', async () => {
    heads[`${ID}/p0/payslips/0.pdf`] = 'missing';
    heads[`${ID}/p0/payslips/1.pdf`] = { ContentLength: 200, ContentType: 'text/html' };
    const res = await handleCompleteSubmission(deps, { pathParameters: { id: ID } });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).files).toEqual([
      { fileRef: 'p0/payslips/0', reason: 'MISSING' },
      { fileRef: 'p0/payslips/1', reason: 'TYPE_MISMATCH' },
    ]);
    const deleted = s3Mock.commandCalls(DeleteObjectCommand).map((c) => c.args[0].input.Key);
    expect(deleted).toEqual([`${ID}/p0/payslips/1.pdf`]);
    expect(ddbMock.commandCalls(UpdateItemCommand)).toHaveLength(0);
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0);
  });

  it('flags a size mismatch', async () => {
    heads[`${ID}/p0/payslips/0.pdf`] = { ContentLength: 999, ContentType: 'application/pdf' };
    const res = await handleCompleteSubmission(deps, { pathParameters: { id: ID } });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).files).toEqual([{ fileRef: 'p0/payslips/0', reason: 'SIZE_MISMATCH' }]);
  });

  it('reverts to AWAITING_UPLOAD and returns 500 when enqueueing fails', async () => {
    sqsMock.on(SendMessageCommand).rejects(Object.assign(new Error('boom'), { name: 'QueueDoesNotExist' }));
    const res = await handleCompleteSubmission(deps, { pathParameters: { id: ID } });
    expect(res.statusCode).toBe(500);
    expect(ddbMock.commandCalls(UpdateItemCommand)).toHaveLength(2);
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(0);
  });

  it('still returns 200 when the email fails, and logs no personal data', async () => {
    sesMock.on(SendEmailCommand).rejects(Object.assign(new Error('jane@example.com'), { name: 'SesDown' }));
    const res = await handleCompleteSubmission(deps, { pathParameters: { id: ID } });
    expect(res.statusCode).toBe(200);
    const log = lines.join('\n');
    expect(log).not.toContain('jane@example.com');
    expect(log).not.toContain('Jane');
    expect(log).not.toContain('secret-a');
  });
});
