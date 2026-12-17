export type ResourceType =
  | 'cloudfront'
  | 'role'
  | 'policy'
  | 'lambda'
  | 'table'
  | 'api'
  | 'bucket'
  | 'queue'
  | 'topic'
  | 'budget'
  | 'logGroup'
  | 'stack';

interface TypeRule {
  prefix: string;
  maxLength: number;
  /** Characters accepted in a full name of this type. */
  pattern: RegExp;
  /** True when underscores must be replaced by hyphens. */
  hyphensOnly: boolean;
  label: string;
}

const RULES: Record<ResourceType, TypeRule> = {
  cloudfront: {
    prefix: 'cfn',
    maxLength: 256,
    pattern: /^[A-Za-z0-9_-]+$/,
    hyphensOnly: false,
    label: 'CloudFront distribution',
  },
  role: { prefix: 'rol', maxLength: 64, pattern: /^[A-Za-z0-9_-]+$/, hyphensOnly: false, label: 'IAM role' },
  policy: {
    prefix: 'pol',
    maxLength: 128,
    pattern: /^[A-Za-z0-9_-]+$/,
    hyphensOnly: false,
    label: 'IAM managed policy',
  },
  lambda: { prefix: 'lam', maxLength: 64, pattern: /^[A-Za-z0-9_-]+$/, hyphensOnly: false, label: 'Lambda function' },
  table: { prefix: 'ddb', maxLength: 255, pattern: /^[A-Za-z0-9_-]{3,}$/, hyphensOnly: false, label: 'DynamoDB table' },
  api: { prefix: 'api', maxLength: 128, pattern: /^[A-Za-z0-9_-]+$/, hyphensOnly: false, label: 'API Gateway API' },
  bucket: {
    prefix: 's3',
    maxLength: 63,
    pattern: /^[a-z0-9][a-z0-9-]*[a-z0-9]$/,
    hyphensOnly: true,
    label: 'S3 bucket',
  },
  queue: { prefix: 'sqs', maxLength: 80, pattern: /^[A-Za-z0-9_-]+$/, hyphensOnly: false, label: 'SQS queue' },
  topic: { prefix: 'sns', maxLength: 256, pattern: /^[A-Za-z0-9_-]+$/, hyphensOnly: false, label: 'SNS topic' },
  budget: { prefix: 'bgt', maxLength: 100, pattern: /^[A-Za-z0-9_-]+$/, hyphensOnly: false, label: 'AWS budget' },
  logGroup: {
    prefix: 'cwl',
    maxLength: 512,
    pattern: /^[A-Za-z0-9_-]+$/,
    hyphensOnly: false,
    label: 'CloudWatch log group',
  },
  // CloudFormation stack names accept only alphanumerics and hyphens.
  stack: {
    prefix: 'stk',
    maxLength: 128,
    pattern: /^[A-Za-z][A-Za-z0-9-]*$/,
    hyphensOnly: true,
    label: 'CloudFormation stack',
  },
};

/** Thrown when a resource name is invalid for its type. The message names the resource. */
export class ResourceNameError extends Error {
  readonly resource: string;
  constructor(resource: string, problem: string) {
    super(`Resource "${resource}": ${problem}`);
    this.name = 'ResourceNameError';
    this.resource = resource;
  }
}

/**
 * Builds `<prefix>-<appShortName>-<purpose>` for the given resource type.
 * Buckets and stacks use hyphens only; buckets are lowercase and end with
 * `-<accountId>-<region>`. Throws a ResourceNameError naming the resource when
 * an input is invalid or the name exceeds the length or character limits.
 * @param type AWS resource type.
 * @param appShortName Application short name.
 * @param purpose What the resource is for.
 * @param opts Extra name parts, needed for buckets.
 * @param opts.accountId AWS account id appended to bucket names.
 * @param opts.region AWS region appended to bucket names.
 * @returns The resource name.
 */
export function resourceName(
  type: ResourceType,
  appShortName: string,
  purpose: string,
  opts: { accountId?: string; region?: string } = {},
): string {
  const rule = RULES[type];
  if (!rule) throw new ResourceNameError(String(type), 'unknown resource type');
  const base = `${rule.prefix}-${appShortName}-${purpose}`;
  if (!/^[A-Za-z0-9_]+$/.test(appShortName)) {
    throw new ResourceNameError(
      base,
      `application short name "${appShortName}" must use letters, digits and underscores only`,
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(purpose)) {
    throw new ResourceNameError(base, `purpose "${purpose}" must use letters, digits, hyphens and underscores only`);
  }
  let name = base;
  if (type === 'bucket') {
    const { accountId, region } = opts;
    if (!accountId || !/^\d{12}$/.test(accountId)) {
      throw new ResourceNameError(base, 'an S3 bucket name requires a 12-digit account id');
    }
    if (!region || !/^[a-z]{2}(-[a-z]+)+-\d+$/.test(region)) {
      throw new ResourceNameError(base, 'an S3 bucket name requires a valid region');
    }
    name = `${base}-${accountId}-${region}`;
  }
  if (rule.hyphensOnly) name = name.replaceAll('_', '-');
  if (type === 'bucket') name = name.toLowerCase();
  if (name.length > rule.maxLength) {
    throw new ResourceNameError(
      name,
      `${rule.label} name is ${name.length} characters, the maximum is ${rule.maxLength}`,
    );
  }
  if (!rule.pattern.test(name)) {
    throw new ResourceNameError(name, `${rule.label} name contains characters that are not accepted`);
  }
  return name;
}
