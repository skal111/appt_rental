import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ConfigError, loadConfig } from './config.js';

// Feature: apartment-lease-takeover, Property 17: Missing configuration is named
// **Validates: Requirements 9.3**

const text = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s.trim() !== '');
const i18n = fc.record({ fr: text, en: text });
const money = fc.nat({ max: 100000 });

const docSpec = fc.record({
  id: text,
  label: i18n,
  description: i18n,
  acceptedTypes: fc.constant(['application/pdf']),
  maxFiles: fc.integer({ min: 1, max: 5 }),
});
const furnitureItem = fc.record({ id: text, name: i18n, priceChf: money });

const validConfig = fc
  .record({
    rentChf: money,
    chargesChf: money,
    rooms: fc.integer({ min: 1, max: 10 }),
    surfaceM2: fc.integer({ min: 1, max: 500 }),
    siteDomain: text,
    incomeMultiplier: fc.integer({ min: 1, max: 6 }),
    retentionDays: fc.integer({ min: 1, max: 730 }),
    budgetCapUsd: money,
    aiSpendCapUsd: money,
    maxPagesPerDocument: fc.integer({ min: 1, max: 20 }),
    bedrockPrices: fc.record({ inputPer1k: fc.nat({ max: 100 }), outputPer1k: fc.nat({ max: 100 }) }),
    tenantEmail: text,
    tenantLang: fc.constantFrom('fr', 'en'),
    requiredDocuments: fc.uniqueArray(docSpec, { minLength: 1, maxLength: 4, selector: (d) => d.id }),
    furnitureCatalog: fc.array(furnitureItem, { minLength: 1, maxLength: 4 }),
  })
  .map((c) => ({
    ...c,
    mergedPdfOrder: c.requiredDocuments.map((d) => d.id).reverse(),
    moveInDates: ['2027-02-15'],
  }));

type Path = (string | number)[];

/**
 * Formats a path the same way ConfigError keys are written, e.g. requiredDocuments[0].label.fr
 * @param path Key path as property names and array indices.
 * @returns The path as a string.
 */
function formatPath(path: Path): string {
  return path.reduce<string>((acc, p) => (typeof p === 'number' ? `${acc}[${p}]` : acc === '' ? p : `${acc}.${p}`), '');
}

/**
 * Lists the paths of required keys, without descending into arrays' own indices only.
 * @param cfg Valid configuration object.
 * @returns The key paths whose removal must raise a ConfigError.
 */
function requiredPaths(cfg: Record<string, unknown>): Path[] {
  const paths: Path[] = [];
  for (const key of Object.keys(cfg)) {
    if (key === 'requiredDocuments' || key === 'furnitureCatalog') {
      paths.push([key]);
      const items = cfg[key] as Record<string, unknown>[];
      items.forEach((item, i) => {
        for (const k of Object.keys(item)) {
          if (k === 'label' || k === 'description' || k === 'name') {
            paths.push([key, i, k]);
            paths.push([key, i, k, 'fr']);
            paths.push([key, i, k, 'en']);
          } else {
            paths.push([key, i, k]);
          }
        }
      });
    } else {
      paths.push([key]);
    }
  }
  return paths;
}

function removeAt(cfg: Record<string, unknown>, path: Path): Record<string, unknown> {
  const copy = structuredClone(cfg);
  let node: Record<string | number, unknown> = copy;
  for (const p of path.slice(0, -1)) node = node[p] as Record<string | number, unknown>;
  delete node[path[path.length - 1] as string];
  return copy;
}

describe('Property 17: Missing configuration is named', () => {
  it('loadConfig accepts the generated valid configurations', () => {
    fc.assert(
      fc.property(validConfig, (cfg) => loadConfig(cfg) !== undefined),
      { numRuns: 100 },
    );
  });

  it('fails with an error naming the removed key', () => {
    fc.assert(
      fc.property(
        validConfig.chain((cfg) => fc.constantFrom(...requiredPaths(cfg)).map((path) => ({ cfg, path }))),
        ({ cfg, path }) => {
          const broken = removeAt(cfg, path);
          const key = formatPath(path);
          let error: unknown;
          try {
            loadConfig(broken);
          } catch (e) {
            error = e;
          }
          expect(error).toBeInstanceOf(ConfigError);
          expect((error as ConfigError).key).toBe(key);
          expect((error as ConfigError).message).toContain(`"${key}"`);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('does not require the optional hostedZoneName', () => {
    fc.assert(
      fc.property(validConfig, (cfg) => {
        expect(() => loadConfig(cfg)).not.toThrow();
      }),
      { numRuns: 100 },
    );
  });
});
