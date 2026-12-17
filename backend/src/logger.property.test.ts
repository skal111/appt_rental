import fc from 'fast-check';
import { describe, it } from 'vitest';
import { createLogger, formatLog, type LogLevel } from './logger.js';

// Feature: apartment-lease-takeover, Property 16: Logs contain no personal data
// **Validates: Requirements 8.9**

const word = fc.stringMatching(/^[A-Za-zÀ-ÿ]{2,12}$/);

/** Personal data values; each contains a character that is not a valid log token. */
const name = fc.tuple(word, word).map(([a, b]) => `${a} ${b}`);
const email = fc.tuple(word, word, word).map(([u, d, t]) => `${u}@${d}.${t}`);
const phone = fc.stringMatching(/^[0-9]{9,10}$/).map((n) => `+41 ${n}`);
const income = fc.integer({ min: 1000, max: 999999 }).map((n) => `CHF ${n}`);
const fileName = fc.tuple(word, word).map(([a, b]) => `${a} ${b}.pdf`);
const documentText = fc.array(word, { minLength: 3, maxLength: 12 }).map((ws) => ws.join(' ') + '\n');

const pii = fc.oneof(name, email, phone, income, fileName, documentText);

const level = fc.constantFrom<LogLevel>('info', 'warn', 'error');
const slot = fc.oneof(pii, fc.constant(undefined));

describe('Property 16: Logs contain no personal data', () => {
  it('never writes personal data passed through any field or the event name', () => {
    fc.assert(
      fc.property(
        level,
        pii,
        fc.record({ submissionId: slot, status: slot, errorCode: slot }),
        fc.record({ name, email, phone, income, fileName, documentText }),
        (lvl, event, fields, extras) => {
          const lines: string[] = [];
          const log = createLogger((l) => lines.push(l));
          // Extra runtime properties (not part of the type) must also be dropped.
          const input = { ...extras, ...fields } as never;
          log[lvl](event, input);

          const output = lines.join('\n');
          const leaked = [event, ...Object.values(fields), ...Object.values(extras)].filter(
            (v): v is string => v !== undefined && output.includes(v),
          );
          return leaked.length === 0 && formatLog(lvl, event, input) === lines[0];
        },
      ),
      { numRuns: 200 },
    );
  });
});
