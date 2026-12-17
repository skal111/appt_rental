import { readFileSync } from 'node:fs';
import path from 'node:path';
import { App } from 'aws-cdk-lib';
import { CertificateStack } from '../lib/certificate-stack.js';
import { AppStack, findRepoRoot } from '../lib/app-stack.js';
import { BudgetStack } from '../lib/budget-stack.js';
import { loadInfraConfig } from '../lib/config.js';

const repoRoot = findRepoRoot();
// Throws a ConfigError naming the missing key, which fails synthesis.
const config = loadInfraConfig(JSON.parse(readFileSync(path.join(repoRoot, 'config', 'site.json'), 'utf8')));

const account = process.env['CDK_DEFAULT_ACCOUNT'];
if (!account) throw new Error('CDK_DEFAULT_ACCOUNT is not set: configure AWS credentials before synthesis');

const app = new App();
const certificateStack = new CertificateStack(app, 'CertificateStack', { config, account });
const appStack = new AppStack(app, 'AppStack', {
  config,
  account,
  repoRoot,
  certificate: certificateStack.certificate,
  crossRegionReferences: true,
});
appStack.addDependency(certificateStack);
// The budget lives in us-east-1 (AWS::Budgets::Budget is not available in
// eu-central-2) and needs the AppStack topic policy to exist first.
const budgetStack = new BudgetStack(app, 'BudgetStack', {
  config,
  account,
  alertTopicArn: appStack.budgetTopicArn,
});
budgetStack.addDependency(appStack);
