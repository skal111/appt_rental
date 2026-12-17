import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConfigError } from '@appart/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { findRepoRoot } from '../lib/app-stack.js';
import { bedrockStatements } from '../lib/config.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-central-2';

describe('bedrockStatements', () => {
  it('limits an EU profile to the profile ARN and EU foundation models via that profile', () => {
    const [invokeProfile, invokeModel] = bedrockStatements('eu.anthropic.claude-x-v1:0', ACCOUNT, REGION);
    const profileArn = `arn:aws:bedrock:${REGION}:${ACCOUNT}:inference-profile/eu.anthropic.claude-x-v1:0`;
    expect(invokeProfile?.resources).toEqual([profileArn]);
    expect(invokeModel?.conditions).toEqual({ StringLike: { 'bedrock:InferenceProfileArn': profileArn } });
    expect(invokeModel?.resources.length).toBeGreaterThan(0);
    for (const arn of invokeModel?.resources ?? []) {
      expect(arn).toMatch(/^arn:aws:bedrock:eu-[a-z]+-\d::foundation-model\/anthropic\.claude-x-v1:0$/);
    }
  });

  it('accepts a Swiss profile', () => {
    expect(() => bedrockStatements('ch.anthropic.claude-x-v1:0', ACCOUNT, REGION)).not.toThrow();
  });

  it.each(['us', 'apac', 'global', 'jp', 'au', 'ca', 'in', 'us-gov'])('rejects a "%s." profile', (prefix) => {
    expect(() => bedrockStatements(`${prefix}.anthropic.claude-x-v1:0`, ACCOUNT, REGION)).toThrow(ConfigError);
  });

  it('allows a plain model id only in the stack region', () => {
    const statements = bedrockStatements('anthropic.claude-x-v1:0', ACCOUNT, REGION);
    expect(statements).toEqual([
      {
        actions: ['bedrock:InvokeModel'],
        resources: [`arn:aws:bedrock:${REGION}::foundation-model/anthropic.claude-x-v1:0`],
      },
    ]);
  });

  it('only ever grants InvokeModel', () => {
    for (const id of ['eu.a.b', 'ch.a.b', 'a.b']) {
      for (const s of bedrockStatements(id, ACCOUNT, REGION)) expect(s.actions).toEqual(['bedrock:InvokeModel']);
    }
  });
});

describe('findRepoRoot', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('finds the folder holding config/site.json from a nested folder', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'appart-root-'));
    dirs.push(root);
    mkdirSync(path.join(root, 'config'));
    writeFileSync(path.join(root, 'config', 'site.json'), '{}');
    const nested = path.join(root, 'a', 'b');
    mkdirSync(nested, { recursive: true });
    expect(findRepoRoot(nested)).toBe(root);
  });

  it('throws when no ancestor holds config/site.json', () => {
    const lonely = mkdtempSync(path.join(tmpdir(), 'appart-none-'));
    dirs.push(lonely);
    expect(() => findRepoRoot(lonely)).toThrow('Cannot find the repository root');
  });
});
