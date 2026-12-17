---
inclusion: auto
name: ash-scan
description: How to run an ASH (Automated Security Helper) scan against this repository - the exact command, which scanners actually run here, how to read the result table and outputs, and the traps (missing scanners, aliases, untracked output). Use when asked to run, interpret or remediate an ASH scan.
---

# Running an ASH scan

Load this when asked to run ASH, to interpret its output, or to remediate its findings.

ASH is AWS Labs' Automated Security Helper, pinned here to `v3.5.7`. It runs several open-source scanners and aggregates their findings. It is separate from ProtoShield (`protoshield-scan.md`). Disposition findings per `scan-triage.md`, and apply the "a zero is not a pass" rule from `agent-ways-of-working.md`.

## The command

Run from the repo root. `uvx` is at `~/.local/bin/uvx`.

    uvx git+https://github.com/awslabs/automated-security-helper.git@v3.5.7 --source-dir . --no-progress

- Shell aliases (for example a user's `ash` alias) do not exist in the agent's shell, so use the expanded command.
- `--no-progress` stops the live progress display from flooding captured output.
- Do not change the pinned version without asking.
- `uvx` and the scanners need network access: it fetches ASH from GitHub, and `npm-audit` queries the npm registry.
- No container runtime is needed in the default `local` mode.

## Running it from the agent

The command tool kills a call at 120 seconds, and a first run (which may download the grype database) can exceed that. Run it in the background and read the log:

    mkdir -p tmp && nohup uvx git+https://github.com/awslabs/automated-security-helper.git@v3.5.7 --source-dir . --no-progress > tmp/ash.log 2>&1 &

Then poll with a file read, and remove `tmp/ash.log` when done. The log has ANSI colour codes, so strip them (`sed 's/\x1b\[[0-9;]*m//g'`) before grepping. First run on this project (2026-12-16): about 2 minutes for the whole repo, grype last; 20 seconds for the template pass below.

## What gets scanned

ASH scans only the files git does not ignore. Read `.ash/ash_output/ash-scan-set-files-list.txt` after a run to see what was covered, because everything git-ignored is skipped.

- This directory became a git repository on 2026-12-17. Earlier runs predate that and did not apply nested `.gitignore` files. Check the file count of the next run against `git ls-files --others --exclude-standard` plus tracked files.
- `node_modules/`, `dist/`, `cdk.out/`, `tmp/`, `.angular/` and `frontend/dist` are in `.gitignore`. `npm-audit` reads `package-lock.json` instead of `node_modules`.
- **Checkov and cfn-nag read CloudFormation templates.** The synthesized templates are in git-ignored `infra/cdk.out/`. Check in the raw scanner output whether they were read. If they were not, a PASSED says nothing about the stacks. Synthesize first (see "Running `cdk` from the right place" in `agent-ways-of-working.md`) and make sure the templates are current. Semgrep reads source only.
- `.ash/*` is in `.gitignore`, so scan output is not committed.

## Scanners

ASH registers 10 scanners. On the first run (2026-12-16) 9 ran and `cdk-nag` was MISSING. `bandit` examined nothing (no Python). Although this directory was not a git repository, ASH still applied the root `.gitignore` (but not the nested `frontend/.gitignore`): 327 files, no `infra/cdk.out` in the scan-set list. On that run the whole-repo `checkov` and `cfn-nag` examined no templates. On 2026-12-17 the whole-repo `checkov` did read `infra/cdk.out` (it walks directories itself) while the whole-repo `cfn-nag` still examined nothing, so run the template pass below either way. `grype` reads `node_modules`.

**Scan the templates in a second pass**, after synthesizing (13 files):

    uvx git+https://github.com/awslabs/automated-security-helper.git@v3.5.7 --source-dir infra/cdk.out --output-dir .ash/ash_output_cdk --scanners checkov,cfn-nag --no-progress

ASH reports every Checkov failure as Critical (SARIF `error`), because open-source Checkov has no severity. Judge each rule on its merits.

| Scanner | What it does | Notes |
|---|---|---|
| `checkov` | Infrastructure-as-code rules | Needs synthesized templates in the scan set. |
| `semgrep` | Static analysis of the TypeScript source | |
| `opengrep` | Semgrep-compatible engine | Installed by `dependencies install` into `~/.ash/bin`. |
| `detect-secrets` | Hardcoded credentials | |
| `npm-audit` | Dependency CVEs from `package-lock.json` | Skipped with `--offline`. |
| `syft` | Builds an SBOM | Reports no findings by design. |
| `grype` | Vulnerability scan of the SBOM | Can be noisy, see "Known false positives". |
| `bandit` | Python only | This project has no Python, so it examines nothing. |
| `cdk-nag` | CDK construct checks | ASH's wrapper is built around Python CDK packages (not tested), so it likely adds nothing for this TypeScript app. |
| `cfn-nag` | Standalone CloudFormation templates | Ruby gem. It only reads standalone templates, so check that it examined artifacts. `cfn_nag_scan` is at `~/bin/cfn_nag_scan`. |

**MISSING is not a pass, and neither is a PASSED that examined nothing** (`bandit` always, `cfn-nag` often). Say which scanners were MISSING or examined nothing whenever you quote a clean result.

### Installing dependencies

`uvx git+https://github.com/awslabs/automated-security-helper.git@v3.5.7 dependencies install` installs binaries to `~/.ash/bin` (outside the repo). In another project it installed only `opengrep` and not `grype`, `syft` or `cfn-nag`. Check `~/.ash/bin` before concluding anything is missing. If you install `grype` or `syft` by hand, download the official release tarball, verify its SHA-256 checksum, and copy the binary to `~/.ash/bin/`.

**Never extract or download tooling inside the repo.** Grype scans the whole source directory, and binaries left in the repo (for example in `tmp/`) produced findings against their own Go standard library. Download to `/tmp` or elsewhere outside the repo.

## Reading the result

The summary table has one row per scanner. Columns are S (suppressed), C, H, M, L, I (severity counts), time, Action (actionable findings), Result and Threshold.

- Result values: `PASSED` (nothing at or above the threshold), `FAILED` (findings at or above it), `MISSING` (dependencies absent), `SKIPPED` (disabled), `ERROR` (the scanner broke).
- The global threshold is **MEDIUM**. A Low or Info finding does not make a scanner FAILED, but it is still in the reports. Read the severity columns, not just Result.
- **Exit code:** 0 on a clean run. With actionable findings ASH prints `ERROR (2) Exiting due to N actionable findings` and exits **2**, so a non-zero exit with only Medium findings is expected, not a crash. `--no-fail-on-findings` changes this.

## Known false positives

None recorded for this project yet. In another project every finding came from `grype` reading template files inside `node_modules/aws-cdk/lib/init-templates/` (a pytest pin in `requirements-dev.txt`, and a `%cdk-version%` placeholder in a Java `pom.xml`). Those files are `cdk init` templates, never installed, and grype scans `node_modules` even though git ignores it. The `aws-cdk` package is a dependency here too, so the same findings may appear.

Verify any grype finding: read its path in `scanners/grype/source/results_sarif.sarif`, and check whether it points into `node_modules` template files or at a real lockfile entry. Compare with `npm audit`. Record dispositions per `scan-triage.md`, and add confirmed ones here with the evidence.

## Outputs

Everything lands in `.ash/ash_output/` and **is deleted at the start of the next scan**, so copy anything you need first. The authority is `ash_aggregated_results.json` and `reports/ash.sarif`. The rest are views of the same data:

- `reports/ash.summary.md` and `ash.summary.txt`: the summary table.
- `reports/ash.html`, `ash.csv`, `ash.flat.json`, `ash.junit.xml`, `ash.ocsf.json`, `ash.cdx.json` and others.
- `reports/ash.unused-suppressions.md`: suppressions that matched nothing.
- `scanners/<name>/source/`: each scanner's raw output.
- `ash.log`: the full log, including each scanner's command line.

## Useful options

| Option | Use |
|---|---|
| `--output-dir <dir>` | Write results elsewhere (default `.ash/ash_output`). |
| `--scanners a,b` / `--exclude-scanners a,b` | Run or skip specific scanners. |
| `--output-formats sarif,markdown` | Pick report formats. |
| `--min-severity <level>` | Minimum severity to report. |
| `--fail-on-findings` / `--no-fail-on-findings` | Control the exit code. |
| `--ignore-suppressions` | Report everything, including suppressed findings. Use it to audit suppressions. |
| `--changed-files-only`, `--base-ref <ref>` | Scan only files changed against a git ref (needs a git repository). |
| `--offline` | Skip npm audit. Needs online access to build first. |
| `--config <file>` | ASH config. By default it looks for `.ash.yml` and similar names in the source directory. |
| `--mode precommit\|container\|local` | Execution preset. `local` is the default. |
| `--strategy sequential\|parallel` | Default is parallel. |

Subcommands: `scan` (default), `build-image`, `report`, `mcp`, `config`, `dependencies`, `inspect`, `plugin`, `get-genai-guide`. Run `uvx git+https://github.com/awslabs/automated-security-helper.git@v3.5.7 <command> --help` for details, with `COLUMNS=110` set so the help table does not wrap unreadably.

## Overlap with ProtoShield

Checkov, Semgrep, secrets detection and Bandit overlap with `protoshield-scan.md`. ASH adds `npm-audit` and needs no Bedrock access. ProtoShield adds AI analysis, the cdk-nag check (once cdk-nag is registered on the app), the IAM least-privilege review and the license-header check. Run both. Neither one's clean result is a reason to skip the other.

## Before you report

- Which scanners ran, which were MISSING, and which examined nothing.
- The file count, and that ignored files were skipped.
- The ASH version.
- For any finding, the raw output under `scanners/<name>/source/`, since the summary is a view of it.
