import { describe, expect, it } from 'vitest';
import { resourceName, ResourceNameError } from './naming.js';
import { loadConfig } from './config.js';

describe('resourceName', () => {
  it('builds prefixed names keeping underscores where accepted', () => {
    expect(resourceName('lambda', 'apt_rental', 'create-submission')).toBe('lam-apt_rental-create-submission');
    expect(resourceName('queue', 'apt_rental', 'scan-dlq')).toBe('sqs-apt_rental-scan-dlq');
    expect(resourceName('cloudfront', 'apt_rental', 'site')).toBe('cfn-apt_rental-site');
  });
  it('uses hyphens only for stacks', () => {
    expect(resourceName('stack', 'apt_rental', 'app')).toBe('stk-apt-rental-app');
  });
  it('builds lowercase buckets with account and region', () => {
    expect(
      resourceName('bucket', 'apt_rental', 'Documents', { accountId: '123456789012', region: 'eu-central-2' }),
    ).toBe('s3-apt-rental-documents-123456789012-eu-central-2');
  });
  it('requires account and region for buckets', () => {
    expect(() => resourceName('bucket', 'apt_rental', 'documents')).toThrow(ResourceNameError);
  });
  it('throws naming the resource when too long', () => {
    expect(() => resourceName('lambda', 'apt_rental', 'x'.repeat(60))).toThrow(/lam-apt_rental-x+/);
  });
  it('rejects invalid characters', () => {
    expect(() => resourceName('role', 'apt_rental', 'bad name')).toThrow(/rol-apt_rental-bad name/);
  });
  it('defaults appShortName in loadConfig', () => {
    const raw = {
      rentChf: 1,
      chargesChf: 1,
      rooms: 1,
      surfaceM2: 1,
      siteDomain: 'a.example.ch',
      incomeMultiplier: 3,
      retentionDays: 1,
      budgetCapUsd: 50,
      aiSpendCapUsd: 20,
      maxPagesPerDocument: 5,
      bedrockPrices: { inputPer1k: 0.003, outputPer1k: 0.015 },
      tenantEmail: 'a@b.c',
      tenantLang: 'fr',
      requiredDocuments: [],
      mergedPdfOrder: [],
      moveInDates: ['2027-02-15'],
      furnitureCatalog: [],
    };
    expect(loadConfig(raw).appShortName).toBe('apt_rental');
    expect(loadConfig({ ...raw, appShortName: 'my_app' }).appShortName).toBe('my_app');
    expect(() => loadConfig({ ...raw, appShortName: 'Bad-Name' })).toThrow('"appShortName"');
  });
});
