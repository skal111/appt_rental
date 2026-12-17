import { describe, expect, it } from 'vitest';
import { GetDistributionConfigCommand, UpdateDistributionCommand } from '@aws-sdk/client-cloudfront';
import { PutFunctionConcurrencyCommand } from '@aws-sdk/client-lambda';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { KillSwitchError, runKillSwitch, setDistributionEnabled, type KillSwitchDeps } from './killSwitch.js';
import { createLogger } from './logger.js';

type Cmd = { constructor: { name: string }; input: Record<string, unknown> };

function setup(opts: { enabled?: boolean; failFunction?: string; failCloudFront?: boolean; failSes?: boolean } = {}) {
  const lambdaCalls: Cmd[] = [];
  const cfCalls: Cmd[] = [];
  const sesCalls: Cmd[] = [];
  const deps: KillSwitchDeps = {
    lambda: {
      send: (async (cmd: Cmd) => {
        lambdaCalls.push(cmd);
        if (cmd.input['FunctionName'] === opts.failFunction) {
          throw Object.assign(new Error('boom'), { name: 'ThrottlingException' });
        }
        return {};
      }) as never,
    },
    cloudfront: {
      send: (async (cmd: Cmd) => {
        cfCalls.push(cmd);
        if (opts.failCloudFront) throw Object.assign(new Error('x'), { name: 'AccessDenied' });
        if (cmd instanceof GetDistributionConfigCommand) {
          return { ETag: 'etag-1', DistributionConfig: { Enabled: opts.enabled ?? true, Comment: 'c' } };
        }
        return {};
      }) as never,
    },
    ses: {
      send: (async (cmd: Cmd) => {
        sesCalls.push(cmd);
        if (opts.failSes) throw Object.assign(new Error('x'), { name: 'MessageRejected' });
        return {};
      }) as never,
    },
    functionNames: ['lam-a', 'lam-b', 'lam-kill'],
    selfFunctionName: 'lam-kill',
    distributionId: 'DIST1',
    from: 'from@example.com',
    tenantEmail: 'tenant@example.com',
    tenantLang: 'fr',
    appShortName: 'apt_rental',
    logger: createLogger(() => undefined),
  };
  return { deps, lambdaCalls, cfCalls, sesCalls };
}

describe('runKillSwitch', () => {
  it('sets concurrency to 0 for app functions (not itself), disables the distribution, emails the tenant', async () => {
    const { deps, lambdaCalls, cfCalls, sesCalls } = setup();
    const result = await runKillSwitch(deps);

    expect(lambdaCalls.every((c) => c instanceof PutFunctionConcurrencyCommand)).toBe(true);
    expect(lambdaCalls.map((c) => c.input)).toEqual([
      { FunctionName: 'lam-a', ReservedConcurrentExecutions: 0 },
      { FunctionName: 'lam-b', ReservedConcurrentExecutions: 0 },
    ]);
    const update = cfCalls.find((c) => c instanceof UpdateDistributionCommand);
    expect(update?.input).toMatchObject({ Id: 'DIST1', IfMatch: 'etag-1', DistributionConfig: { Enabled: false } });
    expect(sesCalls).toHaveLength(1);
    expect(sesCalls[0]).toBeInstanceOf(SendEmailCommand);
    expect(sesCalls[0]!.input).toMatchObject({
      FromEmailAddress: 'from@example.com',
      Destination: { ToAddresses: ['tenant@example.com'] },
    });
    expect(result).toEqual({
      stoppedFunctions: ['lam-a', 'lam-b'],
      distributionDisabled: true,
      emailSent: true,
      failures: [],
    });
  });

  it('is idempotent when the distribution is already disabled', async () => {
    const { deps, cfCalls } = setup({ enabled: false });
    const result = await runKillSwitch(deps);
    expect(cfCalls.some((c) => c instanceof UpdateDistributionCommand)).toBe(false);
    expect(result.distributionDisabled).toBe(true);
  });

  it('sends the email in the tenant language', async () => {
    const en = setup();
    await runKillSwitch({ ...en.deps, tenantLang: 'en' });
    const content = en.sesCalls[0]!.input as { Content: { Simple: { Subject: { Data: string } } } };
    expect(content.Content.Simple.Subject.Data).toContain('Budget reached');
  });

  it('attempts every step when one fails, then throws with the failures', async () => {
    const { deps, lambdaCalls, cfCalls, sesCalls } = setup({ failFunction: 'lam-a' });
    const err = await runKillSwitch(deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KillSwitchError);
    const result = (err as KillSwitchError).result;
    expect(result.failures).toEqual([{ step: 'concurrency:lam-a', errorCode: 'ThrottlingException' }]);
    expect(result.stoppedFunctions).toEqual(['lam-b']);
    expect(lambdaCalls).toHaveLength(2);
    expect(cfCalls.length).toBeGreaterThan(0);
    expect(sesCalls).toHaveLength(1);
  });

  it('reports CloudFront and SES failures without leaking messages', async () => {
    const { deps } = setup({ failCloudFront: true, failSes: true });
    const err = (await runKillSwitch(deps).catch((e: unknown) => e)) as KillSwitchError;
    expect(err.result.failures).toEqual([
      { step: 'distribution', errorCode: 'AccessDenied' },
      { step: 'email', errorCode: 'MessageRejected' },
    ]);
    expect(err.result.distributionDisabled).toBe(false);
    expect(err.result.emailSent).toBe(false);
  });
});

describe('setDistributionEnabled', () => {
  it('throws when the distribution has no configuration', async () => {
    const cloudfront = { send: (async () => ({})) as never };
    await expect(setDistributionEnabled(cloudfront, 'D', false)).rejects.toThrow(/no configuration/);
  });
});
