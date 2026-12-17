import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { SQSClient } from '@aws-sdk/client-sqs';
import { handleScanEvent, type ScanSubmissionDeps, type SqsEvent } from '../scanSubmission.js';
import { requireEnv, siteConfig } from './env.js';

const deps: ScanSubmissionDeps = {
  s3: new S3Client({}),
  ddb: new DynamoDBClient({}),
  bedrock: new BedrockRuntimeClient({}),
  ses: new SESv2Client({}),
  sqs: new SQSClient({}),
  bucket: requireEnv('BUCKET_NAME'),
  approvedBucket: requireEnv('APPROVED_BUCKET_NAME'),
  table: requireEnv('TABLE_NAME'),
  dlqUrl: requireEnv('DLQ_URL'),
  from: requireEnv('SES_FROM'),
  modelId: requireEnv('MODEL_ID'),
  config: siteConfig(),
};

/**
 * SQS trigger for the scan queue.
 * @param event The SQS event carrying submission ids.
 * @returns The ids of the messages that failed, for partial batch retry.
 */
export const handler = (event: SqsEvent) => handleScanEvent(deps, event);
