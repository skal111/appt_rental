/**
 * PII-free logger (Requirement 8.9).
 *
 * Accepts only a submission id, a status, and an error code. There is no
 * free-text field, so names, emails, phones, incomes, and document contents
 * cannot be passed. Values that do not match the expected token shapes are
 * replaced with a fixed placeholder instead of being written.
 */

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogFields {
  readonly submissionId?: string;
  readonly status?: string;
  readonly errorCode?: string;
}

export type LogSink = (line: string) => void;

/** Lowercase letters, digits, hyphen, underscore; up to 64 chars (ids). */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Status and error codes: identifier-like tokens, e.g. `SES_FAILED`, `scan.done`. */
const CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export const REDACTED = '[invalid]';

const safe = (value: string | undefined, pattern: RegExp): string | undefined =>
  value === undefined ? undefined : pattern.test(value) ? value : REDACTED;

const defaultSink: LogSink = (line) => {
  console.log(line);
};

/**
 * Builds the JSON line for a log entry. Only whitelisted keys are emitted.
 * @param level The severity.
 * @param event The event name.
 * @param fields The whitelisted fields to include.
 * @returns The log entry as one JSON line.
 */
export function formatLog(level: LogLevel, event: string, fields: LogFields = {}): string {
  const entry: Record<string, string> = {
    level,
    event: safe(event, CODE_PATTERN) ?? REDACTED,
  };
  const submissionId = safe(fields.submissionId, ID_PATTERN);
  const status = safe(fields.status, CODE_PATTERN);
  const errorCode = safe(fields.errorCode, CODE_PATTERN);
  if (submissionId !== undefined) entry['submissionId'] = submissionId;
  if (status !== undefined) entry['status'] = status;
  if (errorCode !== undefined) entry['errorCode'] = errorCode;
  return JSON.stringify(entry);
}

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

/**
 * Creates a logger that writes JSON lines to the given sink.
 * @param sink Receives each formatted line; defaults to the console.
 * @returns A logger with info, warn and error methods.
 */
export function createLogger(sink: LogSink = defaultSink): Logger {
  const emit =
    (level: LogLevel) =>
    (event: string, fields?: LogFields): void => {
      sink(formatLog(level, event, fields));
    };
  return { info: emit('info'), warn: emit('warn'), error: emit('error') };
}
