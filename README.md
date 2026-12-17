# Apartment lease takeover

A bilingual (French and English) website for handing over an apartment lease. Visitors view the apartment, fill in an interest form, and upload their application documents. A serverless backend in AWS Zurich (`eu-central-2`) stores the submission, has Amazon Bedrock extract facts from the documents, applies a deterministic decision rule, and emails the tenant. Applicants never receive an email: the page only confirms that their application was received.

## Table of contents

- [Repository layout](#repository-layout)
- [Architecture](#architecture)
  - [Submission flow](#submission-flow)
  - [AI proposes, code decides](#ai-proposes-code-decides)
  - [Data model and storage](#data-model-and-storage)
- [Configuration](#configuration)
- [Prerequisites](#prerequisites)
- [Getting started](#getting-started)
- [Workspaces](#workspaces)
  - [shared](#shared)
  - [backend](#backend)
  - [frontend](#frontend)
  - [infra](#infra)
- [Testing and linting](#testing-and-linting)
- [Deployment](#deployment)
  - [Stacks](#stacks)
  - [Custom domain and certificate](#custom-domain-and-certificate)
  - [Publishing the frontend](#publishing-the-frontend)
- [Cost control](#cost-control)
  - [Budget and kill switch](#budget-and-kill-switch)
  - [Resetting the kill switch](#resetting-the-kill-switch)
- [Operations](#operations)
- [Resource naming](#resource-naming)
- [Security and privacy](#security-and-privacy)
- [Known gaps](#known-gaps)
- [Specification](#specification)

## Repository layout

```text
.
├── config/
│   └── site.json            # Single source of configuration (apartment, documents, caps, domain)
├── shared/                  # @appart/shared: pure TypeScript logic used by all other workspaces
│   └── src/                 # config, validation, pricing, scan parsing, decide(), emails, naming, spend
├── backend/                 # @appart/backend: Lambda code
│   └── src/
│       ├── handlers/        # Lambda entry points (create, complete, scan, delete, killSwitch)
│       ├── prompts/         # Bedrock system prompt(s)
│       └── *.ts             # Business logic per function, with unit, property and integration tests
├── frontend/                # @appart/frontend: Angular single-page app
│   ├── photos/              # Source photos, one folder per room
│   ├── videos/              # Additional source media (not used by the build)
│   ├── scripts/             # build-photos.mjs (WebP variants and showcase data)
│   ├── public/              # Static assets (generated photos are written here)
│   └── src/app/             # showcase, form, i18n
├── infra/                   # @appart/infra: AWS CDK app
│   ├── bin/                 # app.ts (CDK entry point), reset-kill-switch.ts (CLI)
│   ├── lib/                 # CertificateStack, AppStack, BudgetStack, config, kill-switch reset
│   └── test/                # Template assertions and reset tests
├── .kiro/specs/             # Requirements, design and task list of the project
├── package.json             # npm workspaces root (shared, frontend, backend, infra)
├── tsconfig.base.json       # Shared TypeScript compiler options
└── eslint.config.mjs        # Repository-wide ESLint configuration
```

The repository is one npm workspaces monorepo with a single `package-lock.json` at the root. All workspaces are TypeScript and target Node.js 26.

## Architecture

```mermaid
flowchart LR
  V[Visitor browser] -->|static assets| CF[CloudFront + S3 site bucket]
  V -->|POST /submissions| APIGW[API Gateway HTTP API]
  APIGW --> L1[Lambda: create-submission]
  L1 --> DDB[(DynamoDB submissions)]
  L1 -->|presigned POSTs| V
  V -->|upload documents| S3D[(S3 documents bucket)]
  V -->|POST /submissions/id/complete| APIGW
  APIGW --> L2[Lambda: complete-submission]
  L2 --> S3D
  L2 --> SQS[SQS scan queue + DLQ]
  SQS --> L3[Lambda: scan-submission]
  L3 --> S3D
  L3 -->|Converse API| BR[Amazon Bedrock]
  L3 --> DDB
  L3 -->|combined PDF of a positive application| S3A[(S3 approved bucket)]
  L3 --> SES[Amazon SES]
  SES --> T[Tenant mailbox]
```

### Submission flow

Files never pass through Lambda. The browser uploads them straight to S3 with presigned POSTs, so a submission takes three calls:

1. **Declare** (`POST /submissions`). The browser sends the form fields and the list of files it will upload, without file bytes. `create-submission` validates the payload, recomputes the furniture total from the server catalog, stores the record with status `AWAITING_UPLOAD`, and returns one presigned POST per file. Each POST is valid 15 minutes, for one key, with content type and size (1 byte to 10 MB) conditions.
2. **Upload** (browser to S3). The browser posts each file, 3 at a time, and retries a failed file up to 3 times. If a URL expires, `POST /submissions/{id}/uploads` returns fresh ones.
3. **Confirm** (`POST /submissions/{id}/complete`). `complete-submission` checks every expected object (existence, size, type), sets `RECEIVED` with a conditional update, emails the tenant, and enqueues a scan. It returns 409 with the problem files if something is missing. Repeated calls are idempotent.
4. **Scan** (asynchronous). `scan-submission` reads the documents and calls Bedrock, which reads the facts and the names printed on each document and payslip. Code compares those names with the declared ones (a document in somebody else's name is rejected, an unclear or partial match goes to review) and computes the income from the individual payslips. It then applies `decide()`, stores the result (`PASSED`, `REJECTED` or `NEEDS_REVIEW`), and emails the tenant. The applicant is never emailed.

Statuses: `AWAITING_UPLOAD`, `RECEIVED`, `REJECTED`, `NEEDS_REVIEW`, `PASSED`. Abandoned submissions expire with the normal retention.

### AI proposes, code decides

Bedrock only extracts facts as JSON: the document type of each file, monthly gross income, certificate issue date, recorded prosecutions, and a confidence level per field. The system prompt is in [`backend/src/prompts/scanSystemPrompt.ts`](backend/src/prompts/scanSystemPrompt.ts). The response is parsed by `parseScanResult`, and the pure `decide()` function in `shared` applies the rules:

- A check yields a reject reason only with `high` confidence: document mismatch, certificate older than three months, recorded prosecutions, or combined income of all parties below `incomeMultiplier × (rent + charges)`.
- Any missing, null or lower-confidence value leads to `NEEDS_REVIEW`, never to a rejection.
- Bedrock errors, timeouts, parse errors, too many pages, or an exhausted AI budget also lead to `NEEDS_REVIEW`.
- The income discrepancy flag (declared versus extracted, more than 10 percent) is computed in code.
- The furniture selection is not an input of the decision.

### Data model and storage

- **DynamoDB** table `submissions`, partition key `id` (a ULID), TTL attribute `expiresAt` (`createdAt + retentionDays`). The item `usage#ai-spend` holds the cumulative Bedrock spend.
- **S3 documents bucket**: one folder per submission, keys `{id}/p{party}/{docId}/{n}.{ext}`. A lifecycle rule deletes objects after `retentionDays`.
- **S3 approved bucket** (`s3-<app>-approved-<account>-<region>`): one combined PDF per positive submission, `<id>.pdf` (régie form, IDs, debt extracts, payslips, in `mergedPdfOrder`). Same protection and expiry as the documents bucket.
- **S3 site bucket**: the built frontend, served only through CloudFront (origin access control).

## Configuration

All settings live in [`config/site.json`](config/site.json). It is read by the CDK app, bundled into the Lambdas (`SITE_CONFIG_JSON`), and imported by the frontend. `loadConfig` in `shared` validates it and throws a `ConfigError` naming the missing key, which also fails CDK synthesis.

| Key | Purpose |
|---|---|
| `rentChf`, `chargesChf`, `rooms`, `surfaceM2` | Apartment facts shown on the site |
| `incomeMultiplier` | Income threshold = multiplier × (rent + charges) |
| `retentionDays` | Retention of records and documents (180) |
| `budgetCapUsd` | Monthly AWS budget that triggers the kill switch (50) |
| `aiSpendCapUsd` | Cumulative Bedrock spend cap (20) |
| `maxPagesPerDocument` | Pages sent to Bedrock per document (5) |
| `bedrockPrices` | Token prices used to estimate AI spend |
| `bedrockInferenceProfileId` | EU-limited inference profile used by the scan |
| `siteDomain` | Public hostname (required) |
| `hostedZoneName` | Optional Route 53 zone for automatic DNS |
| `appShortName` | Short name used in every resource name and the `Application` tag |
| `tenantEmail`, `tenantLang` | Only recipient and language of notifications; also the SES sender. IAM lets SES send to no other address |
| `requiredDocuments` | Documents to upload (PDF only, enforced in code too; count, labels). `scope`: `household` (once per application, the régie form) or `party` (each person; the default) |
| `mergedPdfOrder` | Order of the documents in the combined PDF of a positive application; must list every `requiredDocuments` id once |
| `moveInDates` | Move-in dates the applicant chooses from (`YYYY-MM-DD`, in display order); any other date is refused |
| `furnitureCatalog` | Furniture offered for takeover, with prices |

## Prerequisites

- Node.js 26 (`.nvmrc`; `engine-strict=true` in `.npmrc` refuses other versions).
- `.npmrc` also sets `min-release-age=7`: `npm install` resolves only versions published at least 7 days ago, so a dependency update released today is not picked up for a week.
- npm with workspaces support.
- For deployment: AWS credentials for the target account, CDK bootstrapped in `eu-central-2` and `us-east-1`, Bedrock model access for the configured inference profile, and SES able to send from `tenantEmail`.

## Getting started

```bash
npm install
npm run build      # builds shared, frontend, backend, infra in workspace order
npm test           # runs every workspace's tests
npm run lint       # ESLint over the whole repository
```

Run the frontend locally:

```bash
npm start     # builds shared, then serves the frontend at http://localhost:4200
```

The dev server does not pre-bundle `@appart/shared` (`prebundle.exclude` in `frontend/angular.json`). Without that, it kept serving an old copy of `shared` after it was rebuilt, so new configuration such as `moveInDates` did not reach the browser. After changing `shared`, run `npm run build -w @appart/shared` and the running dev server picks it up.

## Workspaces

### shared

`@appart/shared` holds pure functions without I/O, so the frontend, backend and infra all use the same rules. Modules in `shared/src`:

| Module | Content |
|---|---|
| `config.ts` | `SiteConfig` types and `loadConfig` |
| `validation.ts` | File and form validation, `canSubmit` |
| `payload.ts` | `validateSubmissionPayload` (server-side) |
| `pricing.ts` | Income threshold, combined income, furniture total |
| `scan.ts` | `parseScanResult`, income discrepancy, `decide()` |
| `emails.ts` | Tenant email builder (no email is ever built for an applicant) |
| `naming.ts` | `resourceName()` for every AWS resource |
| `spend.ts` | `estimateAiSpend`, `aiSpendAllows` |
| `runtime.ts` | Node and Lambda runtime constants |

`shared` must be built (`npm run build -w @appart/shared`) before the other workspaces compile, because they import it from `dist`. The root `npm run build` does this first.

### backend

`@appart/backend` contains the Lambda code. Each function has a handler in `src/handlers/` that wires AWS SDK clients and environment variables to testable logic in `src/`.

| Function | Trigger | Responsibility |
|---|---|---|
| `create-submission` | `POST /submissions`, `POST /submissions/{id}/uploads` | Validate, recompute furniture total, store record, return presigned POSTs |
| `complete-submission` | `POST /submissions/{id}/complete` | Verify uploads, set `RECEIVED`, email tenant, enqueue scan |
| `scan-submission` | SQS scan queue | Bedrock extraction, `decide()`, store result, send emails |
| `delete-submission` | Manual invoke | Delete a record and all its objects |
| `kill-switch` | SNS budget topic | Stop the application when the budget is reached |

Other files: `email.ts` (SES sending), `logger.ts` (structured logging without personal data), and `prompts/` (Bedrock instructions). The functions are bundled by CDK with esbuild as ESM for `nodejs26.x` on arm64.

### frontend

`@appart/frontend` is an Angular application (Angular CLI, signals, standalone components):

- `showcase/`: apartment facts, description, photo gallery grouped by room with a lightbox, income threshold and document list.
- `form/`: the interest form (alone or as a couple), document upload fields generated from `requiredDocuments` (one régie form per application; identity, debt extract and payslips per person; payslips optional for a person without income as long as one person adds them), furniture section, consents, and `SubmissionClient`, which runs the declare, upload, and confirm flow. `FormStore` holds the form as an Angular signal form (`@angular/forms/signals`, bound with `[formField]`). Its `required` rules only drive the `*` markers and the `required` attributes. Whether the form can be submitted is still decided by `canSubmit` in `shared`, the same rule the server applies.
- `i18n/`: French and English dictionaries and `LanguageService` (French by default, kept in `sessionStorage`).

Photos are placed in `frontend/photos/<room>/`. Before `build`, `start` and `test`, `scripts/build-photos.mjs` creates 800 px and 1600 px WebP variants in `public/photos/` and writes `src/app/showcase/showcase-data.generated.ts`. Do not edit that generated file.

Styling uses Bootstrap 5 (CSS only, no Bootstrap JavaScript), imported in `src/styles.css` and themed there through Bootstrap's CSS variables. It is pinned to the version that was verified, 5.3.9. The theme uses system fonts, so the site makes no third-party font requests.

The build output goes to `frontend/dist/web`.

### infra

`@appart/infra` is the AWS CDK app. Entry point `bin/app.ts`, stacks in `lib/`. It reads `config/site.json` and bundles the handlers in `backend/src/handlers/`. CDK runs the compiled app (`cdk.json`: `node dist/bin/app.js`), so build before running CDK commands. See also [`infra/README.md`](infra/README.md).

## Testing and linting

Tests use Vitest, with `fast-check` property tests (at least 100 runs each) for the pure logic.

| Workspace | Command | Covers |
|---|---|---|
| shared | `npm test -w @appart/shared` | Unit and property tests of all rules |
| backend | `npm test -w @appart/backend` | Handlers with `aws-sdk-client-mock`, property and integration tests |
| frontend | `npm test -w @appart/frontend` | Angular component and service tests (`ng test`, jsdom) |
| infra | `npm test -w @appart/infra` | CloudFormation template assertions, kill switch reset |

The infra tests synthesize the stacks, which bundles the Lambdas with esbuild, so they take longer than the others.

## Deployment

```bash
npm run build
cd infra
export CDK_DEFAULT_ACCOUNT=<12-digit account id>
npx cdk deploy --all
```

Synthesis fails if `CDK_DEFAULT_ACCOUNT` is not set, because bucket names include the account id.

### Stacks

| Stack | Region | Content |
|---|---|---|
| `CertificateStack` | `us-east-1` | ACM certificate for `siteDomain` (CloudFront requires us-east-1) |
| `AppStack` | `eu-central-2` | Buckets, DynamoDB, SQS, Lambdas, HTTP API, CloudFront, SES identity, kill switch, budget topic, DNS records |
| `BudgetStack` | `us-east-1` | AWS budget (not available in eu-central-2) |

`AppStack` depends on `CertificateStack` through `crossRegionReferences`, and `BudgetStack` depends on `AppStack`. `AppStack` outputs `ApiUrl`, `DistributionDomainName`, `DistributionId`, `SiteBucketName` and `KillSwitchFunctionName`.

### Custom domain and certificate

- **With `hostedZoneName`**: the zone is looked up at synthesis (credentials required). The certificate validation record and A and AAAA alias records to CloudFront are created automatically.
- **Without `hostedZoneName`**: `CertificateStack` waits until you create the DNS validation CNAME shown in the ACM console (us-east-1). Then create a CNAME or alias for `siteDomain` pointing to the `DistributionDomainName` output.

### Publishing the frontend

The CDK app does not upload the site. After deploying, copy the build to the site bucket:

```bash
aws s3 sync frontend/dist/web/browser s3://<SiteBucketName> --delete
aws cloudfront create-invalidation --distribution-id <DistributionId> --paths "/*"
```

Check the exact output folder in `frontend/dist/web` after the build.

## Cost control

Only pay-per-use services are used: HTTP API with a throttle of 5 requests per second (burst 10), arm64 Lambdas, on-demand DynamoDB, SSE-S3 and SSE-SQS encryption, CloudFront `PriceClass_100`, 14-day log retention. There is no WAF, NAT gateway, VPC, load balancer or customer-managed KMS key. Bedrock tokens are the main variable cost. They are bounded by `maxPagesPerDocument`, bounded output tokens, and the `aiSpendCapUsd` guard, which is checked before each Bedrock call.

### Budget and kill switch

The budget `bgt-<app>-cap` is monthly, set to `budgetCapUsd`, and filtered on the tag `Application=<appShortName>`.

- At 80 percent of actual cost, AWS Budgets emails `tenantEmail`.
- At 100 percent, it publishes to `sns-<app>-budget-alert`, which invokes `lam-<app>-kill-switch`. The kill switch sets the reserved concurrency of the application functions to 0, disables the CloudFront distribution, and emails the tenant.

**Manual step after the first deployment:** activate `Application` as a user-defined cost allocation tag in the Billing console. It can take up to 24 hours to appear and another 24 hours to apply. Until then the budget sees no cost and only the application-level guards protect you.

Billing data lags by hours, so spending can exceed the cap before the kill switch fires. See [`infra/README.md`](infra/README.md) for all limitations.

### Resetting the kill switch

```bash
npm run reset-kill-switch -w @appart/infra
# if the distribution cannot be found by its comment:
npm run reset-kill-switch -w @appart/infra -- --distribution-id <DistributionId>
```

This restores the original concurrency (2 for `scan-submission`, unreserved for the others) and re-enables the distribution. A plain `cdk deploy` does not undo the kill switch.

## Operations

- **Download a positive application**: the positive email gives the submission id and `s3://<approved bucket>/<id>.pdf`. Open the S3 console, bucket `s3-<app>-approved-…` (stack output `ApprovedBucketName`), and download `<id>.pdf`. If the combined PDF cannot be built (for example a password-protected PDF), the application is sent for manual review instead.
- **Delete a submission** (for example on a data-deletion request): invoke `lam-<app>-delete-submission` with `{"submissionId": "<ULID>"}`. It deletes every object under `{id}/`, the combined PDF `<id>.pdf`, then the DynamoDB record.
- **Failed scans**: after 3 receives, scan messages move to `sqs-<app>-scan-dlq`, which keeps them 14 days.
- **Failed kill switch**: an invocation that still fails after 2 retries goes to `sqs-<app>-kill-switch-failures` (14 days). Nothing alerts on it. See [`infra/README.md`](infra/README.md) for how to retry.
- **Logs**: one CloudWatch log group per function (`cwl-<app>-<purpose>`), 14-day retention. Logs contain no document content or personal data.

## Resource naming

Every resource is named `<prefix>-<appShortName>-<purpose>` by `resourceName()` in `shared/src/naming.ts`. Examples: `lam-apt_rental-create-submission`, `ddb-apt_rental-submissions`, `sqs-apt_rental-scan`, `stk-apt_rental-app`. S3 bucket names use hyphens only and append the account id and region. Resources without a name property (the distribution and the certificate) carry the name in a `Name` tag. Synthesis fails if a name is longer than its type allows. All resources carry the `Application` tag.

## Security and privacy

- All data stays in `eu-central-2`. Bedrock is called through an EU-limited inference profile, and its IAM policy is restricted to that profile.
- All buckets (site, documents, approved) block public access and enforce TLS. The site bucket is reachable only through CloudFront.
- No consent is collected and there is no privacy page. The form states in one line that documents are stored in Switzerland, deleted after `retentionDays` days, and seen only by the tenant and the régie.
- The browser never holds AWS credentials. Each presigned POST works for one key, one content type and a size range, for 15 minutes.
- The server revalidates everything: files, required documents, and the furniture total.
- Emails contain presigned download links valid 7 days, never attachments.
- Each Lambda has its own role with only the actions and resources it needs.
- API CORS and document bucket CORS allow only `https://<siteDomain>`.
- The system prompt tells the model to treat document text as data and never as instructions.

## Known gaps

- The frontend calls the API at `/api` (`API_BASE_URL` in `frontend/src/app/form/submission-client.ts`), but the CloudFront distribution has no `/api` behavior routing to the HTTP API. Either add that behavior or provide the `ApiUrl` output through `API_BASE_URL`.
- The site upload to S3 is manual (see [Publishing the frontend](#publishing-the-frontend)).
- `frontend/videos/` is not used by the build.
- No alarm watches the kill switch failure queue `sqs-<app>-kill-switch-failures`, so a failed kill switch is only visible in that queue.

## Specification

Requirements, design, and the task list are in [`.kiro/specs/apartment-lease-takeover/`](.kiro/specs/apartment-lease-takeover/). They still refer to the old `packages/` paths: `packages/shared` is now `shared/`, `packages/backend` is now `backend/`, and `packages/web` is now `frontend/`.
