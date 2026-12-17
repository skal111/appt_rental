import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resourceName } from '@appart/shared';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  Tags,
  type StackProps,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_integrations as integrations,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_s3 as s3,
  aws_certificatemanager as acm,
  aws_route53 as route53,
  aws_route53_targets as targets,
  aws_ses as ses,
  aws_sns as sns,
  aws_sns_subscriptions as subscriptions,
  aws_sqs as sqs,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { APP_REGION, bedrockStatements, type InfraConfig } from './config.js';
import { APP_FUNCTIONS, DISTRIBUTION_PURPOSE, KILL_SWITCH_PURPOSE, type AppFunctionKey } from './functions.js';

export interface AppStackProps extends Omit<StackProps, 'env' | 'stackName'> {
  /** Site_Certificate from the us-east-1 CertificateStack. */
  readonly certificate: acm.ICertificate;
  readonly config: InfraConfig;
  /** 12-digit AWS account id; needed because bucket names embed it. */
  readonly account: string;
  /** Repository root; defaults to the nearest parent holding `config/site.json`. */
  readonly repoRoot?: string;
}

/**
 * Walks up from this file to the repository root (the folder holding config/site.json).
 * @param from Directory to start the upward search from; defaults to this file's directory.
 * @returns The absolute path of the repository root.
 */
export function findRepoRoot(from = path.dirname(fileURLToPath(import.meta.url))): string {
  let dir = from;
  for (;;) {
    if (existsSync(path.join(dir, 'config', 'site.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Cannot find the repository root (config/site.json)');
    dir = parent;
  }
}

const API_TIMEOUT = Duration.seconds(10);
const SCAN_TIMEOUT = Duration.seconds(90);
const LOG_RETENTION = logs.RetentionDays.TWO_WEEKS;

/**
 * Application stack in eu-central-2. Pay-per-use resources only: no WAF, NAT
 * gateway, VPC endpoint, load balancer, customer-managed KMS key, provisioned
 * concurrency or provisioned capacity (Requirement 14.1).
 */
export class AppStack extends Stack {
  readonly distribution: cloudfront.Distribution;
  readonly api: apigw.HttpApi;
  readonly table: dynamodb.Table;
  readonly documentsBucket: s3.Bucket;
  readonly approvedBucket: s3.Bucket;
  readonly siteBucket: s3.Bucket;
  readonly scanQueue: sqs.Queue;
  readonly scanDlq: sqs.Queue;
  readonly functions: Record<AppFunctionKey, nodejs.NodejsFunction>;
  readonly killSwitch: nodejs.NodejsFunction;
  readonly budgetTopic: sns.Topic;
  /** Plain-string ARN of the budget topic, consumed by the us-east-1 BudgetStack. */
  readonly budgetTopicArn: string;

  constructor(scope: Construct, id: string, props: AppStackProps) {
    const { site } = props.config;
    const app = site.appShortName;
    super(scope, id, {
      ...props,
      stackName: resourceName('stack', app, 'app'),
      env: { account: props.account, region: APP_REGION },
      description: `Apartment lease takeover (${app})`,
    });
    const account = props.account;
    const region = APP_REGION;
    const name = (type: Parameters<typeof resourceName>[0], purpose: string) =>
      resourceName(type, app, purpose, type === 'bucket' ? { accountId: account, region } : {});
    const repoRoot = props.repoRoot ?? findRepoRoot();

    Tags.of(this).add('Application', app);

    // ---- Storage -------------------------------------------------------
    const bucketDefaults = {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    } satisfies Partial<s3.BucketProps>;
    const abortMultipart = { abortIncompleteMultipartUploadAfter: Duration.days(1) };

    this.siteBucket = new s3.Bucket(this, 'SiteBucket', {
      ...bucketDefaults,
      bucketName: name('bucket', 'site'),
      lifecycleRules: [{ id: 'abort-incomplete-multipart', ...abortMultipart }],
    });

    // One `{id}/` folder per submission and nothing else (Requirements 8.11, 8.12).
    this.documentsBucket = new s3.Bucket(this, 'DocumentsBucket', {
      ...bucketDefaults,
      bucketName: name('bucket', 'documents'),
      lifecycleRules: [
        { id: 'expire-after-retention', expiration: Duration.days(site.retentionDays), ...abortMultipart },
      ],
      // The browser uploads straight to S3 with presigned POSTs.
      cors: [
        {
          allowedMethods: [s3.HttpMethods.POST],
          allowedOrigins: [`https://${site.siteDomain}`],
          allowedHeaders: ['*'],
          maxAge: 3000,
        },
      ],
    });

    // Combined PDF of each positive application, `<submissionId>.pdf`, for the Tenant to download
    // from the console. Same protection and retention as the documents (Requirement 8).
    this.approvedBucket = new s3.Bucket(this, 'ApprovedBucket', {
      ...bucketDefaults,
      bucketName: name('bucket', 'approved'),
      lifecycleRules: [
        { id: 'expire-after-retention', expiration: Duration.days(site.retentionDays), ...abortMultipart },
      ],
    });
    const approvedObjects = this.approvedBucket.arnForObjects('*');

    this.table = new dynamodb.Table(this, 'SubmissionsTable', {
      tableName: name('table', 'submissions'),
      partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // ---- Queues --------------------------------------------------------
    // SSE-SQS is free and needs no KMS key (Requirement 14.1), and it makes encryption at rest explicit.
    const queueDefaults = { encryption: sqs.QueueEncryption.SQS_MANAGED, enforceSSL: true } satisfies sqs.QueueProps;
    this.scanDlq = new sqs.Queue(this, 'ScanDlq', {
      ...queueDefaults,
      queueName: name('queue', 'scan-dlq'),
      retentionPeriod: Duration.days(14),
    });
    this.scanQueue = new sqs.Queue(this, 'ScanQueue', {
      ...queueDefaults,
      queueName: name('queue', 'scan'),
      // At least six times the scan timeout, as recommended for Lambda sources.
      visibilityTimeout: Duration.seconds(SCAN_TIMEOUT.toSeconds() * 6),
      deadLetterQueue: { queue: this.scanDlq, maxReceiveCount: 3 },
    });

    // ---- Email identity ------------------------------------------------
    const sender = new ses.EmailIdentity(this, 'SenderIdentity', {
      identity: ses.Identity.email(site.tenantEmail),
    });

    // ---- Lambda functions ----------------------------------------------
    const bundledConfig = JSON.stringify(props.config.raw);
    const lockFile = path.join(repoRoot, 'package-lock.json');
    const baseEnv = { TABLE_NAME: this.table.tableName, BUCKET_NAME: this.documentsBucket.bucketName };
    const bucketObjects = this.documentsBucket.arnForObjects('*');

    const makeFunction = (
      key: AppFunctionKey | 'killSwitch',
      purpose: string,
      entry: string,
      opts: {
        memoryMb: number;
        timeout: Duration;
        env: Record<string, string>;
        statements: iam.PolicyStatement[];
        reservedConcurrency?: number;
        /** Adds TABLE_NAME and BUCKET_NAME; default true. */
        withDataEnv?: boolean;
      },
    ): nodejs.NodejsFunction => {
      const fnName = name('lambda', purpose);
      const logGroup = new logs.LogGroup(this, `${key}LogGroup`, {
        logGroupName: name('logGroup', purpose),
        retention: LOG_RETENTION,
        removalPolicy: RemovalPolicy.DESTROY,
      });
      const role = new iam.Role(this, `${key}Role`, {
        roleName: name('role', purpose),
        assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      });
      new iam.ManagedPolicy(this, `${key}Policy`, {
        managedPolicyName: name('policy', purpose),
        roles: [role],
        statements: [
          new iam.PolicyStatement({
            actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
            resources: [logGroup.logGroupArn, `${logGroup.logGroupArn}:*`],
          }),
          ...opts.statements,
        ],
      });
      return new nodejs.NodejsFunction(this, `${key}Function`, {
        functionName: fnName,
        entry: path.join(repoRoot, 'backend', 'src', 'handlers', entry),
        projectRoot: repoRoot,
        depsLockFilePath: lockFile,
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_26_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: opts.memoryMb,
        timeout: opts.timeout,
        role,
        logGroup,
        reservedConcurrentExecutions: opts.reservedConcurrency,
        environment: { ...(opts.withDataEnv === false ? {} : baseEnv), ...opts.env },
        bundling: {
          format: nodejs.OutputFormat.ESM,
          minify: true,
          sourceMap: false,
          mainFields: ['module', 'main'],
          banner: "import{createRequire}from'module';const require=createRequire(import.meta.url);",
          define: { 'process.env.SITE_CONFIG_JSON': JSON.stringify(bundledConfig) },
        },
      });
    };

    // Applicants must never receive an email (or learn the Tenant's address), so SES only accepts
    // the Tenant as recipient. ses:Recipients holds every To, CC and BCC address. ForAllValues
    // passes when the key is missing, so the Null check makes a request without it fail too.
    const sendEmail = new iam.PolicyStatement({
      actions: ['ses:SendEmail'],
      resources: [sender.emailIdentityArn],
      conditions: {
        'ForAllValues:StringEquals': { 'ses:Recipients': [site.tenantEmail] },
        Null: { 'ses:Recipients': 'false' },
      },
    });
    const sendToDlq = new iam.PolicyStatement({
      actions: ['sqs:SendMessage'],
      resources: [this.scanDlq.queueArn],
    });
    const mailEnv = { SES_FROM: site.tenantEmail, DLQ_URL: this.scanDlq.queueUrl };

    const create = makeFunction('create', APP_FUNCTIONS.create.purpose, 'create.ts', {
      memoryMb: 256,
      timeout: API_TIMEOUT,
      env: {},
      statements: [
        // The presigned POSTs are signed with this role, so it needs PutObject.
        new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [bucketObjects] }),
        new iam.PolicyStatement({
          actions: ['dynamodb:PutItem', 'dynamodb:GetItem'],
          resources: [this.table.tableArn],
        }),
      ],
    });

    const complete = makeFunction('complete', APP_FUNCTIONS.complete.purpose, 'complete.ts', {
      memoryMb: 256,
      timeout: API_TIMEOUT,
      env: { ...mailEnv, SCAN_QUEUE_URL: this.scanQueue.queueUrl },
      statements: [
        new iam.PolicyStatement({
          actions: ['s3:GetObject', 's3:DeleteObject'],
          resources: [bucketObjects],
        }),
        new iam.PolicyStatement({
          actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
          resources: [this.table.tableArn],
        }),
        new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [this.scanQueue.queueArn] }),
        sendToDlq,
        sendEmail,
      ],
    });

    const scan = makeFunction('scan', APP_FUNCTIONS.scan.purpose, 'scan.ts', {
      // The combined PDF of a positive application (up to 50 MB of files) is built in memory.
      memoryMb: 1024,
      timeout: SCAN_TIMEOUT,
      reservedConcurrency: APP_FUNCTIONS.scan.reservedConcurrency,
      env: {
        ...mailEnv,
        MODEL_ID: props.config.bedrockInferenceProfileId,
        APPROVED_BUCKET_NAME: this.approvedBucket.bucketName,
      },
      statements: [
        new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [bucketObjects] }),
        new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [approvedObjects] }),
        new iam.PolicyStatement({
          actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
          resources: [this.table.tableArn],
        }),
        new iam.PolicyStatement({
          actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes', 'sqs:ChangeMessageVisibility'],
          resources: [this.scanQueue.queueArn],
        }),
        sendToDlq,
        sendEmail,
      ],
    });
    // Bedrock access limited to Swiss and EU inference (Requirements 8.2 to 8.4).
    new iam.ManagedPolicy(this, 'BedrockPolicy', {
      managedPolicyName: name('policy', 'bedrock-invoke'),
      roles: [scan.role as iam.IRole],
      statements: bedrockStatements(props.config.bedrockInferenceProfileId, account, region).map(
        (s) =>
          new iam.PolicyStatement({
            actions: s.actions,
            resources: s.resources,
            conditions: s.conditions,
          }),
      ),
    });
    new lambda.EventSourceMapping(this, 'ScanEventSource', {
      target: scan,
      eventSourceArn: this.scanQueue.queueArn,
      batchSize: 1,
      maxConcurrency: 2,
      reportBatchItemFailures: true,
    });

    // Invoked manually by the Tenant, not behind the API.
    const del = makeFunction('delete', APP_FUNCTIONS.delete.purpose, 'delete.ts', {
      memoryMb: 256,
      timeout: Duration.seconds(30),
      env: { APPROVED_BUCKET_NAME: this.approvedBucket.bucketName },
      statements: [
        new iam.PolicyStatement({
          actions: ['s3:ListBucket'],
          resources: [this.documentsBucket.bucketArn],
        }),
        new iam.PolicyStatement({ actions: ['s3:DeleteObject'], resources: [bucketObjects] }),
        new iam.PolicyStatement({ actions: ['s3:DeleteObject'], resources: [approvedObjects] }),
        new iam.PolicyStatement({ actions: ['dynamodb:DeleteItem'], resources: [this.table.tableArn] }),
      ],
    });
    this.functions = { create, complete, scan, delete: del };

    // ---- HTTP API ------------------------------------------------------
    this.api = new apigw.HttpApi(this, 'Api', {
      apiName: name('api', 'submissions'),
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [`https://${site.siteDomain}`],
        allowMethods: [apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.OPTIONS],
        allowHeaders: ['content-type'],
        maxAge: Duration.hours(1),
      },
    });
    new apigw.HttpStage(this, 'ApiStage', {
      httpApi: this.api,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 5, burstLimit: 10 },
    });
    const createIntegration = new integrations.HttpLambdaIntegration('CreateIntegration', create);
    const completeIntegration = new integrations.HttpLambdaIntegration('CompleteIntegration', complete);
    this.api.addRoutes({ path: '/submissions', methods: [apigw.HttpMethod.POST], integration: createIntegration });
    this.api.addRoutes({
      path: '/submissions/{id}/uploads',
      methods: [apigw.HttpMethod.POST],
      integration: createIntegration,
    });
    this.api.addRoutes({
      path: '/submissions/{id}/complete',
      methods: [apigw.HttpMethod.POST],
      integration: completeIntegration,
    });

    // ---- CloudFront ----------------------------------------------------
    const distributionName = name('cloudfront', DISTRIBUTION_PURPOSE);
    const oac = new cloudfront.S3OriginAccessControl(this, 'SiteOac', {
      originAccessControlName: distributionName + '-oac',
    });
    this.distribution = new cloudfront.Distribution(this, 'SiteDistribution', {
      comment: distributionName,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      domainNames: [site.siteDomain],
      certificate: props.certificate,
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.siteBucket, { originAccessControl: oac }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: Duration.minutes(1),
      })),
    });
    // The distribution has no name property, so the name goes in the Name tag.
    Tags.of(this.distribution).add('Name', distributionName);

    // ---- Kill switch and budget topic (Requirements 14.6 to 14.8) -------
    const appFunctions = Object.values(this.functions);
    const distributionArn = this.formatArn({
      service: 'cloudfront',
      region: '',
      resource: 'distribution',
      resourceName: this.distribution.distributionId,
    });
    // SNS invokes the kill switch asynchronously and the budget alert fires once, so an event
    // that still fails after Lambda's 2 retries must be kept, not discarded. The record holds the
    // budget notification and the error message (step names and error codes), no personal data.
    const killSwitchFailures = new sqs.Queue(this, 'KillSwitchFailures', {
      ...queueDefaults,
      queueName: name('queue', `${KILL_SWITCH_PURPOSE}-failures`),
      retentionPeriod: Duration.days(14),
    });
    // Narrow role: concurrency of the application functions only (not of
    // itself), the application distribution only, the sender identity, and
    // its failure queue.
    this.killSwitch = makeFunction('killSwitch', KILL_SWITCH_PURPOSE, 'killSwitch.ts', {
      memoryMb: 256,
      timeout: Duration.seconds(60),
      withDataEnv: false,
      env: {
        APP_FUNCTION_NAMES: appFunctions.map((f) => f.functionName).join(','),
        DISTRIBUTION_ID: this.distribution.distributionId,
        SES_FROM: site.tenantEmail,
      },
      statements: [
        new iam.PolicyStatement({
          actions: ['lambda:PutFunctionConcurrency'],
          resources: appFunctions.map((f) => f.functionArn),
        }),
        new iam.PolicyStatement({
          actions: ['cloudfront:GetDistributionConfig', 'cloudfront:UpdateDistribution'],
          resources: [distributionArn],
        }),
        new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [killSwitchFailures.queueArn] }),
        sendEmail,
      ],
    });
    // A plain destination instead of SqsDestination, whose grant also adds sqs:GetQueueAttributes
    // and sqs:GetQueueUrl. Lambda needs only sqs:SendMessage, granted in the policy above.
    this.killSwitch.configureAsyncInvoke({
      retryAttempts: 2,
      onFailure: { bind: () => ({ destination: killSwitchFailures.queueArn }) },
    });

    const budgetTopicName = name('topic', 'budget-alert');
    this.budgetTopic = new sns.Topic(this, 'BudgetAlertTopic', {
      topicName: budgetTopicName,
      displayName: budgetTopicName,
    });
    // Only AWS Budgets of this account may publish (confused deputy protection).
    const topicPolicy = new sns.TopicPolicy(this, 'BudgetAlertTopicPolicy', { topics: [this.budgetTopic] });
    topicPolicy.document.addStatements(
      new iam.PolicyStatement({
        sid: 'AllowBudgetsPublish',
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.budgetTopic.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': account },
          ArnLike: { 'aws:SourceArn': `arn:${this.partition}:budgets::${account}:*` },
        },
      }),
    );
    this.budgetTopic.addSubscription(new subscriptions.LambdaSubscription(this.killSwitch));
    // The budget itself lives in BudgetStack (us-east-1) because
    // AWS::Budgets::Budget is not available in eu-central-2. The ARN is built
    // from the explicit topic name so no cross-region reference is needed.
    this.budgetTopicArn = `arn:aws:sns:${region}:${account}:${budgetTopicName}`;

    // ---- DNS -----------------------------------------------------------
    if (site.hostedZoneName) {
      const zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: site.hostedZoneName });
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution));
      new route53.ARecord(this, 'SiteAliasA', { zone, recordName: site.siteDomain, target });
      new route53.AaaaRecord(this, 'SiteAliasAAAA', { zone, recordName: site.siteDomain, target });
    } else {
      new CfnOutput(this, 'DnsInstructions', {
        value:
          `Create a CNAME (or alias) record for ${site.siteDomain} ` +
          `pointing to ${this.distribution.distributionDomainName}`,
      });
    }

    // ---- Outputs -------------------------------------------------------
    new CfnOutput(this, 'ApiUrl', { value: this.api.apiEndpoint });
    new CfnOutput(this, 'DistributionDomainName', { value: this.distribution.distributionDomainName });
    new CfnOutput(this, 'SiteBucketName', { value: this.siteBucket.bucketName });
    new CfnOutput(this, 'ApprovedBucketName', { value: this.approvedBucket.bucketName });
    new CfnOutput(this, 'DistributionId', { value: this.distribution.distributionId });
    new CfnOutput(this, 'KillSwitchFunctionName', { value: this.killSwitch.functionName });
  }
}
