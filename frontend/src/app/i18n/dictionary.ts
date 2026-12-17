import { FORM_EN, FORM_FR } from '../form/form-dictionary';
import { SUBMISSION_EN, SUBMISSION_FR } from '../form/submission-dictionary';
import { SHOWCASE_EN, SHOWCASE_FR } from '../showcase/showcase-dictionary';

export type Lang = 'fr' | 'en';

export const LANGS: readonly Lang[] = ['fr', 'en'];

export const DEFAULT_LANG: Lang = 'fr';

export const STORAGE_KEY = 'appart.lang';

const fr = {
  'app.title': 'Reprise de bail',
  'app.skipToContent': 'Aller au contenu',
  'lang.toggleLabel': 'Langue',
  'lang.fr': 'Français',
  'lang.en': 'English',
  ...FORM_FR,
  ...SHOWCASE_FR,
  ...SUBMISSION_FR,
} as const;

export type TranslationKey = keyof typeof fr;

const en: Record<TranslationKey, string> = {
  'app.title': 'Lease takeover',
  'app.skipToContent': 'Skip to content',
  'lang.toggleLabel': 'Language',
  'lang.fr': 'Français',
  'lang.en': 'English',
  ...FORM_EN,
  ...SHOWCASE_EN,
  ...SUBMISSION_EN,
};

export const DICTIONARY: Record<Lang, Record<TranslationKey, string>> = { fr, en };

/**
 * Type guard for the supported languages.
 * @param value The value to test.
 * @returns True when the value is a supported language code.
 */
export function isLang(value: unknown): value is Lang {
  return value === 'fr' || value === 'en';
}
