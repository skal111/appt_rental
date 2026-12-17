import { describe, expect, it } from 'vitest';
import { createLogger, formatLog, REDACTED } from './logger.js';

describe('PII-free logger', () => {
  it('logs id, status, and error code only', () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l));
    log.error('scan_failed', { submissionId: 'abc-123', status: 'FAILED', errorCode: 'BEDROCK_TIMEOUT' });
    expect(JSON.parse(lines[0] as string)).toEqual({
      level: 'error',
      event: 'scan_failed',
      submissionId: 'abc-123',
      status: 'FAILED',
      errorCode: 'BEDROCK_TIMEOUT',
    });
  });

  it('replaces free-text values (e.g. names or emails) with a placeholder', () => {
    const out = formatLog('info', 'done', {
      submissionId: 'jane@example.com',
      status: 'Jane Doe',
      errorCode: 'income 85000',
    });
    expect(out).not.toMatch(/jane|example|Doe|85000/i);
    expect(out).toContain(REDACTED);
  });

  it('ignores extra properties passed at runtime', () => {
    const out = formatLog('warn', 'x', { submissionId: 'a1', name: 'Jane' } as never);
    expect(out).not.toContain('Jane');
  });
});
