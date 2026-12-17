import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { LanguageService } from '../i18n/language.service';
import { FormStore } from './form.store';
import { FurnitureSection } from './furniture-section';

describe('FurnitureSection', () => {
  beforeEach(() => sessionStorage.clear());

  /**
   * Renders the furniture section.
   * @returns The rendered fixture.
   */
  function render() {
    const fixture = TestBed.createComponent(FurnitureSection);
    fixture.detectChanges();
    return fixture;
  }

  it('renders one unchecked checkbox per catalog item with a zero total', () => {
    const store = TestBed.inject(FormStore);
    const fixture = render();
    const el = fixture.nativeElement as HTMLElement;
    const boxes = el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes.length).toBe(store.config.furnitureCatalog.length);
    expect([...boxes].every((b) => !b.checked)).toBe(true);
    expect(store.furnitureTotal()).toBe(0);
  });

  it('updates the store and the displayed total when an item is ticked', async () => {
    const store = TestBed.inject(FormStore);
    const item = store.config.furnitureCatalog[0];
    if (!item) throw new Error('catalog is empty');
    const fixture = render();
    const el = fixture.nativeElement as HTMLElement;
    const box = el.querySelector<HTMLInputElement>(`#furniture-${item.id}`);
    expect(box).not.toBeNull();
    box!.checked = true;
    box!.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.furnitureIds()).toEqual([item.id]);
    expect(store.furnitureTotal()).toBe(item.priceChf);
    expect(el.querySelector('.furniture-total strong')?.textContent?.replace(/\D/g, '')).toBe(
      String(item.priceChf),
    );
  });

  it('shows item names in the current language', async () => {
    const store = TestBed.inject(FormStore);
    const item = store.config.furnitureCatalog[0];
    if (!item) throw new Error('catalog is empty');
    const fixture = render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain(item.name.fr);
    TestBed.inject(LanguageService).setLang('en');
    await fixture.whenStable();
    expect(el.textContent).toContain(item.name.en);
  });
});
