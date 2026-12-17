export type Lang = 'fr' | 'en';

/** Documents are accepted as PDF only. */
export type AcceptedType = 'application/pdf';

export interface DocumentSpec {
  id: string;
  label: Record<Lang, string>;
  description: Record<Lang, string>;
  acceptedTypes: AcceptedType[];
  maxFiles: number;
  /** `household`: one per application (carried by the Applicant); `party`: one per person. */
  scope: DocumentScope;
}

export type DocumentScope = 'household' | 'party';

export interface FurnitureItem {
  id: string;
  name: Record<Lang, string>;
  priceChf: number;
}

export interface BedrockPrices {
  inputPer1k: number;
  outputPer1k: number;
}
export interface SiteConfig {
  rentChf: number;
  chargesChf: number;
  rooms: number;
  surfaceM2: number;
  siteDomain: string;
  /** Application short name used in resource names; default `apt_rental`. */
  appShortName: string;
  hostedZoneName?: string;
  incomeMultiplier: number;
  retentionDays: number;
  budgetCapUsd: number;
  aiSpendCapUsd: number;
  maxPagesPerDocument: number;
  bedrockPrices: BedrockPrices;
  tenantEmail: string;
  tenantLang: Lang;
  requiredDocuments: DocumentSpec[];
  /** Order of the documents in the combined PDF of a positive application; every document id once. */
  mergedPdfOrder: string[];
  /** The move-in dates an applicant can choose from, ISO `YYYY-MM-DD`, in display order. */
  moveInDates: string[];
  furnitureCatalog: FurnitureItem[];
}

/** Thrown when the configuration is missing or has an invalid key. */
export class ConfigError extends Error {
  readonly key: string;
  constructor(key: string, problem = 'is missing or invalid') {
    super(`Configuration key "${key}" ${problem}`);
    this.name = 'ConfigError';
    this.key = key;
  }
}

export const DEFAULT_APP_SHORT_NAME = 'apt_rental';

/**
 * Reads the optional scope of a Required_Document; `party` when absent.
 * @param d The raw document entry.
 * @param p Key prefix used in error messages.
 * @returns The document scope.
 */
function scopeOf(d: Record<string, unknown>, p: string): DocumentScope {
  const v = d['scope'] ?? 'party';
  if (v !== 'household' && v !== 'party') throw new ConfigError(`${p}scope`);
  return v;
}
const ACCEPTED_TYPES: readonly string[] = ['application/pdf'];

/**
 * Type guard for a plain object (not null, not an array).
 * @param v Value to test.
 * @returns True when the value is a plain object.
 */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Reads a non-negative finite number from a config object.
 * @param o Object to read from.
 * @param k Key of the number.
 * @param path Key path prefix used in the error.
 * @param int When true, the number must be an integer.
 * @returns The number.
 */
function num(o: Record<string, unknown>, k: string, path: string, int = false): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (int && !Number.isInteger(v))) {
    throw new ConfigError(`${path}${k}`);
  }
  return v;
}

/**
 * Reads a non-empty string from a config object.
 * @param o Object to read from.
 * @param k Key of the string.
 * @param path Key path prefix used in the error.
 * @returns The string.
 */
function str(o: Record<string, unknown>, k: string, path: string): string {
  const v = o[k];
  if (typeof v !== 'string' || v.trim() === '') throw new ConfigError(`${path}${k}`);
  return v;
}

/**
 * Reads a language code (`fr` or `en`) from a config object.
 * @param o Object to read from.
 * @param k Key of the language.
 * @param path Key path prefix used in the error.
 * @returns The language code.
 */
function lang(o: Record<string, unknown>, k: string, path: string): Lang {
  const v = o[k];
  if (v !== 'fr' && v !== 'en') throw new ConfigError(`${path}${k}`);
  return v;
}

/**
 * Reads a French and English text pair from a config object.
 * @param o Object to read from.
 * @param k Key of the text pair.
 * @param path Key path prefix used in the error.
 * @returns The text in each language.
 */
function i18n(o: Record<string, unknown>, k: string, path: string): Record<Lang, string> {
  const v = o[k];
  if (!isRecord(v)) throw new ConfigError(`${path}${k}`);
  return { fr: str(v, 'fr', `${path}${k}.`), en: str(v, 'en', `${path}${k}.`) };
}

/**
 * Reads an array from a config object.
 * @param o Object to read from.
 * @param k Key of the array.
 * @returns The array.
 */
function list(o: Record<string, unknown>, k: string): unknown[] {
  const v = o[k];
  if (!Array.isArray(v)) throw new ConfigError(k);
  return v;
}

/**
 * Reads the move-in dates offered on the form: at least one, each an existing ISO date.
 * @param raw Parsed JSON of `config/site.json`.
 * @returns The dates, `YYYY-MM-DD`.
 */
function moveInDatesOf(raw: Record<string, unknown>): string[] {
  const dates = list(raw, 'moveInDates');
  const valid = (d: unknown): boolean => {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
  };
  if (dates.length === 0 || !dates.every(valid))
    throw new ConfigError('moveInDates', 'must list existing YYYY-MM-DD dates');
  return dates as string[];
}

/**
 * Reads the order of the combined PDF; it must list every Required_Document exactly once.
 * @param raw Parsed JSON of `config/site.json`.
 * @param docs The Required_Documents already read.
 * @returns The document ids in merge order.
 */
function mergeOrderOf(raw: Record<string, unknown>, docs: DocumentSpec[]): string[] {
  const order = list(raw, 'mergedPdfOrder');
  const ids = docs.map((d) => d.id);
  const ok =
    order.length === ids.length &&
    new Set(order).size === order.length &&
    order.every((x) => typeof x === 'string' && ids.includes(x));
  if (!ok) throw new ConfigError('mergedPdfOrder', 'must list every required document id exactly once');
  return order as string[];
}

/**
 * Validates raw JSON and returns a typed config; throws ConfigError naming the missing key.
 * @param raw Parsed JSON of `config/site.json`.
 * @returns The validated site configuration.
 */
export function loadConfig(raw: unknown): SiteConfig {
  if (!isRecord(raw)) throw new ConfigError('(root)', 'must be an object');
  const requiredDocuments = list(raw, 'requiredDocuments').map((d, i): DocumentSpec => {
    const p = `requiredDocuments[${i}].`;
    if (!isRecord(d)) throw new ConfigError(`requiredDocuments[${i}]`);
    const types = d['acceptedTypes'];
    if (
      !Array.isArray(types) ||
      types.length === 0 ||
      !types.every((t) => typeof t === 'string' && ACCEPTED_TYPES.includes(t))
    ) {
      throw new ConfigError(`${p}acceptedTypes`);
    }
    return {
      id: str(d, 'id', p),
      label: i18n(d, 'label', p),
      description: i18n(d, 'description', p),
      acceptedTypes: types as AcceptedType[],
      maxFiles: num(d, 'maxFiles', p, true),
      scope: scopeOf(d, p),
    };
  });
  const furnitureCatalog = list(raw, 'furnitureCatalog').map((f, i): FurnitureItem => {
    const p = `furnitureCatalog[${i}].`;
    if (!isRecord(f)) throw new ConfigError(`furnitureCatalog[${i}]`);
    return { id: str(f, 'id', p), name: i18n(f, 'name', p), priceChf: num(f, 'priceChf', p, true) };
  });
  let appShortName = DEFAULT_APP_SHORT_NAME;
  if (raw['appShortName'] !== undefined) {
    appShortName = str(raw, 'appShortName', '');
    if (!/^[a-z0-9_]+$/.test(appShortName)) throw new ConfigError('appShortName');
  }
  const bedrockRaw = raw['bedrockPrices'];
  if (!isRecord(bedrockRaw)) throw new ConfigError('bedrockPrices');
  const cfg: SiteConfig = {
    rentChf: num(raw, 'rentChf', ''),
    chargesChf: num(raw, 'chargesChf', ''),
    rooms: num(raw, 'rooms', ''),
    surfaceM2: num(raw, 'surfaceM2', ''),
    siteDomain: str(raw, 'siteDomain', ''),
    appShortName,
    incomeMultiplier: num(raw, 'incomeMultiplier', ''),
    retentionDays: num(raw, 'retentionDays', ''),
    budgetCapUsd: num(raw, 'budgetCapUsd', ''),
    aiSpendCapUsd: num(raw, 'aiSpendCapUsd', ''),
    maxPagesPerDocument: num(raw, 'maxPagesPerDocument', '', true),
    bedrockPrices: {
      inputPer1k: num(bedrockRaw, 'inputPer1k', 'bedrockPrices.'),
      outputPer1k: num(bedrockRaw, 'outputPer1k', 'bedrockPrices.'),
    },
    tenantEmail: str(raw, 'tenantEmail', ''),
    tenantLang: lang(raw, 'tenantLang', ''),
    requiredDocuments,
    mergedPdfOrder: mergeOrderOf(raw, requiredDocuments),
    moveInDates: moveInDatesOf(raw),
    furnitureCatalog,
  };
  if (raw['hostedZoneName'] !== undefined) cfg.hostedZoneName = str(raw, 'hostedZoneName', '');
  return cfg;
}

/**
 * Minimum Combined_Income: multiplier * (rent + charges).
 * @param c Configuration with the income multiplier, rent and charges.
 * @returns Minimum Combined_Income in CHF.
 */
export function incomeThreshold(c: Pick<SiteConfig, 'incomeMultiplier' | 'rentChf' | 'chargesChf'>): number {
  return c.incomeMultiplier * (c.rentChf + c.chargesChf);
}
