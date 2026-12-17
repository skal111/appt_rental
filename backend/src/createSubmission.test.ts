import { readFileSync } from 'node:fs';
import { DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { marshall } from '@aws-sdk/util-dynamodb';
import { loadConfig } from '@appart/shared';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SubmissionNotAwaitingUploadError,
  SubmissionValidationError,
  UnknownFileRefError,
  createSubmission,
  handleReissueUploads,
  reissueUploads,
} from './createSubmission.js';

const ID = '01HZX3Y5N7Q8R9S0T1V2W3X4Y5';
const config = loadConfig(JSON.parse(readFileSync(new URL('../../config/site.json', import.meta.url), 'utf8')));
const s3 = new S3Client({
  region: 'eu-central-2',
  credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' },
});
const ddb = new DynamoDBClient({ region: 'eu-central-2' });
const ddbMock = mockClient(ddb);
const now = new Date('2025-01-01T00:00:00Z');
const deps = { s3, ddb, bucket: 'bkt', table: 'tbl', config, now: () => now, newId: () => ID };

const files = (name: string) => [
  { docId: 'application-form', name, type: 'application/pdf', size: 1000 },
  { docId: 'payslips', name: 'a.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'payslips', name: 'b.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'payslips', name: 'c.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'identity', name: 'id.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'non-prosecution', name: 'np.pdf', type: 'application/pdf', size: 1000 },
];
const party = (name: string) => ({
  fullName: 'Jane Doe',
  email: 'jane@example.com',
  phone: '+41 79 123 45 67',
  declaredMonthlyIncomeChf: 7000,
  files: files(name),
});
const payload = (extra: Record<string, unknown> = {}) => ({
  moveInDate: '2027-02-15',
  lang: 'en',
  parties: [party('secret name.pdf')],
  furnitureIds: [config.furnitureCatalog[0]!.id, config.furnitureCatalog[2]!.id],
  ...extra,
});

beforeEach(() => {
  ddbMock.reset();
  ddbMock.on(PutItemCommand).resolves({});
});

describe('createSubmission', () => {
  it('writes the record and returns fixed-key presigned POSTs', async () => {
    const res = await createSubmission(deps, payload());
    expect(res.submissionId).toBe(ID);
    expect(res.uploads).toHaveLength(6);
    const slip = res.uploads.find((u) => u.fileRef === 'p0/payslips/2')!;
    expect(slip.fields.key).toBe(`${ID}/p0/payslips/2.pdf`);
    expect(slip.fields['Content-Type']).toBe('application/pdf');
    const policy = JSON.parse(Buffer.from(slip.fields.Policy!, 'base64').toString());
    expect(policy.conditions).toContainEqual(['content-length-range', 1, 10 * 1024 * 1024]);
    expect(policy.conditions).toContainEqual(['eq', '$Content-Type', 'application/pdf']);
    const exp = new Date(policy.expiration).getTime();
    expect(exp).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect(JSON.stringify(res)).not.toContain('secret name');

    const item = ddbMock.commandCalls(PutItemCommand)[0]!.args[0].input;
    const rec = item.Item!;
    expect(rec.status!.S).toBe('AWAITING_UPLOAD');
    expect(rec.expiresAt!.N).toBe(String(1735689600 + 180 * 86400));
    expect(rec.furniture!.M!.totalChf!.N).toBe('500');
    // No consent is collected any more, so none is stored.
    expect(rec.consentAt).toBeUndefined();
    expect(rec.coApplicantConsentConfirmed).toBeUndefined();
  });

  it('ignores client-supplied prices and totals', async () => {
    await createSubmission(deps, payload({ furniture: { totalChf: 1 }, totalChf: 1 }));
    const rec = ddbMock.commandCalls(PutItemCommand)[0]!.args[0].input.Item!;
    expect(rec.furniture!.M!.totalChf!.N).toBe('500');
  });

  it('rejects an image upload without writing: documents are PDF only', async () => {
    const withImage = {
      ...party('x.pdf'),
      files: files('x.pdf').map((f) => (f.docId === 'identity' ? { ...f, type: 'image/jpeg' } : f)),
    };
    await expect(createSubmission(deps, payload({ parties: [withImage] }))).rejects.toBeInstanceOf(
      SubmissionValidationError,
    );
    expect(ddbMock.commandCalls(PutItemCommand)).toHaveLength(0);
  });

  it('rejects a payload over 50 MB without writing', async () => {
    const big = party('x.pdf');
    big.files = big.files.map((f) => ({ ...f, size: 9 * 1024 * 1024 }));
    await expect(createSubmission(deps, payload({ parties: [big] }))).rejects.toBeInstanceOf(SubmissionValidationError);
    expect(ddbMock.commandCalls(PutItemCommand)).toHaveLength(0);
  });
});

describe('reissueUploads', () => {
  const stored = (status: string) =>
    marshall({
      id: ID,
      status,
      parties: [
        {
          documents: [
            {
              docId: 'identity',
              s3Keys: [`${ID}/p0/identity/0.pdf`],
              contentTypes: ['application/pdf'],
              sizes: [10],
              names: ['id.pdf'],
            },
          ],
        },
      ],
    });

  it('returns fresh POSTs while AWAITING_UPLOAD', async () => {
    ddbMock.on(GetItemCommand).resolves({ Item: stored('AWAITING_UPLOAD') });
    const res = await reissueUploads(deps, ID, ['p0/identity/0']);
    expect(res.uploads[0]!.fields.key).toBe(`${ID}/p0/identity/0.pdf`);
  });

  it('refuses other statuses and unknown refs', async () => {
    ddbMock.on(GetItemCommand).resolves({ Item: stored('RECEIVED') });
    await expect(reissueUploads(deps, ID, ['p0/identity/0'])).rejects.toBeInstanceOf(SubmissionNotAwaitingUploadError);
    ddbMock.on(GetItemCommand).resolves({ Item: stored('AWAITING_UPLOAD') });
    await expect(reissueUploads(deps, ID, ['p1/identity/0'])).rejects.toBeInstanceOf(UnknownFileRefError);
  });

  it('maps errors to HTTP codes', async () => {
    ddbMock.on(GetItemCommand).resolves({});
    const r = await handleReissueUploads(deps, {
      body: JSON.stringify({ fileRefs: ['p0/identity/0'] }),
      pathParameters: { id: ID },
    });
    expect(r.statusCode).toBe(404);
  });
});
