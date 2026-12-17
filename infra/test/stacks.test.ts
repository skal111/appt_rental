import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ConfigError } from '@appart/shared';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { AppStack, findRepoRoot } from '../lib/app-stack.js';
import { BudgetStack } from '../lib/budget-stack.js';
import { CertificateStack } from '../lib/certificate-stack.js';
import { loadInfraConfig } from '../lib/config.js';

const ACCOUNT = '123456789012';
const repoRoot = findRepoRoot();
const baseRaw = JSON.parse(readFileSync(path.join(repoRoot, 'config', 'site.json'), 'utf8')) as Record<string, unknown>;

/**
 * Copy of the base configuration without the given key.
 * @param key Top-level configuration key to remove.
 * @returns A shallow copy of the base configuration lacking that key.
 */
function without(key: string): Record<string, unknown> {
  const copy = { ...baseRaw };
  delete copy[key];
  return copy;
}

interface Synth {
  app: AppStack;
  cert: CertificateStack;
  budget: BudgetStack;
  appT: Template;
  certT: Template;
  budgetT: Template;
}

function synth(overrides: Record<string, unknown> = {}): Synth {
  const config = loadInfraConfig({ ...baseRaw, ...overrides });
  // Skip esbuild bundling: the tests inspect templates only.
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const cert = new CertificateStack(app, 'CertificateStack', { config, account: ACCOUNT });
  const appStack = new AppStack(app, 'AppStack', {
    config,
    account: ACCOUNT,
    repoRoot,
    certificate: cert.certificate,
    crossRegionReferences: true,
  });
  appStack.addDependency(cert);
  const budget = new BudgetStack(app, 'BudgetStack', {
    config,
    account: ACCOUNT,
    alertTopicArn: appStack.budgetTopicArn,
  });
  budget.addDependency(appStack);
  return {
    app: appStack,
    cert,
    budget,
    appT: Template.fromStack(appStack),
    certT: Template.fromStack(cert),
    budgetT: Template.fromStack(budget),
  };
}

let s: Synth;
let withZone: Synth;
beforeAll(() => {
  s = synth();
  withZone = synth({ hostedZoneName: 'example.ch' });
});

const APPROVED = `s3-apt-rental-approved-${ACCOUNT}-eu-central-2`;
const approvedBucketId = () =>
  Object.entries(s.appT.findResources('AWS::S3::Bucket')).find(
    ([, b]) => (b as { Properties: { BucketName: string } }).Properties.BucketName === APPROVED,
  )![0];

const fnByName = (t: Template, name: string) =>
  Object.values(t.findResources('AWS::Lambda::Function')).find(
    (r) => (r as { Properties: { FunctionName: string } }).Properties.FunctionName === name,
  ) as { Properties: Record<string, unknown> };

describe('regions', () => {
  it('places stacks in the right regions', () => {
    expect(s.app.region).toBe('eu-central-2');
    expect(s.cert.region).toBe('us-east-1');
    expect(s.budget.region).toBe('us-east-1');
    expect(s.app.stackName).toBe('stk-apt_rental-app'.replace(/_/g, '-'));
  });
});

describe('storage', () => {
  it('encrypts and blocks public access on every bucket', () => {
    const buckets = s.appT.findResources('AWS::S3::Bucket');
    expect(Object.keys(buckets)).toHaveLength(3); // site, documents, approved (combined PDFs)
    for (const b of Object.values(buckets)) {
      const p = (b as { Properties: Record<string, unknown> }).Properties;
      expect(p['BucketEncryption']).toEqual({
        ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }],
      });
      expect(p['PublicAccessBlockConfiguration']).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
    }
  });

  it('expires documents after 180 days and aborts multipart uploads', () => {
    s.appT.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: `s3-apt-rental-documents-${ACCOUNT}-eu-central-2`,
      LifecycleConfiguration: {
        Rules: [
          Match.objectLike({
            Status: 'Enabled',
            ExpirationInDays: 180,
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          }),
        ],
      },
    });
  });

  it('keeps the combined PDFs of positive applications in their own private bucket, expired after 180 days', () => {
    const approved = Object.values(s.appT.findResources('AWS::S3::Bucket')).find(
      (b) => (b as { Properties: { BucketName: string } }).Properties.BucketName === APPROVED,
    ) as { Properties: Record<string, unknown> } | undefined;
    expect(approved).toBeDefined();
    expect(approved!.Properties['CorsConfiguration']).toBeUndefined(); // never written from the browser
    s.appT.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: APPROVED,
      LifecycleConfiguration: { Rules: [Match.objectLike({ Status: 'Enabled', ExpirationInDays: 180 })] },
    });
  });

  it('lets the scan only write combined PDFs and the delete function only remove them', () => {
    const id = approvedBucketId();
    const statementsOf = (name: string) =>
      (
        Object.values(s.appT.findResources('AWS::IAM::ManagedPolicy')) as {
          Properties: { ManagedPolicyName: string; PolicyDocument: { Statement: Record<string, unknown>[] } };
        }[]
      ).find((p) => p.Properties.ManagedPolicyName === name)!.Properties.PolicyDocument.Statement;
    const onApproved = (name: string) =>
      statementsOf(name)
        .filter((st) => JSON.stringify(st['Resource']).includes(id))
        .map((st) => st['Action']);
    expect(onApproved('pol-apt_rental-scan-submission')).toEqual(['s3:PutObject']);
    expect(onApproved('pol-apt_rental-delete-submission')).toEqual(['s3:DeleteObject']);
    for (const other of ['pol-apt_rental-create-submission', 'pol-apt_rental-complete-submission']) {
      expect(onApproved(other)).toEqual([]);
    }
    for (const fn of ['lam-apt_rental-scan-submission', 'lam-apt_rental-delete-submission']) {
      const env = (fnByName(s.appT, fn).Properties['Environment'] as { Variables: Record<string, unknown> }).Variables;
      expect(JSON.stringify(env['APPROVED_BUCKET_NAME'])).toContain(id);
    }
  });

  it('enforces TLS on buckets and allows CORS only from the site', () => {
    s.appT.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
        ]),
      },
    });
    s.appT.hasResourceProperties('AWS::S3::Bucket', {
      CorsConfiguration: {
        CorsRules: [Match.objectLike({ AllowedOrigins: ['https://apartment.example.ch'], AllowedMethods: ['POST'] })],
      },
    });
  });

  it('sets the DynamoDB TTL on-demand', () => {
    s.appT.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'ddb-apt_rental-submissions',
      BillingMode: 'PAY_PER_REQUEST',
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
  });
});

describe('SES IAM scope', () => {
  it('lets every function send email to the tenant only, never to an applicant', () => {
    const policies = Object.values(s.appT.findResources('AWS::IAM::ManagedPolicy')) as {
      Properties: { PolicyDocument: { Statement: Record<string, unknown>[] } };
    }[];
    const sesStatements = policies
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .filter((st) => ([] as unknown[]).concat(st['Action']).some((a) => String(a).startsWith('ses:')));
    expect(sesStatements.length).toBeGreaterThan(0);
    for (const st of sesStatements) {
      expect(st['Action']).toBe('ses:SendEmail');
      expect(st['Condition']).toEqual({
        'ForAllValues:StringEquals': { 'ses:Recipients': [baseRaw['tenantEmail']] },
        Null: { 'ses:Recipients': 'false' },
      });
    }
  });
});

describe('Bedrock IAM scope', () => {
  it('limits invocation to the EU profile and EU foundation models', () => {
    const policies = Object.values(s.appT.findResources('AWS::IAM::ManagedPolicy')) as {
      Properties: { ManagedPolicyName: string; PolicyDocument: { Statement: Record<string, unknown>[] } };
    }[];
    const p = policies.find((x) => x.Properties.ManagedPolicyName === 'pol-apt_rental-bedrock-invoke');
    expect(p).toBeDefined();
    const statements = p!.Properties.PolicyDocument.Statement;
    expect(statements).toHaveLength(2);
    for (const st of statements) {
      expect(st['Action']).toBe('bedrock:InvokeModel');
      const resources = ([] as string[]).concat(st['Resource'] as string | string[]);
      for (const r of resources) {
        expect(r).not.toBe('*');
        expect(r).toMatch(/^arn:aws:bedrock:eu-[a-z]+-\d:/);
      }
    }
    expect(JSON.stringify(statements)).toContain('inference-profile/eu.anthropic.claude-sonnet-4-5-20250929-v1:0');
    expect(JSON.stringify(statements)).not.toMatch(/us-east|us-west|ap-/);
  });

  it('fails synthesis for a non-EU profile', () => {
    expect(() => synth({ bedrockInferenceProfileId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0' })).toThrow(/us\./);
  });
});

describe('API', () => {
  it('throttles the default stage', () => {
    s.appT.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 10 },
    });
  });

  it('allows CORS only from the site origin', () => {
    s.appT.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      Name: 'api-apt_rental-submissions',
      CorsConfiguration: Match.objectLike({ AllowOrigins: ['https://apartment.example.ch'] }),
    });
  });
});

describe('Lambda functions', () => {
  const expected: Record<string, { memory: number; timeout: number }> = {
    'lam-apt_rental-create-submission': { memory: 256, timeout: 10 },
    'lam-apt_rental-complete-submission': { memory: 256, timeout: 10 },
    'lam-apt_rental-scan-submission': { memory: 1024, timeout: 90 }, // builds the combined PDF in memory
    'lam-apt_rental-delete-submission': { memory: 256, timeout: 30 },
    'lam-apt_rental-kill-switch': { memory: 256, timeout: 60 },
  };
  for (const [name, spec] of Object.entries(expected)) {
    it(`${name} is arm64 with the expected memory and timeout`, () => {
      const p = fnByName(s.appT, name).Properties;
      expect(p['Architectures']).toEqual(['arm64']);
      expect(p['MemorySize']).toBe(spec.memory);
      expect(p['Timeout']).toBe(spec.timeout);
    });
  }

  it('reserves concurrency 2 for the scan only', () => {
    expect(fnByName(s.appT, 'lam-apt_rental-scan-submission').Properties['ReservedConcurrentExecutions']).toBe(2);
    for (const name of Object.keys(expected).filter((n) => !n.includes('scan'))) {
      expect(fnByName(s.appT, name).Properties['ReservedConcurrentExecutions']).toBeUndefined();
    }
  });

  it('feeds the scan from the queue with limited concurrency and partial batch failures', () => {
    s.appT.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 1,
      ScalingConfig: { MaximumConcurrency: 2 },
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
  });

  it('redrives failed scans to the DLQ after 3 receives', () => {
    s.appT.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'sqs-apt_rental-scan',
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
      VisibilityTimeout: 540,
    });
    s.appT.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'sqs-apt_rental-scan-dlq',
      MessageRetentionPeriod: 14 * 24 * 3600,
    });
  });

  it('encrypts every queue with SQS-managed keys', () => {
    const queues = Object.values(s.appT.findResources('AWS::SQS::Queue')) as { Properties: Record<string, unknown> }[];
    expect(queues.length).toBeGreaterThan(0);
    for (const q of queues) {
      expect(q.Properties['SqsManagedSseEnabled']).toBe(true);
      expect(q.Properties['KmsMasterKeyId']).toBeUndefined();
    }
  });

  it('keeps failed kill switch invocations in a queue instead of discarding them', () => {
    const queueId = Object.entries(s.appT.findResources('AWS::SQS::Queue')).find(
      ([, q]) =>
        (q as { Properties: { QueueName: string } }).Properties.QueueName === 'sqs-apt_rental-kill-switch-failures',
    )?.[0];
    expect(queueId).toBeDefined();
    s.appT.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'sqs-apt_rental-kill-switch-failures',
      MessageRetentionPeriod: 14 * 24 * 3600,
    });
    const configs = Object.values(s.appT.findResources('AWS::Lambda::EventInvokeConfig')) as {
      Properties: { FunctionName: unknown; MaximumRetryAttempts: number; DestinationConfig: unknown };
    }[];
    expect(configs).toHaveLength(1);
    const cfg = configs[0]!;
    const killSwitchId = Object.entries(s.appT.findResources('AWS::Lambda::Function')).find(
      ([, f]) =>
        (f as { Properties: { FunctionName: string } }).Properties.FunctionName === 'lam-apt_rental-kill-switch',
    )![0];
    expect(cfg.Properties.FunctionName).toEqual({ Ref: killSwitchId });
    expect(cfg.Properties.MaximumRetryAttempts).toBe(2);
    expect(cfg.Properties.DestinationConfig).toEqual({
      OnFailure: { Destination: { 'Fn::GetAtt': [queueId, 'Arn'] } },
    });
  });

  it('lets only the kill switch send to its failure queue', () => {
    const queueId = Object.entries(s.appT.findResources('AWS::SQS::Queue')).find(
      ([, q]) =>
        (q as { Properties: { QueueName: string } }).Properties.QueueName === 'sqs-apt_rental-kill-switch-failures',
    )![0];
    const policies = [
      ...Object.values(s.appT.findResources('AWS::IAM::Policy')),
      ...Object.values(s.appT.findResources('AWS::IAM::ManagedPolicy')),
    ] as {
      Properties: { Roles?: { Ref: string }[]; PolicyDocument: { Statement: Record<string, unknown>[] } };
    }[];
    const granting = policies.filter((p) =>
      p.Properties.PolicyDocument.Statement.some((st) => JSON.stringify(st['Resource']).includes(queueId)),
    );
    expect(granting).toHaveLength(1);
    const policy = granting[0]!;
    expect(JSON.stringify(policy.Properties.Roles)).toContain('killSwitchRole');
    const statements = policy.Properties.PolicyDocument.Statement.filter((st) =>
      JSON.stringify(st['Resource']).includes(queueId),
    );
    expect(statements.map((st) => st['Action'])).toEqual(['sqs:SendMessage']);
  });

  it('keeps 14 days of logs in named log groups', () => {
    const groups = Object.values(s.appT.findResources('AWS::Logs::LogGroup')) as {
      Properties: { RetentionInDays: number; LogGroupName: string };
    }[];
    expect(groups).toHaveLength(5);
    for (const g of groups) {
      expect(g.Properties.RetentionInDays).toBe(14);
      expect(g.Properties.LogGroupName).toMatch(/^cwl-apt_rental-/);
    }
  });
});

describe('CloudFront', () => {
  it('uses the cheapest price class, HTTPS redirect, and the certificate', () => {
    s.appT.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        PriceClass: 'PriceClass_100',
        Comment: 'cfn-apt_rental-site',
        Aliases: ['apartment.example.ch'],
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    });
  });
});

describe('no fixed-cost resource types (14.1)', () => {
  it('contains none of the forbidden types', () => {
    const forbidden = [
      /^AWS::WAF/,
      /^AWS::WAFv2::/,
      /^AWS::EC2::(NatGateway|VPCEndpoint|VPC|Instance)$/,
      /^AWS::ElasticLoadBalancing/,
      /^AWS::KMS::/,
      /^AWS::Lambda::(Version|Alias)$/,
      /^AWS::ApplicationAutoScaling::/,
      /^AWS::Route53::HostedZone$/,
    ];
    for (const t of [s.appT, s.certT, s.budgetT]) {
      const types = Object.values(t.toJSON().Resources as Record<string, { Type: string }>).map((r) => r.Type);
      for (const type of types) for (const f of forbidden) expect(type).not.toMatch(f);
    }
    expect(JSON.stringify(s.appT.toJSON())).not.toContain('ProvisionedConcurrency');
    expect(JSON.stringify(s.appT.toJSON())).not.toContain('ProvisionedThroughput');
  });
});

describe('budget', () => {
  it('lives in us-east-1 with the cap, tag filter and thresholds', () => {
    s.budgetT.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({
        BudgetName: 'bgt-apt_rental-cap',
        BudgetType: 'COST',
        TimeUnit: 'MONTHLY',
        BudgetLimit: { Amount: 50, Unit: 'USD' },
        CostFilters: { TagKeyValue: ['user:Application$apt_rental'] },
      }),
      NotificationsWithSubscribers: [
        {
          Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 80, ThresholdType: 'PERCENTAGE' }),
          Subscribers: [{ SubscriptionType: 'EMAIL', Address: 'tenant@example.com' }],
        },
        {
          Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 100, ThresholdType: 'PERCENTAGE' }),
          Subscribers: [
            {
              SubscriptionType: 'SNS',
              Address: `arn:aws:sns:eu-central-2:${ACCOUNT}:sns-apt_rental-budget-alert`,
            },
          ],
        },
      ],
    });
  });

  it('wires the topic to the kill switch with a confused-deputy-safe policy', () => {
    s.appT.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'sns-apt_rental-budget-alert' });
    s.appT.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Principal: { Service: 'budgets.amazonaws.com' },
            Condition: Match.objectLike({ StringEquals: { 'aws:SourceAccount': ACCOUNT } }),
          }),
        ]),
      },
    });
    s.appT.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'lambda' });
  });

  it('gives the kill switch a narrow role (no self concurrency, one distribution)', () => {
    const policies = Object.values(s.appT.findResources('AWS::IAM::ManagedPolicy')) as {
      Properties: { ManagedPolicyName: string; PolicyDocument: { Statement: Record<string, unknown>[] } };
    }[];
    const p = policies.find((x) => x.Properties.ManagedPolicyName === 'pol-apt_rental-kill-switch')!;
    const conc = p.Properties.PolicyDocument.Statement.find((st) => st['Action'] === 'lambda:PutFunctionConcurrency')!;
    expect(conc['Resource']).toHaveLength(4);
    const cf = p.Properties.PolicyDocument.Statement.find(
      (st) => Array.isArray(st['Action']) && String(st['Action'][0]).startsWith('cloudfront:'),
    )!;
    expect(JSON.stringify(cf['Resource'])).toContain('distribution');
    expect(JSON.stringify(cf['Resource'])).not.toContain('"*"');
  });
});

describe('certificate', () => {
  it('is DNS validated for the site domain', () => {
    s.certT.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: 'apartment.example.ch',
      ValidationMethod: 'DNS',
      Tags: Match.arrayWith([{ Key: 'Name', Value: 'crt-apt_rental-site' }]),
    });
    expect(Object.keys(s.certT.toJSON().Outputs)).toContain('CertificateValidationInstructions');
  });

  it('creates validation records in the hosted zone when one is configured', () => {
    withZone.certT.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainValidationOptions: [
        Match.objectLike({ DomainName: 'apartment.example.ch', HostedZoneId: Match.anyValue() }),
      ],
    });
    expect(withZone.certT.toJSON().Outputs?.['CertificateValidationInstructions']).toBeUndefined();
  });

  it('omits hosted zone validation without a hosted zone', () => {
    const cert = Object.values(s.certT.findResources('AWS::CertificateManager::Certificate'))[0] as {
      Properties: Record<string, unknown>;
    };
    expect(cert.Properties['DomainValidationOptions']).toBeUndefined();
  });
});

describe('DNS alias records', () => {
  it('creates A and AAAA aliases when a hosted zone is configured', () => {
    for (const type of ['A', 'AAAA']) {
      withZone.appT.hasResourceProperties('AWS::Route53::RecordSet', {
        Type: type,
        Name: 'apartment.example.ch.',
        AliasTarget: Match.objectLike({ HostedZoneId: Match.anyValue() }),
      });
    }
    expect(withZone.appT.toJSON().Outputs?.['DnsInstructions']).toBeUndefined();
  });

  it('creates no records and prints instructions without a hosted zone', () => {
    s.appT.resourceCountIs('AWS::Route53::RecordSet', 0);
    expect(s.appT.toJSON().Outputs['DnsInstructions']).toBeDefined();
  });
});

describe('configuration failure', () => {
  it('fails with the key name when siteDomain is missing', () => {
    const rest = without('siteDomain');
    expect(() => loadInfraConfig(rest)).toThrow(ConfigError);
    expect(() => loadInfraConfig(rest)).toThrow(/siteDomain/);
  });

  it('fails when the inference profile id is missing', () => {
    expect(() => loadInfraConfig(without('bedrockInferenceProfileId'))).toThrow(/bedrockInferenceProfileId/);
  });
});

describe('names and tags (13.1, 13.2, 13.4, 13.7)', () => {
  it('prefixes resource names by type', () => {
    // CDK helper resources (cross-region exports) have no explicit names; skip them.
    const names = (t: Template, type: string, prop: string) =>
      Object.values(t.findResources(type))
        .map((r) => (r as { Properties: Record<string, string> }).Properties[prop])
        .filter((n): n is string => n !== undefined);
    const check = (type: string, prop: string, re: RegExp, count: number) => {
      const found = names(s.appT, type, prop);
      expect(found).toHaveLength(count);
      for (const n of found) expect(n).toMatch(re);
    };
    check('AWS::Lambda::Function', 'FunctionName', /^lam-apt_rental-/, 5);
    check('AWS::IAM::Role', 'RoleName', /^rol-apt_rental-/, 5);
    check('AWS::IAM::ManagedPolicy', 'ManagedPolicyName', /^pol-apt_rental-/, 6);
    check('AWS::S3::Bucket', 'BucketName', /^s3-apt-rental-/, 3);
    check('AWS::SQS::Queue', 'QueueName', /^sqs-apt_rental-/, 3);
    check('AWS::DynamoDB::Table', 'TableName', /^ddb-apt_rental-/, 1);
    check('AWS::Logs::LogGroup', 'LogGroupName', /^cwl-apt_rental-/, 5);
    expect(s.cert.stackName).toBe('stk-apt-rental-certificate');
    expect(s.budget.stackName).toBe('stk-apt-rental-budget');
  });

  it('puts the name in the Name tag of the distribution and the certificate', () => {
    s.appT.hasResourceProperties('AWS::CloudFront::Distribution', {
      Tags: Match.arrayWith([{ Key: 'Name', Value: 'cfn-apt_rental-site' }]),
    });
    s.certT.hasResourceProperties('AWS::CertificateManager::Certificate', {
      Tags: Match.arrayWith([{ Key: 'Name', Value: 'crt-apt_rental-site' }]),
    });
  });

  it('tags every taggable resource with Application', () => {
    const tag = { Key: 'Application', Value: 'apt_rental' };
    for (const type of [
      'AWS::S3::Bucket',
      'AWS::DynamoDB::Table',
      'AWS::SQS::Queue',
      'AWS::Lambda::Function',
      'AWS::IAM::Role',
      'AWS::SNS::Topic',
      'AWS::CloudFront::Distribution',
    ]) {
      for (const r of Object.values(s.appT.findResources(type))) {
        const props = (r as { Properties: Record<string, unknown> }).Properties;
        // Skip CDK helper resources (cross-region export providers), which have no explicit name.
        if (type === 'AWS::Lambda::Function' && props['FunctionName'] === undefined) continue;
        if (type === 'AWS::IAM::Role' && props['RoleName'] === undefined) continue;
        expect(props['Tags']).toContainEqual(tag);
      }
    }
    s.certT.hasResourceProperties('AWS::CertificateManager::Certificate', { Tags: Match.arrayWith([tag]) });
    s.budgetT.hasResourceProperties('AWS::Budgets::Budget', Match.anyValue());
    expect(s.budget.tags.tagValues()).toMatchObject({ Application: 'apt_rental' });
  });

  it('uses the default short name when the config omits it', () => {
    // synth() merges overrides into baseRaw, so an undefined value is what removes the key.
    const d = synth({ appShortName: undefined });
    expect(d.app.stackName).toBe('stk-apt-rental-app');
    d.appT.hasResourceProperties('AWS::DynamoDB::Table', { TableName: 'ddb-apt_rental-submissions' });
  });
});
