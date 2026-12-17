import { Component, effect, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { LanguageToggle } from './i18n/language-toggle';
import { LanguageService } from './i18n/language.service';

@Component({
  imports: [RouterLink, RouterOutlet, LanguageToggle],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  protected readonly i18n = inject(LanguageService);

  constructor() {
    effect(() => {
      document.documentElement.lang = this.i18n.lang();
      document.title = `${this.i18n.t('showcase.title')} · ${this.i18n.t('app.title')}`;
    });
  }
}
