import { Component, inject } from '@angular/core';
import { LANGS } from './dictionary';
import { LanguageService } from './language.service';

@Component({
  selector: 'app-language-toggle',
  template: `
    <div
      class="lang-toggle btn-group btn-group-sm"
      role="group"
      [attr.aria-label]="i18n.t('lang.toggleLabel')"
    >
      @for (l of langs; track l) {
        <button
          type="button"
          class="btn"
          [class.btn-primary]="i18n.lang() === l"
          [class.btn-outline-primary]="i18n.lang() !== l"
          [attr.lang]="l"
          [attr.aria-pressed]="i18n.lang() === l"
          [class.active]="i18n.lang() === l"
          (click)="i18n.setLang(l)"
        >
          {{ l.toUpperCase() }}
        </button>
      }
    </div>
  `,
})
export class LanguageToggle {
  protected readonly i18n = inject(LanguageService);
  protected readonly langs = LANGS;
}
