import { ConfigError, loadConfig, type SiteConfig } from '@appart/shared';

/** Region of the application stack (AWS Zurich). */
export const APP_REGION = 'eu-central-2';
/** Region CloudFront requires for its certificate. */
export const CERTIFICATE_REGION = 'us-east-1';

export interface InfraConfig {
  readonly site: SiteConfig;
  /** The unmodified configuration, inlined into the Lambda bundles. */
  readonly raw: unknown;
  /** Swiss or EU inference profile id (or in-region model id) used by the scan. */
  readonly bedrockInferenceProfileId: string;
}

/**
 * Loads the site configuration plus the infrastructure-only keys. Throws a
 * ConfigError naming the missing key, so synthesis fails (Requirement 9.3).
 * @param raw Parsed contents of config/site.json.
 * @returns The validated site configuration, the raw input and the trimmed Bedrock inference profile id.
 */
export function loadInfraConfig(raw: unknown): InfraConfig {
  const site = loadConfig(raw);
  const id = (raw as Record<string, unknown>)['bedrockInferenceProfileId'];
  if (typeof id !== 'string' || id.trim() === '') throw new ConfigError('bedrockInferenceProfileId');
  return { site, raw, bedrockInferenceProfileId: id.trim() };
}

const EU_REGIONS = [
  'eu-central-1',
  'eu-central-2',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-north-1',
  'eu-south-1',
  'eu-south-2',
] as const;

/** Geographic prefixes of cross-region inference profiles that Bedrock knows. */
const GEO_PREFIXES = ['us-gov', 'us', 'eu', 'ch', 'apac', 'jp', 'au', 'ca', 'in', 'global'];
const ALLOWED_GEO_PREFIXES = ['eu', 'ch'];

export interface BedrockStatement {
  readonly actions: string[];
  readonly resources: string[];
  readonly conditions?: Record<string, Record<string, string>>;
}

/**
 * Builds the Bedrock invoke permissions limited to Swiss and EU inference.
 * A profile id with a prefix other than `eu.` or `ch.` is rejected, and a plain
 * model id is allowed only in the stack region (Requirements 8.2, 8.3, 8.4).
 * @param profileId Bedrock inference profile id or plain model id from the site configuration.
 * @param account AWS account id used in the profile and model ARNs.
 * @param region Stack region used in the profile and model ARNs.
 * @returns The IAM statements (actions, resources and optional conditions) that allow the invocation.
 */
export function bedrockStatements(profileId: string, account: string, region: string): BedrockStatement[] {
  const dot = profileId.indexOf('.');
  const prefix = dot > 0 ? profileId.slice(0, dot) : '';
  if (prefix !== '' && GEO_PREFIXES.includes(prefix)) {
    if (!ALLOWED_GEO_PREFIXES.includes(prefix)) {
      throw new ConfigError(
        'bedrockInferenceProfileId',
        `uses the "${prefix}." profile, only Swiss ("ch.") and EU ("eu.") profiles are allowed`,
      );
    }
    const modelId = profileId.slice(dot + 1);
    const profileArn = `arn:aws:bedrock:${region}:${account}:inference-profile/${profileId}`;
    return [
      { actions: ['bedrock:InvokeModel'], resources: [profileArn] },
      {
        actions: ['bedrock:InvokeModel'],
        resources: EU_REGIONS.map((r) => `arn:aws:bedrock:${r}::foundation-model/${modelId}`),
        conditions: { StringLike: { 'bedrock:InferenceProfileArn': profileArn } },
      },
    ];
  }
  return [
    { actions: ['bedrock:InvokeModel'], resources: [`arn:aws:bedrock:${region}::foundation-model/${profileId}`] },
  ];
}
