import {
  GetDistributionConfigCommand,
  ListDistributionsCommand,
  UpdateDistributionCommand,
} from '@aws-sdk/client-cloudfront';
import { DeleteFunctionConcurrencyCommand, PutFunctionConcurrencyCommand } from '@aws-sdk/client-lambda';
import { describe, expect, it } from 'vitest';
import { appFunctionTargets } from '../lib/functions.js';
import { findDistributionId, resetKillSwitch } from '../lib/reset-kill-switch.js';

type Cmd = { input: Record<string, unknown> };

function clients(opts: { enabled?: boolean; pages?: { Id: string; Comment: string }[][] } = {}) {
  const lambdaCalls: Cmd[] = [];
  const cfCalls: Cmd[] = [];
  const pages = opts.pages ?? [[{ Id: 'DIST1', Comment: 'cfn-apt_rental-site' }]];
  return {
    lambdaCalls,
    cfCalls,
    lambda: { send: (async (c: Cmd) => (lambdaCalls.push(c), {})) as never },
    cloudfront: {
      send: (async (c: Cmd) => {
        cfCalls.push(c);
        if (c instanceof ListDistributionsCommand) {
          const i = c.input.Marker ? Number(c.input.Marker) : 0;
          return {
            DistributionList: {
              Items: pages[i],
              IsTruncated: i + 1 < pages.length,
              NextMarker: String(i + 1),
            },
          };
        }
        if (c instanceof GetDistributionConfigCommand) {
          return { ETag: 'e1', DistributionConfig: { Enabled: opts.enabled ?? false } };
        }
        return {};
      }) as never,
    },
  };
}

describe('resetKillSwitch', () => {
  const functions = appFunctionTargets('apt_rental');

  it('restores reserved concurrency (delete when unreserved) and re-enables the distribution', async () => {
    const c = clients();
    const lines: string[] = [];
    const result = await resetKillSwitch({
      lambda: c.lambda,
      cloudfront: c.cloudfront,
      functions,
      distributionComment: 'cfn-apt_rental-site',
      log: (l) => lines.push(l),
    });
    const put = c.lambdaCalls.filter((x) => x instanceof PutFunctionConcurrencyCommand);
    const del = c.lambdaCalls.filter((x) => x instanceof DeleteFunctionConcurrencyCommand);
    expect(put.map((x) => x.input)).toEqual([
      { FunctionName: 'lam-apt_rental-scan-submission', ReservedConcurrentExecutions: 2 },
    ]);
    expect(del.map((x) => x.input['FunctionName'])).toEqual([
      'lam-apt_rental-create-submission',
      'lam-apt_rental-complete-submission',
      'lam-apt_rental-delete-submission',
    ]);
    const update = c.cfCalls.find((x) => x instanceof UpdateDistributionCommand);
    expect(update?.input).toMatchObject({ Id: 'DIST1', IfMatch: 'e1', DistributionConfig: { Enabled: true } });
    expect(result.distributionId).toBe('DIST1');
    expect(result.distributionUpdated).toBe(true);
    expect(result.restoredFunctions).toHaveLength(4);
    expect(lines.length).toBeGreaterThan(0);
  });

  it('uses the given distribution id and skips the update when already enabled', async () => {
    const c = clients({ enabled: true });
    const result = await resetKillSwitch({
      lambda: c.lambda,
      cloudfront: c.cloudfront,
      functions: [],
      distributionId: 'GIVEN',
      distributionComment: 'unused',
    });
    expect(c.cfCalls.some((x) => x instanceof ListDistributionsCommand)).toBe(false);
    expect(c.cfCalls.some((x) => x instanceof UpdateDistributionCommand)).toBe(false);
    expect(result).toEqual({ restoredFunctions: [], distributionId: 'GIVEN', distributionUpdated: false });
  });
});

describe('findDistributionId', () => {
  it('pages through the list to find the match', async () => {
    const c = clients({
      pages: [[{ Id: 'A', Comment: 'other' }], [{ Id: 'B', Comment: 'wanted' }]],
    });
    await expect(findDistributionId(c.cloudfront, 'wanted')).resolves.toBe('B');
  });

  it('fails when there is no match or several', async () => {
    await expect(findDistributionId(clients().cloudfront, 'nope')).rejects.toThrow(/No CloudFront distribution/);
    const dup = clients({
      pages: [
        [
          { Id: 'A', Comment: 'x' },
          { Id: 'B', Comment: 'x' },
        ],
      ],
    });
    await expect(findDistributionId(dup.cloudfront, 'x')).rejects.toThrow(/Several/);
  });
});
