---
name: inc-workflow
description: This skill should be used when the user asks to "implement or continue an INC-xx increment", "fix this bug", "add this feature", "make this change", or "finish the remaining work". It provides this repository's lightweight delivery workflow and guides Claude Code to identify the authorized task, inspect only relevant code and tests, implement directly, add focused tests, validate, and report evidence without redundant assessments or planning documents.
version: 1.0.0
---

# Increment Workflow

## Activation criteria

Use this skill for any implementation or corrective task in this repository that changes source, tests, schema, configuration or documentation tied to an increment.

Do not use it for pure questions, code explanation, read-only review, or a task the owner has explicitly limited to analysis. Do not create a plan document or a separate assessment when this skill applies.

## Purpose

Move from an authorized task to a verified change with the minimum necessary inspection and ceremony. The repository already has requirements, plans and evidence. Re-derive less; verify more.

## The workflow

### 1. Identify the authorized task and authoritative requirements

- State the task in one sentence and name the increment or defect it belongs to.
- Read the owner's authorization and the current status in `README.md`, `docs/CONFIGURATION.md`, and the latest accepted report.
- Read the relevant requirements section in `docs/01-PRD.md` or the increment plan/report.
- Separate **accepted requirements** from **proposals and plans**. `docs/INC-08-STEP2-PROPOSAL.md` and unimplemented parts of `docs/INC-08-PLAN.md` are not authorization.
- If the task crosses a boundary (live send, deployment, production access, INC-08 Step 2, automatic fee posting), stop and ask. Do not infer authorization from a previous task.

### 2. Inspect only the relevant implementation and tests

- Start from the owning module and its test file. Use `Grep`/`Glob` for the specific symbols; do not read the whole repository.
- Follow the real call path: public RPC → private service → storage/pure helper. Note the existing validation, lock and audit points.
- Read the existing fake runtime (`tests/helpers/apps-script.mjs`, `tests/helpers/email-runtime.mjs`) only if the change needs Apps Script or provider behavior.
- Identify the authoritative business rule in code and docs. If they disagree, the accepted report and actual code win; raise the discrepancy rather than inventing a rule.
- Skip unrelated modules, historical reports and superseded proposals.

### 3. Implement the authorized functionality directly

- Make the smallest coherent change that satisfies the requirement.
- Match the file's existing style. Pure/service `.gs` modules generally use ES5-style `var` and function declarations; newer modules such as `Code.gs`, `Auth.gs` and `Config.gs` use `const`/`let`. Keep trailing-underscore private helpers, integer cents, `YYYY-MM` periods and fail-closed validation.
- Put pure logic where Node can execute it; keep Apps Script globals at the edges.
- Preserve the owner gate on every public RPC. Preserve lock placement and audit writes.
- Do not add dependencies, a new framework, a new plugin/MCP server, or a parallel test harness.
- Do not mix unrelated refactors or documentation work into the change.

### 4. Reuse existing abstractions

Before writing new code, check for an existing helper:

| Need | Existing abstraction |
|---|---|
| Locking | `withLock_` in `src/services/Storage.gs` |
| Row reads/writes | `getRows_`, `appendRows_`, `setRows_`, `updateRowByKey_` in `src/services/Storage.gs`; `safeGetRows_` in `src/notifications/Dispatcher.gs` for optional/evidence reads only |
| Money parsing/math | `src/services/LedgerMath.gs` |
| Dates/periods | `src/services/DateTime.gs`, `src/services/LedgerMath.gs` |
| Schema and typed columns | `src/services/Schema.gs`; `normalizeRowForWrite_` in `src/services/DateTime.gs`; `jsonSafeRow_` in `src/services/Storage.gs` |
| Owner gate | `requireOwner_`, `requireScheduledOwner_` in `src/security/Auth.gs` |
| Notification decisions | `src/notifications/Eligibility.gs` |
| Event keys/state machine | `src/notifications/Idempotency.gs` |
| Mode/settings parsing | `src/config/Config.gs`, `src/notifications/EmailSettings.gs`, `src/notifications/SmsSettings.gs` |
| Test runtime/fakes | `tests/helpers/apps-script.mjs`, `tests/helpers/email-runtime.mjs` |

If an abstraction is missing, add the smallest reusable helper and test it; do not duplicate logic across callers.

### 5. Add focused success, failure and boundary tests

- Add tests beside the existing suite for the module, not in a new framework.
- Cover at minimum: the happy path, a fail-closed or refusal path, and a boundary (month end/leap year, zero/ceiling cents, empty/duplicate key, mode mismatch, lock/concurrency where relevant).
- Assert behavior, not implementation details. Assert audit/evidence side effects where the requirement depends on them.
- Preserve regression oracles: 300/300 fixture channel decisions, 3/3 aggregate run rows, 194/194 financial balances. If an authorized rule change legitimately alters them, update the oracle in the same change and call it out in the report.
- Update `tests/helpers/apps-script.mjs` and the `eslint.config.mjs` global inventory when adding a `.gs` file or top-level symbol.

### 6. Run targeted validation during implementation

```bash
node --test tests/<relevant>.test.mjs
npm run lint
python3 scripts/security_scan.py --staged   # when staging or touching fixtures/docs
```

Run the narrow test early and often. Fix failures before broadening. Do not disable lint rules or tests to get green.

### 7. Run full regression checks before completion

```bash
npm run check
```

This runs lint, all Node and Python tests, synthetic-data validation and the security scan. If it fails, report the failure and the relevant output; do not claim completion. `npm run check` is local only — it does not deploy or contact a provider.

### 8. Produce a concise evidence-based completion report

Return one report in the conversation (or in the increment report file only if the task explicitly requires one):

1. **Task and authorization** — what was authorized and what was implemented.
2. **Files changed** — paths and a one-line purpose each.
3. **Behavior** — what changed, including refusal/failure behavior.
4. **Tests** — exact Node and Python counts from the actual run, and the targeted tests added.
5. **Regression evidence** — oracle counts, data validation and security scan results.
6. **Authorization boundaries** — what was not done (no deployment, no live send, no production access, no proposal implementation).
7. **Limitations** — anything not verified, any external/live check still required.

Do not include a second planning document, a redundant assessment, or a separate approval request. The owner already authorized the task.

## Branch, commit and scope discipline

- Branch from the accepted baseline (`main`) unless the owner names another base or the change depends on an explicitly identified docs-only branch. Do not rewrite existing branch history or include unrelated application changes.
- Do not push, merge, open a pull request, deploy or send anything without explicit authorization for that action.
- Keep the working tree free of real tenant data, credentials, exports and generated artifacts.
- If an unrelated problem appears, note it; do not fix it in this change unless it blocks the authorized task.

## Pitfalls and failure scenarios

- **Redundant planning:** writing an assessment or plan because the change feels large. Read the existing plan and implement; create a plan only if the owner asks.
- **Scope creep:** refactoring adjacent modules, renaming helpers, or updating unrelated docs. Keep the diff on task.
- **Proposal-as-rule:** implementing INC-08 Step 2 or the Twilio path because a plan describes it. Check the authorization first.
- **Test inflation without assertions:** adding tests that only exercise the happy path or duplicate an existing test. Add the failure and boundary cases.
- **False green:** running only the new test and skipping `npm run check`. Run the full gate.
- **Count drift:** reporting a remembered test count instead of the actual output. Capture the real count.
- **Silent rule change:** modifying eligibility, dates, holds, fee or balance semantics to make a channel or UI work. Reuse the accepted engine.
- **Boundary crossing:** deploying, enabling a mode, installing a trigger or sending a message as a "verification" step. Those require separate authorization.
- **PII or secrets:** using a real contact, workbook ID or credential in a test, fixture or report.

## Validation commands reference

```bash
npm run lint
npm test
npm run validate:data
npm run security:scan
npm run check
```

Stop after the completion report. Do not continue into an unrequested follow-on increment.
