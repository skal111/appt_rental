import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { deleteSubmission, type DeleteSubmissionDeps } from '../deleteSubmission.js';
import { requireEnv } from './env.js';

const deps: DeleteSubmissionDeps = {
  s3: new S3Client({}),
  ddb: new DynamoDBClient({}),
  bucket: requireEnv('BUCKET_NAME'),
  approvedBucket: requireEnv('APPROVED_BUCKET_NAME'),
  table: requireEnv('TABLE_NAME'),
};

/**
 * Manual invoke by the Tenant with `{ "submissionId": "<ULID>" }`. No API route.
 * @param event The invoke payload.
 * @param event.submissionId The ULID of the submission to delete.
 * @returns The submission id and the number of deleted objects.
 */
export const handler = (event: { submissionId?: string }) => deleteSubmission(deps, event.submissionId ?? '');
