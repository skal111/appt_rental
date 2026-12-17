# Implementation Plan: Apartment Lease Takeover

## Overview

Implementation is in TypeScript as an npm-workspaces monorepo: `packages/shared` (pure logic), `packages/web` (Angular, built with the Angular CLI), `packages/backend` (Node.js 26 Lambdas on the `nodejs26.x` runtime), and `infra` (AWS CDK on Node.js 26). Pure logic is built and tested first, then the frontend and backend consume it, then the infrastructure is added. Property tests use `vitest` and `fast-check` with at least 100 runs each.

## Tasks

- [x] 1. Set up the monorepo and configuration
  - [x] 1.1 Scaffold the workspaces and tooling
    - Create `packages/shared`, `packages/web` (Angular CLI workspace), `packages/backend`, `infra` with TypeScript, ESLint, `vitest`, and `fast-check`; set the Node.js engine to 26 and the Lambda runtime target to `nodejs26.x`
    - Add root scripts for build, test (single run), and lint
    - _Requirements: 9.1_
  - [x] 1.2 Implement the configuration module
    - Create `config/site.json` with rent 1950, charges 150, rooms 3, surface 61, multiplier 3, retention 180 days, a `siteDomain` placeholder, Tenant email and language, the four Required_Documents with French and English labels, and three placeholder Furniture_Items (sofa 300, dining table 150, bed frame 200)
    - Implement `loadConfig` throwing a `ConfigError` that names the missing key, and `incomeThreshold`
    - _Requirements: 9.1, 9.2, 9.3, 10.7, 1.5_
  - [x] 1.5 Implement the `resourceName` function
    - Pure function in the shared package building `<prefix>-<appShortName>-<purpose>` for CloudFront, role, policy, Lambda, table, API, bucket, queue, topic, budget, log group, and stack; hyphens only and lowercase with account id and region for buckets; per-type length and character checks that throw naming the resource
    - Add `appShortName` (default `apt_rental`) to the configuration and `loadConfig`
    - _Requirements: 13.1, 13.2, 13.3, 13.5, 13.6_
  - [x] 1.6 Write property test for resource names
    - **Property 20: Resource names follow the convention**
    - **Validates: Requirements 13.1, 13.3, 13.5, 13.6**
  - [x] 1.7 Implement the spending guard functions
    - Implement `estimateAiSpend` and `aiSpendAllows` in the shared package
    - Add `budgetCapUsd` (50), `aiSpendCapUsd` (20), `maxPagesPerDocument` (5), and `bedrockPrices` to the configuration and `loadConfig`
    - _Requirements: 14.9, 14.10, 14.13, 14.15_
  - [x] 1.8 Write property test for the AI spend estimate and gate
    - **Property 21: AI spend estimate and gate**
    - **Validates: Requirements 14.9, 14.10**
  - [x] 1.3 Write property test for the income threshold formula
    - **Property 1: Income threshold formula**
    - **Validates: Requirements 9.2, 1.5**
  - [x] 1.4 Write property test for missing configuration
    - **Property 17: Missing configuration is named**
    - **Validates: Requirements 9.3**

- [x] 2. Implement pricing and income logic in the shared package
  - [x] 2.1 Implement `furnitureTotal`, `combinedIncome`, and `incomeDiscrepancy`
    - `furnitureTotal` throws on unknown or duplicate ids
    - _Requirements: 10.4, 10.5, 11.7, 6.12_
  - [x] 2.2 Write property test for the furniture total
    - **Property 2: Furniture total is the sum of selected prices**
    - **Validates: Requirements 10.4, 10.5**
  - [x] 2.3 Write property test for the income discrepancy flag
    - **Property 13: Income discrepancy flag**
    - **Validates: Requirements 6.12**
  - [x] 2.4 Write property test for the combined income
    - **Property 18: Combined income is the sum over Parties**
    - **Validates: Requirements 11.6, 11.7**

- [x] 3. Implement validation in the shared package
  - [x] 3.1 Implement `validateFile` and `canSubmit`
    - Accept PDF only, up to 10 MB (JPEG and PNG were dropped later); enforce the payslip rule of three files or one combined file
    - `canSubmit` handles one or two Parties and ignores the furniture selection; it returns per-field reasons (consents were removed later)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.8, 10.1, 11.4, 11.10_
  - [x] 3.2 Implement `validateSubmissionPayload`
    - Check fields, per-Party documents, co-applicant completeness when a couple is declared, furniture ids against the catalog (consents were removed later)
    - Return a typed error list naming the missing item and Party
    - _Requirements: 4.5, 10.11, 11.5_
  - [x] 3.3 Write property test for submit gating
    - **Property 5: Submit gating**
    - **Validates: Requirements 4.1, 4.2, 4.3, 10.1, 11.4, 11.10**
  - [x] 3.4 Write property test for incomplete payload rejection
    - **Property 6: Backend rejects incomplete payloads**
    - **Validates: Requirements 4.5, 11.5**
  - [x] 3.5 Write property test for file validation
    - **Property 7: File validation**
    - **Validates: Requirements 4.6, 4.7**
  - [x] 3.6 Write property test for unknown furniture ids
    - **Property 4: Unknown furniture ids are rejected**
    - **Validates: Requirements 10.11**

- [x] 4. Implement scan result parsing and the decision rule
  - [x] 4.1 Implement `ScanResult` types, `parseScanResult`, and `decide`
    - Per-Party checks need high confidence to reject; income is checked on the Combined_Income with the partial-sum rule; furniture is not an input
    - Certificate age: more than three calendar months before `now`
    - _Requirements: 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 10.12, 11.7, 11.8_
  - [x] 4.2 Write property test for scan result parsing
    - **Property 14: Scan result parsing round trip**
    - **Validates: Requirements 6.5**
  - [x] 4.3 Write property test for high-confidence rejection
    - **Property 10: High-confidence failures lead to rejection**
    - **Validates: Requirements 6.4, 6.6, 6.7, 6.8, 6.9, 11.7**
  - [x] 4.4 Write property test for uncertain results
    - **Property 11: Uncertain results never reject**
    - **Validates: Requirements 6.10, 11.8**
  - [x] 4.5 Write property test for furniture independence
    - **Property 12: Decision is independent of furniture**
    - **Validates: Requirements 10.12**
  - [x] 4.6 Write property test for adding a Party
    - **Property 19: Adding a Party never lowers the income verdict**
    - **Validates: Requirements 11.7**

- [x] 5. Implement email builders
  - [x] 5.1 Implement `buildTenantEmail`
    - Tenant emails cover new submission, rejection, manual review, and pass, in the Tenant's language, listing each Party, the Combined_Income, furniture items and total, and presigned links (no attachments)
    - No email is built for any Party (the Applicant rejection email was removed, see design "Email")
    - _Requirements: 5.2, 5.3, 7.1, 7.2, 7.3, 7.4, 7.5, 10.9, 11.9_
  - [x] 5.2 Test that no email reaches a Party
    - **Property 15: No email reaches a Party** (`sendEmail`, `scanSubmission` and Lambda integration tests, SES IAM condition in the infra tests)
    - **Validates: Requirements 7.4**

- [x] 6. Checkpoint: shared package
  - Ensure all shared-package tests pass, ask the user if questions arise.

- [x] 7. Build the frontend
  - [x] 7.1 Implement i18n and the language toggle
    - French/English dictionary, `LanguageService` (French default, `sessionStorage`, no browser detection), toggle on every page
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 7.2 Implement the showcase page and photo pipeline
    - Build script producing resized WebP variants from `photos/`; page with facts, description, photos grouped by room with lightbox, threshold and document list, call to action, responsive layout
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_
  - [x] 7.3 Implement the Interest_Form core
    - Signal-based `FormStore` service independent of the `LanguageService`; alone/couple toggle that discards Co_Applicant data when switching back; standalone `PartyFields` and `DocumentUploadField` components generated from config; template download link when provided; declared-income sum versus threshold; consents including the Co_Applicant confirmation; submit bound to `canSubmit` with per-field reasons
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.8, 11.1, 11.2, 11.3, 11.4, 11.6, 11.10_
  - [x] 7.4 Implement the Furniture_Section
    - Optional checkboxes unchecked by default, localized names, CHF prices, live total via `furnitureTotal`, selection kept across language toggles
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_
  - [x] 7.5 Implement the submission client flow
    - Send metadata and furniture ids to `POST /submissions`, upload each file with a multipart POST to its presigned POST target (3 in parallel, per-file progress, 3 retries, fresh URLs through `POST /submissions/{id}/uploads` when expired), call `/complete`, and show the confirmation and error messages (including 429 and a localized "applications closed" message for an unavailable API); implement as a `SubmissionClient` state machine (`idle`, `declaring`, `uploading`, `confirming`, `done`, `failed`) that keeps form data and files until `done`
    - _Requirements: 5.1, 5.5, 14.14_
  - [x] 7.6 Implement the privacy notice (removed later: replaced by a one-line statement on the form)
    - Localized text describing data collected, AI processing, storage in Switzerland, and the 180-day retention
    - _Requirements: 8.8_
  - [x] 7.7 Write property test for form fields mirroring configuration
    - **Property 8: Form fields mirror configuration**
    - **Validates: Requirements 3.3, 3.5**
  - [x] 7.8 Write property test for language toggle state preservation
    - **Property 9: Language toggle preserves form state**
    - **Validates: Requirements 2.2, 10.6**
  - [x] 7.9 Write component tests for the frontend
    - Cover gallery and lightbox, couple toggle, payslip rule examples (one, two, three, four files), furniture display
    - _Requirements: 1.3, 1.4, 4.8, 8.8, 10.2, 10.3, 11.1, 11.2, 11.3_

- [x] 8. Build the backend
  - [x] 8.1 Implement `createSubmission`
    - Validate with `validateSubmissionPayload`, recompute the Furniture_Total from the server catalog and snapshot item prices, write the record with `expiresAt`, generate the ULID submission id as the DynamoDB key, return one presigned POST per Party and file with the fixed S3 key `{id}/p{party}/{docId}/{n}.{ext}` (never the original file name), content type condition, and `content-length-range` of 1 byte to 10 MB (15 minutes)
    - Enforce the 50 MB total size limit in validation
    - Add the `POST /submissions/{id}/uploads` route that returns fresh presigned POSTs for given file references while the status is `AWAITING_UPLOAD`
    - _Requirements: 4.5, 4.6, 4.7, 5.1, 8.5, 10.8, 10.10, 10.11, 11.5, 11.11, 14.11, 8.10, 8.11, 8.12_
  - [x] 8.2 Implement `completeSubmission`
    - Run `HeadObject` for every expected key of every Party and check existence, size, and content type; return 409 listing problem files and delete invalid objects
    - Set `RECEIVED` with a conditional update on `AWAITING_UPLOAD` so the call is idempotent (a repeated call returns 200 without a second email or scan message); send the Tenant email with presigned download links and enqueue the scan message; return 404 for an unknown id
    - _Requirements: 4.5, 5.2, 5.3, 11.9_
  - [x] 8.3 Implement `scanSubmission` with Bedrock
    - Converse API call per Party using the configured Swiss or EU-limited inference profile, 60 s timeout, `parseScanResult`, set the discrepancy flags in code, `decide`, store the result, send the notification emails; Bedrock failures, timeouts, and parse errors yield `NEEDS_REVIEW`
    - Before calling Bedrock read `usage#ai-spend` and skip the call with `NEEDS_REVIEW` ("AI budget reached") when `aiSpendAllows` is false; after each call add `estimateAiSpend` of the token usage atomically; send at most `maxPagesPerDocument` pages per document and bound the output tokens
    - _Requirements: 14.9, 14.10, 14.13, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 6.12, 7.1, 7.2, 7.3, 7.4, 8.2, 8.3, 8.4, 11.7, 11.8_
  - [x] 8.4 Implement email sending with SES
    - Send via SES in the configured region with retry (3 attempts), DLQ, and `emailFailures` recording without personal content
    - _Requirements: 5.2, 5.4, 7.1, 7.2, 7.3, 7.4_
  - [x] 8.5 Implement `deleteSubmission`
    - Delete the record and every object under the `{id}/` prefix (all Parties) on Tenant request, handling more than 1000 objects by paging
    - _Requirements: 8.6, 8.13, 11.11_
  - [x] 8.6 Implement the PII-free logger
    - Logging helper that accepts only ids, statuses, and error codes
    - _Requirements: 8.9_
  - [x] 8.7 Write property test for server-side price handling
    - **Property 3: Server ignores client-supplied prices**
    - **Validates: Requirements 10.10, 10.8**
  - [x] 8.8 Write property test for log content
    - **Property 16: Logs contain no personal data**
    - **Validates: Requirements 8.9**
  - [x] 8.9 Write Lambda integration tests with mocked AWS clients
    - Cover the happy path for one and two Parties, Bedrock failure, SES failure and retry, and deletion
    - _Requirements: 5.1, 5.4, 6.1, 6.11, 7.1, 7.2, 7.3, 8.6, 11.9_

- [x] 9. Checkpoint: application code
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Provision the infrastructure with CDK
  - [x] 10.1 Implement the CDK stack in eu-central-2
    - S3 buckets (site and documents, SSE-S3 encrypted, private, lifecycle expiry at 180 days and abort of incomplete multipart uploads; the documents bucket holds one `{id}/` folder per submission and nothing else), CloudFront with `PriceClass_100`, DynamoDB on-demand with TTL, an API Gateway HTTP API throttled to 5 rps with burst 10, SQS with DLQ (redrive after 3 receives), the arm64 Lambdas (at most 512 MB, 10 s for API functions, 90 s for the scan, scan reserved concurrency 2), 14-day log retention, SES identity, and an IAM policy limiting Bedrock to Swiss and EU inference profile ARNs
    - Use no fixed-cost resources: no WAF, NAT gateway, VPC endpoints, load balancer, customer-managed KMS key, provisioned concurrency, or provisioned capacity
    - Deploy-time failure when a required configuration value is missing
    - Name every resource, including stacks, with `resourceName`; set the `Name` tag on resources without a name property (CloudFront distribution, certificate); tag all resources with `Application`
    - _Requirements: 5.5, 8.1, 8.2, 8.3, 8.4, 8.5, 8.7, 9.3, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 14.1, 14.2, 14.3, 14.12_
  - [x] 10.2 Implement the custom domain and certificate
    - Add `siteDomain` and optional `hostedZoneName` to the configuration and fail synthesis when `siteDomain` is missing
    - Create `CertificateStack` in us-east-1 containing only the DNS-validated ACM certificate, and link it to the eu-central-2 `AppStack` with `crossRegionReferences`
    - Attach the certificate and `siteDomain` to CloudFront with redirect-to-HTTPS; restrict API CORS to `https://{siteDomain}`
    - When `hostedZoneName` is set, look up the hosted zone, use DNS validation through it, and create A and AAAA alias records; otherwise output the CloudFront domain name and document the manual DNS steps
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 9.1_
  - [x] 10.3 Implement the budget and kill switch
    - Create the AWS budget `bgt-<app>-cap` (monthly, `budgetCapUsd`, filtered on the `Application` cost allocation tag) with an email notification at 80 percent actual cost and an SNS notification to `sns-<app>-budget-alert` at 100 percent, with a topic policy allowing `budgets.amazonaws.com` to publish
    - Implement the `killSwitch` Lambda (narrow IAM role): set reserved concurrency 0 on every application function except itself, disable the CloudFront distribution, email the Tenant
    - Implement the reset script in `infra` restoring the original concurrency values and re-enabling the distribution
    - Write the README deployment notes: activate the `Application` cost allocation tag in the Billing console (up to 24 hours), the budget lag and overshoot limitation, and the reset command
    - _Requirements: 14.4, 14.5, 14.6, 14.7, 14.8_
  - [x] 10.4 Write CDK assertion tests and kill switch tests
    - Assert region, encryption, lifecycle and TTL at 180 days, public access blocked, Bedrock IAM scope, API throttling, arm64 and memory and timeouts, scan reserved concurrency and DLQ redrive, price class, 14-day log retention, no fixed-cost resource types, the budget amount, tag filter and thresholds, the certificate region and validation, redirect to HTTPS, alias records with and without a hosted zone, CORS origin, the missing `siteDomain` failure, resource name prefixes, `Name` tags, and the `Application` tag
    - Unit test the `killSwitch` Lambda and the reset script with mocked Lambda and CloudFront clients
    - _Requirements: 5.5, 8.1, 8.3, 8.4, 8.5, 8.7, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 13.1, 13.2, 13.4, 13.7, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.8, 14.12_

- [x] 11. Final checkpoint
  - Ensure all tests pass, confirm SES and the chosen Bedrock model are available in eu-central-2, and ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster first version.
- Each property test carries the tag `Feature: apartment-lease-takeover, Property N` and runs at least 100 iterations.
- Model extraction quality (requirements 6.2 and 6.3) is checked manually on sample documents and is not part of CI.

## Task Dependency Graph

```json
{
"waves": [
  { "id": 0, "tasks": ["1.1"] },
  { "id": 1, "tasks": ["1.2"] },
  { "id": 2, "tasks": ["1.3", "1.4", "1.5", "1.7", "2.1", "3.1", "4.1"] },
  { "id": 3, "tasks": ["1.6", "1.8", "2.2", "2.3", "2.4", "3.2", "3.3", "3.5", "4.2", "4.3", "4.4", "4.5", "4.6", "5.1"] },
  { "id": 4, "tasks": ["3.4", "3.6", "5.2"] },
  { "id": 5, "tasks": ["6"] },
  { "id": 6, "tasks": ["7.1", "8.6"] },
  { "id": 7, "tasks": ["7.2", "7.3", "7.6", "8.1", "8.4", "8.5"] },
  { "id": 8, "tasks": ["7.4", "8.2", "8.3"] },
  { "id": 9, "tasks": ["7.5", "7.7", "7.8", "7.9", "8.7", "8.8", "8.9"] },
  { "id": 10, "tasks": ["9"] },
  { "id": 11, "tasks": ["10.1"] },
  { "id": 12, "tasks": ["10.2"] },
  { "id": 13, "tasks": ["10.3"] },
  { "id": 14, "tasks": ["10.4"] },
  { "id": 15, "tasks": ["11"] }
]
}
```
