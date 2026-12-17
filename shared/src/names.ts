/**
 * Deterministic comparison of a declared name with a name read on a document.
 * Bedrock only reads names; this code decides whether they are the same person.
 * Names are compared as sets of words, ignoring case, accents, punctuation and order.
 */

/** Verdict for one document: `unknown` when no usable name was read. */
export type NameCheck = 'match' | 'partial' | 'mismatch' | 'unknown';

/** Most serious first; used to combine several verdicts into one. */
const SEVERITY: readonly NameCheck[] = ['mismatch', 'unknown', 'partial', 'match'];

/**
 * Splits a name into lower-case words without accents.
 * @param name A person's name as typed or as printed on a document.
 * @returns The distinct words of the name.
 */
function words(name: string): Set<string> {
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return new Set(plain.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0));
}

/**
 * Compares two names. `match` when every word of the shorter name is in the longer
 * one (and at least two words agree, unless a name has only one word); `mismatch`
 * when no word is shared; `partial` otherwise, for example a shared surname or an
 * initial. A partial match sends the file to manual review, never to rejection.
 * @param a First name, for example the declared one.
 * @param b Second name, for example the one read on a document.
 * @returns The verdict, `unknown` when either name has no word.
 */
export function nameMatch(a: string, b: string): NameCheck {
  const wa = words(a);
  const wb = words(b);
  if (wa.size === 0 || wb.size === 0) return 'unknown';
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  if (shared === 0) return 'mismatch';
  const shorter = Math.min(wa.size, wb.size);
  return shared === shorter && shared >= Math.min(2, shorter) ? 'match' : 'partial';
}

/**
 * Combines verdicts, keeping the most serious one.
 * @param checks Verdicts to combine.
 * @returns The most serious verdict, `unknown` when there is none.
 */
export function worstNameCheck(checks: readonly NameCheck[]): NameCheck {
  if (checks.length === 0) return 'unknown';
  return SEVERITY.find((s) => checks.includes(s)) ?? 'unknown';
}

/**
 * Best verdict of one declared name against all names read on a document.
 * @param declared The declared name.
 * @param found Names read on the document.
 * @returns The best verdict, `unknown` when no name was read.
 */
export function bestNameCheck(declared: string, found: readonly string[]): NameCheck {
  const checks = found.map((f) => nameMatch(declared, f));
  return [...SEVERITY].reverse().find((s) => checks.includes(s)) ?? 'unknown';
}
