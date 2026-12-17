import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireEnv, siteConfig } from './env.js';

const siteJson = readFileSync(new URL('../../../config/site.json', import.meta.url), 'utf8');

describe('requireEnv', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('returns the value of a set variable', () => {
    vi.stubEnv('TABLE_NAME', 'ddb-test');
    expect(requireEnv('TABLE_NAME')).toBe('ddb-test');
  });

  it('names the variable when it is missing', () => {
    vi.stubEnv('TABLE_NAME', '');
    expect(() => requireEnv('TABLE_NAME')).toThrow('Missing environment variable TABLE_NAME');
  });
});

describe('siteConfig', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('parses and validates the inlined configuration', () => {
    vi.stubEnv('SITE_CONFIG_JSON', siteJson);
    const config = siteConfig();
    expect(config.siteDomain).toBe(JSON.parse(siteJson).siteDomain);
    expect(config.requiredDocuments.length).toBeGreaterThan(0);
  });

  it('fails when the configuration is not provided', () => {
    vi.stubEnv('SITE_CONFIG_JSON', '');
    expect(() => siteConfig()).toThrow('Missing SITE_CONFIG_JSON');
  });

  it('fails when the configuration is invalid', () => {
    vi.stubEnv('SITE_CONFIG_JSON', JSON.stringify({}));
    expect(() => siteConfig()).toThrow();
  });
});
