# MVP Implementation Plan and Build-Agent Backlog

**Product:** Rent & Lease Reminder Manager  
**Plan version:** 1.0 · **Date:** 2026-11-19  
**Scope:** One landlord, approximately 50 tenants, existing Google Sheets workbook  
**Inputs:** [`01-PRD.md`](01-PRD.md) and [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md)

> **Delivery status (2026-12-02).** INC-00 through INC-11 are merged to `main`; INC-09, INC-10 and INC-11 are formally accepted (INC-11: owner acceptance 2026-12-01, PR #29, merge `b3419dc`). INC-12 (FR-05 Ledger, FR-07 Notifications reporting, audit integrity/recovery, import batch tracking, targeted record writes, historical-basis labels and the late-fee explanation correction) is implemented on branch `inc-12-ledger-notifications` with its 2026-12-02 focused acceptance corrections; the authorized PR #30 merge is pending. Evidence is in [`INC-12-REPORT.md`](INC-12-REPORT.md). INC-13 remains unauthorized. Production delivery stays disabled.

## 1. Delivery approach

Deliver **small, verifiable increments**. Each increment produces working code, focused tests, setup notes and a short evidence report. Do **not** attempt all features in one coding-agent task. Keep production sending disabled until the migration, ledger, reconciliation, consent and message-deduplication gates pass.

**Recommended order:**

1. Validate source spreadsheet, policies, and messaging eligibility.
2. Create protected data foundation and owner-only app.
3. Complete accurate ledger and reconciliation before any automated overdue messaging.
4. Implement notices with preview/dry-run first, then email and SMS in test mode.
5. Pilot with synthetic data, obtain landlord approval, then deploy and monitor one live cycle.

**Assumed implementation tooling:** JavaScript/Apps Script, `clasp`, GitHub/Git, Node.js test runner (e.g., Vitest) for pure business logic, Google Sheet and Apps Script projects for DEV and PROD. Avoid introducing a framework solely for the MVP.

## 2. Non-code prerequisites / approval gates

The following inputs are **required from the landlord or operator**. Missing inputs must stop the corresponding feature rather than be guessed by the developer or AI coding agent.

| ID | Needed item | Used for | Safe fallback |
|---|---|---|---|
| PRE-01 | Copy of current Sheet with column definitions and example rows (redact PII for development) | Data mapping/migration | Build schema against synthetic example only; do not migrate production. |
| PRE-02 | Current tenant roster: property/unit, active status, email, phone, lease ID/term | Recipients and rent/renewal schedules | Flag missing record; do not send. |
| PRE-03 | Monthly rent, due day, signed lease start/end for each tenant | Charges and renewal dates | Flag missing lease/rent; do not assume. |
| PRE-04 | Late-fee rules per relevant lease/jurisdiction (fixed/%/grace/cap) and approved wording | Fees and overdue SMS/email | Disable fee posting and fee-inclusive overdue notices. |
| PRE-05 | Landlord-defined payment confirmation/reconciliation procedure | READY gate | Keep overdue sends disabled. |
| PRE-06 | Email sending account, display name and reply-to/contact instructions | Emails and alerts | Test-mode only. |
| PRE-07 | Twilio account, registered US messaging number/campaign and authorized SMS opt-in/opt-out process | Production SMS | Keep SMS disabled; email-only if appropriate. |
| PRE-08 | Property's time zone and agreed sending-hour window | Scheduler | Do not enable live schedule without confirmation. |
| PRE-09 | Landlord's approval of all templates; escalation and manual retry policy | Message content | Preview/test mode only. |
| PRE-10 | Backup Drive folder and ownership/access policy | Data recovery | Do not cut over existing Sheet. |

**Account / external setup checklist:**

- [ ] Google account that will permanently own the Sheet, Apps Script deployment, trigger and backup folder.
- [ ] Google Sheet ID, test workbook ID, desired `Unpaid Rent` tab name, and documented original column mapping.
- [ ] Apps Script project created; owner-only web deployment selected; minimum required OAuth scopes checked.
- [ ] Git repository with no real tenant PII, secrets, OAuth token caches or production `.clasp.json` credentials committed.
- [ ] `clasp` configured for separate DEV/PROD project IDs; deployment controlled by the owner.
- [ ] Twilio business/account registration and 10DLC campaign approval completed, if SMS to US numbers will be used.
- [ ] Script properties populated in PROD with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (or suitable key credential), `TWILIO_MESSAGING_SERVICE_SID`/approved `TWILIO_FROM`, `ADMIN_EMAIL`, and `SHEET_ID`; **no credentials in Sheet tabs**.
- [ ] Gmail/MailApp quotas checked, including maximum messages on an overlapping reminder day; optionally adopt one-user Workspace if consumer quota is too restrictive.
- [ ] Approved contact methods, privacy/retention policies, sample SMS STOP handling and legal/lease compliance review documented.

## 3. Increments and dependencies

**Definition of done for every increment:** code committed; focused unit tests pass; no secrets/PII in repo; error cases covered; README/setup updated; developer produces a verification report (files changed, checks run, results, known limitations). Any claim of production readiness must be backed by DEV/test results and the relevant acceptance test.

### Phase A — Foundation and data

#### INC-00 — Repo scaffolding and risk-gate record

**Depends on:** Nothing. **Implements:** Developer workflow and PRE tracking.

**Build tasks**

- Create repository layout from architecture, Node test configuration, `clasp` example config and `.gitignore`.
- Create `README.md` with run/test/deploy commands, DEV vs PROD separation, known quota constraints.
- Add environment variable/secret inventory with placeholders only and a `docs/READINESS-CHECKLIST.md` for PRE-01 through PRE-10.
- Stub `Code.gs`, owner-only landing page and health/version display; no tenant data yet.

**Tests / exit gate:** Local test runner works; repository secret scan clean; deployment settings documented; anonymous or non-owner access cannot expose tenant data (verified before production).

**Deliverable:** Versioned skeleton that can deploy safely to DEV.

#### INC-01 — Schema, import preview, backup and audit foundation

**Depends on:** INC-00 and sample existing Sheet. **Implements:** FR-17, FR-18, AT-13.

**Build tasks**

- Define schema version and exact headers, stable ID generation, required-field validation and `LockService`-protected storage helpers.
- Create structured tabs (`Tenants`, `Leases`, `Charges`, `Payments`, `Allocations`, `FeePolicies`, `Reconciliation`, `Holds`, `Templates`, `SendLog`, `RunLog`, `AuditLog`, `Settings`) without destroying the current `Unpaid Rent` tab.
- Implement pre-migration workbook backup, dry-run mapper, duplicate detection and reconciliation report.
- Support historical outstanding balances as explicit `OPENING_BALANCE` entries when transaction history is unavailable.
- Add read-only balance projection/update to existing `Unpaid Rent` tab only **after** landlord approves migration map.

**Tests / exit gate:** Import round-trip on synthetic data; duplicate IDs blocked; source balance totals match migrated records; restore of test workbook succeeds; no automatic overwrite of unapproved source.

**Deliverable:** Auditable test workbook and migration report with discrepancies listed.

#### INC-02 — Tenant/lease UI and access control

**Depends on:** INC-01. **Implements:** FR-01–03, AT-14.

**Build tasks**

- Deploy owner-only web UI with tenant list/create/edit/deactivate and E.164 phone validation.
- Add lease term create/edit, due day, monthly rent, end date, renewal status, replacement signed term and history.
- Enforce server-side admin identity, allowed fields, version conflict detection, input escaping and audit logging.
- Show incomplete lease/contact fields and suppress invalid recipients instead of guessing them.

**Tests / exit gate:** Unauthorized access denied; saved data reflected in workbook; malformed rent/date/contact rejected; historic lease not silently mutated during renewal.

**Deliverable:** Landlord can manage all 50 tenants and leases through the web interface.

### Phase B — Rent balance correctness

#### INC-03 — Charges, payment entry, allocation and corrections

**Depends on:** INC-02. **Implements:** FR-04–07, AT-02, AT-03, AT-08.

**Build tasks**

- Generate unique monthly rent charges for active leases, including next-month charges before upcoming reminders; preserve historical amounts.
- Add payment form with amount, date, reference, tenant, one or more explicit charge allocations, and an initially `UNRECONCILED` state.
- Allow landlord to mark cleared/reconciled; only reconciled allocations reduce notice-eligible unpaid amounts.
- Add audited reverse/replace payment path and unapplied credit display.
- Calculate rent, fees, prior balances and credits in integer cents; add `Unpaid Rent` derived projection and discrepancy detector.
- Invalidate affected monthly readiness when charge/payment/adjustment changes.

**Tests / exit gate:** Multiple partials; exact $1,500/$1,100/$400 example; over-allocation rejected; refunded/reversed payment recalculates; historical debt separate from current month; duplicate rent charge prevented.

**Deliverable:** Verified ledger that supports partial payments and outstanding balances without messaging.

#### INC-04 — Late-fee policy, holds and reconciliation

**Depends on:** INC-03 and PRE-04/PRE-05 landlord policy approvals. **Implements:** FR-08–09, AT-04–07.

> **Status: implemented (local).** Confirmed policy — fixed $150, due 1st, grace through the 5th, eligibility 6th — encoded in `src/services/LateFee.gs` and `src/services/Reconciliation.gs`; fee candidates are reviewed and approved/waived/adjusted, duplicate posting is prevented, and the `OPEN/READY` gate refuses READY while unresolved payments, holds, or pending fee reviews exist. Live DEV verification remains pending owner authorization. See [`INC-04-REPORT.md`](INC-04-REPORT.md).

**Build tasks**

- Configure lease-scoped fixed/percent fee rules, grace date, eligible base, one-time policy key and effective period.
- Implement fee preview/candidate queue; default requires landlord approval to post. Allow waiver or adjustment with reason and actor.
- Build period-level `OPEN/READY` reconciliation control and tenant/period dispute holds.
- Disallow READY while unresolved payment, disputed fee or mandatory fee-review item would make overdue notices materially inaccurate.
- Reopen or invalidate READY on relevant later change; provide list of accounts excluded with reasons.

**Tests / exit gate:** Correct fee timing independent of sixth; duplicate policy key cannot post twice; waived fee no longer due; unresolved payment blocks send; period or tenant hold suppresses only intended notices.

**Deliverable:** Financial readiness gate signed off by landlord using representative real-world examples (with PII removed from test evidence).

#### INC-05 — Dashboard and operator review screens

**Depends on:** INC-04. **Implements:** FR-18, dashboard requirement.

**Build tasks**

- Dashboard KPIs: rent charged, reconciled payments, current unpaid rent, approved unpaid fees, old debt, tenants with balances, expiring leases and latest job outcome.
- Search/filter balances by period, tenant and unpaid/partial status. Clearly distinguish current period and previous debt.
- Provide payment audit history, account holds, month readiness badge and alert/exception queue.
- Verify mobile-sized layout and keyboard access.

**Tests / exit gate:** Totals equal ledger, not manually entered dashboard values; zero/negative or future-dated scenarios displayed correctly; test with 50+ synthetic tenants.

**Deliverable:** User can operate the financial workflow entirely from web app.

### Phase C — Notifications

#### INC-06 — Scheduling, eligibility, templates, dry run and send reservation

**Depends on:** INC-04 and INC-05. **Implements:** FR-10–13, FR-15, AT-01, AT-09–11 (logic only).

**Status (2026-11-22):** Implemented in **DRY_RUN** mode and read-only live-verified; see [`INC-06-REPORT.md`](INC-06-REPORT.md). The decision engine, templates, idempotency and reservation primitives exist, but no provider adapter is wired and no message can be sent. The I6-09 private, owner-gated trigger installer is implemented and automated-tested; a real trigger invocation is **BLOCKED** because the existing project has no GCP association and `clasp run` is unavailable, and no trigger is installed. INC-07 has not started.

**Build tasks**

- Implement pure date functions for month-end-minus-five, sixth and two-calendar-month renewal offset, including leap year/EOM clamp.
- Create eligibility engine for upcoming, overdue and renewal workflows using fresh ledger/reconciliation/holds/consent.
- Implement landlord-approved versioned channel templates and per-recipient preview with amount breakdown.
- Create `SendLog` event keys, `RESERVED/SUBMITTING/ACCEPTED/FAILED/UNKNOWN_REVIEW` states and locked reservation/finalization operations.
- Daily trigger dispatcher initially in **DRY_RUN** mode; generate full recipient/hold preview and log job status without contacting providers.
- Block live sending if mandatory fees are pending review, current-month reconciliation is not READY, or selected contacts/policies are invalid.

**Tests / exit gate:** Dates for 28/29/30/31 days; multiple simultaneous due workflows; duplicate event key reservation is idempotent; no send for fully paid/held/unready tenant; random duplicate job invocation causes no extra planned message.

**Deliverable:** Demonstrable dry-run report for all three workflows and documented send/no-send reasons.

#### INC-07 — Email sender, alerts and error handling

**Depends on:** INC-06; PRE-06 and PRE-09. **Implements:** FR-13–16, AT-10, AT-12, AT-15 (email).

**Build tasks**

- Add `MailApp` adapter and approved email templates, sender identity/reply instructions.
- Implement test-send mode to landlord-approved test address, which uses a separate namespace and never marks production event sent.
- Preflight available daily recipient quota; if insufficient, log and alert rather than sending an uncontrolled partial batch.
- Track accepted-by-service vs unknown/rejected; produce per-run summary and landlord alerts for held/failed/unknown events.
- Implement manual retry approval with previous-state visibility; no blind replay after timeout.

**Tests / exit gate:** Fake mail adapter tests, real test-mail confirmation by owner, quota-failure simulation, interrupted-run simulation, no duplicate accepted email events.

**Deliverable:** Email channel ready for controlled pilot; SMS feature remains off.

#### INC-08 — Twilio SMS, consent and operational controls

**Depends on:** INC-07; PRE-07 and PRE-09. **Implements:** FR-13–16, AT-11–12, AT-15 (SMS).

**Build tasks**

- Add Twilio API adapter via `UrlFetchApp` with secrets in Script Properties and a registered Messaging Service/number.
- Validate E.164 numbers, opt-in, opt-out, tenant channel preferences, destination and permitted SMS templates.
- Persist message SID and exact provider response type; distinguish accepted/sent/delivered/failed/unknown.
- Wire local opt-out flags and documented process for handling Twilio STOP events; do **not** claim inbound SMS is automatically processed.
- Test failure codes, API timeout and ambiguous response paths; unknown messages require human review before retry.
- Optional P1 after launch: asynchronous status polling by Twilio SID for delivered/undelivered outcomes.

**Tests / exit gate:** Registered sender and policy confirmed; live test only to approved test number; opted-out tenant never contacted; accepted vs delivered not conflated; errors recorded without secret leakage.

**Deliverable:** SMS channel ready for owner-approved live pilot.

#### INC-09 — Renewal operations and notification center

**Depends on:** INC-06–08. **Implements:** FR-12, FR-14, FR-16, AT-09.

**Build tasks**

- Add lease-expiration panel (next 60/90 days), renewal status (pending/interested/declined/renewed) and replacement-term entry.
- Confirm reminders stop after signed renewal/replacement or termination; store immutable send history tied to lease ID.
- Add notification history by tenant/type/channel, provider state, last run, holds, errors, and explicit owner-approved resend action.
- Add combined dashboard alert list for unreconciled rent months and upcoming lease dates.

**Tests / exit gate:** June 30→April 30, August 31→June 30, year boundary, changed lease dates, renewal signed before reminder, duplicate lease reminder re-run, prior send still visible.

**Deliverable:** All three business workflows visible from one dashboard.

### Phase D — Production readiness and pilot

#### INC-10 — End-to-end verification, controlled go-live and handoff

**Depends on:** INC-00–09 and all relevant PRE gates. **Implements:** AT-01–15 and production readiness.

**Build tasks**

- Run full synthetic 50-tenant simulation: 0/full/partial payments, late-fee eligibility, waivers, disputes, prior debt, expired/renewed leases, missing contacts and mixed consent.
- Simulate all notice dates without changing server clocks; verify preview/actual payload parity.
- Inject provider errors, duplicate triggers, timeout after send request, script interruption and quota exhaustion.
- Verify unauthorized-access denial, audit event integrity, initial and recurring backup, restore, rollback and safe shutdown.
- Freeze approved message templates, feature flags, time zone and account ownership.
- Enable PROD email and SMS **only after written landlord acceptance** of fee/consent compliance and a successful test send.
- Check the first real scheduled run and hand over an owner guide with known manual intervention steps.

**Tests / exit gate:** All PRD acceptance tests pass; zero material unexplained balance discrepancy; no unapproved fee or overdue notice; no unauthorized access; no accidental live test contact; recoverable backup.

**Deliverable:** Versioned production deployment, runbook, configuration inventory (without secrets), acceptance record and rollback instructions.

## 4. Traceability: PRD acceptance tests to increments

| Acceptance test | Main implementing increment(s) |
|---|---|
| AT-01 month length | INC-06, INC-10 |
| AT-02 partial-payment math | INC-03, INC-04, INC-10 |
| AT-03 multiple partial payments | INC-03, INC-10 |
| AT-04 unreconciled/disputed hold | INC-04, INC-06, INC-10 |
| AT-05 no overdue for zero balance | INC-03, INC-06, INC-10 |
| AT-06 monthly READY gate | INC-04, INC-06, INC-10 |
| AT-07 fee waiver/duplicate prevention | INC-04, INC-10 |
| AT-08 prior vs current balance | INC-03, INC-05, INC-06, INC-10 |
| AT-09 lease calendar and suppression | INC-02, INC-06, INC-09, INC-10 |
| AT-10 safe retry and unknown results | INC-06–08, INC-10 |
| AT-11 consent/contact suppression | INC-02, INC-06, INC-08, INC-10 |
| AT-12 provider error/alert | INC-07–08, INC-10 |
| AT-13 workbook backup/migration | INC-01, INC-10 |
| AT-14 access denied for non-owner | INC-00, INC-02, INC-10 |
| AT-15 isolated test mode | INC-07–08, INC-10 |

## 5. Code-quality and test strategy

**Unit tests (local, pure JavaScript):**

- Calendar offset/date clamping, leap years, property time zone and year transitions.
- Cents math, payment allocation, credit and reversal, old/current balances, fee uniqueness and grace period.
- Recipient selection for all three workflows, recon readiness, holds, consent and duplicate event keys.
- Template formatting; no undefined placeholders or unapproved fees in output.

**Integration tests (DEV Sheet + fake adapters):**

- Schema creation/migrations, row version conflicts, locked writes, concurrent payment posting, append-only audit.
- Import of sample original-sheet layouts and exact reconciliation against original balances.
- Dispatcher run state, cancellation/error/timeout handling, no-duplicate reservation under repeated runs.

**Controlled live-provider smoke tests:**

- Email send to landlord-owned address; verify recorded provider acceptance, not inbox-delivery assertion.
- SMS send only to approved test handset using registered sender; inspect SID/status and carrier/fee behavior.
- Verify opt-out suppression and alert handling. Do not automate a STOP reply against a real production number without owner/provider approval.

**Security/release checks:**

- Unauthorized access attempt with a different Google account; no data or mutation accessible.
- Secrets not present in Git, Sheet, HTML, client responses or debug logs.
- No real tenant names/phones in automated test fixtures, screenshots, issue trackers or agent handoff reports.
- Daily trigger count exactly one; monthly and renewal dates match configured property timezone.

## 6. Pilot acceptance checklist (must pass before PROD sending)

- [ ] Landlord confirms the final import/mapping of existing unpaid records.
- [ ] Source and migrated balance totals match; exceptions are reconciled and signed off.
- [ ] Landlord demonstrates a full payment, a partial payment, an unpaid charge and a reversal in the UI.
- [ ] Late-fee calculation and approved/waived fee examples match lease policy; no pending mandatory fee approvals.
- [ ] Landlord demonstrates marking a month READY and intentionally blocking a tenant for dispute.
- [ ] 3 workflows show correct date and recipients in dry run; no wrong-period amounts.
- [ ] Reminder templates reviewed for tenant privacy, legal language and contact details.
- [ ] SMS permission/opt-out records and A2P sender status reviewed; absent approval means SMS stays disabled.
- [ ] Actual email and SMS test destinations have been explicitly approved by landlord.
- [ ] Failed/ambiguous send path produces visible review queue and owner alert; no blind retry.
- [ ] Tenant data and script access cannot be obtained using unauthorized Google account.
- [ ] Backup and restore from a protected copy demonstrated.
- [ ] Owner knows how to disable live send feature flags, pause trigger, review logs and restore a previous deployment.

## 7. Operational runbook (minimum)

### Routine landlord actions

- Record each payment with date/reference and allocation; reconcile only after actual payment verification.
- Review unresolved payments/disputes and late-fee candidates before the sixth.
- Mark the relevant month `READY` after reconciliation; review the dashboard's excluded/held tenant list.
- Record new leases and signed renewals promptly; do not rely on a tenant SMS reply as evidence of renewal.
- Review job summary/alerts after each scheduled notification day and correct invalid contacts/opt-outs.

### Incident responses

| Incident | Immediate action | Recovery |
|---|---|---|
| Overdue batch blocked by unreconciled month | Keep automated send held; alert landlord | Landlord reconciles and explicitly authorizes a late/exception run if still appropriate. |
| Twilio timeout after request | Mark `UNKNOWN_REVIEW`; no automatic resend | Check Twilio message logs/SID and delivery state before manual reissue. |
| MailApp limit reached | Stop remaining email submissions, log exceptions | Review quota/reset, evaluate safe manual send; do not duplicate accepted events. |
| Incorrect balance found | Pause overdue sends for affected month/tenant | Correct via audited reversal/adjustment, re-reconcile, approve new snapshot. |
| Lost/invalid Twilio credentials | Disable SMS feature flag and alert owner | Rotate secrets, test approved number, re-enable SMS with signoff. |
| Wrong/duplicate trigger | Disable unexpected triggers and live sending | Audit send keys; reinstall one controlled daily trigger; dry-run again. |
| Spreadsheet damaged | Turn off production sending immediately | Restore protected backup, replay documented approved changes if needed, verify total balances before restarting. |

## 8. Go-live and rollback instructions

**Before cutover:**

1. Store full source Sheet backup in owner-only Drive folder and record backup timestamp.
2. Validate migration discrepancy report; sign off.
3. Deploy versioned PROD code using landlord's Apps Script account; set Script Properties and project time zone.
4. Verify access settings are owner-only; run dry-run and approved test messages.
5. Enable schedule first with `DRY_RUN=true`; verify due-recipient counts and all holds.
6. Turn `DRY_RUN=false` separately for email and SMS after explicit approval; confirm only one trigger exists.

**Rollback:**

1. Set `EMAIL_ENABLED=false`, `SMS_ENABLED=false`, pause the trigger if necessary; never erase `SendLog`/`RunLog`.
2. Re-deploy the last known good script version. Do not automatically repeat messages sent by the interrupted version.
3. If Sheet migration/data error occurs, restore a backed-up workbook to a **new** file and verify totals; only then update configured Sheet ID and resume.
4. Review all `UNKNOWN_REVIEW` and `ACCEPTED` event keys with provider logs before considering any resend.
5. Document incident, manual corrections and owner authorization in audit notes.

## 9. Build-agent handoff contract

For each INC, give the coding agent **only** the PRD, architecture, that increment's tasks, and relevant current repository context. Require the agent to:

1. Summarize files affected and dependencies before editing.
2. Implement **only** the selected increment; do not add AI, payments API, new cloud infrastructure or unapproved features.
3. Write/update tests for success and failure cases; use mocks and synthetic records.
4. Run tests/lint/secret checks and report exact results (not just “works”).
5. Provide migration and rollback notes for changes to structured Sheet headers or financial calculations.
6. Stop for landlord input when fee terms, consent, lease rules or an unmatched source record is ambiguous.
7. Produce a concise handoff report: commit hash/PR, feature list, tests, acceptance evidence, unresolved risks and next INC readiness.

**Mandatory review between phases:** After INC-02 (data/access), INC-04 (ledger and policy), INC-08 (delivery channels), and INC-10 (go-live). Do not merge or deploy on an unsubstantiated agent claim.

## 10. Completion definition

The MVP is complete when the landlord can administer tenant records, partial payments, late fees and lease renewals in a private web UI; the Google Sheet stays accurate; all three scheduled reminders use reconciled/approved data; SMS/email results are auditable; and the production release passed all gates without unauthorized access or unexplained financial discrepancies.

**Deliberately deferred:** Payment collection, automatic bank reconciliation, tenant portal, legal notices, multi-landlord SaaS and AI agents.
