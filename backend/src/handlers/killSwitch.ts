import { CloudFrontClient } from '@aws-sdk/client-cloudfront';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { runKillSwitch, type KillSwitchDeps } from '../killSwitch.js';
import { requireEnv, siteConfig } from './env.js';

const config = siteConfig();

const deps: KillSwitchDeps = {
  lambda: new LambdaClient({}),
  // CloudFront is a global service; the SDK resolves its global endpoint.
  cloudfront: new CloudFrontClient({}),
  ses: new SESv2Client({}),
  functionNames: requireEnv('APP_FUNCTION_NAMES')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n !== ''),
  selfFunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME,
  distributionId: requireEnv('DISTRIBUTION_ID'),
  from: requireEnv('SES_FROM'),
  tenantEmail: config.tenantEmail,
  tenantLang: config.tenantLang,
  appShortName: config.appShortName,
};

/** Subscribed to the budget SNS topic; the event content is not needed. */
export const handler = async (): Promise<void> => {
  await runKillSwitch(deps);
};
