import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConfigError, incomeThreshold, loadConfig } from './config.js';

/**
 * Finds config/site.json by walking up from this file (works from src and dist).
 * @returns Absolute path of `config/site.json`.
 */
function findSiteJson(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, 'config', 'site.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('config/site.json not found');
    dir = parent;
  }
}

const raw: Record<string, unknown> = JSON.parse(readFileSync(findSiteJson(), 'utf8'));

describe('config/site.json', () => {
  it('loads with the expected values', () => {
    const c = loadConfig(raw);
    expect(c.rentChf).toBe(1950);
    expect(c.chargesChf).toBe(150);
    expect(c.rooms).toBe(3);
    expect(c.surfaceM2).toBe(61);
    expect(c.incomeMultiplier).toBe(3);
    expect(c.retentionDays).toBe(180);
    expect(c.requiredDocuments).toHaveLength(4);
    expect(c.furnitureCatalog.map((f) => f.priceChf)).toEqual([300, 150, 200]);
    expect(incomeThreshold(c)).toBe(6300);
  });

  it('names the missing key', () => {
    for (const key of Object.keys(raw)) {
      if (key === 'appShortName' || key === 'hostedZoneName') continue; // optional
      if (key === 'bedrockInferenceProfileId') continue; // infra-only, checked by loadInfraConfig
      const copy = { ...raw };
      delete copy[key];
      expect(() => loadConfig(copy)).toThrow(ConfigError);
      expect(() => loadConfig(copy)).toThrow(`"${key}"`);
    }
  });

  it('asks for one régie form per household and the other documents per person', () => {
    const c = loadConfig(raw);
    expect(c.requiredDocuments.map((d) => [d.id, d.scope])).toEqual([
      ['application-form', 'household'],
      ['payslips', 'party'],
      ['identity', 'party'],
      ['non-prosecution', 'party'],
    ]);
  });

  it('defaults a document scope to party and rejects an unknown scope', () => {
    const copy = structuredClone(raw) as { requiredDocuments: Record<string, unknown>[] };
    delete copy.requiredDocuments[0]!['scope'];
    expect(loadConfig(copy).requiredDocuments[0]!.scope).toBe('party');
    copy.requiredDocuments[0]!['scope'] = 'everyone';
    expect(() => loadConfig(copy)).toThrow('requiredDocuments[0].scope');
  });

  it('accepts PDF only for every document, and refuses an image type in the configuration', () => {
    expect(loadConfig(raw).requiredDocuments.every((d) => d.acceptedTypes.join() === 'application/pdf')).toBe(true);
    const copy = structuredClone(raw) as { requiredDocuments: Record<string, unknown>[] };
    copy.requiredDocuments[0]!['acceptedTypes'] = ['application/pdf', 'image/png'];
    expect(() => loadConfig(copy)).toThrow('requiredDocuments[0].acceptedTypes');
  });

  it('orders the combined PDF of a positive application: régie form, IDs, debt extracts, payslips', () => {
    expect(loadConfig(raw).mergedPdfOrder).toEqual(['application-form', 'identity', 'non-prosecution', 'payslips']);
  });

  it('refuses a combined PDF order that misses or repeats a document', () => {
    for (const bad of [
      ['application-form', 'identity', 'payslips'],
      ['application-form', 'identity', 'identity', 'payslips'],
    ]) {
      expect(() => loadConfig({ ...raw, mergedPdfOrder: bad })).toThrow('mergedPdfOrder');
    }
  });

  it('offers the configured move-in dates, in order', () => {
    expect(loadConfig(raw).moveInDates).toEqual(['2027-02-15', '2027-03-01']);
  });

  it('refuses an empty list of move-in dates or a date that does not exist', () => {
    for (const bad of [[], ['2027-02-30'], ['15.02.2027'], [20270215]]) {
      expect(() => loadConfig({ ...raw, moveInDates: bad })).toThrow('moveInDates');
    }
  });

  it('names a missing nested key', () => {
    const copy = structuredClone(raw) as { requiredDocuments: { label: Record<string, string> }[] };
    delete copy.requiredDocuments[1]!.label['en'];
    expect(() => loadConfig(copy)).toThrow('requiredDocuments[1].label.en');
  });
});
