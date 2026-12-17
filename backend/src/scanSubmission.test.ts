import { readFileSync } from 'node:fs';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { SQSClient } from '@aws-sdk/client-sqs';
import { PDFDocument } from '@cantoo/pdf-lib';
import { marshall } from '@aws-sdk/util-dynamodb';
import { loadConfig } from '@appart/shared';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { scanSubmission, type ScanSubmissionDeps } from './scanSubmission.js';

const ID = '01HZX3Y5N7Q8R9S0T1V2W3X4Y5';
const config = loadConfig(JSON.parse(readFileSync(new URL('../../config/site.json', import.meta.url), 'utf8')));
const creds = { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' };
const s3 = new S3Client({ region: 'eu-central-2', credentials: creds });
const ddb = new DynamoDBClient({ region: 'eu-central-2' });
const bedrock = new BedrockRuntimeClient({ region: 'eu-central-2' });
const ses = new SESv2Client({ region: 'eu-central-2' });
const sqs = new SQSClient({ region: 'eu-central-2' });
const s3Mock = mockClient(s3);
const ddbMock = mockClient(ddb);
const bedrockMock = mockClient(bedrock);
const sesMock = mockClient(ses);
mockClient(sqs);

const deps: ScanSubmissionDeps = {
  s3,
  ddb,
  bedrock,
  ses,
  sqs,
  bucket: 'bkt',
  approvedBucket: 'approved',
  table: 'tbl',
  dlqUrl: 'q',
  from: 'noreply@example.com',
  modelId: 'eu.model',
  config,
  now: () => new Date('2025-01-15T00:00:00Z'),
  sleep: async () => {},
};

const docs = ['application-form', 'payslips', 'identity', 'non-prosecution'].map((docId) => ({
  docId,
  s3Keys: [`${ID}/p0/${docId}/0.pdf`],
  contentTypes: ['application/pdf'],
  sizes: [10],
}));
const record = (status = 'RECEIVED') => ({
  id: ID,
  status,
  lang: 'en',
  moveInDate: '2025-03-01',
  createdAt: '2025-01-01T00:00:00Z',
  parties: [
    { fullName: 'Jane Doe', email: 'jane@example.com', phone: '1', declaredMonthlyIncomeChf: 7000, documents: docs },
  ],
  furniture: { items: [], totalChf: 0 },
});

// Model output: names read on each document and each payslip; one combined payslip file holds 3 months.
const modelJson = (income: number, prosecutions = false, payslipName = 'DOE Jane') =>
  JSON.stringify({
    parties: [
      {
        partyIndex: 0,
        documents: docs.map((d) => ({
          docId: d.docId,
          detectedType: d.docId,
          matchesDeclaredType: true,
          confidence: 'high',
          names: d.docId === 'payslips' ? [] : ['Jane Doe'],
          nameConfidence: 'high',
        })),
        payslips: [1, 2, 3].map(() => ({ name: payslipName, grossChf: income, confidence: 'high' })),
        certificateIssueDate: '2025-01-01',
        certificateShowsProsecutions: prosecutions,
        certificateConfidence: 'high',
      },
    ],
    reasonText: 'ok',
  });
const converse = (text: string) => ({
  output: { message: { role: 'assistant' as const, content: [{ text }] } },
  usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
});

function setup(spent = 0, status = 'RECEIVED') {
  ddbMock.on(GetItemCommand, { Key: { id: { S: ID } } }).resolves({ Item: marshall(record(status)) });
  ddbMock
    .on(GetItemCommand, { Key: { id: { S: 'usage#ai-spend' } } })
    .resolves({ Item: marshall({ id: 'usage#ai-spend', spentUsd: spent }) });
  ddbMock.on(UpdateItemCommand).resolves({});
  // Each stored file is a real one-page PDF whose page width tells which document it is.
  s3Mock.on(GetObjectCommand).callsFake((i: { Key: string }) => ({
    Body: { transformToByteArray: async () => pdfByKey.get(i.Key) ?? new Uint8Array([1, 2, 3]) } as never,
  }));
  s3Mock.on(PutObjectCommand).callsFake(() => {
    calls.push('put');
    return {};
  });
  sesMock.on(SendEmailCommand).callsFake(() => {
    calls.push('mail');
    return {};
  });
}
const calls: string[] = [];
const WIDTH: Record<string, number> = { 'application-form': 101, payslips: 104, identity: 102, 'non-prosecution': 103 };
const pdfByKey = new Map<string, Uint8Array>();
beforeAll(async () => {
  for (const d of docs) {
    const pdf = await PDFDocument.create();
    pdf.addPage([WIDTH[d.docId]!, 100]);
    pdfByKey.set(d.s3Keys[0]!, await pdf.save());
  }
});
const puts = () => s3Mock.commandCalls(PutObjectCommand).map((c) => c.args[0].input);
const mailText = () => sesMock.commandCalls(SendEmailCommand).at(-1)!.args[0].input.Content!.Simple!.Body!.Text!.Data!;
const updates = () => ddbMock.commandCalls(UpdateItemCommand).map((c) => c.args[0].input);

beforeEach(() => {
  calls.length = 0;
  s3Mock.reset();
  ddbMock.reset();
  bedrockMock.reset();
  sesMock.reset();
});

describe('scanSubmission', () => {
  it('passes, bounds output tokens, records spend, and emails the Tenant', async () => {
    setup();
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000)));
    expect(await scanSubmission(deps, ID)).toBe('PASSED');
    const call = bedrockMock.commandCalls(ConverseCommand)[0]!.args[0].input;
    expect(call.modelId).toBe('eu.model');
    expect(call.inferenceConfig?.maxTokens).toBeGreaterThan(0);
    expect(updates().some((u) => u.UpdateExpression === 'ADD spentUsd :v')).toBe(true);
    expect(sesMock.commandCalls(SendEmailCommand)).toHaveLength(1);
  });

  it('on a positive decision, stores one combined PDF named after the submission, then emails its location', async () => {
    setup();
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000)));
    expect(await scanSubmission(deps, ID)).toBe('PASSED');
    const [put] = puts();
    expect(put).toMatchObject({ Bucket: 'approved', Key: `${ID}.pdf`, ContentType: 'application/pdf' });
    const merged = await PDFDocument.load(put!.Body as Uint8Array);
    // régie form, ID, debt extract, payslips
    expect(merged.getPages().map((p) => p.getWidth())).toEqual([101, 102, 103, 104]);
    expect(calls).toEqual(['put', 'mail']);
    expect(mailText()).toContain(ID);
    expect(mailText()).toContain(`s3://approved/${ID}.pdf`);
  });

  it('asks for a manual review instead when the combined PDF cannot be built', async () => {
    setup();
    pdfByKey.set(docs[2]!.s3Keys[0]!, new Uint8Array([1, 2, 3])); // not a readable PDF
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000)));
    try {
      expect(await scanSubmission(deps, ID)).toBe('NEEDS_REVIEW');
      expect(puts()).toHaveLength(0);
      expect(JSON.stringify(updates())).toContain('The combined PDF could not be built');
      expect(mailText()).not.toContain('s3://');
    } finally {
      const pdf = await PDFDocument.create();
      pdf.addPage([WIDTH['identity']!, 100]);
      pdfByKey.set(docs[2]!.s3Keys[0]!, await pdf.save());
    }
  });

  it('rejects on high-confidence low income and emails only the Tenant, never the Applicant', async () => {
    setup();
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(1000)));
    expect(await scanSubmission(deps, ID)).toBe('REJECTED');
    const mails = sesMock.commandCalls(SendEmailCommand);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.args[0].input.Destination?.ToAddresses).toEqual([deps.config.tenantEmail]);
    expect(puts()).toHaveLength(0); // only positive applications get a combined PDF
  });

  it("rejects a payslip in somebody else's name and stores no name read on the documents", async () => {
    setup();
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000, false, 'Elon Musk')));
    expect(await scanSubmission(deps, ID)).toBe('REJECTED');
    const stored = JSON.stringify(updates().find((u) => u.UpdateExpression?.startsWith('SET')));
    expect(stored).toContain('NAME_MISMATCH');
    expect(stored).not.toMatch(/Elon|Musk/);
  });

  it('never sends the declared names to Bedrock: names are compared in code', async () => {
    setup();
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000)));
    await scanSubmission(deps, ID);
    const input = bedrockMock.commandCalls(ConverseCommand)[0]!.args[0].input;
    const text = JSON.stringify({ system: input.system, messages: input.messages }, (_, v) =>
      v instanceof Uint8Array ? undefined : v,
    );
    expect(text).not.toContain('Jane');
  });

  it('never sends a non-PDF object to Bedrock and asks for a manual review instead', async () => {
    setup();
    const image = { ...docs[0]!, contentTypes: ['image/png'] };
    const rec = record();
    ddbMock.on(GetItemCommand, { Key: { id: { S: ID } } }).resolves({
      Item: marshall({ ...rec, parties: [{ ...rec.parties[0]!, documents: [image] }] }),
    });
    bedrockMock.on(ConverseCommand).resolves(converse(modelJson(7000)));
    expect(await scanSubmission(deps, ID)).toBe('NEEDS_REVIEW');
    expect(bedrockMock.commandCalls(ConverseCommand)).toHaveLength(0);
  });

  it('yields NEEDS_REVIEW on Bedrock failure', async () => {
    setup();
    bedrockMock.on(ConverseCommand).rejects(new Error('boom'));
    expect(await scanSubmission(deps, ID)).toBe('NEEDS_REVIEW');
  });

  it('yields NEEDS_REVIEW on unparseable output', async () => {
    setup();
    bedrockMock.on(ConverseCommand).resolves(converse('not json'));
    expect(await scanSubmission(deps, ID)).toBe('NEEDS_REVIEW');
  });

  it('skips Bedrock when the AI budget is reached', async () => {
    setup(config.aiSpendCapUsd);
    expect(await scanSubmission(deps, ID)).toBe('NEEDS_REVIEW');
    expect(bedrockMock.commandCalls(ConverseCommand)).toHaveLength(0);
    const stored = updates().find((u) => u.UpdateExpression?.startsWith('SET'));
    expect(JSON.stringify(stored)).toContain('AI budget reached');
  });

  it('does nothing when the record is not RECEIVED', async () => {
    setup(0, 'PASSED');
    expect(await scanSubmission(deps, ID)).toBe('SKIPPED');
    expect(bedrockMock.commandCalls(ConverseCommand)).toHaveLength(0);
  });
});
