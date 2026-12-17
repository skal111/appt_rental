/**
 * Kill switch (Requirements 14.6, 14.7).
 *
 * Triggered by the budget SNS topic when the actual cost reaches 100 percent
 * of the Budget_Cap. It sets the reserved concurrency of every application
 * Lambda function to 0 (the kill switch itself is not in the list), disables
 * the CloudFront distribution, and emails the Tenant. Every step is attempted
 * even if an earlier one fails; the handler then throws so the asynchronous
 * invocation is retried. All steps are idempotent.
 */
import {
  GetDistributionConfigCommand,
  UpdateDistributionCommand,
  type CloudFrontClient,
} from '@aws-sdk/client-cloudfront';
import { PutFunctionConcurrencyCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import { SendEmailCommand, type SESv2Client } from '@aws-sdk/client-sesv2';
import type { Lang } from '@appart/shared';
import { errorCodeOf } from './email.js';
import { createLogger, type Logger } from './logger.js';

export interface KillSwitchDeps {
  readonly lambda: Pick<LambdaClient, 'send'>;
  readonly cloudfront: Pick<CloudFrontClient, 'send'>;
  readonly ses: Pick<SESv2Client, 'send'>;
  /** Application function names to stop; must not contain the kill switch itself. */
  readonly functionNames: readonly string[];
  /** Name of the kill switch function, excluded defensively from `functionNames`. */
  readonly selfFunctionName?: string;
  readonly distributionId: string;
  /** Verified SES sender address. */
  readonly from: string;
  readonly tenantEmail: string;
  readonly tenantLang: Lang;
  readonly appShortName: string;
  readonly logger?: Logger;
}

export interface KillSwitchResult {
  /** Functions whose reserved concurrency is now 0. */
  readonly stoppedFunctions: string[];
  /** True when the distribution is disabled (now or already before). */
  readonly distributionDisabled: boolean;
  readonly emailSent: boolean;
  /** Step identifiers that failed, with the error code. */
  readonly failures: { step: string; errorCode: string }[];
}

export class KillSwitchError extends Error {
  constructor(readonly result: KillSwitchResult) {
    super(`Kill switch incomplete: ${result.failures.map((f) => `${f.step}:${f.errorCode}`).join(', ')}`);
    this.name = 'KillSwitchError';
  }
}

/**
 * Sets `Enabled` on the distribution through GetDistributionConfig and
 * UpdateDistribution (with the ETag as IfMatch). Does nothing when the flag
 * already has the wanted value. Returns whether an update was made. Shared
 * with the reset script, which re-enables the distribution.
 * @param cloudfront CloudFront client.
 * @param distributionId The id of the distribution to change.
 * @param enabled The wanted value of `Enabled`.
 * @returns True when an update was made, false when the flag already had the wanted value.
 */
export async function setDistributionEnabled(
  cloudfront: Pick<CloudFrontClient, 'send'>,
  distributionId: string,
  enabled: boolean,
): Promise<boolean> {
  const current = await cloudfront.send(new GetDistributionConfigCommand({ Id: distributionId }));
  const config = current.DistributionConfig;
  if (!config) throw new Error(`Distribution ${distributionId} has no configuration`);
  if (config.Enabled === enabled) return false;
  await cloudfront.send(
    new UpdateDistributionCommand({
      Id: distributionId,
      IfMatch: current.ETag,
      DistributionConfig: { ...config, Enabled: enabled },
    }),
  );
  return true;
}

const MESSAGES: Record<Lang, { subject: (app: string) => string; body: (app: string) => string }> = {
  fr: {
    subject: (app) => `[${app}] Budget atteint : application arrêtée`,
    body: (app) =>
      `Le coût réel de l'application ${app} a atteint 100 % du budget AWS.\n\n` +
      `Le coupe-circuit a mis la concurrence réservée des fonctions Lambda à 0 ` +
      `et désactivé la distribution CloudFront. ` +
      `Le site n'accepte plus de candidatures et aucun document n'est analysé.\n\n` +
      `Pour rétablir l'application, lancez la commande de réinitialisation décrite dans le README ` +
      `(npm run reset-kill-switch -w @appart/infra).`,
  },
  en: {
    subject: (app) => `[${app}] Budget reached: application stopped`,
    body: (app) =>
      `The actual cost of the ${app} application reached 100 percent of the AWS budget.\n\n` +
      `The kill switch set the reserved concurrency of the Lambda functions to 0 ` +
      `and disabled the CloudFront distribution. ` +
      `The site no longer accepts applications and no documents are scanned.\n\n` +
      `To restore the application, run the reset command described in the README ` +
      `(npm run reset-kill-switch -w @appart/infra).`,
  },
};

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;');

/**
 * Stops the application: zeroes Lambda concurrency, disables CloudFront and emails the Tenant.
 * @param deps AWS clients, function names, distribution id and email settings.
 * @returns The stopped functions, the distribution and email state, and the failed steps.
 */
export async function runKillSwitch(deps: KillSwitchDeps): Promise<KillSwitchResult> {
  const logger = deps.logger ?? createLogger();
  const failures: { step: string; errorCode: string }[] = [];
  const stoppedFunctions: string[] = [];
  const targets = deps.functionNames.filter((n) => n !== deps.selfFunctionName);

  for (const FunctionName of targets) {
    try {
      await deps.lambda.send(new PutFunctionConcurrencyCommand({ FunctionName, ReservedConcurrentExecutions: 0 }));
      stoppedFunctions.push(FunctionName);
      logger.info('killswitch.function_stopped', { status: FunctionName });
    } catch (err) {
      const errorCode = errorCodeOf(err);
      failures.push({ step: `concurrency:${FunctionName}`, errorCode });
      logger.error('killswitch.function_failed', { status: FunctionName, errorCode });
    }
  }

  let distributionDisabled = false;
  try {
    await setDistributionEnabled(deps.cloudfront, deps.distributionId, false);
    distributionDisabled = true;
    logger.info('killswitch.distribution_disabled');
  } catch (err) {
    const errorCode = errorCodeOf(err);
    failures.push({ step: 'distribution', errorCode });
    logger.error('killswitch.distribution_failed', { errorCode });
  }

  let emailSent = false;
  try {
    const msg = MESSAGES[deps.tenantLang];
    const text = msg.body(deps.appShortName);
    await deps.ses.send(
      new SendEmailCommand({
        FromEmailAddress: deps.from,
        Destination: { ToAddresses: [deps.tenantEmail] },
        Content: {
          Simple: {
            Subject: { Data: msg.subject(deps.appShortName), Charset: 'UTF-8' },
            Body: {
              Text: { Data: text, Charset: 'UTF-8' },
              Html: {
                Data: text
                  .split('\n\n')
                  .map((p) => `<p>${escapeHtml(p)}</p>`)
                  .join(''),
                Charset: 'UTF-8',
              },
            },
          },
        },
      }),
    );
    emailSent = true;
    logger.info('killswitch.email_sent');
  } catch (err) {
    const errorCode = errorCodeOf(err);
    failures.push({ step: 'email', errorCode });
    logger.error('killswitch.email_failed', { errorCode });
  }

  const result = { stoppedFunctions, distributionDisabled, emailSent, failures };
  if (failures.length > 0) throw new KillSwitchError(result);
  return result;
}
