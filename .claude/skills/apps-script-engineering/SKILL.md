---
name: apps-script-engineering
description: This skill should be used when the user asks to "change a .gs file", "add an Apps Script RPC", "work with SpreadsheetApp or LockService", "update the workbook schema or storage helpers", "add a Script Property or mode flag", "run clasp", "test Apps Script code locally", or "fix an Apps Script deployment or trigger". It applies this repository's V8 conventions, private-function RPC rules, lock-protected storage, configuration parsing, local fake-runtime tests, quotas and safe deployment practices.
version: 1.0.0
---

# Apps Script Engineering

## Activation criteria

Use this skill when a task touches `src/**/*.gs`, `src/appsscript.json`, `tests/helpers/apps-script.mjs`, `eslint.config.mjs` globals, Script Properties, `clasp` configuration, triggers, or Apps Script execution limits.

Do not use it for notification policy decisions (use `notification-engineering`), for the increment workflow itself (use `inc-workflow`), or for frontend-only HTML/CSS changes that do not alter server contracts.

## Scope and responsibilities

- Keep the web/RPC surface minimal, owner-gated and explicit.
- Keep pure business logic free of Apps Script globals so Node executes it directly.
- Use the existing storage, lock, schema, configuration and date abstractions instead of raw Google services.
- Respect V8/runtime/quotas and fail closed on configuration or schema errors.
- Preserve the deployment model: owner-only web app, private workbook, no public ingress.

## Authoritative references

Read only what the task needs; do not restate these documents in code comments or new docs.

| Topic | Source |
|---|---|
| Architecture and data model | `docs/02-ARCHITECTURE.md` |
| Script Properties and modes | `docs/CONFIGURATION.md` |
| Owner deployment and access checks | `docs/DEPLOYMENT.md` |
| Product rules and acceptance tests | `docs/01-PRD.md` |
| Current implementation status | `README.md` |
| Per-increment evidence | `docs/INC-*-REPORT.md` |
| Fixture/schema rules | `test-data/README.md`, `test-data/DATA-DICTIONARY.md` |
| Google execution model | https://developers.google.com/apps-script/guides/web |
| Installable triggers | https://developers.google.com/apps-script/guides/triggers/installable |
| Quotas | https://developers.google.com/apps-script/guides/services/quotas |

## Implementation workflow

1. **Locate the owning module.** Read the relevant service and its tests before editing. Ledger arithmetic belongs in `services/LedgerMath.gs`; ledger mutations in `services/RentLedger.gs`; storage in `services/Storage.gs`; schema in `services/Schema.gs`; configuration in `src/config/Config.gs`; notification decisions in `notifications/Eligibility.gs`.
2. **Separate pure from host-bound logic.** A function that only transforms inputs and returns data must not reference `SpreadsheetApp`, `PropertiesService`, `Session`, `LockService`, `MailApp`, `UrlFetchApp`, `ScriptApp`, `Logger` or `HtmlService`. Put it in a pure module; call it from a host-bound service.
3. **Expose RPC deliberately.** Add a public function to `src/Code.gs` only when the browser needs it. The public function must call `requireOwner_()` directly or delegate immediately to a private service function that does. Validation and mutation stay private.
4. **Use storage abstractions.** Read with `getRows_`; use `safeGetRows_` only for optional evidence or settings reads because it returns `[]` on error and must not back a required financial decision. Write with `appendRows_`, `setRows_` or `updateRowByKey_`; wrap every read-modify-write in `withLock_`. Never open the workbook directly from a new module; `getWorkbook_` resolves the container-bound sheet or `SHEET_ID`.
5. **Respect column types.** Date-only and text columns are normalized on read and written with text formats through `applyDateOnlyColumnFormats_`/`applyTextColumnFormats_`. Add any new typed column to `services/Schema.gs` so both directions stay consistent. Return RPC data through `jsonSafeRow_` when a Date could remain in an untyped column.
6. **Parse configuration in one place.** Add new Script Properties to `src/config/Config.gs` (or the relevant mode parser), validate exact allowed values, and fail closed. Never read a raw property in a UI or business module when a validated config object exists.
7. **Update the global inventory.** `eslint.config.mjs` enumerates every top-level `.gs` global with `no-undef` enforced. Add new constants and functions there. Add new source files to the `sourceFiles` list in `tests/helpers/apps-script.mjs`.
8. **Test at the right level.** Pure logic gets direct Node tests; host-bound functions get the fake runtime from `tests/helpers/apps-script.mjs`; failure paths get explicit tests. Use temporary directories and synthetic data only.
9. **Validate.** Run the targeted suite during development, then `npm run check`.

## RPC and privacy rules

- Private means a trailing underscore: `saveTenant_`, `parseFoundationConfig_`, `withLock_`. Apps Script hides these from `google.script.run` and the editor Run menu. A helper without `_` is a public endpoint and a security defect.
- `requireOwner_()` requires the active user and effective user to both equal the configured `ADMIN_EMAIL`. `requireScheduledOwner_()` exists only for time-driven triggers and must never be called from a web RPC.
- Return only the fields the UI needs. Never return identities, project/workbook IDs, raw properties, secrets, tenant contact values or full sheet rows to an unauthenticated or unauthorized caller.
- Request parameters confer no authority. The server re-reads state, re-validates ownership and recomputes amounts; a client-supplied balance or range is untrusted.
- Do not add `doPost`, a webhook, an anonymous deployment, `XFrameOptionsMode.ALLOWALL`, or a secret in a URL. `doGet` is the only web entry point.
- Do not add `UrlFetchApp` or an OAuth scope unless the increment expressly authorizes it. The manifest is a security boundary, not a convenience list.

## Storage, locks and schema

- `withLock_` acquires `LockService.getScriptLock()`, runs the callback, flushes spreadsheet writes and releases. It does not validate or write by itself. Keep the critical section small. Never perform a network call, provider request, `Utilities.sleep` loop or UI call while the lock is held.
- `setRows_` replaces all data below the header. Use it only for whole-tab rewrites under a lock. Prefer `appendRows_` for append-only evidence and `updateRowByKey_` for one-key mutations.
- `findRowNumberByKey_` and `updateRowByKey_` locate rows by primary key, not row index. Preserve this: row positions shift.
- Fail closed on header mismatch. `verifyTabHeaders_` reports mismatches; do not silently write into a shifted schema.
- Money is integer cents; periods are `YYYY-MM`; dates are `YYYY-MM-DD`; timestamps are ISO strings. Sheets may return Date objects, so normalize through the schema helpers before comparing.
- IDs are opaque and stable; never derive identity from a row number or a display value.

## Configuration and environments

- DEV and PROD are separate Apps Script projects and separate private workbooks with distinct IDs. `APP_ENV` has no default and is allowlisted. Never point DEV at a production workbook.
- `ADMIN_EMAIL` is the sole owner identity. Placeholders intentionally deny access until the owner substitutes the real value in Google project settings.
- Feature flags match exactly. Missing delivery flags default to disabled; supplied malformed or contradictory values fail closed. `LIVE` is PROD-only and `TEST` is DEV-only.
- Secrets live only in Script Properties (or an approved secret store), never in `Settings`, HTML, logs, fixtures, tests or Git. Configuration and health responses must not echo credentials, SIDs, EINs or phone numbers.
- `SHEET_ID` is required for a standalone script and ignored for a container-bound script. `getWorkbook_` handles both; do not add a second resolution path.

## Local testing infrastructure

- `tests/helpers/apps-script.mjs` loads `.gs` sources into a sandbox with real `PropertiesService`, `Session` and `HtmlService` shims plus throwing proxies for privileged services (`MailApp`, `GmailApp`, `UrlFetchApp`, `SpreadsheetApp`, `ScriptApp`, `DriveApp`). `tests/helpers/email-runtime.mjs` adds `LockService`, `Logger` and the email/workbook fakes. A privileged proxy that is called unexpectedly throws, which proves no live access occurred.
- `tests/helpers/email-runtime.mjs` provides the email-specific fake provider and workbook scenario. Reuse it for notification tests; do not build a parallel fake.
- Tests use `node --test tests/*.test.mjs`. Python tests cover fixture validation and the security scanner.
- Keep deterministic order and explicit synthetic inputs. Do not add dependencies or a second test runner.
- When a new `.gs` file is added, update both the ESLint global inventory and the test source list; otherwise lint or tests fail for the wrong reason.

## Quotas and execution limits

- A single Apps Script execution should finish comfortably inside the documented six-minute limit. Batch reads, avoid per-row `getRange` calls where a bulk read is available, and enforce the existing time budgets for notification runs.
- `MailApp` recipient quotas are finite (documented 100/day for consumer accounts, 1,500/day for Workspace) and can change. Preflight the whole batch and reserve quota for owner alerts.
- `UrlFetchApp`, triggers and lock waits have their own limits. A lock timeout is a refusal, not a reason to retry in a tight loop.
- Quota errors and partial batches must be recorded and surfaced for owner review; never assume a provider call succeeded because no exception was thrown.

## Safe deployment practices

- `npm run clasp:dev` and `npm run clasp:prod` target `.clasp.dev.json` and `.clasp.prod.json` with `rootDir=src`. Never create a shared default `.clasp.json`. Populated clasp files and OAuth caches are ignored and must stay out of Git.
- `clasp push` replaces the target project's source; `clasp deploy`/`create-deployment` publishes a version; `clasp run` executes a remote function. All are production-affecting. Do not run them without explicit authorization for that action.
- `clasp show-file-status`, `list-deployments`, `list-versions` and `status` are read-only and safe for inspection.
- Deployment requires the owner-only dialog settings (execute as owner, access only myself). Verify them in the actual deployment, not only in the manifest.
- Trigger installation is restricted to the private, owner-gated `notifications/TriggerInstaller.gs`; no trigger is created by deployment, startup or a page load. The standard `clasp run` path needs owner-controlled GCP/OAuth setup and is unavailable here.
- After a manifest scope change, the owner must reauthorize in a browser; a bearer token cannot supply consent. Do not deploy a trigger before reauthorization.

## Pitfalls and failure scenarios

- **Accidental RPC:** a new helper named `parseInput` instead of `parseInput_` is callable from the browser. Always use the trailing underscore.
- **Missing gate:** a new public service function that forgets `requireOwner_()` denies nothing. Check every new entry point.
- **Lock held during I/O:** a network or provider call inside `withLock_` blocks all other writers and can time out. Reserve/finalize under lock; call the provider between them.
- **Destructive rewrite:** `setRows_` clears the tab. Use it only for intentional whole-tab replacement.
- **Date coercion:** writing `YYYY-MM-DD` or `YYYY-MM` without text formatting lets Sheets convert it to a Date; later reads return the wrong type and keys stop matching.
- **Float money:** `amount * 100` and `/ 100` introduce binary drift. Use integer cents and explicit parsing.
- **Silent schema drift:** adding a column to a tab without updating `Schema.gs` shifts every later column. Update the schema and tests together.
- **Global inventory miss:** a new global without an ESLint declaration fails `no-undef`; do not disable the rule.
- **Environment leak:** a DEV deployment pointing at PROD, or copied properties, breaks the isolation model. Refuse rather than guess.
- **Quota surprise:** a 50-tenant batch plus alerts plus tests can exceed the daily mail cap. Preflight and hold the remainder.

## Validation commands

```bash
node --test tests/<relevant>.test.mjs   # focused during development
npm run lint
npm test
npm run check
python3 scripts/security_scan.py --staged
```

Report exact test counts from the run. Do not claim Google-hosted execution or deployment from local fake-runtime results.
