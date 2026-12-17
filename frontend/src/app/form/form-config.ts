import { InjectionToken } from '@angular/core';
import { SiteConfig, loadConfig } from '@appart/shared';
import siteJson from '../../../../config/site.json';

/** Site configuration, validated at first injection. Override in tests. */
export const FORM_CONFIG = new InjectionToken<SiteConfig>('FORM_CONFIG', {
  providedIn: 'root',
  factory: () => loadConfig(siteJson),
});

/**
 * URL of the Signed_Application_Form template, served from `public/documents/`; null hides the link.
 * One form per application, so the link sits on the form, not on each party.
 */
export const APPLICATION_FORM_TEMPLATE_URL = new InjectionToken<string | null>(
  'APPLICATION_FORM_TEMPLATE_URL',
  {
    providedIn: 'root',
    factory: () => '/documents/formulaire_de_demande_de_location_habitation.pdf',
  },
);
