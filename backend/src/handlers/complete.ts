import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { SQSClient } from '@aws-sdk/client-sqs';
import { handleCompleteSubmission, type CompleteSubmissionDeps } from '../completeSubmission.js';
import type { HttpEvent } from '../createSubmission.js';
import { requireEnv, siteConfig } from './env.js';

const deps: CompleteSubmissionDeps = {
  s3: new S3Client({}),
  ddb: new DynamoDBClient({}),
  sqs: new SQSClient({}),
  ses: new SESv2Client({}),
  bucket: requireEnv('BUCKET_NAME'),
  table: requireEnv('TABLE_NAME'),
  scanQueueUrl: requireEnv('SCAN_QUEUE_URL'),
  dlqUrl: requireEnv('DLQ_URL'),
  from: requireEnv('SES_FROM'),
  config: siteConfig(),
};

/**
 * Serves `POST /submissions/{id}/complete`.
 * @param event The API Gateway HTTP event.
 * @returns The HTTP response for API Gateway.
 */
export const handler = (event: HttpEvent) => handleCompleteSubmission(deps, event);
