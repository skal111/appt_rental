import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import {
  handleCreateSubmission,
  handleReissueUploads,
  type CreateSubmissionDeps,
  type HttpEvent,
} from '../createSubmission.js';
import { requireEnv, siteConfig } from './env.js';

const deps: CreateSubmissionDeps = {
  s3: new S3Client({}),
  ddb: new DynamoDBClient({}),
  bucket: requireEnv('BUCKET_NAME'),
  table: requireEnv('TABLE_NAME'),
  config: siteConfig(),
};

/**
 * Serves `POST /submissions` and `POST /submissions/{id}/uploads`.
 * @param event The API Gateway HTTP event.
 * @returns The HTTP response for API Gateway.
 */
export const handler = (event: HttpEvent) =>
  event.pathParameters?.id ? handleReissueUploads(deps, event) : handleCreateSubmission(deps, event);
