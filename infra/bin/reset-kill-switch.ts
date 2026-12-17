/**
 * Reset command for the kill switch:
 *   npm run reset-kill-switch -w `@appart/infra` [-- --distribution-id E123ABC]
 * Uses the default AWS credentials, which need lambda:PutFunctionConcurrency,
 * lambda:DeleteFunctionConcurrency, cloudfront:ListDistributions,
 * cloudfront:GetDistributionConfig and cloudfront:UpdateDistribution.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CloudFrontClient } from '@aws-sdk/client-cloudfront';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { resourceName } from '@appart/shared';
import { findRepoRoot } from '../lib/app-stack.js';
import { APP_REGION, loadInfraConfig } from '../lib/config.js';
import { DISTRIBUTION_PURPOSE, appFunctionTargets } from '../lib/functions.js';
import { resetKillSwitch } from '../lib/reset-kill-switch.js';

const { values } = parseArgs({ options: { 'distribution-id': { type: 'string' } } });
const repoRoot = findRepoRoot();
const { site } = loadInfraConfig(JSON.parse(readFileSync(path.join(repoRoot, 'config', 'site.json'), 'utf8')));

try {
  await resetKillSwitch({
    lambda: new LambdaClient({ region: APP_REGION }),
    cloudfront: new CloudFrontClient({ region: 'us-east-1' }),
    functions: appFunctionTargets(site.appShortName),
    distributionId: values['distribution-id'],
    distributionComment: resourceName('cloudfront', site.appShortName, DISTRIBUTION_PURPOSE),
    log: (line) => console.log(line),
  });
  console.log(
    'Kill switch reset. AWS Budgets notifies once per threshold and month, so the kill switch ' +
      'does not fire again before next month unless you raise budgetCapUsd and redeploy.',
  );
} catch (err) {
  console.error(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
