# Design Document

## Overview

The system is a bilingual single-page site plus a small serverless backend, deployed in AWS Zurich (eu-central-2). Visitors see the apartment, fill in the Interest_Form (including the optional Furniture_Section), and upload four documents. The backend stores the Submission, scans the documents with Amazon Bedrock, applies a deterministic decision rule to the model's structured output, and emails the Tenant. The Applicant never receives an email.

Key decisions:

1. **Language and tooling**: TypeScript everywhere (Angular frontend built with the Angular CLI, Node.js 26 Lambda backend on the `nodejs26.x` runtime, AWS CDK for infrastructure running on Node.js 26). One language lets the validation, pricing, and decision logic live in a shared package used by both frontend and backend.
2. **AI proposes, code decides**: Bedrock only extracts facts (document type, income, certificate date, prosecutions, confidence) as JSON. A pure `decide()` function applies the thresholds. The model never makes the reject decision, which keeps the rule testable and auditable.
3. **Reject only on high confidence**: low confidence, parsing errors, or Bedrock failures lead to "needs manual review", never to a rejection (Requirement 6.10, 6.11).
4. **Server is the source of truth**: the backend revalidates files, required documents, and recomputes the Furniture_Total from its own catalog (Requirement 4.5, 10.10, 10.11).
5. **Documents never travel through Lambda or email**: the browser uploads directly to S3 using presigned POSTs, which can enforce a maximum file size and content type (presigned PUT URLs cannot enforce a size range). Emails contain time-limited presigned download links.
6. **Data residency**: all data stores, Lambdas, SES, and Bedrock are used in eu-central-2. The model is invoked through a Swiss in-region model if one suits document reading, otherwise through an EU-limited cross-region inference profile. The CDK stack restricts the IAM policy to those profile ARNs. Availability of the chosen model and of SES in eu-central-2 must be confirmed when implementing; if SES is unavailable in Zurich, the fallback is an EU region limited to sending the notification email, which must be flagged to the Tenant because the email carries personal data.
7. **Static hosting and custom domain**: the frontend is served from S3 via CloudFront. CloudFront caches only public static content (no personal data), so it does not conflict with Requirement 8. CloudFront is a global service, so the distribution itself is not tied to a region and its S3 origin stays in eu-central-2. Only the ACM certificate must live in us-east-1. The CDK app therefore has two stacks: `CertificateStack` (us-east-1, certificate only, no personal data) and `AppStack` (eu-central-2, everything else), linked with `crossRegionReferences: true`.
8. **Retention**: S3 lifecycle rules and DynamoDB TTL delete data after 180 days.
9. **Naming convention**: every resource gets an explicit name `<prefix>-<appShortName>-<purpose>` produced by one shared `resourceName()` function (see Resource naming). Explicit physical names mean that some resource changes that require replacement (for example a DynamoDB table key change) need a new purpose suffix or a manual rename, because CloudFormation cannot create the replacement under the same name. This is acceptable for a short-lived application.
10. **Cost first**: only pay-per-use services, no fixed-cost resources (no WAF, NAT, KMS customer keys), an AWS budget of USD 50 with an automatic kill switch, and an application-level cap on AI spend (see Cost control and guardrails).
11. **Configuration in one file**: `config/site.json` holds apartment facts, application short name, income multiplier, Required_Documents, Furniture_Catalog (placeholders), Tenant email and language, and retention.

## Architecture

```mermaid
flowchart LR
  V[Visitor browser] -->|static assets| CF[CloudFront + S3 site bucket]
  V -->|POST /submissions| APIGW[API Gateway]
  APIGW --> L1[Lambda: createSubmission]
  L1 -->|validate, recompute total| DDB[(DynamoDB submissions)]
  L1 -->|presigned POSTs| V
  V -->|upload documents| S3D[(S3 documents bucket)]
  V -->|POST /submissions/id/complete| APIGW
  APIGW --> L2[Lambda: completeSubmission]
  L2 -->|verify all objects exist| S3D
  L2 --> SQS[SQS scan queue + DLQ]
  SQS --> L3[Lambda: scanSubmission]
  L3 -->|read documents| S3D
  L3 -->|Converse API| BR[Amazon Bedrock]
  L3 -->|decide| DDB
  L3 --> SES[Amazon SES]
  SES --> T[Tenant mailbox]
  SES --> A[Applicant mailbox]
```

Submission flow:

### Submission flow in detail

**Why three calls instead of one.** The files are the problem. API Gateway and Lambda limit a request body to a few megabytes, and a couple can upload a dozen files of up to 10 MB. Sending files through Lambda would also cost Lambda time and memory. Instead the browser sends the files straight to S3, using a short-lived permission that the backend creates for it (a *presigned POST*). The backend never handles file bytes, so the browser must tell the backend when the uploads are finished. That produces three calls: declare, upload, confirm.

```mermaid
sequenceDiagram
  participant B as Browser (Angular)
  participant A as API Gateway
  participant C as Lambda createSubmission
  participant D as DynamoDB
  participant S as S3 documents bucket
  participant F as Lambda completeSubmission
  participant Q as SQS scan queue
  participant X as Lambda scanSubmission
  B->>A: 1. POST /submissions (fields, file list, furniture ids)
  A->>C: invoke
  C->>C: validate, recompute furniture total
  C->>D: put record, status AWAITING_UPLOAD
  C-->>B: submissionId + one presigned POST per file
  B->>S: 2. upload each file directly (POST with the signed fields)
  S-->>B: 204 per file
  B->>A: 3. POST /submissions/{id}/complete
  A->>F: invoke
  F->>S: HEAD every expected object (exists, size, type)
  F->>D: status RECEIVED
  F->>Q: enqueue scan message
  F-->>B: 200 confirmation
  Q->>X: deliver message
  X->>S: read documents
  X->>X: Bedrock, decide(), emails
  X->>D: store result, status PASSED, REJECTED, or NEEDS_REVIEW
```

**Step 1: declare (`POST /submissions`).** The browser sends JSON only: the Parties' details, declared incomes, the furniture ids, and a *list of the files it intends to upload* (document id, Party, file name, content type, size). It sends no file bytes. `createSubmission` then:

1. validates the whole payload with `validateSubmissionPayload` (every Required_Document present for each Party, allowed types, 10 MB per file, 50 MB total, known furniture ids);
2. recomputes the Furniture_Total from the server catalog and snapshots item prices;
3. generates a submission id (ULID) and, for each declared file, a fixed S3 key `{id}/p{party}/{docId}/{n}.{ext}` inside the submission's own folder;
4. writes the record with status `AWAITING_UPLOAD` and `expiresAt`;
5. creates one presigned POST per file, signed by the Lambda's IAM role. Each is valid for 15 minutes, fixed to exactly that key, with conditions on content type and `content-length-range` (1 byte to 10 MB), so S3 itself refuses anything else;
6. returns `{ submissionId, uploads: [{ fileRef, url, fields }] }`.

**Step 2: upload (browser to S3, no backend involved).** For each entry, the browser builds a `multipart/form-data` request with the returned `fields` followed by the file, and posts it to the returned `url`. S3 checks the signature and conditions and stores the object. The browser uploads the files in parallel (limit 3 at a time), shows progress per file, and retries a failed file up to 3 times with the same URL. No AWS credentials exist in the browser, and each permission works for one key only, for 15 minutes.

**Step 3: confirm (`POST /submissions/{id}/complete`).** Once every file upload returned success, the browser calls this endpoint with the submission id. `completeSubmission` does not trust the browser: it reads the record, runs an S3 `HeadObject` for every expected key and checks existence, size, and content type. If something is missing or wrong it returns a 409 listing the problem files, deletes any invalid object, and the browser lets the user re-add those files (the browser repeats step 2 for only those files after requesting fresh URLs, see below). If all is well it sets `RECEIVED` using a conditional update (`status = AWAITING_UPLOAD`), sends the Tenant email, enqueues the scan message, and returns 200. The browser then shows the confirmation message.

**Step 4: scan (asynchronous, no browser involved).** SQS delivers the message to `scanSubmission`, which reads the files from S3 and continues as described under Bedrock integration. The Applicant does not wait for it and sees no result.

**Choreography rules and edge cases**

| Situation | Behavior |
|---|---|
| Browser closed or network lost between steps 1 and 3 | The record stays `AWAITING_UPLOAD`, nobody is notified, and the record and any uploaded objects expire (DynamoDB TTL and S3 lifecycle) |
| A presigned URL expires (more than 15 minutes) or one upload keeps failing | The browser calls `POST /submissions/{id}/uploads` (served by the `createSubmission` Lambda) with the file references to redo and receives fresh presigned POSTs; allowed only while the status is `AWAITING_UPLOAD` |
| `complete` called twice (double click, retry after timeout) | Idempotent: the conditional update succeeds once; later calls return 200 without sending a second email or a second scan message |
| `complete` called without all files | 409 with the missing files; the status stays `AWAITING_UPLOAD` |
| `complete` called for an unknown id | 404; ids are unguessable ULIDs and the endpoint reveals nothing else |
| Browser skips step 3 | The scan never starts and the Tenant is not notified; the record expires |
| A tampered request tries to upload a file with another key, type, or size | S3 rejects it because the signed conditions do not match |

**What the Angular client holds during the flow.** The `SubmissionClient` service runs a small state machine: `idle`, `declaring`, `uploading` (per-file progress), `confirming`, `done`, and `failed` with the reason. The form data and the selected `File` objects stay in the `FormStore` until `done`, so a retry never makes the visitor re-enter anything. Only the file list and metadata are sent in step 1, so the 10 MB and 50 MB limits are checked in the browser before step 1 and again by the server.

Statuses: `AWAITING_UPLOAD`, `RECEIVED`, `REJECTED`, `NEEDS_REVIEW`, `PASSED`. Records stuck in `AWAITING_UPLOAD` expire with the normal TTL.

## Components and Interfaces

### Shared package (`packages/shared`)

Pure functions, no I/O. This is where the property tests concentrate.

```typescript
type Lang = 'fr' | 'en';

interface SiteConfig {
  rentChf: number;
  chargesChf: number;
  rooms: number;
  surfaceM2: number;
  appShortName: string;               // default "apt_rental"
  budgetCapUsd: number;               // 50
  aiSpendCapUsd: number;              // 20
  maxPagesPerDocument: number;        // 5
  bedrockPrices: { inputPer1k: number; outputPer1k: number };
  siteDomain: string;                 // e.g. "apartment.example.ch"
  hostedZoneName?: string;            // optional, e.g. "example.ch"
  incomeMultiplier: number;           // 3
  retentionDays: number;              // 180
  tenantEmail: string;
  tenantLang: Lang;
  requiredDocuments: DocumentSpec[];
  furnitureCatalog: FurnitureItem[];
}

interface DocumentSpec {
  id: string;                         // e.g. "application-form", "payslips"
  label: Record<Lang, string>;
  description: Record<Lang, string>;
  acceptedTypes: 'application/pdf'[];   // PDF only (images were accepted in the first design)
  maxFiles: number;                   // 3 for payslips, 1 otherwise
}

interface FurnitureItem {
  id: string;
  name: Record<Lang, string>;
  priceChf: number;                   // non-negative integer
}

loadConfig(raw: unknown): SiteConfig;                       // throws ConfigError naming the missing key
incomeThreshold(c: SiteConfig): number;                     // multiplier * (rent + charges)
furnitureTotal(catalog: FurnitureItem[], ids: string[]): number;   // sum, throws on unknown id or duplicate
validateFile(f: {type: string; size: number}, spec: DocumentSpec): FileError | null;
canSubmit(state: FormState, cfg: SiteConfig): { ok: boolean; reasons: FieldError[] };
validateDocuments(parties: DocumentHolder[], cfg): FieldError[];   // same document rule in browser and server
validateSubmissionPayload(p: unknown, cfg: SiteConfig): Result<ValidSubmission, ValidationError[]>;
parseScanResult(modelText: string): RawScanResult | ParseError;     // model output, with the names it read
finalizePartyScan(raw: RawPartyScan, claims: PartyClaims, cfg): PartyScan; // names -> verdicts, income from payslips
nameMatch(declared: string, found: string): NameCheck;              // 'match' | 'partial' | 'mismatch' | 'unknown'
incomeDiscrepancy(declared: number, extracted: number): boolean;   // |d - e| / d > 0.10, applied per Party
combinedIncome(incomes: number[]): number;                          // sum
decide(r: ScanResult, cfg: SiteConfig, now: Date): Decision;
buildTenantEmail(s: Submission, d: Decision, lang: Lang): Email;
```

### Scan result and decision

```typescript
type Confidence = 'high' | 'medium' | 'low';

interface PartyScan {
  partyIndex: 0 | 1;                       // 0 = Applicant, 1 = Co_Applicant
  documents: {
    docId: string;
    detectedType: string;             // model's classification
    matchesDeclaredType: boolean;
    confidence: Confidence;
    nameCheck: NameCheck;              // set by code from the names the model read; no name is stored
  }[];
  monthlyGrossIncomeChf: number | null;    // average of the individual payslips, computed in code
  incomeConfidence: Confidence;
  certificateIssueDate: string | null;     // ISO date
  certificateShowsProsecutions: boolean | null;
  certificateConfidence: Confidence;
  incomeDiscrepancyFlag: boolean;          // set by code, not by the model
}

interface ScanResult {
  parties: PartyScan[];                    // length 1 or 2
  reasonText: string;
}

type Decision =
  | { status: 'REJECTED'; reasons: RejectReason[] }
  | { status: 'NEEDS_REVIEW'; reasons: string[] }
  | { status: 'PASSED' };

type RejectReason =
  | { code: 'INCOME_BELOW_THRESHOLD'; combinedIncome: number; threshold: number }
  | { code: 'DOCUMENT_MISMATCH'; partyIndex: number; docId: string }
  | { code: 'NAME_MISMATCH'; partyIndex: number; docId: string }
  | { code: 'CERTIFICATE_TOO_OLD'; partyIndex: number; issueDate: string }
  | { code: 'PROSECUTIONS_RECORDED'; partyIndex: number };
```

`decide()` rules:

1. Document mismatch, old certificate, and prosecutions are checked per Party and yield a reject reason only if the confidence for that check is `high`. A document whose `nameCheck` is `mismatch` yields `NAME_MISMATCH`; `partial` and `unknown` lead to `NEEDS_REVIEW`.
2. Income is checked on the Combined_Income, the sum of `monthlyGrossIncomeChf` over all Parties. It yields `INCOME_BELOW_THRESHOLD` only if every Party's income is non-null with `high` confidence and the sum is below the threshold.
3. If some Party's income is null or below `high` confidence, the income check passes when the sum of the high-confidence incomes already reaches the threshold (incomes are non-negative), and otherwise leads to `NEEDS_REVIEW`.
4. If at least one reject reason exists, the status is `REJECTED`.
5. Otherwise, if any check is missing, null, or below `high` confidence, the status is `NEEDS_REVIEW`.
6. Otherwise the status is `PASSED`.
7. The furniture selection is not an input of `decide()`.

Certificate age: the certificate is too old if `issueDate` is more than three calendar months before `now`.

### Combined PDF of a positive application

**Decision.** The landlord accepts a single file, so a positive (`PASSED`) application gets one combined PDF before the Tenant is emailed. `scanSubmission` merges the uploaded PDFs in the order of `mergedPdfOrder` in `config/site.json` (régie form, IDs, debt extracts, payslips; Applicant before Co_Applicant; files in upload order), with `@cantoo/pdf-lib`, and stores it as `<submissionId>.pdf` in a dedicated bucket `s3-<app>-approved-<account>-<region>`. The key is the submission id, which links it to the DynamoDB record and to the `{id}/` folder of the documents bucket. The `passed` email gives the submission id and `s3://<bucket>/<id>.pdf`; the Tenant downloads it from the AWS console.

- The bucket has the same protection as the documents bucket (SSE-S3, public access blocked, TLS only, retained on stack deletion) and the same `retentionDays` expiry, as the form states. It has no CORS: only the scan Lambda writes to it (`s3:PutObject` only); `deleteSubmission` deletes `<id>.pdf` (`s3:DeleteObject` only). The Tenant reads it with their own console credentials.
- Order of operations: decide, build and store the PDF, store the result, email. If the merge fails (an encrypted or unreadable PDF), the result becomes `NEEDS_REVIEW` with the reason "The combined PDF could not be built", so a positive email never points to a missing file. A re-delivery overwrites the same key with the same content.
- The new document copies pages only, so no metadata of the source files is kept. The scan Lambda memory is 1024 MB because the merge holds up to 50 MB of files in memory.

Alternatives rejected: a prefix in the documents bucket (mixes positive files with all uploads and complicates least-privilege access for the Tenant); a presigned download link in the email (the Tenant asked to log into AWS instead, and a link in a mailbox outlives its purpose); merging in the browser (the browser is untrusted and the order must be guaranteed); `pdf-lib` 1.17.1 (unmaintained since 2022; `@cantoo/pdf-lib` is its maintained fork with the same API, pinned to 2.11.1).

Consequences: each positive application is stored twice (the separate files and the combined PDF), both deleted by the same lifecycle and by `deleteSubmission`. A password-protected PDF can never be merged, so it sends the application to manual review.

**Decision: PDF only (changed from the first design, which also accepted JPEG and PNG).** One format for every document: régies and employers issue PDFs, a phone photo of an ID or payslip is harder to read reliably, and one type keeps the scan simpler. PDF is enforced at every layer: `site.json`, the config loader (which refuses any other type), `ALLOWED_FILE_TYPES` in `validateFile` (browser and server), the presigned POST content-type condition, and `scanSubmission`, which marks a non-PDF object `NEEDS_REVIEW` without reading it. Alternative rejected: changing only `site.json`, which would let a later config edit re-enable images silently. Consequence: applicants with a photo must convert it to PDF first.

### Documents per application and name coherence

**Decision (changed from the first design).** The first design asked every Party for all four documents and trusted the income the model reported. Now:

- Each Required_Document has a `scope` in `config/site.json`. The régie form is `household`: one per Submission, held on the Applicant (S3 keys `p0/...`), and it must name every Party. The identity document, the debt enforcement extract and the payslips are `party` documents.
- Payslips are per Party (1 combined file or 3 files). A Party who declares an income must add them; a Party without income may skip them, but at least one Party must add them. A couple therefore sends at most 6. `validateDocuments` holds this rule and both `canSubmit` (browser) and `validateSubmissionPayload` (server) call it.
- The model reads, per document, the names of the persons it is about, and per payslip the employee name and gross pay. `finalizePartyScan` compares the names in code with the declared names (`nameMatch`: words compared ignoring case, accents, punctuation and order) and computes the income as the average of the payslips. A non-earner without payslips counts as a certain 0.
- `nameMatch` verdicts: `match` (every word of the shorter name is in the other, at least two words); `mismatch` (no word shared); `partial` (anything else, for example a shared surname or an initial). A `mismatch` is kept only when the model read the name with `high` confidence, otherwise it becomes `unknown`.

Alternatives rejected: sending the declared names to Bedrock and letting it judge the match, which moves more personal data to the model and puts a decision in the model's hands; storing the names read for the Tenant, which keeps third-party names (for example the real owner of a borrowed payslip) for 180 days; one shared payslip field of up to 6 files, which loses who earns what and the per-Party discrepancy check.

Consequences: a borrowed document in a clearly different name is rejected; legitimate cases with differing names (maiden name, nickname, spouse sharing the surname) go to manual review, never to rejection. Bedrock now returns per-payslip data, so output tokens grow slightly (still bounded by `MAX_OUTPUT_TOKENS`). The household régie form is scanned in the Applicant's Bedrock call. Payslips are recognised by id `payslips` or `maxFiles: 3`, and that rule only applies to `party` documents.

### Backend Lambdas (`packages/backend`)

| Lambda | Trigger | Responsibility |
|---|---|---|
| `createSubmission` | `POST /submissions` | Validate payload, recompute Furniture_Total from the server catalog, write record, return presigned POSTs; also serves `POST /submissions/{id}/uploads` to reissue them |
| `completeSubmission` | `POST /submissions/{id}/complete` | Verify uploads, set `RECEIVED`, notify Tenant, enqueue scan |
| `scanSubmission` | SQS | Call Bedrock, parse, `decide()`; on PASSED build and store the combined PDF; store, email the Tenant |
| `deleteSubmission` | Manual invoke or CLI (Tenant only) | Delete every object under the `{id}/` prefix, the combined PDF `<id>.pdf`, then the record |

Presigned POSTs are valid for 15 minutes. Download links in emails are valid for 7 days. The HTTP API applies a global throttle of 5 requests per second with a burst of 10 (Requirements 5.5, 14.12). There is no per-IP limit because a WAF has a fixed monthly cost; the throttle, the size limits, the AI spend cap, and the budget bound abuse instead.

### Bedrock integration

`scanSubmission` calls the Converse API with the documents as image or document blocks and a system prompt that asks for a JSON object matching `RawScanResult` (facts plus the names read, no decision, no declared names). The prompt requires "unknown" values instead of guesses and a confidence per field. The response is run through `parseScanResult`. A parse error, a throttling error after retries, or a timeout (60 s) produces `NEEDS_REVIEW` with the error recorded without document content. The model id and inference profile come from environment variables set by CDK.

### Frontend (`packages/web`)

- `i18n`: a French/English dictionary and an injectable `LanguageService` holding the current language in an Angular signal and `sessionStorage`. Default is French; there is no browser detection.
- `ShowcasePage`: facts block, description, photo gallery grouped by room with a lightbox, threshold and document list, call to action.
- `InterestForm`: an "alone / as a couple" toggle (default alone), one `PartyFields` block per Party (text fields plus `DocumentUploadField` components generated by mapping over `config.requiredDocuments`), `FurnitureSection`, the move-in date as a choice among `config.moveInDates` (radio buttons, long date in the current language; `canSubmit` and the server refuse any other date), a line saying selected applicants will be contacted with a visit date, a one-line statement on storage in Switzerland, deletion after `retentionDays` and access by the Tenant and the Agency only, and a submit button bound to `canSubmit`. There are no consent checkboxes and no privacy page (decision: the Tenant chose not to collect consent; the one-line statement is what remains of the privacy notice). Switching back to "alone" removes the second `PartyFields` block and discards its data.
- `FurnitureSection`: maps over `config.furnitureCatalog`, renders a checkbox per item, and displays `furnitureTotal(selectedIds)` with `Intl.NumberFormat('fr-CH', {style:'currency', currency:'CHF'})`.
- Form state lives in a single signal-based `FormStore` service that is independent of the `LanguageService`, so toggling language cannot reset it. The store models the form with Angular signal forms (`form()` from `@angular/forms/signals`, bound with `[formField]`). Its `required` rules only mark fields with `*` and the `required` attribute. Submission eligibility stays with `canSubmit` from `shared`, so browser and server cannot disagree. Reactive forms were rejected because they duplicate state outside signals.
- Styling: Bootstrap 5 CSS (no Bootstrap JavaScript), themed through its CSS variables in `styles.css`, with system fonts only. Angular Material was rejected as heavier and harder to restyle, and Tailwind because it needs a build-time toolchain change. Consequence: about 23 kB more CSS transferred on first load.
- Photos are resized at build time (a script producing 800 px and 1600 px WebP variants) from `photos/`.

Placeholder Furniture_Catalog until the Tenant provides the list:

| id | name (en) | name (fr) | price CHF |
|---|---|---|---|
| `sofa` | Sofa | Canapé | 300 |
| `dining-table` | Dining table | Table à manger | 150 |
| `bed-frame` | Bed frame with mattress | Lit avec matelas | 200 |

### Custom domain (`infra`)

Configuration adds `siteDomain` (required, for example `apartment.example.ch`) and `hostedZoneName` (optional, for example `example.ch`, the zone that is the parent of the hostname).

- **With `hostedZoneName`**: the stack looks up the hosted zone in the same AWS account (`HostedZone.fromLookup`), creates the certificate with `CertificateValidation.fromDns(zone)` so validation records are created automatically, and adds A and AAAA alias records pointing to the CloudFront distribution. The AWS account and region must be explicit in the stack environment for the lookup to work.
- **Without `hostedZoneName`**: the certificate uses DNS validation without a zone, so the deployment waits until the Tenant creates the validation CNAME. The stack outputs the validation record (visible in the ACM console and CloudFormation events) and the CloudFront domain name (`dxxxx.cloudfront.net`). The Tenant then creates a CNAME or an alias record for `siteDomain` in the matching hosted zone.
- Which hosted zone to use is the one whose name is a suffix of `siteDomain`. If several zones match, the most specific (longest) one applies. The account's zones can be listed with `aws route53 list-hosted-zones`.
- The distribution uses `ViewerProtocolPolicy.REDIRECT_TO_HTTPS` and the `siteDomain` alternate domain name.
- The API Gateway CORS configuration allows only `https://{siteDomain}`.

### Resource naming (`infra`)

Configuration adds `appShortName` (default `apt_rental`). A pure function builds all names:

```typescript
type ResourceType =
  | 'cloudfront' | 'role' | 'policy' | 'lambda' | 'table' | 'api'
  | 'bucket' | 'queue' | 'topic' | 'budget' | 'logGroup' | 'stack';

resourceName(type: ResourceType, appShortName: string, purpose: string,
             opts?: { accountId?: string; region?: string }): string;
```

| Resource | Prefix | Example |
|---|---|---|
| CloudFront distribution | `cfn` | `cfn-apt_rental-site` (tag `Name` and distribution comment) |
| IAM role | `rol` | `rol-apt_rental-scan-submission` |
| IAM managed policy | `pol` | `pol-apt_rental-bedrock-invoke` |
| Lambda function | `lam` | `lam-apt_rental-create-submission` |
| DynamoDB table | `ddb` | `ddb-apt_rental-submissions` |
| API Gateway | `api` | `api-apt_rental-submissions` |
| S3 bucket | `s3` | `s3-apt-rental-documents-123456789012-eu-central-2` (hyphens only, lowercase, account and region appended) |
| SQS queues | `sqs` | `sqs-apt_rental-scan`, `sqs-apt_rental-scan-dlq`, `sqs-apt_rental-kill-switch-failures` |
| SNS topic | `sns` | `sns-apt_rental-budget-alert` |
| AWS budget | `bgt` | `bgt-apt_rental-cap` |
| CloudWatch log group | `cwl` | `cwl-apt_rental-scan-submission` |
| CloudFormation stack | `stk` | `stk-apt_rental-app`, `stk-apt_rental-certificate` |

Rules: underscores become hyphens for S3 buckets; resources without a name property (the CloudFront distribution and the ACM certificate) carry the name in the `Name` tag; each name is checked against the maximum length of its type (for example 63 for S3, 64 for Lambda and IAM roles, 128 for SQS and 255 for DynamoDB) and synthesis fails with an error naming the resource when it is exceeded. All resources get the tag `Application=<appShortName>`. The `resourceName` function lives in the shared package so it can be property tested without CDK.

### Cost control and guardrails

**Cost-efficient choices** (Requirements 14.1 to 14.3, 14.12, 14.13): everything is pay-per-use.

| Area | Choice | Reason |
|---|---|---|
| API | API Gateway HTTP API, global throttle 5 rps, burst 10 | Cheaper than REST API |
| Compute | Lambda on arm64, 256 to 512 MB, 10 s timeout for API functions, 90 s for the scan | Lower price per ms |
| Database | DynamoDB on-demand with TTL | No idle cost |
| Encryption | AWS-owned or S3-managed keys (SSE-S3), SQS-managed keys (SSE-SQS) set explicitly on every queue, no customer-managed KMS keys | A KMS key costs a fixed monthly amount |
| Edge | CloudFront `PriceClass_100`, S3 origin, ACM certificate | Free certificate, cheapest class covering Europe |
| Abuse control | Throttle, per-submission size limit, AI spend cap; no WAF | A WAF has a fixed monthly cost |
| Network | No VPC, NAT gateway, VPC endpoints, or load balancer | Fixed hourly cost |
| Logs | 14 days retention, no custom dashboards, no X-Ray | Storage and feature cost |
| AI | Cheapest Bedrock model that passes the manual evaluation, at most 5 pages per document, bounded output tokens | Bedrock is the main variable cost |

**Application-level guards** (pure functions in the shared package):

```typescript
estimateAiSpend(usage: {inputTokens: number; outputTokens: number},
                prices: {inputPer1k: number; outputPer1k: number}): number;
aiSpendAllows(spentUsd: number, capUsd: number): boolean;        // spent < cap
```

State lives as extra items in the `submissions` table (no personal data, no TTL for the spend item):

| Item id | Content | Update |
|---|---|---|
| `usage#ai-spend` | `spentUsd` | Atomic `ADD` after each Bedrock call |

`scanSubmission` reads `usage#ai-spend` before calling Bedrock and skips the call when `aiSpendAllows` is false. Total submission size (50 MB) is validated in `validateSubmissionPayload` and each file is limited to 10 MB by the `content-length-range` condition of its presigned POST.

**Account-level kill switch** (Requirements 14.4 to 14.8):

```mermaid
flowchart LR
  B[AWS Budget bgt: cap USD 50, tag Application] -->|80% actual| E[Email to Tenant]
  B -->|100% actual| S[SNS topic]
  S --> K[Lambda: killSwitch]
  K -->|reserved concurrency 0| L[App Lambdas]
  K -->|Enabled=false| CF[CloudFront distribution]
  K --> SES[Email to Tenant]
  K -.->|failed after 2 retries| FQ[SQS kill-switch-failures]
```

- The budget uses a monthly period with the cap from configuration and a cost filter on the `Application` tag. AWS Budgets has no lifetime period, so the cap applies per month, and the AI spend cap provides the cumulative limit for the Bedrock cost.
- The `killSwitch` Lambda has a narrowly scoped role: `lambda:PutFunctionConcurrency` on the application functions only, `cloudfront:GetDistributionConfig` and `cloudfront:UpdateDistribution` on the application distribution only, `ses:SendEmail`, and `sqs:SendMessage` on its failure queue. It is itself exempt from the concurrency change.
- **Decision: keep failed kill switch invocations (added after the 2026-12-17 security scan).** SNS invokes the kill switch asynchronously, and AWS Budgets sends the 100 percent notification once per month. Without a destination, an event that still fails after Lambda's 2 retries is discarded, and the budget safeguard is then silently off for the month. The function therefore has an on-failure destination, the SQS queue `sqs-<app>-kill-switch-failures` (SSE-SQS, 14 days). The record holds the budget notification and the error message (step names and error codes), no personal data. Alternatives rejected: a Lambda dead-letter queue, which keeps only the event and not the error; and CDK's `SqsDestination`, whose grant adds `sqs:GetQueueAttributes` and `sqs:GetQueueUrl`, which Lambda does not need. Consequences: nothing alerts on the queue yet, so the Tenant must check it if the application keeps running after a budget email; the README describes how to retry.
- The reset command (an npm script in `infra`) puts the original concurrency back and re-enables the distribution through the same APIs, because a plain `cdk deploy` does not revert properties it considers unchanged.
- **Limitations to accept**: AWS billing data lags by hours and AWS Budgets evaluates a few times per day, so spending can exceed the cap before the switch fires. The 80 percent warning, the AI spend cap and the throttle reduce that risk, but a hard real-time cap does not exist on AWS.
- **Manual prerequisite**: the `Application` tag must be activated as a cost allocation tag in the Billing console (it takes up to 24 hours to apply). Until then the budget sees no cost, so the README must state this and the application-level guards remain the only protection in that period.
- Budgets can send email directly (80 percent) and publish to the SNS topic (100 percent); the topic policy allows `budgets.amazonaws.com` to publish. Confirm at implementation that `AWS::Budgets::Budget` deploys from eu-central-2; the Budgets service is global.

Rough cost profile: S3, SQS, DynamoDB, Lambda, SES, API Gateway, and CloudFront are expected to cost cents at the volume of a personal apartment search, and Bedrock tokens for document scanning dominate. The estimate must be checked with the AWS Pricing Calculator against the chosen model before release.

### Email

SES sends plain-text plus HTML emails. The Tenant email contains the details and declared income of each Party, the Combined_Income against the threshold, selected furniture with prices and total, scan summary, and presigned links. Only the Tenant ever receives an email. The Applicant and the Co_Applicant get no email, whatever the outcome; the page only confirms that the Submission was received.

**Decision: no email to Applicants (changed from the first design).** The first design sent each Party a generic rejection email. It was removed because any email from the Tenant gives the Applicant the Tenant's address, which invites follow-ups and disputes about the decision. Enforcement is in two layers: `sendEmail` has no recipient parameter and always sends to `tenantEmail`, and the SES IAM statement only allows `ses:Recipients` equal to the Tenant address (with a `Null` check, because `ForAllValues` passes when the key is missing). Alternatives rejected: keeping the rejection email from a separate no-reply address, which still invites replies and complaints through other channels and needs a second verified identity; and a confirmation email on receipt, for the same reason. Consequences: rejected Applicants are never told; the Tenant contacts the Applicants they want, through their own channel. The `lang` field stays on the Submission but no longer drives any email.

## Data Models

DynamoDB table `submissions`, partition key `id` (ULID), TTL attribute `expiresAt` (epoch seconds, `createdAt + retentionDays`).

```typescript
interface Submission {
  id: string;
  status: 'AWAITING_UPLOAD' | 'RECEIVED' | 'REJECTED' | 'NEEDS_REVIEW' | 'PASSED';
  createdAt: string;
  expiresAt: number;
  lang: Lang;                          // language used by the Applicant
  moveInDate: string;                    // one of config.moveInDates (YYYY-MM-DD)
  parties: Party[];                    // length 1 (alone) or 2 (couple); index 0 is the Applicant
  furniture: { items: { id: string; name: Record<Lang,string>; priceChf: number }[]; totalChf: number };
  scan?: ScanResult;
  decision?: Decision;
  emailFailures?: string[];            // no personal content
}
```

```typescript
interface Party {
  fullName: string;
  email: string;
  phone: string;
  declaredMonthlyIncomeChf: number;
  documents: { docId: string; s3Keys: string[]; contentTypes: string[]; sizes: number[] }[];
}
```

**Storage layout.** The submission id (a ULID generated by `createSubmission`) is the DynamoDB partition key and also the folder name in the documents bucket, which is dedicated to submissions, so keys start directly with the id:

```text
s3-apt-rental-documents-<account>-eu-central-2/
  01JABCDEF.../                      <- one folder per submission (the id)
    p0/application-form/0.pdf        <- Applicant
    p0/payslips/0.pdf, 1.pdf, 2.pdf
    p0/identity/0.pdf
    p0/non-prosecution/0.pdf
    p1/...                           <- Co_Applicant, only for couples
```

- A folder holds only the uploaded Required_Documents. Scan results, emails, and furniture stay in DynamoDB, never in S3.
- File names are `{n}.{ext}` and never the visitor's original name, which can contain personal data. The original name stays in the record for display only.
- The `createSubmission` role can only create objects (`s3:PutObject` through the presigned POSTs, constrained to the key pattern); `scanSubmission` and `completeSubmission` read; `deleteSubmission` lists and deletes by the `{id}/` prefix. In the approved bucket, `scanSubmission` can only write and `deleteSubmission` can only delete. IAM policies and the S3 lifecycle rule apply bucket-wide, so no per-folder policy is needed.
- Deleting a submission means deleting the DynamoDB item and every object under `{id}/`. At the end of the retention period DynamoDB TTL deletes the item and the S3 lifecycle rule deletes the objects, both at 180 days after creation. The lifecycle rule for incomplete multipart uploads is also enabled.
- The DynamoDB table also holds the single `usage#ai-spend` item, whose key can never collide with a ULID. Furniture items are stored as a snapshot with the price at submission time (Requirement 10.8).

The client payload for `POST /submissions` contains `moveInDate`, `lang`, `parties` (one or two entries, each with name, email, phone, declared income, and `files` listing docId, name, type, size), and `furnitureIds` (array of strings). Presigned URLs are returned per Party and per file. It carries no prices or totals.

## Error Handling

| Situation | Behavior |
|---|---|
| Missing document, invalid field, bad file type or size | Frontend blocks submit and shows the reason at each field (no recap list); backend returns 400 with field errors and stores nothing |
| Unknown or duplicate furniture id | Backend returns 400, stores nothing |
| Client sends a price or total | Ignored; server values are used |
| Upload never completed | Record stays `AWAITING_UPLOAD` and expires with TTL; no Tenant notification |
| Bedrock failure, timeout, or unparseable output | `NEEDS_REVIEW`, error code recorded, Tenant emailed |
| Low or medium confidence | `NEEDS_REVIEW`, never rejected |
| SES send failure | SQS retry (3 attempts), then DLQ and `emailFailures` entry; the Tenant can retrieve the record |
| Missing config value | Deploy and Lambda cold start fail with `ConfigError` naming the key |
| Throttle exceeded | 429 from API Gateway; the frontend shows a retry message |
| Kill switch active | API calls are throttled (reserved concurrency 0) or the site is disabled; the frontend shows an "applications closed" message when the API is reachable |
| AI spend cap reached | Scan skipped, status `NEEDS_REVIEW` with reason "AI budget reached", Tenant emailed |

Logs contain submission ids, statuses, and error codes only. Names, emails, income values, and document contents are never logged.

## Testing Strategy

- **Property-based tests** with `fast-check` (minimum 100 runs each) and `vitest`, targeting the shared package and the pure request validators. Each property below maps to one test tagged `Feature: apartment-lease-takeover, Property N`.
- **Component tests** (Angular TestBed) for the form, language toggle, gallery, and furniture section.
- **Example and integration tests** for Lambdas with mocked Bedrock, S3, SES, and DynamoDB (`aws-sdk-client-mock`), covering the failure paths in the table above.
- **Infrastructure assertions** (CDK `Template.fromStack`) for region, encryption, lifecycle and TTL at 180 days, Bedrock IAM restricted to Swiss and EU profiles, API throttling, Lambda settings, the budget and its notifications, and the absence of fixed-cost resources.
- **Model evaluation**: a small set of sample documents (synthetic payslips, certificates) run against Bedrock manually before release to check extraction quality. This is not part of automated CI.

## Correctness Properties

*A property is a characteristic that should hold across all valid executions. Each property below is a universal statement checked by a generated-input test.*

### Property 1: Income threshold formula

*For any* positive rent, charges, and multiplier, `incomeThreshold` SHALL equal multiplier × (rent + charges).

**Validates: Requirements 9.2, 1.5**

### Property 2: Furniture total is the sum of selected prices

*For any* catalog and any subset of its items, `furnitureTotal` SHALL equal the sum of the prices of exactly the selected items, and SHALL equal 0 for the empty subset. The result SHALL not depend on the order of selection.

**Validates: Requirements 10.4, 10.5**

### Property 3: Server ignores client-supplied prices

*For any* submission payload carrying arbitrary client-supplied prices or totals, the stored Furniture_Total SHALL equal the sum computed from the server catalog for the selected ids.

**Validates: Requirements 10.10, 10.8**

### Property 4: Unknown furniture ids are rejected

*For any* payload containing at least one furniture id absent from the catalog, `validateSubmissionPayload` SHALL return an error and no Submission SHALL be created.

**Validates: Requirements 10.11**

### Property 5: Submit gating

*For any* form state with one or two Parties, `canSubmit.ok` SHALL be true if and only if every Party has a valid file for every Required_Document, and every mandatory field of every Party is valid. The Furniture_Selection SHALL NOT influence the result.

**Validates: Requirements 4.1, 4.2, 4.3, 10.1, 11.4, 11.10**

### Property 6: Backend rejects incomplete payloads

*For any* otherwise valid payload with at least one Required_Document omitted for any Party, or declaring a couple without complete Co_Applicant data, `validateSubmissionPayload` SHALL return an error naming the missing item and its Party.

**Validates: Requirements 4.5, 11.5**

### Property 7: File validation

*For any* file with a type and a size, `validateFile` SHALL accept it if and only if the type is PDF and the size is at most 10 MB, whatever the document spec lists.

**Validates: Requirements 4.6, 4.7**

### Property 8: Form fields mirror configuration

*For any* list of document specs in the configuration, the rendered form SHALL contain exactly one upload field per spec, each showing the spec's label.

**Validates: Requirements 3.3, 3.5**

### Property 9: Language toggle preserves form state

*For any* form state (field values, uploaded file names, furniture selection) and any sequence of language toggles, the form state SHALL be unchanged and all labels SHALL be in the last selected language.

**Validates: Requirements 2.2, 10.6**

### Property 10: High-confidence failures lead to rejection

*For any* scan result in which a per-Party check fails (document mismatch, certificate older than three months, prosecutions recorded) with high confidence, or in which the Combined_Income of all Parties, all extracted with high confidence, is below the threshold, `decide` SHALL return `REJECTED` and the reasons SHALL include that failure with its Party where applicable.

**Validates: Requirements 6.4, 6.6, 6.7, 6.8, 6.9, 11.7**

### Property 11: Uncertain results never reject

*For any* scan result in which every failing check has less than high confidence, or which has missing values, `decide` SHALL NOT return `REJECTED`. In particular, when any Party's income is missing or not high confidence, `decide` SHALL NOT reject for income.

**Validates: Requirements 6.10, 11.8**

### Property 12: Decision is independent of furniture

*For any* scan result and any two Furniture_Selections, `decide` SHALL return the same decision.

**Validates: Requirements 10.12**

### Property 13: Income discrepancy flag

*For any* declared and extracted income of a Party, `incomeDiscrepancy` SHALL be true if and only if the absolute difference exceeds 10 percent of the declared income.

**Validates: Requirements 6.12**

### Property 14: Scan result parsing round trip

*For any* valid `RawScanResult`, parsing its JSON serialization SHALL return an equal value, and *for any* string that is not a valid serialization, `parseScanResult` SHALL return a `ParseError` and never throw.

**Validates: Requirements 6.5**

### Property 15: No email reaches a Party

*For any* Submission and any outcome (received, rejected, needs review, passed), every email sent SHALL have the Tenant as its only recipient. Checked by the `sendEmail`, `scanSubmission` and Lambda integration tests, and by the SES IAM condition asserted in the infra tests.

**Validates: Requirements 7.4**

### Property 16: Logs contain no personal data

*For any* Submission processed by the Lambdas, the captured log output SHALL NOT contain the Applicant's name, email, phone, income, or any document content.

**Validates: Requirements 8.9**

### Property 17: Missing configuration is named

*For any* configuration with one required key removed, `loadConfig` SHALL fail with an error that names that key.

**Validates: Requirements 9.3**

### Property 18: Combined income is the sum over Parties

*For any* list of one or two non-negative Party incomes, `combinedIncome` SHALL equal their sum, SHALL be independent of the order of Parties, and for a single Party SHALL equal that Party's income. *For any* scan result whose incomes are all extracted with high confidence, `decide` SHALL reject for income if and only if that sum is below the threshold.

**Validates: Requirements 11.6, 11.7**

### Property 19: Adding a Party never lowers the income verdict

*For any* scan result with income verdict "reaches threshold" for one Party, adding a second Party with a non-negative income SHALL keep the income verdict at "reaches threshold".

**Validates: Requirements 11.7**

### Property 20: Resource names follow the convention

*For any* resource type, valid application short name, and purpose, `resourceName` SHALL return a name that starts with the type's prefix followed by a hyphen and the short name (with underscores replaced by hyphens for S3 buckets), that uses only characters accepted by the type, and that is no longer than the type's maximum length, or SHALL throw an error naming the resource when the maximum length would be exceeded. For S3 buckets the name SHALL be lowercase and end with the account id and region.

**Validates: Requirements 13.1, 13.3, 13.5, 13.6**

### Property 21: AI spend estimate and gate

*For any* token counts and non-negative prices, `estimateAiSpend` SHALL equal inputTokens/1000 × inputPer1k + outputTokens/1000 × outputPer1k and SHALL be non-negative. *For any* spent amount and cap, `aiSpendAllows` SHALL be true if and only if the spent amount is below the cap, and a cumulative spend built by adding non-negative estimates SHALL never decrease.

**Validates: Requirements 14.9, 14.10**

### Requirement coverage not expressed as properties

| Requirements | Strategy |
|---|---|
| 14.1 to 14.6, 14.12 | CDK template assertions (no fixed-cost resource types, arm64, memory and timeouts, price class, log retention, budget with tag filter and thresholds, throttle, reserved concurrency, DLQ redrive) |
| 14.6, 14.7, 14.8 | Lambda tests of `killSwitch` and the reset script with mocked Lambda and CloudFront clients |
| 14.11, 14.13, 14.14, 14.15 | Example tests (size validation, page limit in the Bedrock request, frontend message, config loading) |
| 13.2, 13.4, 13.7 | CDK template assertions (default short name, `Name` tags on the CloudFront distribution and certificate, `Application` tag on all resources) |
| 12.1 to 12.8 | CDK template assertions for both stacks (certificate region and validation, viewer protocol policy, alias records when a zone is configured, CORS origin, missing `siteDomain`) |
| 1.1 to 1.8, 2.1, 2.3, 2.4, 3.1, 3.2, 3.4, 3.6, 3.7, 3.8, 4.4, 8.8, 10.2, 10.3, 10.7, 11.1, 11.2, 11.3, 11.6 (display), 11.10 | Component and example tests |
| 11.9, 11.11 | Lambda integration tests and CDK assertions |
| 4.8 | Edge-case example tests on the payslip field (three files, one file, two files, four files) |
| 5.1 to 5.4, 6.1, 6.11, 7.1 to 7.5, 8.6, 10.9 | Lambda integration tests with mocked AWS clients |
| 5.5, 8.1 to 8.5, 8.7 | CDK template assertions |
| 6.2, 6.3 | Manual model evaluation on sample documents |
| 1.2, 1.6, 1.7 | Manual review |
