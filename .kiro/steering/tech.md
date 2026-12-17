# Tech Stack

- **Language:** TypeScript everywhere (`tsconfig.base.json`), ESM in backend. Node.js 26 (`.nvmrc`, `engine-strict=true`). Lambda runtime `nodejs26.x` on arm64.
- **Monorepo:** npm workspaces (`shared`, `frontend`, `backend`, `infra`) with one root `package-lock.json`.
- **Frontend:** Angular (CLI, standalone components, signals), i18n via own dictionaries and `LanguageService`.
- **Backend:** AWS Lambda, AWS SDK v3 (Bedrock Converse, DynamoDB, S3 presigned POST, SQS, SES v2, CloudFront), `ulid` ids. Bundled by CDK with esbuild.
- **Infra:** AWS CDK (stacks: `CertificateStack` us-east-1, `AppStack` eu-central-2, `BudgetStack` us-east-1).
- **Tests:** Vitest, `fast-check` property tests (at least 100 runs) for pure logic, `aws-sdk-client-mock` for handlers. Angular uses `ng test` (jsdom).
- **Lint and format:** ESLint 10 flat config (`eslint.config.mjs`) that loads eslintrc-style presets through `FlatCompat`: `@typescript-eslint`, `eslint-plugin-prettier`, `eslint-config-prettier`, `eslint-plugin-jsdoc`. Prettier settings are in `.prettierrc` (120 columns, single quotes) and `.prettierignore`. Both files are shared with another project; keep them as they are. `.prettierrc` forces `"parser": "typescript"`, so run Prettier on `*.ts`/`*.mjs` only, never on JSON, HTML, CSS or Markdown.
- **Code style:** max line length 120 (200 in `*.test.ts`), semicolons required, no `console` (warning). Function declarations need JSDoc without types (TypeScript carries them). The relaxed test rules match `*.test.ts` only, not the frontend's `*.spec.ts`.

## Commands

```bash
npm install
npm run build                       # shared first, then frontend, backend, infra
npm test                            # all workspaces
npm run lint                        # ESLint, whole repo (includes prettier/prettier and jsdoc rules)
npm run lint:fix                    # ESLint autofix
npm run format                      # Prettier write, *.ts and *.mjs only
npm run format:check                # Prettier check, *.ts and *.mjs only
npm run build -w @appart/shared     # required before other workspaces see shared changes (imported from dist)
npm test -w @appart/<shared|backend|frontend|infra>
npm start                           # builds shared, serves the frontend at http://localhost:4200
cd infra && npx cdk deploy --all    # needs CDK_DEFAULT_ACCOUNT
npm run reset-kill-switch -w @appart/infra
```

Infra tests synthesize stacks and bundle Lambdas, so they are slow.

## Conventions

- Put business rules as pure, I/O-free functions in `shared`. Handlers only wire AWS clients and env vars to testable logic.
- Name every AWS resource with `resourceName()` from `shared/src/naming.ts` (`<prefix>-<appShortName>-<purpose>`). Tag resources with `Application=<appShortName>`.
- Validate on the server again, even when the frontend validates. Never log document content or personal data.
- Files go browser to S3 by presigned POST, never through Lambda.
- Least-privilege IAM per Lambda. Pay-per-use services only.
- Don't commit generated files (`dist`, `*.log`, generated photos and `showcase-data.generated*`).
