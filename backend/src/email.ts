/**
 * Email sending with SES (Requirements 5.2, 5.4, 7.1-7.3).
 *
 * Every email goes to the Tenant and to nobody else: an Applicant never receives
 * an email, so never learns the Tenant's address. The IAM policy enforces the
 * same rule (`ses:Recipients`), so a bug here cannot reach an Applicant either.
 *
 * Sends plain-text plus HTML emails through SES (the client is created in the
 * configured region by the caller). A failed send is attempted up to 3 times;
 * after the last failure a PII-free message goes to the dead-letter queue and
 * an entry is appended to the record's `emailFailures`. Failure records hold
 * only the submission id, the email kind, a recipient role, and an error code:
 * never an address, name, subject, or body.
 */
import { DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { Email } from '@appart/shared';
import { createLogger, type Logger } from './logger.js';

export const MAX_EMAIL_ATTEMPTS = 3;

export type RecipientRole = 'tenant';

export interface EmailContext {
  /** Submission id (ULID). */
  readonly submissionId: string;
  /** Identifier-like label such as `received`, `passed`, `rejected`. Never user input. */
  readonly kind: string;
  readonly role: RecipientRole;
}

export interface SendEmailDeps {
  readonly ses: SESv2Client;
  readonly ddb: DynamoDBClient;
  readonly sqs: SQSClient;
  readonly table: string;
  readonly dlqUrl: string;
  /** Verified SES sender address. */
  readonly from: string;
  /** Tenant address: the only recipient of every email. */
  readonly tenantEmail: string;
  readonly logger?: Logger;
  /** Delay between attempts; injectable for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly baseDelayMs?: number;
}

export interface SendEmailResult {
  readonly sent: boolean;
  readonly attempts: number;
  readonly errorCode?: string;
}

/** The only shape written to the DLQ and `emailFailures`. */
export interface EmailFailureRecord {
  readonly submissionId: string;
  readonly kind: string;
  readonly role: RecipientRole;
  readonly errorCode: string;
  readonly at: string;
}

const CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Reduces an SDK error to a safe code (its name); never its message.
 * @param err The error thrown by the email client.
 * @returns The error name when it is a safe code, otherwise SES_ERROR.
 */
export function errorCodeOf(err: unknown): string {
  const name = err instanceof Error ? err.name : undefined;
  return name && CODE_PATTERN.test(name) ? name : 'SES_ERROR';
}

/**
 * Formats one `emailFailures` entry. Contains no personal content.
 * @param f The failure record to format.
 * @returns The entry as a string for the `emailFailures` list.
 */
export function formatFailureEntry(f: EmailFailureRecord): string {
  return `${f.at}|${f.kind}|${f.role}|${f.errorCode}`;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Sends one email through SES with exponential backoff; after the last failed attempt records the failure.
 * @param deps AWS clients, queue URL and retry settings.
 * @param email The message to send.
 * @param ctx The submission id, email kind and recipient role, used for logs and failure records.
 * @returns Whether the email was sent, the attempts made, and the error code on failure.
 */
export async function sendEmail(deps: SendEmailDeps, email: Email, ctx: EmailContext): Promise<SendEmailResult> {
  const logger = deps.logger ?? createLogger();
  const sleep = deps.sleep ?? defaultSleep;
  const baseDelay = deps.baseDelayMs ?? 200;
  const to = deps.tenantEmail;
  let errorCode = 'SES_ERROR';

  for (let attempt = 1; attempt <= MAX_EMAIL_ATTEMPTS; attempt++) {
    try {
      await deps.ses.send(
        new SendEmailCommand({
          FromEmailAddress: deps.from,
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: email.subject, Charset: 'UTF-8' },
              Body: {
                Text: { Data: email.text, Charset: 'UTF-8' },
                Html: { Data: email.html, Charset: 'UTF-8' },
              },
            },
          },
        }),
      );
      logger.info('email.sent', { submissionId: ctx.submissionId, status: ctx.kind });
      return { sent: true, attempts: attempt };
    } catch (err) {
      errorCode = errorCodeOf(err);
      logger.warn('email.attempt_failed', { submissionId: ctx.submissionId, errorCode });
      if (attempt < MAX_EMAIL_ATTEMPTS) await sleep(baseDelay * 2 ** (attempt - 1));
    }
  }

  const record: EmailFailureRecord = {
    submissionId: ctx.submissionId,
    kind: ctx.kind,
    role: ctx.role,
    errorCode,
    at: new Date().toISOString(),
  };
  await recordFailure(deps, record, logger);
  logger.error('email.failed', { submissionId: ctx.submissionId, errorCode });
  return { sent: false, attempts: MAX_EMAIL_ATTEMPTS, errorCode };
}

/**
 * Writes to the DLQ and the record; each step is isolated so one failing does not skip the other.
 * @param deps AWS clients, queue URL and table name.
 * @param record The failure to store.
 * @param logger Logger for the isolated step errors.
 * @returns A promise that resolves once both steps have been attempted.
 */
async function recordFailure(deps: SendEmailDeps, record: EmailFailureRecord, logger: Logger): Promise<void> {
  try {
    await deps.sqs.send(new SendMessageCommand({ QueueUrl: deps.dlqUrl, MessageBody: JSON.stringify(record) }));
  } catch (err) {
    logger.error('email.dlq_failed', { submissionId: record.submissionId, errorCode: errorCodeOf(err) });
  }
  try {
    await deps.ddb.send(
      new UpdateItemCommand({
        TableName: deps.table,
        Key: { id: { S: record.submissionId } },
        UpdateExpression: 'SET emailFailures = list_append(if_not_exists(emailFailures, :empty), :entry)',
        ExpressionAttributeValues: {
          ':empty': { L: [] },
          ':entry': { L: [{ S: formatFailureEntry(record) }] },
        },
      }),
    );
  } catch (err) {
    logger.error('email.record_failed', { submissionId: record.submissionId, errorCode: errorCodeOf(err) });
  }
}
