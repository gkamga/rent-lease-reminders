# Rent & Lease Reminder Manager

An owner-operated Google Apps Script web application backed by the landlord's existing Google Sheets workbook, designed for approximately 50 tenants. **INC-00 through INC-12 are implemented and merged to `main`; INC-09, INC-10, INC-11 and INC-12 are formally accepted (INC-09 accepted 2026-11-30; INC-10 accepted 2026-12-01, PR #28, merge `2dda6f4`; INC-11 accepted 2026-12-01, PR #29, merge `b3419dc`, with the owner-authorized protected-fixture baseline; INC-12 accepted 2026-12-02, PR #30, merge `542dbd9`, final `main` `7f293c8`). INC-13 (production hardening: tenant reminder pauses, scheduler/missed-run safety, unresolved-operation suppression, backup/restore integrity, security hardening and operational readiness) is **ACCEPTED** (owner acceptance 2026-12-03; DEV deployment v29 confirmed, schema 1.3; accepted baseline `8c2e94a`, 964 passing tests; annotated tag `inc-13-accepted`); its evidence is in `docs/INC-13-REPORT.md`. Production commissioning Stage 1 is complete, and **Stage 2 is ACCEPTED** (owner acceptance 2026-12-03; DEV deployment v30; 11/11 manual acceptance checks; 990 passing tests; accepted source baseline `8914423`, annotated tag `commissioning-safety-accepted`; schema 1.3 unchanged); both Stage 1 residual safety defects are resolved and accepted. The feature freeze is in effect (`docs/PRODUCTION-COMMISSIONING.md`); production remains **NO-GO**, and delivery remains disabled end-to-end.** The foundation provides an owner-only web dashboard, tenant and lease management, versioned Google Sheets schema with lock-protected storage, synthetic-data import/reconciliation, backup/restore and audit foundations, a verified rent ledger (charges, payments, allocations, corrections, balances), lease-scoped late-fee policies with candidate review/approval/waiver, dispute holds, a period-level `OPEN/READY` reconciliation gate, a read-only operator dashboard, and a dry-run scheduled-reminder decision engine with owner-only preview and recorded evidence. INC-07 adds the mode-gated MailApp adapter, planner, dispatcher, stale-outcome recovery, owner retry/resolve and TEST isolation; its single authorized TEST delivery used the disposable sandbox. INC-08 adds the SMS configuration gate, Twilio adapter, planner, dispatcher, provider status sync, opt-out suppression and a dual-channel scheduled dispatch path. Phase 2 hardening (financial/lease/import integrity, tenant audit privacy, SMS balance/registration gates, deduplicated owner alerts and owner-recorded inbound STOP reconciliation) is reported in `docs/INC-08-PHASE2-REPORT.md`. **No live email, live SMS, production trigger, automatic fee posting or production provider send is enabled.** Email and SMS modes remain `DISABLED`; production fee posting requires verified per-lease authorization. On 2026-11-24 the owner executed one separately authorized Twilio Virtual Phone POC from a disposable project outside the repository (`docs/INC-08-POC-REPORT.md`); provider acceptance is not handset delivery.

**Production commissioning and feature freeze (2026-12-03):** Stage 1 records INC-13 acceptance, the accepted baseline and tag, the feature freeze, the PRE-01–PRE-10 register and the verification of the two remaining safety requirements in `docs/PRODUCTION-COMMISSIONING.md`. Stage 1 found both remaining requirements insufficient (an explicit scheduler activation boundary; cross-record consistency before evidence-based reconciliation). The Stage 2 corrections are **ACCEPTED** (PR #33, merge `33cf10a`; DEV deployment v30; 11/11 manual acceptance checks; 990 passing tests; accepted source baseline `8914423`, annotated tag `commissioning-safety-accepted`): the installer now persists `SCHEDULER_ACTIVATED`/`SCHEDULER_DEACTIVATED` audit evidence and the read side fails closed on unknown, duplicate or inconsistent activation state; reconciliation now treats one operation as one consistency group, refuses evidence-only closure of a split operation, and validates cross-record relationships and financial invariants before clearing suppression. Both Stage 1 residual safety defects are resolved and accepted, and the Stage 1 reference `8c2e94a` and tag `inc-13-accepted` remain immutable. Production remains NO-GO; delivery, triggers and cloud changes remain disabled. PRE-01 now uses the landlord-facing `Rental_Information_Template_v4.xlsx`; the mapping and gaps are in `docs/ONBOARDING-DATA-MAPPING.md` (control record: `docs/PRE-01-DATA-MAPPING.md`).

The approved architecture remains Apps Script HTML Service + Google Sheets, with MailApp and Twilio planned for later increments. There is no application server, external database, AI agent, or additional cloud infrastructure.

**Simplified MVP 1.2 / INC-10 / INC-11:** the owner-facing dashboard shows eight business metrics — active properties, active tenants, **Expected Monthly Rent** (full contractual rent), **Expected Tenant Rent** (tenant contributions), **Recorded Outstanding Rent** (landlord-recorded unpaid rent, excluding late fees), tenants with outstanding rent, vacant units and **leases expiring within 3 months**. Expected values are not confirmed collections; a recorded zero is shown neutrally and never implies that every tenant paid; a month with no records, or with only unreadable records, shows a dash rather than a confirmed zero. Lease-expiration reminders and the dashboard expiration window use three calendar months with month-end clamping. The landlord enters only unpaid rent as a per-tenant, per-month snapshot (integer cents; `$0` records paid in full); no entry means the tenant is not reported late and receives no overdue reminder, and a missing entry is never treated as payment. The 6th-of-month overdue notice uses a positive current-month snapshot plus the lease's configured **Late Fee Amount** (`late_fee_cents`, a single fixed amount; `0` = no late fee); a positive stale or invalid entry holds for review. Upcoming-rent reminders use the lease's **Tenant Rent** (`tenant_rent_cents`); a zero Tenant Rent suppresses the payment demand and an unrecorded Tenant Rent suppresses for verification. **Total Rent** remains `rent_cents`. Late fees are configured per lease (no policy management); a reminder never posts a fee charge and `FEE_AUTO_POST_ENABLED` stays false. The legacy payment ledger, reconciliation and fee-review modules remain in the codebase, but no longer gate an ordinary overdue reminder. Delivery, triggers and fee posting remain disabled.

**INC-12 — operational visibility and audit integrity:** two dedicated, owner-only, read-only tabs are added. **Ledger** renders the existing `AuditLog` in plain language with date/category/property/tenant/actor/search filters, newest-first sorting, bounded pagination and a filtered CSV export; it excludes internal operation-control rows, labels a recorded property snapshot as recorded and a current lookup as current, and never exposes raw JSON as the primary description. **Notifications** reports the existing `SendLog`/`RunLog` history with evidence-based statuses (email `ACCEPTED` is "Submitted to email service", never "Delivered"; SMS provider acceptance is "Submitted to provider"; only a genuine `DELIVERED` status is shown as delivered), historical amount snapshots, LIVE/TEST/preview/unknown mode separation, summary counts over the whole filtered scope, and a filtered CSV export. A confirmed submission and the latest delivery outcome are counted separately: `ACCEPTED`, `DELIVERED` and provider-evidenced `UNDELIVERED` are confirmed submissions; `FAILED`/`UNKNOWN_REVIEW` are not; the summary reports delivered, undelivered and awaiting counts separately. Settings → Recent activity remains a small business-only convenience view over the same `AuditLog`. To make partial business/audit write failures detectable and recoverable without a second store, audited mutations append `OPERATION_STARTED` / `OPERATION_COMMITTED` control rows to the existing `AuditLog`; imports are tracked as a batch replacement with per-tab digests (and the append-only `AuditLog` journal is protected from import replacement), and an unresolved operation is surfaced in the Ledger with a bounded, owner-authorized reconcile action that completes a missing audit or marks a no-op, never overwrites a later change and never fabricates a financial event. Ordinary record updates use targeted row writes; whole-tab replacement is limited to imports, explicit backup restore and one-time additive migration. The late-fee candidate explanation distinguishes total contractual unpaid rent from the provable tenant contribution for subsidized leases. No schema column, Script Property, dependency, scope, trigger or delivery mode changes; `FEE_AUTO_POST_ENABLED` remains false. Evidence: `docs/INC-12-REPORT.md`.

**INC-13 — production hardening:** tenant reminder pauses (required reason, optional resume date, automatic resumption, dispatch-time revalidation, Ledger evidence). Scheduler runs are classified as completed, failed, partial, unknown, running or intentionally disabled, with bounded missed-run detection (31 days) and a read-only owner review that recomputes current eligibility and prior submission evidence; the assessment starts at the first recorded scheduled (non-preview) run, preview rows never count as scheduled completion, and nothing is replayed automatically. Unresolved INC-12 operations suppress notifications for the affected tenants, or fail closed for the whole run when their scope cannot be established; acknowledgement alone does not restore eligibility. Reconciliation evidence restores it only when the affected records are verifiable (every write matches its before- or after-state); a conflicting, unreadable or missing-audit operation cannot be cleared by an owner note. Backup creation, verification, failure and missing-audit recovery now persist truthfully, and restore preserves `AuditLog`, `SendLog` and `RunLog` and keeps newer business changes. Settings adds a read-only data readiness check; tenant/lease/dashboard actions use data attributes instead of inline handlers. Schema `1.3` adds three additive `Tenants` pause columns. No new Script Property, OAuth scope, dependency, trigger or delivery mode; `FEE_AUTO_POST_ENABLED` remains false. Evidence: `docs/INC-13-REPORT.md`. (Stage 2, below, replaces the inferred activation boundary and the evidence-only PARTIAL reconciliation described in this paragraph.)

**PRE-01 restriction:** Onboarding now uses the landlord-facing `Rental_Information_Template_v4.xlsx`; the field mapping, deterministic transformations, validation gates and remaining gaps are in `docs/ONBOARDING-DATA-MAPPING.md`. The completed template has not been supplied, no real data has been imported, and production migration readiness is not claimed.

**Tenant reminder pauses (INC-13):** the application now supports a tenant-level pause with a required reason and an optional resume date, applied to email and SMS across all three workflows and revalidated immediately before dispatch. The original intake's `T-007`/`T-016` pause preferences are preserved as the intended synthetic scenarios; the protected fixtures are unchanged, so those rows are not pre-paused in the baseline and require no fixture change. The live pause is entered through the tenant detail view and recorded in the Ledger. Generic tenant edits never clear a pause, and resuming does not change consent, opt-out or an independent financial hold.

## Documentation

- [PRD](docs/01-PRD.md), [architecture](docs/02-ARCHITECTURE.md), and [implementation plan](docs/03-IMPLEMENTATION-PLAN.md)
- [Fixture instructions](test-data/README.md), [data dictionary](test-data/DATA-DICTIONARY.md), and [scenarios](test-data/TestScenarios.json)
- [Configuration and secret inventory](docs/CONFIGURATION.md)
- [Deployment and access verification](docs/DEPLOYMENT.md)
- [PRE-01–PRE-10 readiness checklist](docs/READINESS-CHECKLIST.md)
- [Production commissioning](docs/PRODUCTION-COMMISSIONING.md), [PRE-01 control record](docs/PRE-01-DATA-MAPPING.md) and [onboarding data mapping](docs/ONBOARDING-DATA-MAPPING.md)
- [Operator procedures](docs/OPERATIONS.md) and [INC-13 report](docs/INC-13-REPORT.md)
- [INC-00 verification report](docs/INC-00-REPORT.md)
- [INC-01 verification report](docs/INC-01-REPORT.md)
- [INC-02 verification report](docs/INC-02-REPORT.md)
- [INC-03 verification report](docs/INC-03-REPORT.md)
- [INC-04 verification report](docs/INC-04-REPORT.md)
- [INC-05 implementation plan](docs/INC-05-PLAN.md) and [verification report](docs/INC-05-REPORT.md)
- [INC-06 implementation plan](docs/INC-06-PLAN.md) and [verification report](docs/INC-06-REPORT.md)
- [INC-07 implementation plan](docs/INC-07-PLAN.md) and [implementation report](docs/INC-07-REPORT.md)
- [INC-08 implementation plan](docs/INC-08-PLAN.md), [Step 1 report](docs/INC-08-STEP1-REPORT.md), [Step 2 proposal](docs/INC-08-STEP2-PROPOSAL.md), [Twilio POC procedure](docs/INC-08-TWILIO-POC-TEST-PROCEDURE.md), [POC execution report](docs/INC-08-POC-REPORT.md) and [Phase 2 hardening report](docs/INC-08-PHASE2-REPORT.md)

## Repository layout

```text
src/
  appsscript.json        # V8, owner-only deployment, workbook + identity scopes
  Code.gs               # doGet and owner-gated RPC endpoints
  config/               # Private configuration parser
  security/             # Private owner authorization helper
  ui/                   # HTML Service single-page interface
  services/             # Schema, storage, import/backup, validation, tenant/lease CRUD
  notifications/        # Calendar, settings, templates, eligibility, idempotency, dry-run dispatcher, email adapter/planner/dispatcher/testing
  integrations/         # Reserved
config/                 # DEV/PROD Script Property examples; placeholders only
tests/                  # Node tests, Apps Script fakes, Python tool/security tests
scripts/                # Syntax checks, commit guard, local hook installation
test-data/csv/          # Existing validated canonical synthetic CSVs
.githooks/              # Scan staged content before committing
.github/workflows/     # Validation only; no deployment credentials
docs/                   # Requirements, setup, readiness, verification evidence
```

## Local setup and checks

Use Node.js 24 LTS (`.node-version`), npm, Python 3.10+ (standard library only), and Git. CI uses Python 3.13. Node.js 26 is also supported. All npm dependencies are development tools; Apps Script has no npm runtime dependencies.

```bash
npm ci --ignore-scripts
npm run prepare
npm run check
```

`prepare` installs the pre-commit guard through local Git configuration. For a source archive, initialize Git first, then run `prepare`. Global Git settings are unchanged. CI runs the scan explicitly without hooks.

| Command | Purpose |
|---|---|
| `npm test` | Node foundation and Python fixture/security tests; no Google account or providers |
| `npm run lint` | ESLint for JavaScript/Apps Script and Python AST syntax validation |
| `npm run validate:data` | Existing independent synthetic-data validator |
| `npm run security:scan` | Secrets, contact PII, private exports, and fixture integrity checks |
| `python3 scripts/security_scan.py --staged` | Actual index blobs, including force-added ignored files |
| `npm run check` | All local validation gates |
| `npm audit --audit-level=high` | Current npm advisories; requires network |

Tests use a fake Apps Script runtime and isolated temporary directories. They do not import into Google Sheets, contact providers, or implement all future PRD scenarios. GitHub Actions runs installation, `npm run check`, and the dependency audit on pushes and pull requests without deployment secrets.

## Canonical fixtures

**`test-data/csv/`** is canonical. Both Python tools resolve default paths relative to the script, independently of the working directory.

```bash
python3 test-data/validate_synthetic_data.py
# Optional report outside the baseline:
python3 test-data/validate_synthetic_data.py --report /tmp/rent-lease-validation.json
# Generate an isolated copy, outside ordinary validation:
python3 test-data/generate_synthetic_data.py --output-dir /tmp/rent-lease-fixture
python3 test-data/validate_synthetic_data.py --data-dir /tmp/rent-lease-fixture
```

Validation is read-only by default. Without `--output-dir`, the generator intentionally rewrites colocated CSV/JSON baselines; use an isolated directory for experiments. It does not rebuild the distributed Excel workbook. Tests reproduce all 19 CSVs in temporary storage and compare their bytes with the approved originals. [Integrity hashes](test-data/fixture-integrity.json) also pin the original workbook and JSON evidence. Baseline changes require separate review; never refresh hashes to conceal a failing check.

## DEV and PROD

Use **two distinct Apps Script projects and two private workbooks**. DEV uses synthetic fixtures and mock integrations. Real PROD records stay in Google's private workbook. Populated project configs, Script Property exports, and credentials stay out of Git.

```bash
cp .clasp.json.example .clasp.dev.json
cp .clasp.prod.json.example .clasp.prod.json
# Replace placeholders locally with distinct project IDs.
npm run clasp:dev -- show-file-status
```

Scripts explicitly choose a target via clasp's `--project` option; avoid a shared default `.clasp.json`. Set matching `APP_ENV` and owner `ADMIN_EMAIL` in each project's **Script Properties**, using the `config/` inventories. No `.env` loader or secret upload script exists. `SHEET_ID` is inventoried for INC-01; this foundation does not open a workbook.

After checks, the owner can upload and create a versioned DEV deployment:

```bash
npm run clasp:dev -- push
npm run clasp:dev -- create-deployment --description "INC-00 foundation"
```

First follow [deployment instructions](docs/DEPLOYMENT.md) for login, properties, **execute as owner / access only myself**, and signed-out/second-account checks. PROD targeting uses `npm run clasp:prod -- <command>` with its separate config; production deployment is deferred. No Google project or deployment was created during this implementation.

## Security and operating constraints

- The manifest requests `userinfo.email`, `spreadsheets`, `drive.file`, `script.locale`, `script.scriptapp` (trigger management only) and, for INC-07, `script.send_mail` (email submission only). There is no Gmail mailbox, SMS, URL Fetch, Drive-wide, or API-execution scope. `script.send_mail` was reauthorized and exercised **only** in the disposable sandbox for one authorized TEST message; the accepted DEV project remains unauthorized and no production send exists. Authorization requires the admin to match both active caller and execution identity. Blank caller identity is denied; the effective user alone is insufficient. [Google Session reference](https://developers.google.com/apps-script/reference/base/session)
- Every public RPC entry point calls `requireOwner_()` directly or through its private service function. Helpers end in `_`. Health returns version, environment, status, and disabled delivery flags; no identities, IDs, credentials, or tenant data.
- `.gitignore`, staged-content scanning, pinned fixtures, and CI block credential caches, generated secrets, non-synthetic contact details, and unapproved exports. Keep real records outside the checkout. Automated matching cannot identify every possible personal name; review new prose/assets. Do not bypass hooks with `--no-verify`.
- The application rejects live-delivery/automatic-fee enablement outside the INC-07 mode matrix. Email is confined to `EmailAdapter.gs`; no Gmail mailbox scope exists. No trigger is installed by deployment, startup or page load.
- Quotas vary by account and can change. Published limits include 100 email recipients/day for consumer accounts, 1,500/day for Workspace, and six minutes per execution. Overlapping workflows and alerts matter at 50 tenants; INC-07 preflights the whole batch and sends nothing when quota is insufficient. [Current Google quota table](https://developers.google.com/apps-script/guides/services/quotas)

INC-05 is implemented and live-verified read-only against the synthetic DEV deployment; INC-05 is technically accepted and merged to `main` (merge commit `df5e9c8`). INC-06 is technically accepted and merged to `main` (merge commit `e7f8015`), adding the dry-run notification decision engine and Notifications page. Its acceptance gate reproduces all 300 fixture channel decisions and all three aggregate run rows; 424 Node + 15 Python tests pass; 63/63 read-only live checks passed on a temporary DEV deployment; and an isolated sandbox recorded five dry runs plus one failed-config run while writing only `RunLog`/`AuditLog`, with 194/194 balances unchanged. A concurrency defect that duplicated evidence was found and fixed. No dry-run evidence was written to the baseline DEV workbook (PD-15). The I6-09 private, owner-gated trigger installer is implemented and covered by 24 tests. A real time-driven `dailyDispatcher_` invocation was verified in the isolated sandbox and then cleaned up: it recorded only `RunLog`/`AuditLog`, a repeat returned `already_recorded` with no new rows, `SendLog` stayed at 6 rows, every financial tab was unchanged, and all test triggers were removed. The standard `clasp run`/API path remains unavailable without owner-controlled GCP/OAuth setup, so no production trigger is installed. INC-07 email delivery is implemented with an opt-in fake provider: mode/kill-switch validation, strict contact validation, approved-template checks, a pure planner, reservation/submission/finalization via the adapter, stale-attempt recovery, whole-batch quota preflight, owner retry/resolve, TEST isolation, redacted evidence and a delivery panel. Its local gate passes with 514 Node + 15 Python tests, the 300/300 decision oracle and 194/194 balances unchanged, and it passed isolated read-only live verification. Under a separate one-message owner authorization on 2026-11-23, one `UPCOMING_RENT` TEST email was submitted once in the disposable sandbox (accepted by Google; owner-confirmed inbox receipt); `RunLog` and `AuditLog` each gained one row, `SendLog` and every financial tab were unchanged, and the sandbox was restored to `DISABLED` with the kill switch active. **No second TEST send exists, no TEST or LIVE configuration is active, no production trigger is installed, and no production deployment exists.** INC-07 is technically accepted and merged to `main` (merge commit `f45cf86`); both GitHub CI `validate` checks passed and `npm run check` passes on the merged result. Nothing sends email or SMS; email, SMS, live-send and automatic fee posting remain disabled; PRE-06/PRE-09 remain open for LIVE, and any further TEST send requires new owner authorization. Production scheduling remains an operational prerequisite — the I6-09 owner-gated installer is available but no production trigger is installed, and PRE-08 plus owner-controlled GCP/OAuth setup must be completed before any live schedule. Production fee posting remains gated on owner authorization and verified per-lease fee authorization (PRE-04, D2). INC-01 migration mapping still requires a redacted sample of the current Sheet (PRE-01); synthetic data supports isolated development only.
