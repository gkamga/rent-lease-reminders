# INC-06 Implementation Plan — Scheduled Reminder Decision Engine (Dry Run)

**Baseline:** accepted `main` at `893e905` (INC-00 through INC-05 technically accepted)  
**Status:** **IMPLEMENTED AND ISOLATED-LIVE VERIFIED — DRY RUN ONLY** (2026-11-22)  
**I6-09 remediation (2026-11-22):** a private, strict-owner-gated `TriggerInstaller.gs` is implemented and automated-tested. A live time-driven `dailyDispatcher_` invocation was verified in the isolated sandbox through a temporary owner-gated runner, then cleaned up (all test triggers removed, runner deleted); no production trigger is installed because the standard `clasp run`/API path remains unavailable without owner-controlled GCP/OAuth setup. See [`INC-06-REPORT.md`](INC-06-REPORT.md) §5.4–§5.7.
**Scope:** one landlord, approximately 50 tenants, existing Google Apps Script + Google Sheets architecture  
**Authoritative inputs:** [`01-PRD.md`](01-PRD.md), [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md), [`03-IMPLEMENTATION-PLAN.md`](03-IMPLEMENTATION-PLAN.md), [`READINESS-CHECKLIST.md`](READINESS-CHECKLIST.md), [`INC-04-REPORT.md`](INC-04-REPORT.md), [`INC-05-REPORT.md`](INC-05-REPORT.md)

> **Stop point.** This document is a plan for review. Do not implement INC-06, install a trigger, enable email/SMS, post a late fee, or deploy to PROD until this plan and the unresolved policy decisions in §18 are approved.

> **Owner approval (2026-11-22).** PD-01 through PD-17 were approved using the recommended defaults, with three amendments: **PD-01** — ordinary upcoming-rent and renewal reminders are not automatically suppressed by financial dispute holds; overdue notices remain subject to the applicable holds and reconciliation gate. **PD-07** — unreconciled payments prevent overdue eligibility through the existing period READY requirement and never reduce rent balances. **PD-12** — a corrected lease end date may create a new reminder event, but any repeated delivery requires owner review. Independent 300-decision oracle validation and isolated DEV scheduling verification were approved. Implementation was authorized **in DRY_RUN mode only**; no email, SMS, production scheduling, automatic fee posting or production deployment was authorized. See [`INC-06-REPORT.md`](INC-06-REPORT.md).

---

## 1. Executive summary

INC-06 builds the deterministic decision engine that answers, for a given property-local date:

- Which of the three approved notice workflows are due?
- Which tenant/lease/channel combinations are eligible?
- Which are suppressed, held, already submitted, or undecidable because data is missing or conflicting?
- What exact amount and rendered message would be used?
- What evidence is recorded without contacting any provider?

The engine is **dry-run only**. It reads the existing ledger and reconciliation services, produces a complete per-recipient decision preview, and records run evidence. It does **not** send email or SMS, install a trigger, post a fee, or change any accepted financial rule.

The synthetic fixture already contains the acceptance oracle for this increment:

| Simulated run date | Workflow | Eligible tenants | Email sends | SMS sends | Total channel sends | Suppressed channel rows |
|---|---|---:|---:|---:|---:|---:|
| 2026-11-20 | `LEASE_RENEWAL` (leases ending 2027-01-20) | 3 | 3 | 2 | 5 | 95 |
| 2026-11-25 | `UPCOMING_RENT` for 2026-12 | 47 | 43 | 42 | 85 | 15 |
| 2026-12-06 | `OVERDUE_RENT` for 2026-12 | 32 | 28 | 29 | 57 | 43 |

Those counts must be reproduced exactly, row for row, against `test-data/csv/ExpectedNotifications.csv` (300 channel-level decisions) and `ExpectedRuns.csv` (3 aggregate rows). This is the primary functional acceptance gate for INC-06.

**What INC-06 will add**

1. Pure calendar/date functions for the three workflow dates, including month-length, leap-year, year-boundary and end-of-month clamp cases.
2. A pure eligibility engine that composes the existing ledger, reconciliation, hold, fee and tenant/lease services.
3. A template selector and safe renderer using the approved placeholder set and the existing `Templates` tab.
4. Deterministic event keys and duplicate classification against existing `SendLog` rows.
5. A dry-run dispatcher with `RunLog` and redacted `AuditLog` evidence.
6. Reservation/finalization primitives and the send-state machine, exercised with in-memory fakes only; no provider adapter.
7. Owner-only preview RPCs and a Notifications page integrated with the existing dashboard.
8. The acceptance/test matrix, external prerequisites and risk record in this document.

**What INC-06 will not add**

- No `MailApp`, `GmailApp`, `UrlFetchApp`, Twilio, SMS, email or provider call in application source.
- No installed time-driven trigger.
- No automatic late-fee generation, approval or posting.
- No change to INC-03/INC-04 balance, fee, hold or reconciliation rules.
- No change to `test-data/` fixtures, expected balances, `Unpaid Rent`, or the 194-balance oracle.
- No production data, credentials, phone numbers or email addresses.
- No new Sheet tab is recommended; the existing `RunLog`, `AuditLog`, `SendLog`, `Templates` and `Settings` tabs are sufficient.

---

## 2. Confirmed baseline and integration points

### 2.1 Existing services INC-06 must reuse

| Concern | Existing implementation | INC-06 use |
|---|---|---|
| Workbook snapshot | `readLedgerSnapshot_()` / `exportAllTabRows_()` in `src/services/RentLedger.gs` and `Storage.gs` | One read per preview; no per-tenant sheet reads |
| Tenant/lease normalization | `buildOutstandingRows_`, `eligibleLeasesForPeriod_`, `leaseCoversRentPeriod_` | Active tenant/lease selection and lease-period coverage |
| Balances | `computePeriodBalances_`, `computePriorBalances_`, `computeUnappliedCreditsByTenant_` | POSTED charges, RECONCILED payments, ACTIVE allocations only |
| Reconciliation | `computeReconciliationBlockers_`, `reconciliationStatusForPeriod_` in `Reconciliation.gs` | Effective READY gate, blocker and excluded-account evidence |
| Holds | `isActiveHold_`, `holdCoversPeriod_`, `buildHolds_` | Period- and lease-scoped suppression |
| Late fees | `leaseFeeVerification_`, `buildLateFeeCandidates_`, `resolveLateFeeAmount_` | Fee authorization and posted-fee balances; never posting |
| Dates | `normalizeDateOnlyValue_`, `parseDateOnlyToUtcMs_`, `localDateString_`, `lastDayOfPeriod_` | Date-only arithmetic and property-local “today” |
| Send history | `SendLog` rows via the snapshot | Duplicate classification and event-key evidence |
| Run history | `RunLog` rows via the snapshot | Dashboard latest-run panel and idempotent dry-run records |
| Owner gate | `requireOwner_()` in `src/security/Auth.gs` | All web RPCs; a separate trigger-safe gate is proposed |
| Dashboard | `getDashboard_()` and `latestRunOutcome_()` in `src/services/Dashboard.gs` | Latest dry-run outcome and notification exceptions |

No financial rule is reimplemented. INC-06 consumes the accepted services and adds only scheduling, eligibility, templating, idempotency and evidence.

### 2.2 Data model

No schema change is required for the recommended design. Existing tabs already carry every needed field:

- `Tenants`: `active`, `email`, `email_allowed`, `phone_e164`, `sms_consent`, `sms_opt_out`.
- `Leases`: `status`, `start_date`, `end_date`, `rent_cents`, `due_day`, `renewal_status`, `superseded_by_lease_id`, `late_fee_policy_id`.
- `Charges`, `Payments`, `Allocations`: authoritative balances.
- `Reconciliation`: stored `OPEN`/`READY` gate and revision.
- `Holds`: active period/lease suppression.
- `Templates`: approved versioned copy per notice type and channel.
- `SendLog`: channel-level event key and status history.
- `RunLog`: one row per run.
- `AuditLog`: append-only evidence.
- `Settings`: nonsecret flags, including `REQUIRE_RECONCILIATION_READY`, `OVERDUE_FEE_ONLY_ENABLED`, `timezone` and `RUN_WINDOW_LOCAL`.

`SCHEMA_VERSION_` stays `1.0` under the recommended design. A dedicated per-event preview tab is a separate policy decision (§18, PD-10); it would require a schema migration and is not proposed for INC-06.

### 2.3 Tooling constraints

- New `.gs` files must be added to `sourceFiles` in `tests/helpers/apps-script.mjs` and to the expected push list in `tests/tooling.test.mjs`.
- New global names must be added to `eslint.config.mjs`.
- The security scan scans docs too: use only `.test` addresses and reserved `555-01xx` numbers in examples.
- `APP_VERSION_` and `package.json` move to `0.0.0-inc06` only when implementation starts.
- The test runtime bans `MailApp`, `GmailApp`, `UrlFetchApp`, `SpreadsheetApp`, `ScriptApp` and `DriveApp` for ordinary paths; `ScriptApp` is injected only in the dedicated trigger-installer tests. INC-06 must remain compatible with that boundary.

---

## 3. Requirements traceability

| Requirement | INC-06 deliverable |
|---|---|
| FR-10 — upcoming rent reminder 5 calendar days before month-end, next month’s rent, once per tenant/channel/period | Calendar + upcoming eligibility |
| FR-11 — overdue notice on the 6th only where the month is READY and eligible outstanding is positive, with approved breakdown | Calendar + overdue eligibility + readiness/fee gates |
| FR-12 — lease reminder 2 calendar months before active lease end, unless renewed/terminated/suppressed | Calendar + renewal eligibility |
| FR-13 — approved templates and preview with actual recipient and amounts | Template selector + preview payload |
| FR-14 — delivery/audit log fields | Existing `SendLog` design + `RunLog`/`AuditLog` evidence (no sends yet) |
| FR-15 — duplicate prevention | Event keys + duplicate classification + idempotent dry runs |
| FR-16 — alerts and run history | `RunLog` + dashboard notifications/exceptions (no email alerts in INC-06) |
| AT-01 — 28/29/30/31-day months | Calendar test matrix |
| AT-04 — unreconciled/disputed hold | Effective readiness + hold tests |
| AT-05 — no overdue for zero balance | Balance tests |
| AT-06 — monthly READY gate | Effective readiness tests |
| AT-07 — fee waiver/duplicate prevention | Posted-fee-only preview; no posting |
| AT-08 — prior vs current balance | Separate amount breakdown |
| AT-09 — lease calendar and suppression | Renewal calendar/clamp/closed tests |
| AT-10 — safe retry and unknown results | State machine; no automatic retry of `UNKNOWN_REVIEW`/`FAILED` |
| AT-11 — consent/contact suppression | Per-channel eligibility tests |
| AT-15 — dry-run cannot send | No provider adapter; security tests |

The increment map also names INC-06 for AT-10 and AT-11 logic only; live provider retry and delivery remain INC-07/INC-08.

---

## 4. Proposed module design

### 4.1 File layout

```text
src/notifications/
├── Calendar.gs        # pure date-only arithmetic, due-date evaluation, timezone guard
├── Settings.gs        # read-only Settings normalization and fail-closed flag policy
├── Templates.gs       # approved-template selection and allowlisted rendering
├── Eligibility.gs     # pure per-workflow decision engine and reason taxonomy
├── Idempotency.gs     # event keys, duplicate classification, state machine, reservation primitives
└── Dispatcher.gs      # dry-run orchestration, RunLog/AuditLog evidence, trigger-safe entry point
```

All pure functions are free of Apps Script globals so the Node test runner can exercise them. Apps Script-only work (workbook reads, locks, audit appends) stays in `Dispatcher.gs` and thin wrappers in `Code.gs`.

### 4.2 Public RPCs (owner-only)

```text
previewNotifications(runDate, options)      -> read-only decision preview
runNotificationDryRun(runDate, options)     -> preview + RunLog/AuditLog evidence
getNotificationScheduleStatus(runDate)      -> due/missed workflow summary (read-only)
```

All three call `requireOwner_()`. `runDate` is a `YYYY-MM-DD` date-only string. If omitted, the service uses the property-local today. Tests inject a date; the UI date picker is owner-controlled.

`options` may include `types` (subset of the three workflow constants) and, for the dry-run RPC only, `force` with a mandatory `reason` to record an additional dry-run evidence row. No option can enable a send, provider, trigger or fee posting.

### 4.3 Trigger entry point (defined, not installed)

`dailyDispatcher_()` is defined in `Dispatcher.gs` for the future scheduler. The trailing underscore is deliberate: it keeps the effective-user-only entry point off the `google.script.run` RPC surface, preserving the invariant that every public endpoint uses the strict active-and-effective owner gate. The future trigger installer must reference this global name after INC-07 confirms trigger support for private functions, or promote it only after a separate security review. It:

1. Resolves the property-local today.
2. Calls the same dry-run orchestrator with `mode = DRY_RUN`.
3. Refuses if any live-delivery or auto-post flag is enabled.
4. Does **not** install itself and does **not** contact a provider.

Because Apps Script time-driven triggers may not expose `Session.getActiveUser()`, INC-06 proposes a separate `requireScheduledOwner_()` helper in `src/security/Auth.gs` that verifies `Session.getEffectiveUser()` against `ADMIN_EMAIL` and applies `parseFoundationConfig_()`. It must never be used by web RPCs. This avoids weakening the existing owner gate.

No trigger is created in INC-06. The dashboard states “scheduler not installed; dry run only.”

---

## 5. Calendar and time-zone engine

### 5.1 Confirmed rules

| Workflow | Rule | Target |
|---|---|---|
| Upcoming rent | Last calendar day of the current month minus 5 calendar days | Next rent period (`YYYY-MM`) |
| Overdue rent | The 6th calendar day of the current month | Current rent period (`YYYY-MM`) |
| Lease renewal | Lease end date minus 2 calendar months, clamping an invalid target day to the target month-end | Lease end date `YYYY-MM-DD` |

All arithmetic is **date-only calendar arithmetic**. Never use fixed 30/60-day approximations, `Date` millisecond subtraction across DST, or the browser’s local timezone.

### 5.2 Property-local date

- Resolve the notification timezone in this order:
  1. `APP_TIME_ZONE` Script Property, if it is a valid IANA zone;
  2. `Settings.timezone` row, if it is a valid IANA zone;
  3. `Session.getScriptTimeZone()` from `appsscript.json`, if valid.
- If none is valid, the notification engine returns `TIME_ZONE_UNAVAILABLE` and does **not** treat any workflow as due. It must not silently fall back to UTC for scheduling decisions.
- `localDateString_(new Date(), tz)` produces the run date. Date-only comparisons use `parseDateOnlyToUtcMs_` / `compareDateOnly_`.
- The fixture’s `America/New_York` and `RUN_WINDOW_LOCAL=09:00` are accepted for dry-run evidence only. PRE-08 remains open for live scheduling.

### 5.3 Date examples that must pass

| Input | Rule | Expected |
|---|---|---|
| 2026-11-30 | last day − 5 | 2026-11-25 |
| 2026-12-31 | last day − 5 | 2026-12-26 |
| 2027-01-31 | last day − 5 | 2027-01-26 |
| 2027-02-28 | last day − 5 | 2027-02-23 |
| 2028-02-29 (leap) | last day − 5 | 2028-02-24 |
| 2027-04-30 | last day − 5 | 2027-04-25 |
| Lease end 2027-01-20 | − 2 months | 2026-11-20 |
| Lease end 2027-06-30 | − 2 months | 2027-04-30 |
| Lease end 2027-08-31 | − 2 months, clamp | 2027-06-30 |
| Lease end 2027-03-31 | − 2 months | 2027-01-31 |
| Lease end 2027-01-31 | − 2 months, clamp | 2026-11-30 |
| Lease end 2028-04-30 | − 2 months, leap clamp | 2028-02-29 |
| Lease end 2027-04-30 | − 2 months, non-leap clamp | 2027-02-28 |
| Lease end 2028-02-29 | − 2 months | 2027-12-29 |
| Lease end 2027-12-31 | − 2 months | 2027-10-31 |
| 2026-12-06 | 6th | overdue for 2026-12 |

### 5.4 Due-workflow evaluation

`determineDueNoticeTypes_(runDate, leases)` returns a sorted set:

- `UPCOMING_RENT` when `runDate === upcomingRentDateForMonth(runDate)`.
- `OVERDUE_RENT` when the day of month is `6`.
- `LEASE_RENEWAL` when at least one `ACTIVE` lease has `renewalReminderDate_(end_date) === runDate`.

Multiple workflows may be due on the same date. The engine produces one independent workflow section, one `RunLog` row and one `AuditLog` row per due type.

Missed dates are **reported, not sent**. `getNotificationScheduleStatus_` compares expected due dates with `RunLog`/`SendLog` evidence and returns `MISSED`/`NOT_RECORDED` entries. It never backdates or automatically sends a late notice.

---

## 6. Eligibility decision engine

### 6.1 Shared pipeline

```text
read one ledger snapshot
  -> normalize Settings
  -> determine due workflow(s)
  -> index tenants, leases, charges, payments, allocations, holds, templates, SendLog
  -> for each workflow:
       evaluate every candidate tenant/lease/channel in deterministic ID order
       apply precedence rules
       classify duplicate event keys
       select and render template
       produce a decision record (SEND_IN_DRY_RUN / HOLD / SUPPRESS / ERROR)
  -> aggregate counts
  -> return preview; optionally record RunLog/AuditLog
```

Determinism requirements:

- Candidate order is `tenant_id`, then `lease_id`, then `channel` (`EMAIL` before `SMS`), then `event_key`.
- Every candidate receives exactly one decision and one reason code, including suppressed and ineligible rows.
- The same snapshot and run date must produce byte-identical decisions and event keys.
- The engine never uses `Math.random()`, wall-clock time (except the injected run date), row order, or object-key iteration order for decisions.

### 6.2 Reason-code precedence

Reason codes must be stable and mutually exclusive. The proposed precedence is:

1. `CONFIG_CONFLICT`, `TIME_ZONE_UNAVAILABLE`, `SCHEMA_MISMATCH` — cannot evaluate safely.
2. `INACTIVE` — tenant or lease is not eligible at all.
3. `NO_ELIGIBLE_LEASE`, `CONFLICTING_ACTIVE_LEASE`, `DUPLICATE_RENT_CHARGE`, `INVALID_LEASE_END_DATE`, `NO_CURRENT_RENT_CHARGE`, `NO_NEXT_RENT_CHARGE` — data cannot support a correct notice.
4. `PERIOD_NOT_READY`, `PERIOD_REVIEW_REQUIRED`, `STALE_READINESS`, `PENDING_FEE_REVIEW`, `TENANT_HOLD` — financial/suppression gate.
5. `PAID_CURRENT_RENT`, `FEE_ONLY_DISABLED` — no eligible balance.
6. `NOT_RENEWAL_DATE`, `RENEWAL_CLOSED` — renewal timing/outcome.
7. `EMAIL_UNAVAILABLE_OR_DISABLED`, `SMS_NO_CONSENT_OPTOUT_OR_NUMBER` — channel unavailable.
8. `ALREADY_SUBMITTED`, `PRIOR_FAILED_OWNER_RETRY_REQUIRED`, `DUPLICATE_SENDLOG_KEY`, `SENDLOG_STATUS_UNKNOWN` — idempotency/data conflict.
9. `TEMPLATE_MISSING`, `TEMPLATE_NOT_APPROVED`, `TEMPLATE_CONFLICT`, `TEMPLATE_INVALID` — copy unavailable.
10. `ELIGIBLE` — planned dry-run send.

The fixture’s reason codes must win in their tested order. In particular, renewal uses `INACTIVE` before `NOT_RENEWAL_DATE` before `RENEWAL_CLOSED`, matching `ExpectedNotifications.csv` (T-003/T-004 are `RENEWAL_CLOSED`; T-006 is `NOT_RENEWAL_DATE` even though it is renewed/superseded).

### 6.3 Upcoming rent rules (`UPCOMING_RENT`)

**Target period:** `nextRentPeriod_(currentPeriodOf(runDate))`.

**Eligible when all are true:**

1. Tenant `active` is true.
2. Exactly one eligible lease covers the target period. Use the accepted `eligibleLeasesForPeriod_` semantics: `ACTIVE` or `FUTURE`, tenant exists, period covered, and not superseded by a successor that covers the period. If more than one remains for the tenant, suppress as `CONFLICTING_ACTIVE_LEASE`.
3. A POSTED `RENT` charge exists for that lease and target period. If none, suppress as `NO_NEXT_RENT_CHARGE`; the dispatcher does **not** generate a charge.
4. Exactly one POSTED `RENT` charge exists for the lease/period. If multiple, suppress as `DUPLICATE_RENT_CHARGE`.
5. No active hold covers the target period for that tenant/lease (proposed rule; see PD-01).
6. The channel is available:
   - `EMAIL`: non-empty valid `email` and `email_allowed` true.
   - `SMS`: non-empty valid E.164 `phone_e164`, `sms_consent` true, `sms_opt_out` false.
7. The event key has no blocking `SendLog` row.
8. An active approved template exists for `UPCOMING_RENT` and the channel.

**Amount snapshot:** the POSTED rent charge amount for the target period, in integer cents. If it differs from `Leases.rent_cents`, report `RENT_CHARGE_MISMATCH` as a warning; the charge is authoritative because it is the billed amount.

**Prepaid rent:** the default is to send to all eligible active tenants even when the target period is fully prepaid. This is the fixture’s EX-05 behavior. A future “exclude prepaid” option is a policy change, not part of INC-06.

**Event key:** `UPCOMING_RENT|<tenant_id>|<target_period>|<channel>`.

### 6.4 Overdue rent rules (`OVERDUE_RENT`)

**Target period:** the current rent period of the run date.

**Workflow-level gate (before per-tenant evaluation):**

1. Read the stored `Reconciliation` status for the period.
2. Recompute current blockers with `computeReconciliationBlockers_`.
3. `effectiveReady = storedStatus === 'READY' && blockers.length === 0`.
4. If `effectiveReady` is false, every candidate is held with `PERIOD_NOT_READY` (stored `OPEN`) or `PERIOD_REVIEW_REQUIRED` (stored `READY` but blocked). No overdue candidate is eligible. This preserves the accepted INC-04 READY gate and the INC-05 I5-06 stale-READY presentation.
5. If `REQUIRE_RECONCILIATION_READY` is false in `Settings`, record a `CONFIG_CONFLICT` and still fail closed; INC-06 does not introduce a bypass.
6. Proposed additional safety check: if any POSTED charge, RECONCILED payment, or ACTIVE allocation touching the period has a creation/reconciliation timestamp later than `Reconciliation.marked_ready_at`, hold the workflow as `STALE_READINESS`. This detects direct sheet edits that bypass the application’s invalidation path. The fixture’s latest December financial timestamp is 07:10 and its READY marker is 08:00, so the baseline passes. This check does not alter INC-04; it only refuses an unsafe preview. Confirm as PD-04.

**Per-tenant rules, after the workflow gate:**

1. Tenant `active` true, else `INACTIVE`.
2. Exactly one eligible lease covers the period, else `CONFLICTING_ACTIVE_LEASE`.
3. A POSTED `RENT` charge exists for the lease/period, else `NO_CURRENT_RENT_CHARGE`.
4. Exactly one POSTED `RENT` charge exists, else `DUPLICATE_RENT_CHARGE`.
5. Compute `unpaid_rent_cents` and `unpaid_fee_cents` from the accepted `computePeriodBalances_` output for the tenant/period.
6. If `unpaid_rent_cents <= 0`:
   - if `unpaid_fee_cents > 0` and `OVERDUE_FEE_ONLY_ENABLED` is false → `FEE_ONLY_DISABLED`;
   - otherwise → `PAID_CURRENT_RENT`.
7. An active hold covering the period for the tenant/lease is `TENANT_HOLD`. Under the current whole-period READY gate this is ordinarily unreachable because a hold already blocks the workflow, but the per-tenant check remains for completeness and future policy changes.
8. Channel availability and duplicate/template checks as in the upcoming rules.

**Amount snapshot and message breakdown:**

- `unpaid_rent_cents` = current-period POSTED rent less reconciled allocations, floored at zero.
- `unpaid_fee_cents` = current-period POSTED late fees less reconciled fee allocations and approved credits, floored at zero. `PROPOSED` and `WAIVED` fees never count.
- `period_balance_cents` = `unpaid_rent_cents + unpaid_fee_cents` (current period only).
- `prior_balance_cents` = unpaid rent, fees and opening balances in earlier periods, computed separately. It is never merged into `period_balance_cents` and never used to claim current-month rent is unpaid.
- `total_due_cents` (if shown) = current rent + current fee + prior balance, but the overdue template must not present it as solely current-period rent.

**Fees:**

- The confirmed fixed $150 policy is encoded in `FeePolicies` and linked per lease through `Leases.late_fee_policy_id`.
- INC-06 never hard-codes `$150`, never generates a `PROPOSED` fee, and never posts a fee. It includes only POSTED fee charges.
- If a lease has no active authorized policy, the overdue preview is rent-only and reports `FEE_POLICY_NOT_AUTHORIZED` as a warning. It does not invent a fee.
- A pending `PROPOSED` fee is a `PENDING_FEE_REVIEW` blocker and prevents the entire overdue preview.
- `OVERDUE_FEE_ONLY_ENABLED` remains `false`; fee-only notices are not produced.

**Event key:** `OVERDUE_RENT|<tenant_id>|<period>|<channel>`.

### 6.5 Lease renewal rules (`LEASE_RENEWAL`)

**Eligible when all are true:**

1. Lease `status === 'ACTIVE'`; `FUTURE`, `EXPIRED` and terminated leases are excluded.
2. Tenant exists and `active` is true, else `INACTIVE`.
3. `end_date` is a valid date-only value and is in the future relative to the run date, else `INVALID_LEASE_END_DATE`.
4. `renewalReminderDate_(end_date) === runDate`, else `NOT_RENEWAL_DATE`.
5. `renewal_status` is not `RENEWED`, `DECLINED`, `TERMINATED` or `SIGNED`, and `superseded_by_lease_id` is empty; otherwise `RENEWAL_CLOSED`.
6. No active lease-scoped hold covers this lease (proposed rule; see PD-01).
7. Channel availability, duplicate and template checks as above.

**Amount snapshot:** `0` cents; the notice is about the lease end date, not a balance.

**Event key:** `LEASE_RENEWAL|<lease_id>|<lease_end_date>|<channel>`.

If a corrected end date changes the event key, a new reminder can be produced. That is intentional in the canonical architecture but must be confirmed as PD-12.

### 6.6 Channel eligibility

| Channel | Required |
|---|---|
| `EMAIL` | `Tenants.email` is syntactically valid and `email_allowed` is true |
| `SMS` | `Tenants.phone_e164` is valid E.164, `sms_consent` is true and `sms_opt_out` is false |

Channels are independent. A blocked email does not block SMS, and vice versa. The existing `isValidEmail_` / `isValidE164_` helpers are reused. Boolean strings (`True`/`False`) are parsed explicitly; a non-empty string `"False"` is not consent.

Preferred-channel settings (`BOTH`, `EMAIL`, `SMS`) are informational for the MVP; the PRD’s approved-channel rule is consent-based, and the fixture expects both eligible channels unless suppressed. Confirm as PD-08 if the owner wants preference to narrow the channel set.

### 6.7 Fixture oracle expectations

The following counts are **channel-level decision rows** (50 tenants × 2 channels per workflow), not tenant counts. A pre-implementation simulation of the rules in §6.3–§6.6 against the fixture produced **0 differences across all 300 rows**; implementation must preserve that result.

| Workflow | `ELIGIBLE` | `INACTIVE` | `EMAIL_UNAVAILABLE_OR_DISABLED` | `SMS_NO_CONSENT_OPTOUT_OR_NUMBER` | `PAID_CURRENT_RENT` | `FEE_ONLY_DISABLED` | `NOT_RENEWAL_DATE` | `RENEWAL_CLOSED` | `ALREADY_SUBMITTED` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Renewal 2026-11-20 | 5 | 6 | 0 | 0 | 0 | 0 | 84 | 4 | 1 |
| Upcoming 2026-11-25 | 85 | 6 | 4 | 5 | 0 | 0 | 0 | 0 | 0 |
| Overdue 2026-12-06 | 57 | 6 | 4 | 3 | 28 | 2 | 0 | 0 | 0 |

Per-tenant anchors that must also pass:

- T-001 overdue snapshot **45,000 cents** ($400 rent + $50 posted test fee).
- T-010 overdue suppressed as paid.
- T-018 fee-only suppressed because fee-only notices are disabled.
- T-026 prior October debt does not create a December overdue notice.
- T-009 waived fee produces a zero fee balance.
- T-007 renewal SMS blocked as already submitted; email remains eligible.
- T-003/T-004 renewal closed.
- T-006 renewal is `NOT_RENEWAL_DATE` on 2026-11-20.
- T-015/T-019 email suppressed, eligible SMS considered independently.
- T-016/T-044 SMS suppressed, eligible email considered independently.
- T-048–T-050 inactive for all workflows.

---

## 7. Reconciliation, holds and fee gates

### 7.1 Balance source

Only these reduce an authoritative balance:

- `Charges` with `status = POSTED`.
- `Payments` with `status = RECONCILED`.
- `Allocations` with `status = ACTIVE` belonging to a reconciled non-reversed payment.

`PROPOSED` and `WAIVED` fees, unreconciled payments, unapplied credit and reversed payments never reduce notice-eligible unpaid rent. This is already implemented in `computePeriodBalances_` and accepted in INC-03/INC-04; INC-06 must not duplicate or approximate it.

### 7.2 READY gate

The overdue workflow uses **effective readiness**, not only the stored row:

- Stored `OPEN` → `PERIOD_NOT_READY`.
- Stored `READY` with any current blocker → `PERIOD_REVIEW_REQUIRED` (the I5-06 semantics).
- Stored `READY` with no blockers → eligible, subject to the per-tenant and channel rules.
- Stored `READY` but a financial timestamp after `marked_ready_at` → `STALE_READINESS` (proposed).
- No `Reconciliation` row → treated as `OPEN`.

Blockers already computed by `computeReconciliationBlockers_`:

- `UNRECONCILED_PAYMENT` allocated to the period.
- `ACTIVE_HOLD` covering the period.
- `PENDING_FEE_REVIEW` for a PROPOSED fee in the period.

### 7.3 Holds and unresolved disputes

Use `isActiveHold_` and `holdCoversPeriod_` exactly as accepted:

- Period-scoped hold `YYYY-MM` covers that period.
- Lease-scoped hold covers every rent period the lease covers.
- Cleared holds do not suppress.
- Invalid/ambiguous hold scopes are reported as data warnings and do not silently match a period.

**Current consequence to preserve:** because `computeReconciliationBlockers_` treats any active hold covering the period as a period-level blocker, one tenant’s hold can prevent the whole overdue batch from becoming effectively READY. INC-04 accepted this behavior. INC-06 must not change it. If the owner wants “hold only the affected tenant, send to everyone else,” that is a policy change to INC-04 and is out of scope (PD-02).

For upcoming and renewal, hold semantics are less explicit in the PRD. The proposed rule is to apply the same coverage logic to the target period/lease. This is PD-01.

### 7.4 Fixed $150 fee policy and per-lease authorization

- `FeePolicies` remains the source of truth. The synthetic fixture also contains historical $50, $75 and 5% policies; INC-06 must not assume every lease is $150.
- `leaseFeeVerification_` is the sole authorization check: a lease authorizes a fee only when `late_fee_policy_id` points to an active policy.
- A POSTED fee is included in the overdue breakdown. A PROPOSED fee is a blocker, not an amount. A WAIVED fee is zero.
- No automatic posting path is added. `FEE_AUTO_POST_ENABLED` remains false and is still rejected by `parseFoundationConfig_`.
- D2 (no $150 policy in the DEV workbook) remains open. INC-06 dry-run uses the fixture policies; it does not create a $150 policy in DEV.

### 7.5 Unreconciled and unapplied payments

- An unreconciled payment allocated to the target period is a readiness blocker and therefore prevents the overdue workflow.
- An unreconciled unallocated payment is not tied to a period by `paymentRentPeriods_`. Recommended treatment: show it as a warning and do not use it to reduce any balance; suppress the affected tenant only if the owner wants a stricter rule (PD-07). The accepted readiness gate is not changed.
- Unapplied reconciled credit remains visible separately and is not silently applied to current rent.

---

## 8. Templates and preview payload

### 8.1 Template selection

For each notice type and channel, select from `Templates` where:

- `notice_type` matches,
- `channel` matches,
- `active` is true,
- `approved_by` is non-empty.

Recommended fail-closed rules:

- Exactly one active version → use it.
- None → `TEMPLATE_MISSING`.
- More than one → `TEMPLATE_CONFLICT` (do not guess the highest version). PD-09 covers the alternative.
- `approved_by` empty → `TEMPLATE_NOT_APPROVED`.
- Unknown placeholders or a malformed body → `TEMPLATE_INVALID`.

For dry-run in DEV, the fixture’s “FOR TESTING ONLY” templates are acceptable because no send path exists. They are not production approvals. PRE-09 remains open.

### 8.2 Placeholder allowlist

Only these placeholders are rendered:

| Placeholder | Value |
|---|---|
| `tenant_name` | Tenant display name |
| `property_unit` | Property/unit display text |
| `rent_period` | `YYYY-MM` |
| `due_date` | Lease due date for the period, or charge due date |
| `monthly_rent` | Upcoming target-period POSTED rent |
| `unpaid_rent` | Overdue current-period unpaid rent |
| `unpaid_fee` / `late_fee` | Overdue current-period approved unpaid fee |
| `period_balance` | `unpaid_rent + unpaid_fee` for the current period |
| `prior_balance` | Earlier-period balance, separate |
| `total_due` | Current period + prior, only if the approved copy wants it |
| `as_of_date` | Run date |
| `lease_end_date` / `lease_end` | Lease end date |
| `contact_details` | Approved owner/business contact text |
| `business_name` | Approved landlord business name |

The six fixture templates use `tenant_name`, `rent_period`, `monthly_rent`, `due_date`, `unpaid_rent`, `unpaid_fee`, `period_balance`, `as_of_date` and `lease_end_date`; all are in the allowlist.

Rendering rules:

- Replace only exact `{{placeholder}}` tokens. Reject any token outside the allowlist rather than leaving it unresolved.
- Format money with the existing integer-cent formatter for consistency. I5-03’s missing thousands separators remain a known cosmetic issue.
- Escape HTML at the UI boundary; never execute template text.
- Enforce a maximum body length and report SMS segmentation risk; do not silently truncate.
- Do not include prior balance in `period_balance`; show it separately only if the template asks for it.
- If `unpaid_fee` is zero, the approved copy must read correctly. The fixture templates always include an `unpaid_fee` sentence. INC-06 must not invent a no-fee legal wording; see PD-06.

### 8.3 Preview payload

```text
{
  success, mode: 'DRY_RUN', run_date, property_time_zone, generated_at,
  settings: { require_ready, fee_only_enabled, run_window_local, ... },
  due_types: ['OVERDUE_RENT', ...],
  workflows: {
    OVERDUE_RENT: {
      due: true, target_period: '2026-12',
      run_log_id: 'RUN-20261206-OVERDUE_RENT-DRY' | null,
      stored_readiness, effective_ready, blockers, excluded_accounts,
      counts: {
        eligible_tenants, email_sendable, sms_sendable, total_sendable,
        suppressed_channel_rows, held_channel_rows, failed_channel_rows
      },
      decisions: [{
        event_key, notice_type, tenant_id, tenant_name,
        lease_id, rent_period_or_lease_end, channel,
        decision: 'SEND_IN_DRY_RUN' | 'HOLD' | 'SUPPRESS' | 'ERROR',
        reason_code, reason_detail,
        recipient, recipient_masked,
        amount_snapshot_cents,
        amount_breakdown: { unpaid_rent_cents, unpaid_fee_cents, prior_balance_cents },
        template_id, template_version, subject_preview, body_preview,
        duplicate_status, hold_ids
      }]
    },
    ...
  },
  warnings: [...],
  errors: []
}
```

The owner-gated preview may include the actual recipient because FR-13 requires the owner to see the intended recipient. Operational evidence (`RunLog`, `AuditLog`, exported screenshots) uses `recipient_masked` only. The UI displays masked recipients by default and reveals the actual recipient only through the owner-authenticated response.

All values must be JSON-safe. Date-typed Sheet cells pass through the existing normalizers; no `Date` object may reach `google.script.run`.

---

## 9. Idempotency, event keys and state machine

### 9.1 Event keys

Use the canonical pattern already enforced by `EVENT_KEY_PATTERN_`:

```text
UPCOMING_RENT|<tenant_id>|<YYYY-MM>|EMAIL
UPCOMING_RENT|<tenant_id>|<YYYY-MM>|SMS
OVERDUE_RENT|<tenant_id>|<YYYY-MM>|EMAIL
OVERDUE_RENT|<tenant_id>|<YYYY-MM>|SMS
LEASE_RENEWAL|<lease_id>|<YYYY-MM-DD>|EMAIL
LEASE_RENEWAL|<lease_id>|<YYYY-MM-DD>|SMS
```

Email and SMS are independent keys. A failure or acceptance on one channel never blocks the other.

### 9.2 Existing-status classification

| Existing `SendLog` status | Classification | Automatic dry-run decision |
|---|---|---|
| `RESERVED` | Already claimed | `ALREADY_SUBMITTED` |
| `SUBMITTING` | In flight | `ALREADY_SUBMITTED` |
| `ACCEPTED` | Accepted by provider | `ALREADY_SUBMITTED` |
| `DELIVERED` | Provider reports delivered | `ALREADY_SUBMITTED` |
| `UNKNOWN_REVIEW` | Ambiguous outcome | `ALREADY_SUBMITTED`; human review required |
| `FAILED` | Definite failure | `PRIOR_FAILED_OWNER_RETRY_REQUIRED`; no automatic retry |
| `SUPPRESSED` / `HELD` | Eligibility outcome, not a send | Not blocking |
| Anything else | Unknown status | `SENDLOG_STATUS_UNKNOWN`; fail closed |

If the source data contains more than one `SendLog` row for the same event key, report `DUPLICATE_SENDLOG_KEY` and suppress the candidate. Do not choose a winner silently.

### 9.3 State machine and reservation primitives

INC-06 implements the pure state machine and locked reservation/finalization primitives but does **not** call a provider:

```text
(none) -> RESERVED -> SUBMITTING -> ACCEPTED
                                  -> FAILED
                                  -> UNKNOWN_REVIEW
ACCEPTED -> DELIVERED
ACCEPTED -> UNDELIVERED (future status polling, INC-08 P1)
```

Rules:

- A reservation checks the event key under `LockService.getScriptLock()`, re-reads `SendLog`, and appends exactly one `RESERVED` row.
- No network call occurs while the lock is held.
- Finalization re-acquires the lock, verifies the row is still `SUBMITTING`, and applies one terminal status.
- `ACCEPTED` means “accepted by the provider,” never “delivered.”
- `UNKNOWN_REVIEW` is terminal for automatic processing; it requires owner review.
- `FAILED` may be retried only through an explicit owner action in a later increment.
- Incorrect transitions are rejected with an audit entry, not silently overwritten.

The dispatcher’s `DRY_RUN` mode never calls the reservation primitive. Tests exercise the primitive with in-memory fake outcomes, proving duplicate safety without any provider access. Live adapter wiring remains INC-07 (email) and INC-08 (SMS).

### 9.4 Run idempotency

Dry-run evidence is idempotent per `(run_date, notice_type, mode)`:

- Deterministic `run_id`: `RUN-<YYYYMMDD>-<NOTICE_TYPE>-DRY`.
- If a completed dry-run row already exists for the same key, a repeated call returns the existing `run_log_id`, `already_recorded: true`, and a freshly recomputed preview. It does not append another `RunLog` or `AuditLog` row.
- `force: true` with a mandatory reason records a second evidence row with a `-R2`, `-R3`, ... suffix and an audit reason. It still cannot send.
- A repeated live reservation (later increments) is a no-op at the event-key level.

This satisfies “a repeated trigger or user retry cannot create another normal send” without pretending that dry-run evidence is a send.

---

## 10. Dry-run runner, run logging and audit evidence

### 10.1 `previewNotifications(runDate, options)`

- Owner-only, read-only.
- Reads one snapshot.
- Returns the complete preview without writing `RunLog`, `AuditLog`, `SendLog` or any financial tab.
- Suitable for the UI’s “Preview” button and for read-only live verification.

### 10.2 `runNotificationDryRun(runDate, options)`

- Owner-only.
- Computes the preview, then, under the script lock, appends:
  - one `RunLog` row per due notice type;
  - one `AuditLog` row per due notice type with action `NOTIFICATION_DRY_RUN` and a redacted decision summary.
- If no workflow is due, appends one `RunLog` row with `job_name = NONE`, zero counts, status `DRY_RUN_NO_WORKFLOW`, and one corresponding `AuditLog` row, so a recorded run is never silent. `previewNotifications` remains read-only and simply returns `due_types: []`.
- Writes no `SendLog` row, no `Charges`/`Payments`/`Allocations` row, no `Reconciliation` change, no `Holds` change and no `Templates` change.
- Does not contact a provider.
- If the preview fails, appends a `DRY_RUN_FAILED` `RunLog` row with an error summary and no partial evidence.

### 10.3 `RunLog` mapping

| `RunLog` column | Dry-run value |
|---|---|
| `run_id` | `RUN-<YYYYMMDD>-<NOTICE_TYPE or NONE>-DRY` (sequence suffix only when forced) |
| `job_name` | `UPCOMING_RENT`, `OVERDUE_RENT`, `LEASE_RENEWAL` or `NONE` |
| `scheduled_for` | Run date `YYYY-MM-DD` |
| `started_at` | Run start timestamp |
| `ended_at` | Run end timestamp |
| `status` | `DRY_RUN_COMPLETE`, `DRY_RUN_NO_WORKFLOW` or `DRY_RUN_FAILED` |
| `eligible_count` | Unique tenants/leases with at least one `SEND_IN_DRY_RUN` channel |
| `sent_count` | `0` in every INC-06 run |
| `held_count` | Suppressed/held channel rows (the fixture’s `expected_suppressed_channel_rows`) |
| `failed_count` | Evaluation errors, not provider failures |
| `error_summary` | Compact reason-count summary plus readiness/blocker summary |

The `eligible_count`/`held_count` definitions must be documented because `RunLog` has only aggregate columns. They match the fixture’s `ExpectedRuns` semantics.

### 10.4 `AuditLog` evidence

- `action`: `NOTIFICATION_DRY_RUN`.
- `entity_type`: `NOTIFICATION_RUN`.
- `entity_id`: the `run_id` (safe text; not a date-like value).
- `before_redacted`: empty.
- `after_redacted`: compact JSON with:
  - run date, notice type, mode;
  - property timezone and snapshot timestamp;
  - counts and reason-code counts;
  - for each decision: `event_key`, `channel`, `decision`, `reason_code`, `amount_snapshot_cents`, `template_id`, `template_version`, `recipient_masked`, and hold ids;
  - no raw email addresses or phone numbers.
- If the redacted JSON would exceed a safe cell size, store the counts plus the decision keys and a deterministic digest, and state that the full preview is reproducible from the same snapshot. Do not truncate silently.

### 10.5 Failure paths

- Invalid `runDate`, invalid type filter, missing workbook, header mismatch, or unreadable template → `success: false`, `errors`, no `RunLog` mutation except an explicit `DRY_RUN_FAILED` row when the caller requested a recorded run.
- A per-candidate error is isolated: the candidate becomes `ERROR` with a reason code, the run continues, and `failed_count` increments.
- A workflow-level config error (`CONFIG_CONFLICT`, `TIME_ZONE_UNAVAILABLE`) produces no eligible decisions and a `DRY_RUN_FAILED` run.
- No owner email alert is sent in INC-06; the dashboard exception and `RunLog` error summary are the alert surface. Email alerting is INC-07.

---

## 11. Dashboard and UI integration

### 11.1 Notifications page

Add a `Notifications` navigation item and page with:

- A date input defaulting to the property-local today.
- Workflow checkboxes (`Upcoming rent`, `Overdue rent`, `Lease renewal`).
- A read-only **Preview dry run** button.
- A **Record dry run** button that calls `runNotificationDryRun` and clearly states that it writes `RunLog` and `AuditLog` only.
- Summary cards: due workflows, eligible tenants, email/SMS planned, held/suppressed, errors.
- Decision table with filters by workflow, channel, decision and reason code.
- Per-decision detail: amount breakdown, prior balance separate, template preview, masked recipient, event key, duplicate status, hold ids.
- A `DRY RUN — NO MESSAGE SENT` badge on every workflow and on the page.
- No send, retry, provider, or fee-posting control.

### 11.2 Dashboard integration

- `latestRunOutcome_` gains a derived `mode` (`DRY_RUN` or historical test/live) and continues to report `scheduler_configured: false`.
- The latest-run panel shows `DRY_RUN_COMPLETE` distinctly and states “scheduler not installed; no message was sent.”
- New operator exceptions:
  - `NOTIFICATION_PREVIEW_DUE` — a workflow is due today and no dry-run evidence exists.
  - `NOTIFICATION_MISSED` — an expected schedule date has no run evidence.
  - `NOTIFICATION_TEMPLATE_MISSING` / `NOTIFICATION_TEMPLATE_CONFLICT`.
  - `NOTIFICATION_DATA_CONFLICT` — conflicting leases, duplicate charges, duplicate SendLog keys or invalid tenant/lease data.
  - `NOTIFICATION_PERIOD_BLOCKED` — overdue is due but effective readiness is false.
- The dashboard remains read-only. Only the explicit Notifications “Record dry run” action writes, and only `RunLog`/`AuditLog`.

### 11.3 UI safety

- All dynamic values pass through the existing `escapeHtml`.
- No `google.script.run` call other than the three notification RPCs plus existing read-only calls.
- No provider URL, credential, trigger or send function is referenced in client code.
- Mobile stacking, labelled controls, `:focus-visible` styling and scroll-contained tables are preserved.

---

## 12. Missing, conflicting and degraded data

| Condition | Reason code | Effect |
|---|---|---|
| Tenant inactive | `INACTIVE` | All workflows suppressed |
| Lease `ACTIVE`/`FUTURE` not found for target period | `NO_ELIGIBLE_LEASE` | Upcoming/overdue suppressed |
| More than one eligible lease for a tenant/period | `CONFLICTING_ACTIVE_LEASE` | Suppressed; data warning |
| No POSTED rent charge for next period | `NO_NEXT_RENT_CHARGE` | Upcoming suppressed; owner action required |
| No POSTED rent charge for current period | `NO_CURRENT_RENT_CHARGE` | Overdue suppressed |
| More than one POSTED rent charge for the same lease/period | `DUPLICATE_RENT_CHARGE` | Suppressed; data warning |
| Invalid/missing lease end date | `INVALID_LEASE_END_DATE` | Renewal suppressed |
| Renewal date does not match run date | `NOT_RENEWAL_DATE` | Renewal suppressed |
| Renewal already signed/declined/terminated or superseded | `RENEWAL_CLOSED` | Renewal suppressed |
| Missing/invalid email or email disabled | `EMAIL_UNAVAILABLE_OR_DISABLED` | Email suppressed; SMS independent |
| Missing/invalid phone, no consent, or opt-out | `SMS_NO_CONSENT_OPTOUT_OR_NUMBER` | SMS suppressed; email independent |
| Active hold covers target period/lease | `TENANT_HOLD` | Suppressed; hold ids reported |
| Period stored `OPEN` | `PERIOD_NOT_READY` | Entire overdue workflow held |
| Period stored `READY` with blockers | `PERIOD_REVIEW_REQUIRED` | Entire overdue workflow held; blockers reported |
| Financial mutation after READY | `STALE_READINESS` | Entire overdue workflow held (proposed) |
| Pending proposed fee | `PENDING_FEE_REVIEW` | Entire overdue workflow held |
| No active approved template | `TEMPLATE_MISSING` / `TEMPLATE_NOT_APPROVED` | Channel suppressed |
| Multiple active templates | `TEMPLATE_CONFLICT` | Channel suppressed; owner decision |
| Unknown placeholder / malformed template | `TEMPLATE_INVALID` | Channel suppressed |
| Duplicate `SendLog` event key | `DUPLICATE_SENDLOG_KEY` | Suppressed; data warning |
| Existing blocking send status | `ALREADY_SUBMITTED` | Suppressed; no duplicate |
| Existing `FAILED` status | `PRIOR_FAILED_OWNER_RETRY_REQUIRED` | No automatic retry |
| Settings live flag true or malformed | `CONFIG_CONFLICT` | Run refused |
| No valid timezone | `TIME_ZONE_UNAVAILABLE` | Run refused |
| Header/schema mismatch | `SCHEMA_MISMATCH` | Run refused; fail closed |

Fail-closed principle: when the engine cannot prove eligibility, it does not produce a planned send. It returns a reason and evidence instead of guessing.

---

## 13. Safety and configuration

### 13.1 Delivery and fee flags

- `LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED` and `FEE_AUTO_POST_ENABLED` must remain absent or exactly `false` in Script Properties. `parseFoundationConfig_` already rejects other values.
- INC-06 additionally reads `Settings` and refuses if any of those keys is true or malformed there. Direct Sheet edits are a known risk; the engine fails closed rather than trusting a flag the app did not set.
- `DRY_RUN_DEFAULT` remains `true`.
- `OVERDUE_FEE_ONLY_ENABLED` remains `false`.
- `REQUIRE_RECONCILIATION_READY` must be true for an overdue preview; a false or malformed value is a `CONFIG_CONFLICT`, not a bypass.
- No new “enable” flag is introduced.

### 13.2 No provider or trigger access

> **I6-09 amendment (2026-11-22).** The owner approved a private, owner-gated installer, so the `ScriptApp` invariant is re-scoped: `ScriptApp` is permitted **only** in `src/notifications/TriggerInstaller.gs`. It remains forbidden in every decision, delivery, evidence, financial and UI path. No trigger is installed. See [`INC-06-REPORT.md`](INC-06-REPORT.md) §5.5–§5.6.

- Application source under `src/` must not reference `MailApp`, `GmailApp`, `UrlFetchApp`, Twilio or `ScriptApp` outside the approved trigger-management module.
- No trigger is installed. The private `dailyDispatcher_()` entry point and both private installer helpers are defined but dormant.
- Tests use in-memory fakes for the reservation state machine and the trigger service; they never call a network.
- The security scan and test runtime enforce these constraints.

### 13.3 Locking and concurrency

- Preview: one snapshot read, no lock.
- Dry-run evidence: compute first, then `withLock_` for the `RunLog`/`AuditLog` append and the idempotency check.
- Live reservation (future): lock per event, append `RESERVED`, release, call provider, re-acquire to finalize. No network call while holding the lock.
- Preview records a `snapshot_at` timestamp and the readiness revision so a reviewer can tell that the evidence is a point-in-time view.
- A concurrent financial write during a preview is surfaced as a stale-snapshot warning; the live path must re-read before reserving.

### 13.4 Quotas and performance

- One workbook snapshot plus a small number of appends per dry run.
- No MailApp quota consumption and no UrlFetchApp calls.
- 50 tenants × 3 workflows × 2 channels = at most 300 decision records; in-memory indexing keeps the target under the PRD’s ~3-second dashboard target.
- Avoid per-tenant `getRows_` calls and repeated range reads.

---

## 14. Acceptance criteria and test matrix

### 14.1 Acceptance criteria

| ID | Criterion |
|---|---|
| AC-01 | Upcoming, overdue and renewal dates are correct for 28/29/30/31-day months, leap years, year boundaries and end-of-month clamps. |
| AC-02 | Due-workflow decisions use the property-local date and a valid configured timezone; an unavailable timezone fails closed. |
| AC-03 | Upcoming eligibility reproduces the fixture’s 47 tenants / 43 email / 42 SMS / 85 channel sends. |
| AC-04 | Overdue eligibility reproduces the fixture’s 32 tenants / 28 email / 29 SMS / 57 channel sends. |
| AC-05 | Renewal eligibility reproduces the fixture’s 3 tenants / 3 email / 2 SMS / 5 channel sends. |
| AC-06 | Overdue requires effective READY; `OPEN`, blocked and stale-READY periods produce zero eligible overdue sends. |
| AC-07 | Active period/lease holds suppress the intended scope and are reported with hold ids; cleared and unrelated holds do not suppress. |
| AC-08 | Unreconciled payments, pending fee reviews and proposed fees block overdue as specified; they never reduce unpaid rent. |
| AC-09 | Only POSTED, per-lease-authorized fees appear in overdue amounts; no fee is generated or posted; `$150` comes from policy data, not code. |
| AC-10 | Prior-period balances are separate from current-period rent and cannot cause a false current-month claim. |
| AC-11 | Email and SMS consent/contact rules are applied independently; `"False"` strings are not treated as consent. |
| AC-12 | Event keys are deterministic; blocking statuses prevent duplicates; repeated previews/runs are idempotent. |
| AC-13 | Templates are selected fail-closed and rendered with the allowlist; no unresolved placeholder or executable text remains. |
| AC-14 | Dry-run previews are complete, JSON-safe, owner-only, and produce no `SendLog` or provider side effect. |
| AC-15 | `RunLog` and `AuditLog` evidence is accurate, redacted, append-only and idempotent. |
| AC-16 | No email, SMS, provider API or trigger is added or activated; delivery flags remain disabled. |
| AC-17 | Dashboard/UI integration shows dry-run status, decisions, counts and exceptions, with no send control. |
| AC-18 | Missing, conflicting or malformed data produces an explicit reason code and a fail-closed decision. |
| AC-19 | Every new RPC is owner-only; anonymous/non-owner access is denied. |
| AC-20 | Existing INC-00–INC-05 tests, 194 expected balances, fixture integrity and security scan remain green. |
| AC-21 | Live DEV verification on a disposable copy reproduces the oracle; the baseline DEV workbook and deployment are unchanged. |
| AC-22 | The 50-tenant preview meets the dashboard’s performance target and returns a JSON-safe response. |
| AC-23 | The implementation report records files, tests, evidence, defects and outstanding gates; no INC-07 work starts. |
| AC-24 | PRE-01, PRE-04, PRE-05 and D2 remain open and are not silently resolved. |
| AC-25 | The plan’s unresolved policy decisions are resolved or explicitly accepted before implementation. |

### 14.2 Test categories

#### A. Calendar and timezone (`tests/notification-calendar.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| CAL-01 | 2026-11-30 | 2026-11-25 |
| CAL-02 | 2026-12-31 | 2026-12-26 |
| CAL-03 | 2027-01-31 | 2027-01-26 |
| CAL-04 | 2027-02-28 | 2027-02-23 |
| CAL-05 | 2028-02-29 | 2028-02-24 |
| CAL-06 | 2027-04-30 | 2027-04-25 |
| CAL-07 | Lease end 2027-01-20 | 2026-11-20 |
| CAL-08 | Lease end 2027-06-30 | 2027-04-30 |
| CAL-09 | Lease end 2027-08-31 | 2027-06-30 |
| CAL-10 | Lease end 2027-03-31 | 2027-01-31 |
| CAL-11 | Lease end 2027-01-31 | 2026-11-30 |
| CAL-12 | Lease end 2028-04-30 | 2028-02-29 |
| CAL-13 | Lease end 2027-04-30 | 2027-02-28 |
| CAL-14 | Lease end 2028-02-29 | 2027-12-29 |
| CAL-15 | Lease end 2027-12-31 | 2027-10-31 |
| CAL-16 | DST instants around 2026-11-01 and 2027-03-14 | Correct property-local date |
| CAL-17 | Two workflows due on one date | Both returned independently |
| CAL-18 | Invalid date / invalid lease end | Explicit error; no send |
| CAL-19 | Missing/invalid timezone | `TIME_ZONE_UNAVAILABLE`; no due workflow |
| CAL-20 | Year boundary for target period | December → next January |

#### B. Upcoming (`tests/notifications.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| UP-01 | Full fixture 2026-11-25 | 47 / 43 / 42 / 85; 15 suppressed |
| UP-02 | Inactive tenants | `INACTIVE`; no channel |
| UP-03 | Missing or disabled email | Email suppressed; SMS independent |
| UP-04 | Missing phone / no consent / opt-out | SMS suppressed; email independent |
| UP-05 | Prepaid tenant T-016 | Default upcoming email remains eligible |
| UP-06 | No next-period rent charge | `NO_NEXT_RENT_CHARGE`; no send |
| UP-07 | Multiple rent charges | `DUPLICATE_RENT_CHARGE` |
| UP-08 | Active hold on target period | `TENANT_HOLD` (PD-01) |
| UP-09 | Existing accepted event key | `ALREADY_SUBMITTED`; other channel independent |
| UP-10 | Charge amount differs from lease rent | Charge amount used; warning |
| UP-11 | No eligible lease / future lease not covering | `NO_ELIGIBLE_LEASE` |
| UP-12 | Cross-tenant isolation | One tenant’s data cannot alter another |

#### C. Overdue (`tests/notifications.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| OV-01 | Full fixture 2026-12-06 | 32 / 28 / 29 / 57; 43 suppressed |
| OV-02 | T-001 amount | 45,000 cents (40,000 rent + 5,000 fee) |
| OV-03 | T-010 fully paid | `PAID_CURRENT_RENT` |
| OV-04 | T-018 fee-only | `FEE_ONLY_DISABLED` |
| OV-05 | T-026 prior debt only | No current overdue; prior separate |
| OV-06 | T-009 waived fee | Fee balance zero; rent-only amount |
| OV-07 | Inactive tenants | `INACTIVE` |
| OV-08 | Stored `OPEN` | `PERIOD_NOT_READY`; zero sends |
| OV-09 | Stored `READY` + unreconciled payment | `PERIOD_REVIEW_REQUIRED`; zero sends |
| OV-10 | Stored `READY` + period hold | `PERIOD_REVIEW_REQUIRED`; zero sends; hold ids |
| OV-11 | Stored `READY` + lease hold | Same |
| OV-12 | Stored `READY` + proposed fee | `PENDING_FEE_REVIEW`; zero sends |
| OV-13 | Financial mutation after READY | `STALE_READINESS` (PD-04) |
| OV-14 | No current rent charge | `NO_CURRENT_RENT_CHARGE` |
| OV-15 | Duplicate rent charge | `DUPLICATE_RENT_CHARGE` |
| OV-16 | Existing accepted/reserved/unknown status | `ALREADY_SUBMITTED` |
| OV-17 | Existing `FAILED` status | `PRIOR_FAILED_OWNER_RETRY_REQUIRED` |
| OV-18 | Existing `SUPPRESSED`/`HELD` status | Not blocking |
| OV-19 | Unauthorized fee policy | Rent-only warning; no fee |
| OV-20 | Unrelated period hold | No effect |

#### D. Renewal (`tests/notifications.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| RN-01 | Full fixture 2026-11-20 | 3 / 3 / 2 / 5; 95 suppressed |
| RN-02 | T-007 SMS accepted | `ALREADY_SUBMITTED` SMS; email eligible |
| RN-03 | T-003/T-004 closed | `RENEWAL_CLOSED` |
| RN-04 | T-006 not due | `NOT_RENEWAL_DATE` |
| RN-05 | Active lease not at target date | `NOT_RENEWAL_DATE` |
| RN-06 | Inactive/expired/future lease | Excluded |
| RN-07 | Invalid end date | `INVALID_LEASE_END_DATE` |
| RN-08 | Lease-scoped hold | `TENANT_HOLD` (PD-01) |
| RN-09 | Corrected end date | New event key; new reminder (PD-12) |
| RN-10 | Year-boundary clamp | 2027-01-15 → 2026-11-15 |

#### E. Idempotency and state machine (`tests/notifications.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| ID-01 | Event key format | Matches `EVENT_KEY_PATTERN_` |
| ID-02 | Repeated preview | Identical decisions |
| ID-03 | Repeated dry run | One `RunLog`/`AuditLog` per type/date |
| ID-04 | Reservation twice | One `RESERVED` row |
| ID-05 | Finalize accepted | One terminal status; no duplicate |
| ID-06 | `FAILED` outcome | No automatic retry |
| ID-07 | `UNKNOWN_REVIEW` outcome | No automatic retry |
| ID-08 | Channel independence | One channel can proceed while the other is blocked |
| ID-09 | Duplicate `SendLog` key | `DUPLICATE_SENDLOG_KEY`; fail closed |
| ID-10 | Forced dry run | New sequence id + reason; still no send |

#### F. Templates (`tests/notifications.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| TPL-01 | Six fixture templates | Exact placeholder substitution |
| TPL-02 | Unknown placeholder | `TEMPLATE_INVALID` |
| TPL-03 | Missing/inactive template | `TEMPLATE_MISSING` |
| TPL-04 | Multiple active templates | `TEMPLATE_CONFLICT` |
| TPL-05 | Zero-fee overdue copy | Documented PD-06 behavior; no invented wording |
| TPL-06 | SMS length | Segmentation warning; no silent truncation |
| TPL-07 | HTML/script characters | Escaped in UI; not executed |
| TPL-08 | Prior balance | Separate placeholder; never merged |
| TPL-09 | Recipient logging | Actual recipient only in owner preview; masked in evidence |

#### G. Run logging, UI and security (`tests/notifications.test.mjs`, `tests/ui.test.mjs`)

| ID | Scenario | Expected |
|---|---|---|
| RUN-01 | One due type | One `RunLog` row with mapped counts |
| RUN-02 | No due workflow | `DRY_RUN_NO_WORKFLOW`; no eligible events |
| RUN-03 | Evaluation error | `DRY_RUN_FAILED` with summary; no partial send |
| RUN-04 | Audit evidence | Redacted decisions, no raw recipients |
| RUN-05 | Write set | Only `RunLog`/`AuditLog`; no `SendLog`/financial writes |
| RUN-06 | Date-typed cells | JSON-safe output |
| UI-01 | Notifications page | Loads; preview and record controls |
| UI-02 | Decision filters | Workflow/channel/decision/reason |
| UI-03 | Dry-run badge | Visible; no send control |
| UI-04 | Dashboard latest run | Shows dry-run mode and “scheduler not installed” |
| UI-05 | Exceptions | Due/missed/template/conflict/readiness items |
| UI-06 | Error state | Visible, not blank |
| UI-07 | Accessibility | Labelled controls, focus, mobile, scroll-contained tables |
| SEC-01 | Non-owner | Denied for all notification RPCs |
| SEC-02 | Anonymous | Denied |
| SEC-03 | Provider/trigger APIs | None in `src/`; no trigger installed |
| SEC-04 | Settings live flags | `CONFIG_CONFLICT`; run refused |
| SEC-05 | Evidence privacy | No secrets or full contact data |
| SEC-06 | Fixture integrity | `npm run validate:data` and `npm run security:scan` pass |

### 14.3 Fixture oracle test

The primary test loads the canonical CSVs into the existing mock workbook runtime and calls the pure planner for the three dates:

```text
2026-11-20 / LEASE_RENEWAL
2026-11-25 / UPCOMING_RENT
2026-12-06 / OVERDUE_RENT
```

It asserts:

1. All 300 `ExpectedNotifications` rows match on `should_send`, `reason_code`, `event_key`, `amount_snapshot_cents` and `rent_period_or_lease_end`.
2. All 3 `ExpectedRuns` rows match on eligible tenant count, email/SMS sendable counts, total sendable and suppressed channel rows.
3. The fixture itself is unchanged; the test reads it, never writes it.

This is the strongest evidence that the engine implements the accepted business rules rather than a parallel interpretation.

### 14.4 Live DEV verification matrix

Run on a temporary versioned deployment pointed at a disposable synthetic workbook copy, using the owner bearer token and headless Chrome method recorded for INC-04/INC-05. Do not modify the baseline DEV workbook.

| ID | Check | Expected |
|---|---|---|
| LIVE-01 | Anonymous `/exec` | Redirect to Google sign-in |
| LIVE-02 | Owner health | `DEV`, dry run, live send/email/SMS disabled |
| LIVE-03 | Preview 2026-11-20 | Exact renewal oracle: 3 / 3 / 2 / 5 |
| LIVE-04 | Preview 2026-11-25 | Exact upcoming oracle: 47 / 43 / 42 / 85 |
| LIVE-05 | Preview 2026-12-06 | Exact overdue oracle: 32 / 28 / 29 / 57 |
| LIVE-06 | Per-tenant anchors | T-001, T-007, T-010, T-015, T-016, T-018, T-019, T-026, T-044, T-048–T-050, T-009, T-003/T-004, T-006 |
| LIVE-07 | Record one dry run | `RunLog` + `AuditLog` rows; no `SendLog` change |
| LIVE-08 | Repeat dry run | Idempotent; no duplicate evidence |
| LIVE-09 | Provider/trigger | No MailApp/UrlFetchApp/ScriptApp use; no trigger |
| LIVE-10 | UI | Notifications page, filters, dry-run badge, dashboard latest run |
| LIVE-11 | Evidence | Redacted, stored outside Git |
| LIVE-12 | Cleanup | Temp deployment removed; disposable workbook retired; baseline DEV unchanged |

Live verification is **not** a claim of email/SMS delivery, and it does not satisfy PRE-06/PRE-07/PRE-09.

---

## 15. External prerequisites

| Gate | Current status (accepted baseline) | INC-06 impact | Blocking? |
|---|---|---|---|
| PRE-01 — source workbook sample | **Partial:** synthetic CSVs only; actual layout missing | INC-06 uses synthetic data only | Blocks production migration, not dry-run |
| PRE-02 — actual roster | **Pending:** fictional tenants only | No real recipient selection | Blocks production send |
| PRE-03 — signed lease terms | **Pending:** synthetic terms only | No guessed terms | Blocks production send |
| PRE-04 — fee policy/legal authorization | **Partial:** $150 amount/timing confirmed; per-lease authorization and legal review open | INC-06 previews only POSTED, lease-authorized fees; never posts | Blocks fee-inclusive production notices |
| PRE-05 — reconciliation procedure | **Implemented; formal sign-off pending** | INC-06 honors the existing READY gate | Blocks production overdue send |
| PRE-06 — sender identity/reply details | **Pending** | Test templates only; no send | Blocks production email |
| PRE-07 — Twilio/consent | **Pending** | No SMS path | Blocks production SMS |
| PRE-08 — timezone/sending window | **Pending:** America/New_York matches fixtures | Dry-run uses property-local date; live schedule needs approval | Blocks live scheduling |
| PRE-09 — template approval/test destinations/retry policy | **Pending:** test-only templates | Dry-run previews test copy; no send/retry | Blocks live notices |
| PRE-10 — backup folder | **Implementation present; folder not configured** | Dry-run evidence on a disposable copy requires a backup | Non-blocking for read-only preview |
| D2 — no $150 policy in DEV | **Open** from INC-04 | INC-06 does not create one or post fees | Blocks production fee posting |

Additional INC-06 prerequisites:

1. Owner review and approval of this plan.
2. Resolution or explicit acceptance of the policy decisions in §18.
3. Confirmation that dry-run evidence may be written to a disposable synthetic workbook, never the baseline DEV workbook.
4. An owner-authorized verification method (owner bearer token / headless Chrome) and a temporary versioned deployment.
5. Confirmation that no provider credentials are needed and all delivery flags remain disabled.
6. If a durable per-event preview table is requested, a separate schema-migration approval (PD-10).
7. If zero-fee overdue copy differs from the fixture template, PRE-09-approved wording (PD-06).

PRE-01, PRE-04, PRE-05 and D2 remain outstanding owner gates. INC-06 does not resolve them.

---

## 16. Risk assessment

| ID | Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| R-01 | Timezone/DST causes the wrong run date | Medium | High | Date-only arithmetic, property-local tests, fail closed on invalid timezone | Low |
| R-02 | Month-end/leap-year error in upcoming date | Medium | High | Exhaustive calendar table, fixture oracle | Low |
| R-03 | Renewal month clamp error | Medium | Medium | Clamp tests including leap February | Low |
| R-04 | Stale READY or direct Sheet edit produces an inaccurate overdue notice | Medium | High | Effective readiness, blocker recomputation, stale-timestamp check, protected tabs | Medium; direct edits remain a data-governance risk |
| R-05 | Hold semantics over- or under-suppress | High | High | Explicit PD-01/PD-02; preserve INC-04; tests for period/lease/unrelated/cleared holds | Medium until policy approved |
| R-06 | Template ambiguity or incorrect zero-fee wording | Medium | Medium | Fail closed; PRE-09; PD-06; no invented legal text | Medium |
| R-07 | Duplicate or missed reminder | Medium | High | Deterministic event keys, blocking-status table, dry-run no reservation, idempotent run ids | Low |
| R-08 | Sheets date/type coercion corrupts a comparison | Medium | Medium | Reuse normalizers; typed columns; JSON-safe boundary | Low |
| R-09 | Synthetic fixture hides production data differences | High | Medium | Synthetic-only scope; PRE-01; production mapping deferred | Medium |
| R-10 | Accidental provider/trigger activation | Low | Critical | No provider imports; no trigger install; flags fail closed; security scan | Low |
| R-11 | `RunLog`/`AuditLog` evidence exceeds cell limits | Low | Medium | Compact redacted summary; reproducible preview; no silent truncation | Low |
| R-12 | 50-tenant preview misses the performance target | Low | Medium | One snapshot, in-memory indexes, no per-tenant reads | Low |
| R-13 | Tenant PII leaks into evidence or Git | Medium | High | Mask recipients; owner-only evidence outside Git; security scan | Low |
| R-14 | Concurrent write during preview creates an inconsistent decision set | Low | Medium | Snapshot timestamp; re-read before live reservation; lock only for evidence | Low |
| R-15 | Script Property and Settings flags disagree | Low | High | Read both; any true live flag → `CONFIG_CONFLICT` and refuse | Low |
| R-16 | Unresolved policy decisions are implemented by assumption | High | High | §18 approval checklist; stop before coding | Low after approval |

---

## 17. Proposed implementation sequence

Each step ends with focused tests and a reviewable result. No step enables delivery or installs a trigger.

| Step | Deliverable | Files | Gate |
|---|---|---|---|
| 0 | Plan review and policy decisions | `docs/INC-06-PLAN.md` | Owner approves §18; no code |
| 1 | Pure calendar/timezone engine | `src/notifications/Calendar.gs`, `tests/notification-calendar.test.mjs` | CAL-01–20 green |
| 2 | Settings reader, event keys, duplicate classifier | `src/notifications/Settings.gs`, `src/notifications/Idempotency.gs`, tests | Config/idempotency tests green |
| 3 | Upcoming/overdue/renewal eligibility engine | `src/notifications/Eligibility.gs`, `tests/notifications.test.mjs` | 300/300 oracle decisions; 3/3 aggregate rows |
| 4 | Template selection and rendering | `src/notifications/Templates.gs`, tests | TPL tests green; no unresolved placeholder |
| 5 | Dry-run orchestrator, `RunLog`/`AuditLog`, reservation primitives | `src/notifications/Dispatcher.gs`, tests | RUN/idempotency tests green; no `SendLog` writes in dry run |
| 6 | Owner-only RPCs and trigger-safe auth helper | `src/Code.gs`, `src/security/Auth.gs`, `tests/foundation.test.mjs` | SEC-01/02/03 green |
| 7 | Notifications UI and dashboard integration | `src/ui/Index.html`, `tests/ui.test.mjs`, `eslint.config.mjs`, `tests/helpers/apps-script.mjs`, `tests/tooling.test.mjs` | UI tests green; tooling push list updated |
| 8 | Full local gate | `package.json`, `APP_VERSION_` | `npm run check` exit 0; fixture integrity; security scan |
| 9 | Live DEV verification on disposable copy | Temporary deployment only | LIVE-01–12 pass; baseline unchanged; evidence outside Git |
| 10 | Implementation report and stop | `docs/INC-06-REPORT.md`, `README.md`, `docs/READINESS-CHECKLIST.md`, config docs | Report reviewed; no INC-07, no PROD, no live send |

**Suggested build order rationale**

- Calendar first: every workflow depends on it, and it is fully pure/testable.
- Idempotency second: event keys must be fixed before eligibility decisions are emitted.
- Eligibility third: the fixture oracle gives immediate, precise feedback.
- Templates fourth: rendering depends on the decision shapes.
- Dispatcher fifth: it composes the pure pieces and adds evidence.
- RPC/UI last: they expose already-tested behavior.

**Definition of done for INC-06**

- All acceptance criteria in §14.1 pass.
- The 300-row fixture oracle and 3 aggregate rows match exactly.
- `npm run check` passes, including fixture integrity and security scan.
- Live DEV verification passes on a disposable copy; the baseline DEV workbook/deployment is unchanged.
- No email, SMS, provider call, trigger, fee posting or production deployment exists.
- `docs/INC-06-REPORT.md` records files, tests, evidence, defects and outstanding gates.
- Work stops at the review gate; INC-07 is not started.

---

## 18. Unresolved policy decisions

These are **not** implemented by assumption. Each needs an owner decision before or during the corresponding implementation step. The recommended default is listed so the owner can approve it explicitly.

> **Approval record (2026-11-22):** all decisions below were approved with the recommended default except PD-01, PD-07 and PD-12, which carry the owner amendments recorded in [`INC-06-REPORT.md`](INC-06-REPORT.md). Implementation was authorized in DRY_RUN mode only.

| ID | Decision | Why it matters | Recommended default | Needed by |
|---|---|---|---|---|
| PD-01 | Do active holds suppress upcoming and renewal notices, or only overdue? | The PRD explicitly ties holds to overdue; extending them to upcoming/renewal is safer but not stated | Apply the same period/lease coverage rule to all three workflows; report the hold and reason | Step 3 |
| PD-02 | Should one tenant’s hold block the whole overdue batch (current READY behavior), or only exclude that tenant? | INC-04 currently makes any hold a period-level READY blocker; changing it would alter accepted rules | Preserve INC-04: whole-period block. If the owner wants per-tenant exclusion, treat it as a separate INC-04 policy change, not INC-06 | Step 3 |
| PD-03 | May the dispatcher auto-generate a missing next-month rent charge? | Auto-generation is a financial mutation and would happen inside a “dry run” | No. Report `NO_NEXT_RENT_CHARGE` and require the owner to generate the charge through the existing workflow | Step 3 |
| PD-04 | Should INC-06 add a stale-READY timestamp check beyond INC-04 blockers? | Direct Sheet edits can add a reconciled payment without invalidating READY | Add the read-only `STALE_READINESS` check and block the preview; do not change INC-04’s stored gate | Step 3 |
| PD-05 | Should prior balances appear in the overdue message? | PRD requires separate disclosure; merging would be inaccurate | Separate `prior_balance` placeholder; never merge into `period_balance`. Template copy requires PRE-09 approval | Step 4 |
| PD-06 | How should zero-fee overdue copy read? | The fixture template always mentions an approved fee | Use an approved no-fee variant or a controlled conditional block; do not invent wording in code | Step 4 |
| PD-07 | How should an unreconciled **unallocated** payment affect the tenant? | It does not reduce period rent, but it may signal incomplete reconciliation | Warn; do not reduce balances; suppress only if the owner wants stricter fail-closed behavior | Step 3 |
| PD-08 | Does `preferred_channel` narrow sends, or is consent the only channel rule? | The fixture expects both consent-eligible channels | Follow consent/contact only; treat preference as informational for MVP | Step 3 |
| PD-09 | What if more than one active template exists for a type/channel? | Guessing a version risks sending unapproved copy | Fail closed with `TEMPLATE_CONFLICT`; require the owner to deactivate the extra version | Step 4 |
| PD-10 | Is `RunLog` + `AuditLog` evidence sufficient, or is a durable per-event preview tab required? | A new tab means a schema migration; AuditLog cells have size limits | Keep the existing schema; store a compact redacted summary and reproduce the full preview on demand. Revisit in INC-09 if needed | Step 5 |
| PD-11 | What happens after a missed schedule date? | The PRD forbids silent late sends | Report `MISSED`; no automatic catch-up. A future owner-authorized late-send flow belongs to INC-07/INC-09 | Step 5 |
| PD-12 | Should a corrected lease end date create a new reminder? | The canonical event key includes the end date, so it will | Accept the new key; surface the prior send in the preview. Confirm the owner wants this behavior | Step 3 |
| PD-13 | Should renewal cover `FUTURE` leases? | A signed future term already closes the current renewal | Only `ACTIVE` leases with a future end date; exclude `FUTURE`/`EXPIRED` | Step 3 |
| PD-14 | What are the `RunLog` count semantics? | `eligible_count`/`held_count` could mean tenants or channels | `eligible_count` = unique tenants/leases with at least one planned channel; `held_count` = suppressed channel rows; `sent_count` = 0; `failed_count` = evaluation errors | Step 5 |
| PD-15 | May the dry-run RPC write evidence to the baseline DEV workbook? | It is a mutation and could pollute the accepted baseline | No for verification; use a disposable copy. Production dry-runs may write evidence only after owner approval | Step 9 |
| PD-16 | Is the `$150` fee the amount for all leases, or only those with an active per-lease policy? | INC-04 requires per-lease authorization; D2 remains open | Only leases linked to an active policy; otherwise rent-only with `FEE_POLICY_NOT_AUTHORIZED` warning. Never hard-code `$150` | Step 3 |
| PD-17 | For the upcoming reminder, is the amount the POSTED rent charge or `Leases.rent_cents`? | A future rent change must not be misstated; the charge is the billed amount | Use the POSTED target-period rent charge and warn if it differs from the lease rent | Step 3 |

If any decision is unresolved when its step begins, stop and record it rather than inventing a rule.

---

## 19. Approval checklist

- [x] Plan reviewed against the PRD, architecture, implementation plan, INC-04/INC-05 reports and readiness checklist.
- [x] Owner confirms the three workflow date rules and the fixture oracle counts.
- [x] Owner resolves or accepts PD-01 through PD-17 (three amendments recorded).
- [x] Owner confirms no email, SMS, provider call, trigger or fee posting is in scope.
- [x] Owner confirms synthetic data only; live verification used the existing synthetic DEV deployment read-only.
- [x] Owner confirms the evidence format (`RunLog` + redacted `AuditLog`) — implemented and locally verified; no evidence was written to the baseline DEV workbook (PD-15).
- [x] Owner confirms PRE-01, PRE-04, PRE-05 and D2 remain open.
- [x] Implementation was authorized only after this checklist was complete.

---

## 20. References

- [`01-PRD.md`](01-PRD.md) — FR-10–FR-16, §6.2–6.5, AT-01–AT-15.
- [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md) — notification engine, event keys, state model, scheduler.
- [`03-IMPLEMENTATION-PLAN.md`](03-IMPLEMENTATION-PLAN.md) — INC-06 tasks and PRE gates.
- [`READINESS-CHECKLIST.md`](READINESS-CHECKLIST.md) — current gate status.
- [`INC-04-REPORT.md`](INC-04-REPORT.md) — late fees, holds, READY gate, D2.
- [`INC-05-REPORT.md`](INC-05-REPORT.md) — dashboard, I5-06 effective readiness, live verification method.
- `test-data/csv/ExpectedNotifications.csv` — 300 channel-level expected decisions.
- `test-data/csv/ExpectedRuns.csv` — 3 aggregate expected run rows.
- `test-data/README.md` and `test-data/DATA-DICTIONARY.md` — synthetic cases, reason codes and send-key patterns.
- `src/services/LedgerMath.gs`, `RentLedger.gs`, `Reconciliation.gs`, `LateFee.gs`, `Dashboard.gs` — accepted calculation and gate implementations.
