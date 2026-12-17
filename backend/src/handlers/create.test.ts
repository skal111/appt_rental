import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn(async () => ({ statusCode: 201 }));
const reissue = vi.fn(async () => ({ statusCode: 200 }));

vi.mock('../createSubmission.js', () => ({
  handleCreateSubmission: create,
  handleReissueUploads: reissue,
}));

const siteJson = readFileSync(new URL('../../../config/site.json', import.meta.url), 'utf8');

describe('create handler routing', () => {
  beforeEach(() => {
    vi.resetModules();
    create.mockClear();
    reissue.mockClear();
    vi.stubEnv('BUCKET_NAME', 'bucket');
    vi.stubEnv('TABLE_NAME', 'table');
    vi.stubEnv('SITE_CONFIG_JSON', siteJson);
    vi.stubEnv('AWS_REGION', 'eu-central-2');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('creates a submission when the path has no id', async () => {
    const { handler } = await import('./create.js');
    const event = { pathParameters: undefined } as never;
    await handler(event);
    expect(create).toHaveBeenCalledTimes(1);
    expect(reissue).not.toHaveBeenCalled();
  });

  it('reissues upload URLs when the path has an id', async () => {
    const { handler } = await import('./create.js');
    const event = { pathParameters: { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' } } as never;
    await handler(event);
    expect(reissue).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('fails at cold start when a required variable is missing', async () => {
    vi.stubEnv('BUCKET_NAME', '');
    await expect(import('./create.js')).rejects.toThrow('Missing environment variable BUCKET_NAME');
  });
});
