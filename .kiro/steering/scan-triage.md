---
inclusion: auto
name: scan-triage
description: How to triage and disposition security scan findings - the severity gate (Critical and High must be resolved, Medium and Low resolved or dispositioned), the one-line disposition format, and where each disposition is recorded. Use when interpreting, triaging, dispositioning or remediating findings from any security scan.
---
# Triaging scan findings

Load this when interpreting or remediating findings from a scan, whichever
scanner produced them. `ash-scan.md` and `protoshield-scan.md` cover how to run
a scan and which of its findings are known to be wrong; this file is what to do
with a finding once you have it.

The vocabulary (Fix, Fix differently, Accept, False positive) and the preference
for one scoped configuration exclusion over scattered inline suppressions are
in `agent-ways-of-working.md` under "Reviewing tool and scanner output". Use
those terms. What follows adds the severity gate and where the record goes.

## Verify before you disposition

Disposition against the raw scanner output, never against the report's prose. A
report is written by a model summarising a tool, and it gets findings wrong: it can
name a rule whose own raw output says `Severity: Low` while the real Medium is a
different finding. Acting on that prose would annotate the wrong line and leave
the real finding in place.

For each finding confirm three things:

- the rule fired where the report says it did
- the severity in the raw output matches the severity being claimed
- the flagged construct is used the way the rule assumes: a path that is never
  opened, a credential-shaped string that is a metric name, an action that does
  not support the condition key being recommended

The third is where most false positives are decided, and it needs evidence
rather than an opinion.

## The severity gate

**Critical and High must be resolved.** Acceptance is not available at these
levels. The permitted outcomes are: fix; fix differently, where the finding is
valid but the recommendation is wrong or harmful; or prove it a false positive
with evidence. If none of those is possible, it is a blocker: stop, explain the
reasoning to the user, and do not ship around it.

**Medium and Low must be resolved or dispositioned.** Either fix it, or record
one line: **fixed**, **accepted**, or **false-positive**, plus one sentence of
why. No finding may be left unmentioned, and "we ran the scanner" is not a
disposition.

Both halves of the gate assume the counts are real. A Critical that turns out to
be a resolver's invention, or a zero from a scanner that examined nothing, is a
tooling defect to raise, not a gate to pass.

## Where the record goes

**Medium and Low: `SECURITY.md`** at the repo root (create it if missing). One
bullet per rule, in the same order of severity as the report. Name the public
tool and the rule identifier.

**Accept, at any level: also a comment at the code in question.** A reader who
meets the code will not have read `SECURITY.md`, and the comment is what stops
the next person "simplifying" the accepted risk back into a defect.

**Critical and High: the fix is the record.** The code carries the change, and
the summary to the user carries the reasoning and evidence. Add a line to
`SECURITY.md` only if something residual remains.

Accepted risks that are already documented in the README's "Security and
privacy" and "Known gaps" sections should point there rather than repeat it.

## Identify findings durably

Record a finding by rule identifier and location, never by count. Counts drift
with every commit, so a disposition written as "746 findings" is stale
immediately and tells a later reader nothing about whether the same finding is
still present.

## State the ratio

If most findings end up accepted or dispositioned as false positives, say so
plainly in the summary and let the proportion be scrutinised. A page of
false-positive verdicts with no fixes is a claim about the tool, and it should
be read as one.
