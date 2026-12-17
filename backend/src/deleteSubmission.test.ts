import { DeleteItemCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidSubmissionIdError, deleteSubmission } from './deleteSubmission.js';

const ID = '01HZX3Y5N7Q8R9S0T1V2W3X4Y5';
const s3 = new S3Client({ region: 'eu-central-2' });
const ddb = new DynamoDBClient({ region: 'eu-central-2' });
const s3Mock = mockClient(s3);
const ddbMock = mockClient(ddb);
const deps = { s3, ddb, bucket: 'b', approvedBucket: 'approved', table: 't' };

beforeEach(() => {
  s3Mock.reset();
  ddbMock.reset();
  ddbMock.on(DeleteItemCommand).resolves({});
  s3Mock.on(DeleteObjectsCommand).resolves({});
  s3Mock.on(DeleteObjectCommand).resolves({});
});

describe('deleteSubmission', () => {
  it('pages through more than 1000 objects and deletes the record', async () => {
    const mk = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ Key: `${ID}/p1/a/${from + i}.pdf` }));
    s3Mock
      .on(ListObjectsV2Command)
      .resolvesOnce({ Contents: mk(0, 1000), IsTruncated: true, NextContinuationToken: 'n' })
      .resolvesOnce({ Contents: mk(1000, 5), IsTruncated: false });

    const res = await deleteSubmission(deps, ID);

    expect(res.deletedObjects).toBe(1005);
    const lists = s3Mock.commandCalls(ListObjectsV2Command);
    expect(lists).toHaveLength(2);
    expect(lists[0]!.args[0].input.Prefix).toBe(`${ID}/`);
    expect(lists[1]!.args[0].input.ContinuationToken).toBe('n');
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(2);
    expect(ddbMock.commandCalls(DeleteItemCommand)[0]!.args[0].input.Key).toEqual({
      id: { S: ID },
    });
  });

  it('also deletes the combined PDF of a positive application, before the record', async () => {
    s3Mock.on(ListObjectsV2Command).resolves({ IsTruncated: false });
    await deleteSubmission(deps, ID);
    const del = s3Mock.commandCalls(DeleteObjectCommand);
    expect(del.map((c) => c.args[0].input)).toEqual([{ Bucket: 'approved', Key: `${ID}.pdf` }]);
    expect(ddbMock.commandCalls(DeleteItemCommand)).toHaveLength(1);
  });

  it('keeps the record when the combined PDF cannot be deleted', async () => {
    s3Mock.on(ListObjectsV2Command).resolves({ IsTruncated: false });
    s3Mock.on(DeleteObjectCommand).rejects(Object.assign(new Error('x'), { name: 'AccessDenied' }));
    await expect(deleteSubmission(deps, ID)).rejects.toThrow();
    expect(ddbMock.commandCalls(DeleteItemCommand)).toHaveLength(0);
  });

  it('still deletes the record when no objects exist', async () => {
    s3Mock.on(ListObjectsV2Command).resolves({ IsTruncated: false });
    const res = await deleteSubmission(deps, ID);
    expect(res.deletedObjects).toBe(0);
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteItemCommand)).toHaveLength(1);
  });

  it('keeps the record when S3 reports a delete error', async () => {
    s3Mock.on(ListObjectsV2Command).resolves({ Contents: [{ Key: `${ID}/p1/a/1.pdf` }] });
    s3Mock.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'x', Code: 'AccessDenied' }] });
    await expect(deleteSubmission(deps, ID)).rejects.toThrow('S3_DELETE_FAILED');
    expect(ddbMock.commandCalls(DeleteItemCommand)).toHaveLength(0);
  });

  it('rejects ids that are not ULIDs', async () => {
    await expect(deleteSubmission(deps, '')).rejects.toBeInstanceOf(InvalidSubmissionIdError);
    await expect(deleteSubmission(deps, '../x')).rejects.toBeInstanceOf(InvalidSubmissionIdError);
    expect(s3Mock.commandCalls(ListObjectsV2Command)).toHaveLength(0);
  });
});
