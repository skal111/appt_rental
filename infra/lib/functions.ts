import { resourceName } from '@appart/shared';

export interface AppFunctionSpec {
  /** Purpose suffix of the resource name, e.g. `scan-submission`. */
  readonly purpose: string;
  /** Reserved concurrency set by the stack; undefined means unreserved. */
  readonly reservedConcurrency?: number;
}

/**
 * The application Lambda functions and their original reserved concurrency.
 * The stack creates them from this table and the reset script restores these
 * values after the kill switch fired (Requirement 14.8).
 */
export const APP_FUNCTIONS = {
  create: { purpose: 'create-submission' },
  complete: { purpose: 'complete-submission' },
  scan: { purpose: 'scan-submission', reservedConcurrency: 2 },
  delete: { purpose: 'delete-submission' },
} as const satisfies Record<string, AppFunctionSpec>;

export type AppFunctionKey = keyof typeof APP_FUNCTIONS;

/** Purpose of the kill switch function, which is never stopped by itself. */
export const KILL_SWITCH_PURPOSE = 'kill-switch';

/** Purpose of the CloudFront distribution (its name is the distribution comment). */
export const DISTRIBUTION_PURPOSE = 'site';

/**
 * Application function names with their original reserved concurrency.
 * @param appShortName Short application name used to build the Lambda function names.
 * @returns One entry per application function with its name and optional reserved concurrency.
 */
export function appFunctionTargets(appShortName: string): { name: string; reservedConcurrency?: number }[] {
  return Object.values(APP_FUNCTIONS).map((spec: AppFunctionSpec) => ({
    name: resourceName('lambda', appShortName, spec.purpose),
    reservedConcurrency: spec.reservedConcurrency,
  }));
}
