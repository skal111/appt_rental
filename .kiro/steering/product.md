# Product

Bilingual (French default, English) website for handing over an apartment lease. Visitors view the apartment, fill in an interest form (alone or as a couple), upload application documents, and optionally select furniture to take over.

A serverless AWS backend (region `eu-central-2`, Zurich) stores each submission, has Amazon Bedrock extract facts from the documents, applies a deterministic decision rule, and emails only the tenant. Applicants never receive an email.

## Key principles

- **AI proposes, code decides.** Bedrock only extracts facts as JSON with per-field confidence. `decide()` in `shared/src/scan.ts` makes the decision. A rejection requires `high` confidence. Missing, null, low-confidence values or any AI failure give `NEEDS_REVIEW`, never a rejection.
- **Single configuration source:** `config/site.json` (rent, income multiplier, retention, budget caps, required documents, furniture catalog, domain).
- **Privacy and cost control:** data stays in `eu-central-2`, retention is 180 days, logs contain no personal data, and a budget-triggered kill switch stops the application.
- Submission statuses: `AWAITING_UPLOAD`, `RECEIVED`, `REJECTED`, `NEEDS_REVIEW`, `PASSED`.

Requirements, design and tasks are in `.kiro/specs/apartment-lease-takeover/` (older paths there say `packages/`; the code now lives in top-level `shared/`, `backend/`, `frontend/`, `infra/`).
