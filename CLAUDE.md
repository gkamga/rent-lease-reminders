# Rent & Lease Reminder Manager — Claude Code instructions

Owner-operated Google Apps Script web application for one landlord (~50 tenants), backed by the landlord's private Google Sheets workbook. It prepares and (only when separately authorized) delivers rent, overdue and lease-renewal reminders under financial, reconciliation, consent and delivery gates. There is no application server, external database, always-on worker, or AI component.

Read this file first, then load the skill for the domain you are changing:

- `.claude/skills/apps-script-engineering/SKILL.md` — Apps Script V8, storage, locks, RPC, configuration, local tests, deployment.
- `.claude/skills/notification-engineering/SKILL.md` — scheduling, financial gates, consent, providers, idempotency, evidence.
- `.claude/skills/inc-workflow/SKILL.md` — the default workflow for an authorized increment.

Use the read-only `financial-integrity-reviewer` subagent for material ledger, fee, reconciliation or notification-eligibility changes. It reviews; it does not edit files or authorize work.

## Architecture

| Area | Location | Responsibility |
|---|---|---|
| RPC entry points | `src/Code.gs` | `doGet` and owner-gated `google.script.run` functions; thin wrappers over private services. |
| Business logic | `src/services/` | Pure ledger math (`LedgerMath.gs`), ledger writes (`RentLedger.gs`), storage, schema, import/backup, tenants/leases, late fees, reconciliation, dashboard. |
| Notifications | `src/notifications/` | Calendar/date rules, settings, templates, pure eligibility decisions, idempotency, dry-run dispatcher, email gate/planner/dispatcher, SMS gate/planner/dispatcher/status sync/consent, private trigger installer. |
| Security/config | `src/security/Auth.gs`, `src/config/Config.gs` | Owner identity gate and fail-closed Script Property parsing. |
| UI | `src/ui/Index.html` | HTML Service single-page interface; server is authoritative. |
| Manifest | `src/appsscript.json` | V8 runtime, owner-only web app, minimal OAuth scopes. |
| Tests | `tests/` | Node `node --test` suites with a fake Apps Script runtime, Python fixture/security tests. |
| Fixtures | `test-data/` | Canonical synthetic CSVs, data dictionary, pinned integrity hashes. |

## Authoritative documentation

Do not restate these documents; read the relevant one and reference it.

| Topic | Document |
|---|---|
| Current implementation status, commands, operating constraints | `README.md` (top section and security section) |
| Product requirements, business rules, acceptance tests | `docs/01-PRD.md` |
| Architecture, data model, notification engine, security model | `docs/02-ARCHITECTURE.md` |
| Increment build order and gates | `docs/03-IMPLEMENTATION-PLAN.md` |
| Script Properties, modes, secrets inventory | `docs/CONFIGURATION.md` |
| Owner deployment and access checks | `docs/DEPLOYMENT.md` |
| PRE-01–PRE-10 readiness | `docs/READINESS-CHECKLIST.md` |
| Per-increment evidence | `docs/INC-00-REPORT.md` … `docs/INC-07-REPORT.md`, `docs/INC-08-STEP1-REPORT.md`, `docs/INC-08-PHASE2-REPORT.md` |
| Implementation plans (not evidence of implemented behavior) | `docs/INC-05-PLAN.md`, `docs/INC-06-PLAN.md`, `docs/INC-07-PLAN.md`, `docs/INC-08-PLAN.md` |
| Explicit proposal, not authorization | `docs/INC-08-STEP2-PROPOSAL.md` |
| Fixture rules and schema | `test-data/README.md`, `test-data/DATA-DICTIONARY.md`, `test-data/fixture-integrity.json` |

When documents disagree about what is implemented, the latest accepted report plus `README.md` wins. A plan or proposal is never proof that functionality exists.

## Development and validation commands

```bash
npm ci --ignore-scripts     # locked development dependencies only
npm run prepare             # install the local pre-commit security guard
npm run lint                # ESLint + Python AST syntax check
npm test                    # Node tests + Python unit tests
npm run validate:data       # synthetic fixture validation (read-only)
npm run security:scan       # secrets, contact PII, private paths, fixture integrity
npm run check               # all local gates; run before declaring work complete
python3 scripts/security_scan.py --staged   # exact index content, including force-added files
```

`npm run clasp:dev` and `npm run clasp:prod` are deployment tooling, not validation. Do not run `clasp push`, `clasp deploy`, `clasp run`, or any production RPC without explicit owner authorization in the current task.

## Critical financial and storage invariants

- **Integer cents only.** Never use floating-point dollars for money. Parse with `parsePositiveCents_`/`parseNonNegativeCents_`; the ledger ceiling is `LEDGER_MAX_AMOUNT_CENTS_`. Percent fees round half-up to integer cents.
- **Rent periods are literal `YYYY-MM` strings.** Calendar math uses `addMonthsToPeriod_`, `lastDayOfPeriod_`, `dueDateForPeriod_`; never fixed day counts.
- **Stable unique keys:** rent charge `lease_id|YYYY-MM|RENT`; late fee `lease_id|YYYY-MM|policy_id|LATE_FEE`. Generate opaque IDs; never use row position as identity.
- **Append/reverse; never delete financial history.** Payments are corrected by audited reversal/replacement. Allocations are explicit, charge-scoped and tenant-scoped, and may not exceed the payment or the charge's remaining capacity. Excess is unapplied credit, not a negative charge. `ADJUSTMENT` credit charges cannot receive money.
- **Unreconciled money is not paid money.** Only `RECONCILED` payment allocations reduce balances or satisfy late-fee deadlines. Prior-period balances, fees and other leases never offset the period being evaluated.
- **Every financial mutation is lock-protected.** Use `withLock_`; read state, validate, write and append audit under the same script lock. `withLock_` flushes spreadsheet writes before releasing. Never make a provider/network call while holding the lock.
- **Readiness is invalidated by change.** `markPeriodReady_` refuses while unreconciled payments, active dispute holds, or `PROPOSED` late fees remain. Any later financial mutation for the period invalidates `READY` until reviewed again.
- **Late fees are reviewed, not auto-posted.** `PROPOSED → POSTED` requires explicit owner approval and a verified active per-lease policy. Waiver and adjustment apply only to `PROPOSED` fees and require a reason. `FEE_AUTO_POST_ENABLED` must remain false.
- **Storage is not a relational database.** Enforce uniqueness/idempotency in the service layer, fail closed on header/schema mismatch, and keep an audit row for every mutation. Date-only and text columns are normalized and written with text formats so Sheets cannot reinterpret them; RPC results pass through `jsonSafeRow_`.

## Google Apps Script conventions

- Public RPC functions live in `src/Code.gs` and must call `requireOwner_()` directly or through the private service function they wrap. Never expose generic sheet read/write, arbitrary ranges, or provider calls.
- Helpers end with a trailing underscore (`helper_`). Apps Script makes them private: they are absent from `google.script.run` and the editor's Run menu. A new helper without `_` becomes an RPC endpoint — treat that as a security defect.
- `requireOwner_()` requires active user **and** effective user to equal `ADMIN_EMAIL`. `requireScheduledOwner_()` is for time-driven triggers only and must never be reachable from a web RPC.
- Keep pure business logic free of Apps Script globals so Node tests can execute it directly. Tests load `.gs` files through the explicit source list in `tests/helpers/apps-script.mjs`.
- New top-level globals must be added to the exhaustive global inventory in `eslint.config.mjs`; otherwise `npm run lint` fails with `no-undef`.
- `doGet` is the only web entry point. Do not add `doPost`, a public webhook, anonymous access, or a secret-in-URL workaround. Do not add `UrlFetchApp` or provider scopes unless the increment is explicitly authorized.
- Script Properties are the only runtime configuration mechanism (`docs/CONFIGURATION.md`). There is no `.env` loader. Parse and validate through `Config.gs`; missing, empty, malformed or contradictory values fail closed.
- The only application module allowed to reference `ScriptApp` is `src/notifications/TriggerInstaller.gs`. Its entry points are private and owner-gated; no trigger is installed by deployment, startup, page load or web RPC.

## Owner authorization and production safety

- Deploy only as the configured owner, execute as owner, access **only myself**. Never broaden web-app access to work around an identity error.
- The repository state is disabled by default: email and SMS delivery modes `DISABLED`, live flags false, dry run true, kill switches safe, no production trigger, no production deployment.
- Modes are enforced by exact matrices in `Config.gs`, `EmailSettings.gs` and `SmsSettings.gs`: `TEST` is DEV-only, `LIVE` is PROD-only, and every mode requires exact flag consistency. A conflict between Script Properties and the workbook `Settings` tab fails closed.
- Never enable live email/SMS, install a trigger, push code, create a deployment, call a production RPC, or modify a production workbook or Script Properties without explicit authorization for that specific action in the current task. Prior approval does not carry over.
- Protect `src/appsscript.json` scopes. Adding an OAuth scope requires owner consent and is a separate authorization; never add Gmail, Drive-wide, URL Fetch, or API-execution scopes as a convenience.
- A production-safety hook blocks known dangerous Bash operations. It is defense in depth, not a substitute for these rules or for owner review.

## Synthetic-data and security rules

- Work only with synthetic fixtures unless the owner explicitly provides redacted data. Use `.test`/`.invalid`/`.example` email domains and `555-01xx` phone numbers.
- Never commit real tenant names, addresses, emails, phone numbers, balances, workbook IDs, project IDs, credentials, exports, or backups. Keep real records outside the checkout.
- `scripts/security_scan.py` scans tracked and non-ignored untracked files for secrets, non-synthetic contact data, private paths, oversized binaries and fixture-hash changes. The pre-commit hook scans the index. Do not bypass it with `--no-verify`, and never refresh fixture hashes to hide a failure. Baseline fixture changes require separate review.
- Use short (7-character) commit SHAs in tracked documents. Longer opaque tokens can trip the entropy scan.
- Do not add dependencies, test frameworks, MCP servers, plugins, or duplicate test infrastructure. ESLint, `node --test` and Python's standard library are the established toolchain.

## Implementation and validation expectations

- Reuse existing abstractions: `withLock_`, storage row helpers, `LedgerMath.gs`, `Eligibility.gs`, `Idempotency.gs`, mode/settings parsers, and the existing fakes in `tests/helpers/`.
- Add focused success, failure and boundary tests beside the existing suites. Preserve the regression oracles: 300/300 fixture channel decisions, 3/3 aggregate run rows, and 194/194 financial balances.
- Run targeted tests while implementing, then `npm run check` before completion. Report exact Node and Python test counts from the actual run.
- Do not claim live verification, deployment, provider delivery or activation unless it actually happened. Local fake-runtime tests are not Google-hosted verification.
- Keep changes within the authorized increment. Do not mix unrelated refactors, documentation, or infrastructure into the change.

## Current authorization boundaries

Accepted and merged: INC-00 through INC-07 and INC-08, including the SMS configuration gate, the owner/bulk SMS authorization control, the isolated transport-injected Twilio adapter, the SMS planner, dispatcher, provider status sync, opt-out suppression, the dual-channel scheduled dispatch path, and the Phase 2 hardening (financial/lease/import integrity, tenant audit redaction, SMS balance/registration LIVE gates, deduplicated owner alerts and owner-recorded inbound STOP reconciliation). Evidence: `docs/INC-08-PHASE2-REPORT.md` and the INC-08 reports.

Delivery remains disabled end-to-end: `EMAIL_SEND_MODE` and `SMS_SEND_MODE` are `DISABLED`, the SMS kill switch defaults ON, `src/appsscript.json` carries no `script.external_request` scope (so the adapter's real transport cannot run), and no production trigger or deployment exists.

Not authorized: any live email or SMS send, any provider call in a live path, adding the `script.external_request` (URL Fetch) scope, any production resource access, any deployment or trigger installation, and any automatic fee posting. Remaining SMS provider activation — Twilio Messaging Service approval, A2P/10DLC registration, tenant onboarding and consent attestation, controlled DEV activation and production scheduling — requires a new explicit owner authorization. `docs/INC-08-STEP2-PROPOSAL.md` is a proposal only.

Treat implemented behavior as the baseline and proposals as unapproved designs. Confirm the current state in `README.md`, `docs/CONFIGURATION.md`, and the latest accepted report before changing behavior. If a task crosses an authorization boundary, stop and ask the owner.

## Engineering-enablement files

This configuration is development tooling only: `CLAUDE.md`, `.claude/settings.json`, the three project skills, the read-only `financial-integrity-reviewer` agent, and the production-safety hook. Do not treat these files as application logic or add application behavior to them.
