---
inclusion: auto
name: protoshield-scan
description: How to run a ProtoShield scan against this repository - the host and synth preconditions, how long it really takes, how to confirm the AI stages actually ran, and the findings its report gets wrong. Use when asked to run or interpret a ProtoShield scan, or to remediate its findings.
---

# Running a ProtoShield scan

Load this when asked to run a ProtoShield scan, to interpret one, or to remediate its findings.

What to do with a finding lives in `scan-triage.md`; load that too when remediating. Don't restate it here. `ash-scan.md` covers the other scanner, and the two overlap.

## Before starting

- **Container runtime.** The scanner runs in a container as `appuser` (uid 1001) and reads a `plugins.json` that ProtoShield writes on the host. Docker is installed on this host (`/usr/bin/docker`); Podman is not. The `protoshield` server in `.kiro/settings/mcp.json` sets no `PROTOSHIELD_CONTAINER_RUNTIME`, so the runtime is ProtoShield's default. If the scan fails, pass `--runtime docker` from the CLI. The default worked through MCP on 2026-12-16.
- If the scan dies with `Failed to load plugins.json from /plugins.json: [Errno 13] Permission denied`, check the mode of `plugins.json` in the scan directory first. With rootless Podman, `PODMAN_USERNS=keep-id:uid=1001,gid=1001` maps the host user to uid 1001.
- MCP servers inherit nothing from your shell. AWS settings must be in the `env` block of the server in `.kiro/settings/mcp.json` (currently `AWS_PROFILE=default`, `AWS_REGION=eu-west-1`). A server only picks up a changed `env` after it is reconnected. The Bedrock model used by the analysis must be available in that region.
- With Docker, the scanner may write `scans/`, `analysis/`, `actions/`, `summary.md` and `phase_outcomes.json` owned by uid 1001, so you cannot delete them as your own user. Remove them through a container or ask the user. ProtoShield may log `Failed to prune intermediary scan directory`; that is harmless.
- Check the runtime works (`docker info`) and that `df -h .` and `docker system df` show room. A full disk breaks image builds and produces errors that read like code failures.
- **Synthesize first.** The `cdknag` plugin reads `infra/cdk.out`, which is git-ignored, so a fresh clone has no template. Run `npm run build`, then from `infra/`: `CDK_DEFAULT_ACCOUNT=<12-digit id> npx cdk synth --output cdk.out`. Confirm the template modification time is newer than your last source change.
- **cdk-nag is not registered in this project.** `infra/bin/app.ts` does not register it and it is not in `infra/package.json`. Expect the `cdknag` plugin to report a Critical "no CDK NAG report". That is a coverage gap, not a rule violation. Say so, and do not count it as a finding. If you add cdk-nag, record that here.
- `.protoshield/config.yaml` exists (model `global.anthropic.claude-haiku-4-5-20251001-v1:0`, 8 plugins enabled, no `max_tokens`). `.gitignore` keeps `.protoshield/*` out of version control except `config.yaml`.
- The `cfnnag` plugin is skipped: its trigger patterns (`*.template`, `template.json`, `template.yaml`) do not match CDK's `*.template.json`, and `cdk.out` is not in the project copy. Use ASH's template pass for cfn-nag.

## Starting it

Call `scan_project` with `directory` set to the absolute workspace root. Nothing else.

Pass no `model_id` and no `timeout` to the MCP tool when a `.protoshield/config.yaml` owns them. Without a config, run `bootstrap_project` first. `bootstrap_project` with `discover_only: true` lists plugins and their config schemas. With `discover_only` false it writes the config file, so don't call it that way on a project that already has one.

The model must accept an explicit temperature, because ProtoShield sends one and does not expose it. A reasoning-enabled model that rejects it makes the analysis half fail silently.

**The CLI may ignore the config's model.** In another project, `protoshield scan` without `-m` used a default small model. When scanning from the shell, pass `-m <model id>` and `--runtime docker` explicitly, with `AWS_PROFILE` and `AWS_REGION` in the environment. Run it with `nohup ... &` and poll the log, since the command tool times out at 120s.

**Confirm which model ran.** The log and report do not name it. Query CloudWatch: `aws cloudwatch get-metric-statistics --namespace AWS/Bedrock --metric-name Invocations --dimensions Name=ModelId,Value=<model id> --period 300 --statistics Sum` for the scan's window, in the scan's region, and check the expected model has invocations.

## Waiting

The first full run on this project (2026-12-16, v0.18.0, `global.anthropic.claude-haiku-4-5-20251001-v1:0`) took 196 seconds. In that run `iam-least-privilege` failed on the model's output-token limit, and the report then shows that plugin as a 0-finding row ("No analysis available"). That is a failure, not a pass. Retry with a larger `max_tokens`, or a model with a bigger output budget.

The project copy is built from `.gitignore`, so check whether `infra/cdk.out` reached the scanners. On that run ProtoShield's `checkov.json` had no findings and no file count, while ASH's Checkov found 42 failures in the same templates, so treat ProtoShield's Checkov zero as unverified.

Poll `get_scan_status`. Keep any `sleep` at 100s or less, because the command tool times out at 120s. Space polls across turns. The `progress` string lags the log; read `protoshield.log` for the truth.

## Reading the result

Outputs land in `.protoshield/scans/scan-<id>/`:

- `summary.md`: the report, assembled by a model from the scanner output.
- `protoshield.log`: phase timings and plugin load record.
- `phase_outcomes.json`: which phases failed or were degraded.
- `scans/` (raw scanner output, the authority) and `analysis/` (per-scanner model-written files). Some versions do not keep them, so findings may only be checkable against `summary.md`. Say so when you cannot verify against raw output.

`summary.md` is model-written prose about tool output and can be wrong about findings stated plainly in `scans/`. Verify any finding against the raw file before quoting it or acting on its advice. Check the `Severity:` line next to a finding rather than trusting the report's attribution.

## Confirming the run did the work

`get_scan_status` returns `completed`, and `validate_scan_status` calls that "authoritative", on the strength of a terminal status and an output file. Neither checks that the AI stages ran. In `protoshield.log` and the output directory, check:

- `Suppression analysis complete: N reviewed, N skipped, 0 failed`
- `Action plugins complete: 1 executed, 0 failed`
- `grep -i fail protoshield.log` returns only those `0 failed` lines
- `phase_outcomes.json` shows empty `failed` and `degraded` lists
- `Loaded N scanner plugins` matches the plugins enabled in the config
- the elapsed time is plausible; a run that finishes in about a minute did no analysis

## Known report errors

None recorded for this project yet. When you find a finding the report gets wrong, add it here with the evidence from `scans/`.

Recommendations need checking too. A condition key that applies to one action (for example `iam:PassedToService` on `iam:PassRole`) can silently deny when applied to another. Verify against the service authorization reference.

Design choices that may be flagged and are documented in the README: the Lambdas' `Application` tag and reserved concurrency (kill switch), the public HTTP API with a 5 requests per second throttle, and CloudFront without WAF (cost control). Read "Cost control" and "Security and privacy" there before dispositioning such a finding.
