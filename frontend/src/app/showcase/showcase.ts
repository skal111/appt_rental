import { Component, HostListener, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslationKey } from '../i18n/dictionary';
import { LanguageService } from '../i18n/language.service';
import {
  PHOTO_GROUPS,
  PHOTO_WIDTHS,
  SHOWCASE_DOCUMENTS,
  SHOWCASE_FACTS,
  ShowcasePhoto,
} from './showcase-data.generated';

/** Route of the Interest_Form that the call to action leads to. */
export const INTEREST_FORM_PATH = '/apply';

interface FlatPhoto extends ShowcasePhoto {
  readonly room: string;
}

const [SMALL, LARGE] = PHOTO_WIDTHS;

@Component({
  selector: 'app-showcase',
  imports: [RouterLink],
  templateUrl: './showcase.html',
  styleUrl: './showcase.css',
})
export class Showcase {
  protected readonly i18n = inject(LanguageService);
  protected readonly facts = SHOWCASE_FACTS;
  protected readonly documents = SHOWCASE_DOCUMENTS;
  protected readonly groups = PHOTO_GROUPS;
  protected readonly formPath = INTEREST_FORM_PATH;

  private readonly flat: readonly FlatPhoto[] = PHOTO_GROUPS.flatMap((g) =>
    g.photos.map((p) => ({ ...p, room: g.room })),
  );
  private readonly openIndex = signal<number | null>(null);
  protected readonly current = computed(() => {
    const i = this.openIndex();
    return i === null ? null : (this.flat[i] ?? null);
  });

  private readonly formatter = computed(
    () =>
      new Intl.NumberFormat(this.i18n.lang() === 'fr' ? 'fr-CH' : 'en-CH', {
        style: 'currency',
        currency: 'CHF',
        maximumFractionDigits: 0,
      }),
  );

  protected chf(amount: number): string {
    return this.formatter().format(amount);
  }

  protected roomLabel(room: string): string {
    return this.i18n.t(`showcase.room.${room}` as TranslationKey);
  }

  protected src(photo: ShowcasePhoto, width: number = SMALL): string {
    return `photos/${photo.id}-${width}.webp`;
  }

  protected srcset(photo: ShowcasePhoto): string {
    return `${this.src(photo, SMALL)} ${SMALL}w, ${this.src(photo, LARGE)} ${LARGE}w`;
  }

  protected largeSrc(photo: ShowcasePhoto): string {
    return this.src(photo, LARGE);
  }

  protected open(photo: ShowcasePhoto): void {
    const i = this.flat.findIndex((p) => p.id === photo.id);
    this.openIndex.set(i >= 0 ? i : null);
  }

  protected close(): void {
    this.openIndex.set(null);
  }

  protected step(delta: number): void {
    const i = this.openIndex();
    if (i === null) return;
    const n = this.flat.length;
    this.openIndex.set((i + delta + n) % n);
  }

  @HostListener('document:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if (this.openIndex() === null) return;
    if (event.key === 'Escape') this.close();
    else if (event.key === 'ArrowLeft') this.step(-1);
    else if (event.key === 'ArrowRight') this.step(1);
  }
}
