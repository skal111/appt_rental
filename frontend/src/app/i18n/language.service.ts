import { Injectable, computed, signal } from '@angular/core';
import { DEFAULT_LANG, DICTIONARY, Lang, STORAGE_KEY, TranslationKey, isLang } from './dictionary';

/**
 * Reads the language chosen earlier in this browser session.
 * @returns The stored language, or the default when none is stored or storage is unavailable.
 */
function readStored(): Lang {
  try {
    const value = globalThis.sessionStorage?.getItem(STORAGE_KEY);
    return isLang(value) ? value : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

/**
 * Holds the current UI language. French by default, remembered for the
 * browser session only. The browser language is deliberately not consulted.
 */
@Injectable({ providedIn: 'root' })
export class LanguageService {
  private readonly _lang = signal<Lang>(readStored());

  readonly lang = this._lang.asReadonly();
  private readonly dictionary = computed(() => DICTIONARY[this._lang()]);

  setLang(lang: Lang): void {
    this._lang.set(lang);
    try {
      globalThis.sessionStorage?.setItem(STORAGE_KEY, lang);
    } catch {
      // Storage unavailable (private mode): keep the choice in memory only.
    }
  }

  /**
   * Translate a key in the current language; reads the signal so templates update.
   * @param key The translation key.
   * @returns The translated text.
   */
  t(key: TranslationKey): string {
    return this.dictionary()[key];
  }
}
