# Agent ways of working

Operating and review discipline for this repository. Project facts (stack, commands, layout) are in `tech.md`, `structure.md` and `product.md`. If a fact there is wrong, fix it there instead of working around it.

# Prefer the file tools over the shell

- Use the file tools for reading, writing and searching, not `cat`/`sed`/`grep`/`find`.
- Command output is not always returned, and a command outside the approved list triggers a prompt. Treat anything beyond reads and `npm run build|test|lint` as confirm-first, and say so.
- When you must use the shell, capture the output where you can read it:

      mkdir -p tmp && <command> > tmp/<desc>.log 2>&1; echo "rc=$?" >> tmp/<desc>.log

  Then read the log with a file tool. The `rc=` line is the only reliable signal that the command ran. `tmp/` is git-ignored. Delete your logs before finishing.
- A command tool call is killed at about 120 seconds. Run long jobs with `nohup ... &` and poll the log. Do not use long `sleep`s.
- Keep commands to one line. If the logic needs more, write a script under `tmp/`.
- In a braced group `{ ...; }` a `cd` persists. Use `( cd <dir> && ... )` or absolute log paths.
- Use project-local binaries through npm (`npm run ...`, `npx`), not global installs. Node 26 is required (`.nvmrc`); check with `node -v`.
- `.kiro/settings/` and `.kiro/hooks/` may be write-protected. If you cannot edit them, show the change and ask the user to apply it.
- Don't guess tool flags. Match how the repo already invokes them.

## Running `cdk` from the right place

The CDK app is in `infra/`, not the repo root, and `cdk.json` runs the compiled `node dist/bin/app.js`. So:

- Run `npm run build` first.
- Run `cdk` from `infra/` with `CDK_DEFAULT_ACCOUNT=<12-digit id>` set. Synthesis fails without it.
- Pin `--output cdk.out` so scanners read the template you just built, not a stale one. Check the template's modification time.
- `cdk deploy`, `cdk destroy` and `cdk bootstrap` change a real account. Ask first, and confirm the account and region (`eu-central-2` for `AppStack`, `us-east-1` for `CertificateStack` and `BudgetStack`).

# Credentials and MCP configuration

- MCP servers are separate processes. They do not inherit your shell environment. Set `AWS_PROFILE` and `AWS_REGION` in the server's `env` block in `.kiro/settings/mcp.json` and reconnect the server.
- Credentials expire. Verify with `aws sts get-caller-identity` before relying on a profile, and retry once after an auth error before reporting a blocker.
- Use the least-privilege credentials that do the job. Treat an unidentified account as production. Never delete or disable protections on production resources without explicit confirmation.

# Working locally

- This directory may not be a git repository. Check with `git rev-parse --is-inside-work-tree` before using git commands, and check `git branch --show-current` before editing if it is.
- Do not commit, push, merge or rewrite history without being asked. Creating or switching branches needs confirmation.
- Keep changes scoped to the task. Don't refactor or add features nobody asked for.
- Keep the build green: read the output instead of assuming.
- Confirm first before deleting files you did not create, bulk deletes, or editing the user's global config (`~/.aws/config`, git config).

# You are not the only one here

Other agents and the user may change the workspace while you work.

- Re-verify paths before acting on remembered structure. A "no such file" error may mean the file moved.
- Read someone else's fix before reverting it.

# Reviewing tool and scanner output

Tools that sound authoritative are often wrong, and a zero is not a pass.

- **Load the scan's procedure file before running a scan:** `ash-scan.md`, `protoshield-scan.md`, or `scan-triage.md` for dispositions.
- **Ask what was examined.** A scanner that found no inputs, ran no rules, or never ran reports a clean zero. Confirm inputs, rules and counts before quoting a zero as evidence.
- **IaC scanners need synthesized CloudFormation.** Checkov, cfn-nag and CFN-Guard cannot read CDK TypeScript. Synthesize first and check which `cdk.out` they read.
- **Check a recommendation before applying it.** A scanner once advised a condition key that applies only to `iam:PassRole`. On any other action the Allow never matches. Verify against the service authorization reference.
- **Mocks pin your assumptions.** When you mock an AWS boundary (`aws-sdk-client-mock`), check the real contract in the service documentation and shape fixtures like real payloads.

Give every finding a disposition with a written reason:

- **Fix**: valid and worth fixing now.
- **Fix differently**: the finding is valid and the recommendation is wrong or harmful. Say why.
- **Accept**: valid, no better option. Record the reason in a comment at the code and in `SECURITY.md`.
- **False positive**: not a risk here. State the evidence.

Prefer one scoped exclusion with a rationale over many inline suppressions. If most findings end up accepted or suppressed, say so plainly.

# Test-driven development

Write the test first. No production code, whether new behaviour or a bug fix, without a failing test that demands it.

1. **Red.** Write the smallest test for the next behaviour. Run it and read the failure. A test that passes first time, or fails for the wrong reason (import error, typo), tests nothing.
2. **Green.** Write the least code that passes.
3. **Refactor** with the suite green.

Never weaken or delete a test to reach green. If a test is wrong, say why before changing it.

- **Test your own code, never AWS.** Mock the boundary (`aws-sdk-client-mock`) and assert what your handler does with the response.
- Pure logic in `shared` gets unit tests plus `fast-check` property tests (at least 100 runs).
- The infra tests assert the template you synthesize (resources, policies, no warnings), which is your code expressed as CloudFormation. They do not assert AWS runtime behaviour.
- A research spike that answers a question ("does this API return what the docs claim?") is exempt. Keep spike code under `tmp/`, record the answer, delete the code, and re-implement test-first if you keep the approach.

## Run every suite, and type-check

Never assume one invocation covers the repo.

- Run `npm test` (all workspaces) and read the counts. A sharp drop means test discovery broke.
- Test locations: `shared/src/**/*.test.ts`, `backend/src/**/*.test.ts` (and `backend/test/`, if added), `infra/test/**/*.test.ts` and `infra/lib/**/*.test.ts`. Frontend specs are `*.spec.ts` under `frontend/src`, run through `ng test`.
- A green Vitest run is not a type-check, since Vitest strips types. `npm run build` runs `tsc` for `shared`, `backend` and `infra` and `ng build` for the frontend, so run it too.
- Run `npm run lint` before finishing.
- No CI configuration exists in the repo, so local runs are the only safety net.
- Frontend `build`, `start` and `test` first run `scripts/build-photos.mjs`, which needs the photos in `frontend/photos/`.
- Infra tests bundle the Lambdas with esbuild and are slow. Their timeouts are already raised in `infra/vitest.config.ts`.

# Definition of done

- The requested behaviour works, with evidence: the commands you ran and their summary lines. "Tests pass" with no output is not evidence.
- The red and the green of the new test are both observed.
- `npm run build`, `npm test` and `npm run lint` pass for the affected workspaces, and for the whole repo when `shared` or `config/site.json` changed.
- The README and other documents are consistent with any changed behaviour, interfaces or operating steps. Stale documentation is a defect. This includes the README's "Known gaps" section.
- A change that adds or replaces an AWS service, or changes a decision in `.kiro/specs/apartment-lease-takeover/design.md`, updates that design document. Record the decision, the alternatives rejected and the consequences.
- Scratch logs under `tmp/` are removed.
- You state what you could not verify. An unverifiable claim presented as fact is worse than a stated gap.

# Less is more

Everything you write is surface area someone must review.

- Plain, simple, concise. Prefer the shorter sentence and delete what earns nothing.
- Be factual. If you assert it, point to what shows it: a file, a document, a command's output.
- Ship only what the task needs: no dead code, commented-out blocks, leftover scaffolding, debug `console.log` calls, speculative abstraction or TODO/FIXME markers.
- Comments explain why, not what. Do record why a non-obvious choice was made, at the point where someone would otherwise simplify it into a bug.
- Fewer files, fewer dependencies, shorter functions. Obvious over clever.

## Data minimisation

The application handles applicants' personal and financial documents.

- Carry the minimum fields each stage needs. Do not widen a payload because it is convenient.
- Never log, and never persist, a field you do not need. Logs contain no document content or personal data.
- Drop personal data at the earliest stage that can, and say so in the file-header comment so nobody puts it back.
- Pass personal data to Bedrock only for the document extraction the product requires.
- If a change would move personal data across a boundary (a new service, region, log or email field), raise it with the user before writing code.

## Dependency pinning

- Pin what you verified working. Check the installed version instead of guessing one.
- Commit `package-lock.json` and install with `npm ci` to test what the lockfile says.
- Pin to a major line when a newer major removes something you rely on, and record the reason in the README or the design document, since `package.json` cannot hold comments.

# Rule out the host before blaming the code

A full disk, a stopped container runtime or an expired credential produces errors that read like code failures. Check `df -h .`, `docker info` and `aws sts get-caller-identity` before concluding a tool or the code is broken.

# Task execution

1. Investigate before acting: read the logs, state and code.
2. Fix the underlying cause, not the symptom. Do not mask a problem by disabling checks, deleting tests or suppressing errors, unless you justify it and it is right.
3. Verify the fix before claiming success.
4. When told to "continue" past a gate that expects input, apply documented defaults and record them as agent defaults with reasons. Never pre-fill a question with your own answer as though the user supplied it.
