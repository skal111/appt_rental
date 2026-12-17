# Project Structure

```
config/site.json      Single configuration source (read by CDK, Lambdas, frontend)
shared/src/           @appart/shared: pure logic (config, validation, payload, pricing, scan/decide, emails, naming, spend, runtime)
backend/src/
  handlers/           Lambda entry points: create, complete, scan, delete, killSwitch
  prompts/            Bedrock system prompt
  *.ts                Business logic per function (+ email.ts, logger.ts), with tests
frontend/
  src/app/            showcase/, form/ (SubmissionClient), i18n/
  photos/<room>/      Source photos (build-photos.mjs makes WebP variants in public/photos)
  scripts/            build-photos.mjs
  videos/             Unused by the build
infra/
  bin/                app.ts (CDK entry), reset-kill-switch.ts
  lib/                CertificateStack, AppStack, BudgetStack, config, kill-switch reset
  test/               Template assertions, reset tests
.kiro/specs/          Requirements, design, tasks
```

## Rules

- Dependency direction: `shared` is imported by `frontend`, `backend`, `infra`. `shared` imports none of them.
- New business rules go in `shared/src`, with unit and property tests beside them. New Lambda behavior goes in `backend/src` logic files, with the handler kept thin.
- Frontend text must exist in both French and English dictionaries in `frontend/src/app/i18n`.
- Document requirements and furniture come from `config/site.json`, not hardcoded.
- Known gaps: no `/api` CloudFront behavior to the HTTP API, and the site upload to S3 is manual.
