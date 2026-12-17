import { DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { sendEmail, type SendEmailDeps } from './email.js';

const ses = mockClient(SESv2Client);
const ddb = mockClient(DynamoDBClient);
const sqs = mockClient(SQSClient);
const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const email = { subject: 'Secret subject', text: 'Jane Doe body', html: '<p>x</p>' };
const ctx = { submissionId: ID, kind: 'passed', role: 'tenant' as const };
const logs: string[] = [];
const deps = (): SendEmailDeps => ({
  ses: new SESv2Client({ region: 'eu-central-2' }),
  ddb: new DynamoDBClient({ region: 'eu-central-2' }),
  sqs: new SQSClient({ region: 'eu-central-2' }),
  table: 't',
  dlqUrl: 'https://sqs/dlq',
  from: 'noreply@example.com',
  tenantEmail: 'tenant@example.com',
  logger: { info: (e) => logs.push(e), warn: (e) => logs.push(e), error: (e) => logs.push(e) },
  sleep: async () => {},
});

beforeEach(() => {
  ses.reset();
  ddb.reset();
  sqs.reset();
  logs.length = 0;
});

describe('sendEmail', () => {
  it('sends once on success and records nothing', async () => {
    ses.on(SendEmailCommand).resolves({});
    const r = await sendEmail(deps(), email, ctx);
    expect(r).toEqual({ sent: true, attempts: 1 });
    expect(ses.commandCalls(SendEmailCommand)[0]?.args[0].input.Destination?.ToAddresses).toEqual([
      'tenant@example.com',
    ]);
    expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(0);
    expect(ddb.commandCalls(UpdateItemCommand)).toHaveLength(0);
  });

  it('only ever sends to the tenant, even when a message carries another address', async () => {
    ses.on(SendEmailCommand).resolves({});
    // An applicant must never receive an email: a stray `to` on the message is ignored.
    const stray = { ...email, to: 'jane@example.com' };
    await sendEmail(deps(), stray, ctx);
    const input = ses.commandCalls(SendEmailCommand)[0]?.args[0].input;
    expect(input?.Destination).toEqual({ ToAddresses: ['tenant@example.com'] });
  });

  it('succeeds on the third attempt after two failures', async () => {
    ses.on(SendEmailCommand).rejectsOnce(new Error('x')).rejectsOnce(new Error('y')).resolves({});
    const r = await sendEmail(deps(), email, ctx);
    expect(r).toEqual({ sent: true, attempts: 3 });
    expect(sqs.commandCalls(SendMessageCommand)).toHaveLength(0);
  });

  it('after 3 failures sends to the DLQ and records emailFailures without personal content', async () => {
    const err = Object.assign(new Error('rejected jane@example.com Jane Doe'), { name: 'MessageRejected' });
    ses.on(SendEmailCommand).rejects(err);
    const r = await sendEmail(deps(), email, ctx);
    expect(r).toEqual({ sent: false, attempts: 3, errorCode: 'MessageRejected' });
    expect(ses.commandCalls(SendEmailCommand)).toHaveLength(3);
    const body = sqs.commandCalls(SendMessageCommand)[0]?.args[0].input.MessageBody ?? '';
    const update = JSON.stringify(ddb.commandCalls(UpdateItemCommand)[0]?.args[0].input);
    for (const s of [body, update]) expect(s).toContain('MessageRejected');
    for (const s of [body, update, logs.join('\n')]) expect(s).not.toMatch(/jane|Jane|Secret|example\.com/);
    expect(JSON.parse(body)).toMatchObject({ submissionId: ID, kind: 'passed', role: 'tenant' });
  });

  it('still records on the item when the DLQ send fails, and never throws', async () => {
    ses.on(SendEmailCommand).rejects(new Error('boom'));
    sqs.on(SendMessageCommand).rejects(new Error('sqs down'));
    const r = await sendEmail(deps(), email, ctx);
    expect(r.sent).toBe(false);
    expect(ddb.commandCalls(UpdateItemCommand)).toHaveLength(1);
  });
});
