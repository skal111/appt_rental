import { Component, inject } from '@angular/core';
import { LanguageService } from '../i18n/language.service';
import { FormStore } from './form.store';

const chf = new Intl.NumberFormat('fr-CH', {
  style: 'currency',
  currency: 'CHF',
  maximumFractionDigits: 0,
});

/** Optional Furniture_Section: one checkbox per catalog item and a live total. */
@Component({
  selector: 'app-furniture-section',
  template: `
    <fieldset class="furniture card mb-4">
      <legend class="card-header fs-5 mb-0 py-3 px-4">
        {{ i18n.t('form.furniture.title') }}
      </legend>
      <div class="card-body p-4">
        <p class="text-secondary mb-3">{{ i18n.t('form.furniture.intro') }}</p>
        <div class="d-grid gap-2">
          @for (item of store.config.furnitureCatalog; track item.id) {
            <label class="furniture-item d-flex align-items-center gap-3 border rounded-3 p-3">
              <input
                class="form-check-input mt-0 flex-shrink-0"
                type="checkbox"
                [id]="'furniture-' + item.id"
                [checked]="store.furnitureIds().includes(item.id)"
                (change)="store.setFurniture(item.id, $any($event.target).checked)"
              />
              <span class="flex-grow-1">{{ item.name[i18n.lang()] }}</span>
              <span class="fw-semibold text-nowrap">{{ format(item.priceChf) }}</span>
            </label>
          }
        </div>
        <p
          class="furniture-total d-flex justify-content-between border-top pt-3 mt-4 mb-0"
          aria-live="polite"
        >
          <span>{{ i18n.t('form.furniture.total') }}</span>
          <strong>{{ format(store.furnitureTotal()) }}</strong>
        </p>
      </div>
    </fieldset>
  `,
})
export class FurnitureSection {
  protected readonly i18n = inject(LanguageService);
  protected readonly store = inject(FormStore);
  protected format(n: number): string {
    return chf.format(n);
  }
}
