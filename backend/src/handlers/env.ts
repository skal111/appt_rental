import { loadConfig, type SiteConfig } from '@appart/shared';

/**
 * Reads a required environment variable set by the CDK stack; fails fast at cold start.
 * @param name The environment variable name.
 * @returns The value of the variable.
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

/**
 * The site configuration is inlined into the bundle at build time by the CDK
 * stack (esbuild `define`), which avoids the 4 KB Lambda environment limit.
 * @returns The validated site configuration.
 */
export function siteConfig(): SiteConfig {
  const raw = process.env.SITE_CONFIG_JSON;
  if (!raw) throw new Error('Missing SITE_CONFIG_JSON');
  return loadConfig(JSON.parse(raw));
}
