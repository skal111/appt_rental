/**
 * deleteSubmission (Requirements 8.6, 8.13, 11.11).
 *
 * Invoked manually or from the CLI by the Tenant only. Deletes every object
 * under the `{id}/` prefix (all Parties), paging through listings of more than
 * 1000 objects, then deletes the DynamoDB record. Objects go first so a failure
 * leaves the record in place and the call can be repeated.
 */
import { DynamoDBClient, DeleteItemCommand } from '@aws-sdk/client-dynamodb';
import { DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { approvedPdfKey } from '@appart/shared';

export interface DeleteSubmissionDeps {
  readonly s3: S3Client;
  readonly ddb: DynamoDBClient;
  readonly bucket: string;
  /** Bucket of the combined PDFs of positive applications. */
  readonly approvedBucket: string;
  readonly table: string;
}

export interface DeleteSubmissionResult {
  readonly submissionId: string;
  readonly deletedObjects: number;
}

/** ULID: 26 Crockford base32 characters. Rejects anything that could widen the prefix. */
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export class InvalidSubmissionIdError extends Error {
  constructor() {
    super('INVALID_SUBMISSION_ID');
    this.name = 'InvalidSubmissionIdError';
  }
}

/**
 * Deletes every S3 object stored under the submission prefix, the combined PDF of a
 * positive application (deleting a missing key succeeds), then the record.
 * @param deps S3 client, both bucket names and table name.
 * @param submissionId The submission ULID; anything else is rejected.
 * @returns The submission id and the number of deleted objects.
 */
export async function deleteSubmission(
  deps: DeleteSubmissionDeps,
  submissionId: string,
): Promise<DeleteSubmissionResult> {
  if (!ULID_PATTERN.test(submissionId)) throw new InvalidSubmissionIdError();
  const prefix = `${submissionId}/`;
  let deletedObjects = 0;
  let continuationToken: string | undefined;

  do {
    const page = await deps.s3.send(
      new ListObjectsV2Command({
        Bucket: deps.bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
    if (keys.length > 0) {
      const res = await deps.s3.send(
        new DeleteObjectsCommand({
          Bucket: deps.bucket,
          Delete: { Objects: keys, Quiet: true },
        }),
      );
      if (res.Errors && res.Errors.length > 0) throw new Error('S3_DELETE_FAILED');
      deletedObjects += keys.length;
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.approvedBucket, Key: approvedPdfKey(submissionId) }));
  await deps.ddb.send(new DeleteItemCommand({ TableName: deps.table, Key: { id: { S: submissionId } } }));

  return { submissionId, deletedObjects };
}
