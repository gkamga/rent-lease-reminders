# INC-08 Implementation Plan — Twilio SMS, Consent and Operational Controls

**Product:** Rent & Lease Reminder Manager\
**Increment:** INC-08 — Twilio SMS, consent and operational controls\
**Status:** **Planning remains authoritative; Step 1 is implemented, merged and closed.** Step 1 (SMS configuration gate) was authorized separately, merged in PR #5 (merge `3e49476`) and recorded closed at `1fbff42`. **Steps 2–14 are not authorized for implementation by this document.** No Twilio account, phone number, sender registration, credential, SMS, trigger, deployment or production configuration has been created or changed by this plan. The Step 2 proposal is a companion planning document, revised on 2026-11-23 to the owner's simplified authorization scope: [`INC-08-STEP2-PROPOSAL.md`](INC-08-STEP2-PROPOSAL.md).\
**Baseline:** accepted `main` at `1fbff42` (Step 1 merged and closed); the original plan was prepared against `ff2d301` (INC-07 merged and closed).\
**Date:** 2026-11-23\
**Plan version:** 1.3 — Step 2 simplified scope recorded; approved decision register unchanged\
**Audience:** Landlord/owner, developer, QA/reviewer

**Revision 1.1 (owner review).** This revision retains the Google Apps Script + Sheets architecture, the Twilio Messaging Service design, the INC-06 decision engine and the no-public-webhook decision. It changes five things:

1. `SmsConsent.gs` now includes **inbound keyword reconciliation** by polling Twilio Messages, with an explicit watermark, pagination, deduplication and fail-closed policy. §6.9 and §7.3 document the verified API behavior and its limits.
2. `21610` is handled both **synchronously at submission** and **asynchronously during SID/status polling**. §6.7 and §7.7 define the state changes.
3. A2P brand class is a **conditional decision tree on verified EIN and legal status**, not a flat recommendation. §4.3 and PD-38.
4. Every production template must **identify the landlord and carry STOP language**; a first-message enrollment confirmation carries frequency, rates, HELP and STOP. §6.10 and PD-66.
5. Per-run, **per-day and per-month** recipient/segment/spend caps replace the single per-run cap; the budget includes number, campaign, carrier and one-time registration fees. §4.6, §9.1 and PD-55/PD-68.

No implementation is authorized by this revision. The Step 1 proposal is in §14.5.

**Revision 1.2 (Step 1 closure).** This revision records status and traceability only. It does not change any approved design decision, acceptance criterion or decision-register entry (PD-36–PD-70 remain as approved). It:

1. records that Step 1 (the SMS configuration gate) was implemented, reviewed, merged in PR #5 (merge `3e49476`) and closed at `1fbff42`;
2. updates the baseline from `ff2d301` to `1fbff42` while preserving the original planning baseline;
3. marks §14.5 as the historical approved Step 1 scope, now implemented;
4. adds the separate Step 2 consent/opt-out proposal as a companion planning document, not part of this plan's authorization.

Steps 2–14 remain unauthorized. The Step 2 proposal is [`INC-08-STEP2-PROPOSAL.md`](INC-08-STEP2-PROPOSAL.md).

**Revision 1.3 (final Step 2 scope).** This revision records the owner's finalized Step 2 business requirements and the simplified architecture. It changes no approved decision (PD-36–PD-70 remain as approved) and adds no implementation authorization. It:

1. replaces the Step 2 proposal's earlier consent infrastructure — a dedicated consent service, HMAC suppression ledger and sharding, write-ahead journal, inbound reconciliation engine, complex state machine and consent-specific storage — with an owner authorization checkbox, bulk authorization, `AuditLog` lease evidence and a small send gate;
2. keeps the existing `sms_consent`, `sms_opt_out`, eligibility, `SendLog`, event-key and idempotency rules unchanged;
3. records that no new tab, column or Script Property is added by Step 2;
4. amends only the Step 2 delivery rows and the affected explanatory sections below; the earlier wording remains visible where it describes a later authorized step or a superseded proposal.

Step 2 remains unauthorized. PR #6 is documentation-only.

---

## 0. Authorization and scope statement

This document prepares INC-08 for review. Step 1 has since been authorized, implemented, merged and closed; the remaining steps deliberately stop before implementation.

It does **not**:

- buy or configure a Twilio account, number, Messaging Service, brand, campaign or verification;
- create Twilio credentials or put any credential in the repository, Sheet, HTML or logs;
- send an SMS, including a test SMS;
- install or change a trigger, scheduler or deployment;
- enable `SMS_ENABLED`, `SMS_SEND_MODE=LIVE` or any production communication;
- change the accepted INC-06 decision engine, INC-07 email behavior, financial rules, schema or production configuration;
- claim that Twilio registration, consent or legal review is complete.

Every external action in §4, §10 and §12 is an **owner prerequisite** or a **separately authorized step**. If a decision is unresolved when its step begins, stop and record it rather than implementing an assumption.

**Stop point for this plan:** after owner review of §12 (decision register and prerequisites). Step 1 was authorized separately under that review and is complete. Every later step begins only after explicit owner approval of the decisions it depends on and a separate authorization for any provider call. PD-70 remains deferred.

---

## 1. Executive summary

INC-06 decides *who should receive what, and why*, deterministically, for three notice types and two channels. INC-07 adds an email delivery path that reuses those decisions. INC-08 adds the **SMS delivery path** for the SMS decisions that already exist, plus the consent, opt-out, suppression, status and operational controls required to use a US A2P sender safely.

### 1.1 What INC-08 adds

| Area | Addition |
|---|---|
| SMS provider | Twilio Programmable Messaging over `UrlFetchApp`, using a Messaging Service and a registered US 10DLC local number. |
| Reuse | The existing `Eligibility.gs` SMS decisions, event keys, `SendLog` state machine, `RunLog`/`AuditLog`, templates, locks and owner gates. |
| Consent | Explicit `sms_consent` plus sticky `sms_opt_out`, with consent/opt-out evidence recorded in `AuditLog`; no implied consent from a phone number. |
| Inbound reconciliation | Best-effort polling of Twilio **inbound Messages** for exact STOP/START/HELP keywords, with a persisted UTC watermark, overlap window, pagination cap, SID dedupe and unmatched-sender review. It supplements — never replaces — the provider block. **No public inbound webhook.** |
| Opt-out | Twilio Advanced Opt-Out is the provider-level block. The app records an opt-out from synchronous `21610` at submission **and asynchronous `21610` observed during SID/status polling**, and reconciles inbound STOP messages where Twilio exposes them. START/UNSTOP never auto-clears a local opt-out. |
| Delivery status | Owner-triggered and run-start polling of Twilio message status by SID; `ACCEPTED` is not treated as delivered. Status polling also feeds consent reconciliation. |
| Safety | A separate SMS mode matrix, two live keys, an independent SMS kill switch, **per-run, per-day and per-month recipient/segment/spend caps**, balance and usage preflight, and no automatic retry of ambiguous outcomes. |
| Templates | Every production template identifies the landlord and carries STOP language; a one-time enrollment confirmation carries brand, purpose, frequency, rates, HELP and STOP. |
| Registration | A2P brand class is conditional on verified EIN and legal status: Sole Proprietor only without an EIN; Low-Volume Standard or Standard only with a verifiable EIN. |
| Testing | Fake `UrlFetchApp` tests, inbound-poller fixtures, a synthetic sandbox, and one separately authorized provider test to the owner's handset in application TEST mode. |
| Operations | A delivery status panel, exception queue, redacted evidence, retry/resolve owner RPCs and a documented rollback. |

### 1.2 Selected design

| Decision | Selection | Reason |
|---|---|---|
| Provider | Twilio Programmable Messaging | Existing architecture names Twilio; one REST endpoint; SIDs and statuses are observable. |
| Transport | `UrlFetchApp` confined to one adapter module | No new hosting; only `script.external_request` is added. |
| Sender | Messaging Service SID with one registered local 10DLC number | Centralizes opt-out, number changes and sticky sender; avoids hard-coding a `From` number. |
| Registration | Conditional on verified EIN and legal status: Sole Proprietor only when the sender is an individual/sole proprietor **without** an EIN; Low-Volume Standard when a registered entity has a verifiable EIN; Standard only above the volume threshold | Twilio does not permit an applicant with an EIN to register as Sole Proprietor. The class must be selected from verified facts, not cost preference. |
| Inbound STOP | No public endpoint. Twilio Advanced Opt-Out is authoritative; `21610` is handled synchronously and asynchronously; inbound Messages are polled as best-effort evidence | Apps Script cannot read the `X-Twilio-Signature` header (§7.2). Polling improves local state but Twilio publishes no opt-out-list API and may filter keywords before webhooks, so provider block remains the guarantee. |
| Delivery status | Polling by SID / list-by-date; no status callback | Satisfies FR-20 without exposing the owner-only application; also surfaces asynchronous `21610`. |
| Consent | Existing booleans + required `AuditLog` evidence; no new tab or column; no consent-specific storage in Step 2 | Minimal schema change; evidence remains queryable and append-only; the owner authorizes after verifying signed-lease initials. Inbound polling, if later authorized, uses the runtime state described in §6.9. |
| Consent sync | Inbound keyword reconciliation before every LIVE run; watermark with overlap; SID dedupe; unmatched senders queued for review | Detects STOP/HELP/START where Twilio exposes them without adding a public endpoint or a second runtime. |
| Caps and budget | Per-run, per-day and per-month recipient/segment/spend caps; Twilio Usage Records cross-check; balance preflight | Prevents an uncontrolled partial batch or cost overrun at realistic carrier-inclusive prices. |
| Templates | Business-name and STOP required in every template; enrollment confirmation with frequency/rates/HELP/STOP; GSM-7 and length policy | Meets carrier/campaign expectations for the first message and every subsequent notice. |
| Idempotency | Existing `SendLog` event key + `RESERVED → SUBMITTING → ACCEPTED/FAILED/UNKNOWN_REVIEW` | Already proven in INC-06/07; Twilio has no documented client idempotency token on Create Message. |
| Unknown outcomes | Owner-reviewed reconciliation against Twilio message history | A timeout may mean the message was created; blind retry risks a duplicate. |
| Test isolation | `SMS_SEND_MODE=TEST` in DEV, owner allowlist, TEST envelope, no `SendLog` writes | A provider test cannot consume a production event key or contact a tenant. |

### 1.3 Safety invariants

These must hold in code, tests and review:

1. **No send without a valid SMS mode.** `DISABLED` sends nothing. `TEST` is DEV-only and allowlist-only. `LIVE` is PROD-only.
2. **No production key from TEST.** A TEST SMS never writes `SendLog` and never marks a production event accepted.
3. **No SMS without consent.** `sms_consent=true`, `sms_opt_out=false`, a valid approved-country E.164 number and an approved template are all required; a missing phone, consent or permission suppresses the channel only.
4. **No SMS after STOP.** Twilio's block is authoritative. A synchronous `21610`, an asynchronous `21610` seen during status polling, or a reconciled inbound STOP sets local opt-out and is never overridden automatically.
5. **No duplicate submission.** The canonical event key is reserved under lock before the provider call; any blocking prior row prevents another automated submission.
6. **No network while the script lock is held.** Reservation and finalization are short locked Sheet operations; the Twilio call happens between them.
7. **No automatic retry after an ambiguous outcome.** Timeout, 5xx or lost response becomes `UNKNOWN_REVIEW`.
8. **No stale amount or stale consent.** Eligibility, consent, contact, template and (for overdue) readiness are rechecked immediately before reservation.
9. **No overdue bypass.** The accepted READY/hold/fee/reconciliation gates are unchanged.
10. **No financial mutation.** INC-08 writes only `SendLog`, `RunLog`, `AuditLog` and the tenant consent/opt-out fields; it never posts a fee, changes a balance or marks a period READY.
11. **No raw phone number or body at rest in evidence.** Store masked recipients, SIDs, status codes and payload digests.
12. **No secrets in the workbook, HTML, Git or logs.** Twilio credentials live only in Script Properties.
13. **No public webhook in the owner-only project.** No `doPost`, no anonymous deployment and no secret-in-URL workaround.
14. **No production trigger or deployment in the code-only phase.** The scheduler remains an operational prerequisite.
15. **No weakening of INC-06/INC-07.** The 300-decision oracle and 194 balances remain unchanged; email behavior remains green.
16. **No automatic re-consent from START.** A START/UNSTOP observation is evidence for owner review only; it never clears `sms_opt_out` or sets `sms_consent`.
17. **No opt-out-list claim.** Twilio does not expose its blocked-number list through the REST API or Console. Inbound polling is best-effort evidence, not proof that every STOP was observed; the provider block remains the guarantee.
18. **No LIVE send with stale or failed consent reconciliation.** If the inbound sync cannot complete, or the watermark is older than the configured maximum, a LIVE run is blocked rather than sending on stale consent state.
19. **No production template without landlord identity and STOP language.** Every production SMS identifies the landlord/business and includes an opt-out instruction; the first enrollment message includes frequency, rates, HELP and STOP.
20. **No uncontrolled cost.** Per-run, per-day and per-month recipient, segment and spend caps are enforced before reservation; the monthly figure includes number, campaign, carrier and registration fees.

---

## 2. Confirmed baseline and integration points

### 2.1 Accepted components INC-08 must reuse

| Component | Location | INC-08 use | Change allowed? |
|---|---|---|---|
| Calendar/time zone | `src/notifications/Calendar.gs` | Same run date and due-workflow rules | No |
| Notification settings | `src/notifications/Settings.gs` | Baseline flag validation; SMS mode composes with it | Additive only |
| Templates | `src/notifications/Templates.gs` | Select, approve and render SMS copy; segment warnings | Add SMS-specific validation |
| Eligibility | `src/notifications/Eligibility.gs` | SMS decisions, event keys, amounts, holds, readiness | **No decision-rule change** |
| Event keys/state machine | `src/notifications/Idempotency.gs` | Reservation, submission, finalization, duplicate classification | Additive: SMS status transitions and `UNDELIVERED` classification |
| Dry-run orchestration | `src/notifications/Dispatcher.gs` | Snapshot, redaction, `RunLog`/`AuditLog`, trigger entry point | Add SMS mode branch |
| Email delivery | `src/notifications/Email*.gs` | Proven pattern for mode gates, planner, dispatcher, TEST isolation | No behavior change; only cross-channel flag validation |
| Trigger installer | `src/notifications/TriggerInstaller.gs` | Existing private installer remains the only `ScriptApp` module | No change |
| Auth | `src/security/Auth.gs` | `requireOwner_`; `requireScheduledOwner_` for triggers | No weakening |
| Storage | `src/services/Storage.gs` | Locks, append, row update, flush-before-release | No change |
| Schema | `src/services/Schema.gs` | Extend `EVENT_KEY_PATTERN_` additively with `SMS_ENROLLMENT` for the one-time confirmation; no tab or column change | Additive only |
| Ledger/reconciliation | `src/services/RentLedger.gs`, `Reconciliation.gs`, `LateFee.gs` | Read-only inputs to eligibility | No change |
| UI | `src/ui/Index.html` | SMS delivery panel, consent/opt-out controls, exceptions | Additive |

### 2.2 Data model reused without migration

| Tab | Relevant columns | INC-08 use |
|---|---|---|
| `Tenants` | `phone_e164`, `sms_consent`, `sms_opt_out`, `preferred_channel`, `active`, `name`, `property`, `unit` | SMS eligibility, consent and suppression. |
| `Templates` | `template_id`, `notice_type`, `channel`, `body`, `version`, `approved_by`, `active` | One active approved SMS template per notice type. |
| `SendLog` | `event_key`, `run_id`, `notice_type`, `tenant_id`, `lease_id`, `rent_period`, `channel`, `recipient_masked`, `amount_snapshot_cents`, `template_version`, `status`, `provider_id`, `error_code`, `attempted_at`, `updated_at` | One row per SMS event; `provider_id` stores the Twilio Message SID. |
| `RunLog` | `run_id`, `job_name`, `scheduled_for`, `started_at`, `ended_at`, `status`, `eligible_count`, `sent_count`, `held_count`, `failed_count`, `error_summary` | One row per due workflow per channel run. |
| `AuditLog` | `audit_id`, `at`, `actor`, `action`, `entity_type`, `entity_id`, `reason`, `before_redacted`, `after_redacted` | Consent, opt-out, reservation, submission, status, retry and refusal evidence. |
| `Reconciliation` | `rent_period`, `status`, `ledger_revision`, `marked_ready_at`, `invalidated_at` | Overdue readiness and freshness guard (unchanged). |
| `Holds` | `tenant_id`, `rent_period_or_lease_id`, `active` | Overdue suppression and informational hold ids (unchanged). |
| `Settings` | `timezone`, `RUN_WINDOW_LOCAL`, safety flags | Read-only baseline; no secret. |

**No tab or column schema change is proposed for the default design.** Consent evidence is recorded in `AuditLog`; SMS delivery state reuses `SendLog`; SMS status details reuse `provider_id`, `error_code` and redacted audit evidence. The only schema-layer change is an additive `SMS_ENROLLMENT` alternative in `EVENT_KEY_PATTERN_` (no tab, column or migration). A new `SmsConsent` tab or `SmsEvents` tab would be a separate, explicit schema decision (PD-43, PD-41) and is not assumed.

### 2.3 Tooling and test harness

- Node.js 24 LTS, npm, Python 3.10+; `npm run check` is the local gate.
- `tests/helpers/apps-script.mjs` makes `MailApp`, `GmailApp`, `UrlFetchApp`, `ScriptApp`, `SpreadsheetApp` and `DriveApp` fail on any access.
- INC-08 adds an **opt-in** `UrlFetchApp` double for SMS tests. Every other test keeps the fail-closed proxy.
- Static tests currently assert that `MailApp` appears only in `EmailAdapter.gs`. INC-08 extends the boundary so `UrlFetchApp` and the Twilio host appear **only** in `SmsAdapter.gs`.
- The security scan rejects non-synthetic contact details. This plan and all evidence use placeholders or `.test` addresses and synthetic phone numbers only.

### 2.4 Accepted baseline counts

- 514 Node tests + 15 Python tests pass on `main` at `ff2d301`.
- 300/300 fixture channel decisions and 3/3 aggregate run rows match `ExpectedNotifications.csv`.
- 194/194 balances match the fixture oracle.
- No SMS, Twilio credential, provider call, production trigger or production deployment exists.

INC-08 must keep every one of these results green. The 300-decision oracle is the regression lock for “no decision-rule change.”

**One intentional test change.** `Config.gs` currently returns early when email is `DISABLED` and rejects any `SMS_ENABLED=true`; `EmailSettings.gs` has the same blanket check; and `tests/foundation.test.mjs`, `tests/email-settings.test.mjs`, `tests/trigger-installer.test.mjs` assert that rejection. INC-08 must replace those assertions with the approved email × SMS matrix (PD-40), because a valid SMS mode is no longer an email conflict. No decision, financial, template-rendering or email-delivery test may change. The implementation report must list every changed assertion and why.

---

## 3. Scope and acceptance criteria

### 3.1 In scope

- An SMS adapter for Twilio Programmable Messaging using a Messaging Service and a registered US 10DLC number.
- SMS mode configuration (`DISABLED` / `TEST` / `LIVE`), flag consistency, independent kill switch and credential validation.
- SMS-specific consent, opt-out, contact and suppression rules layered on the accepted SMS decisions.
- Best-effort **inbound keyword reconciliation** by polling Twilio Messages for exact STOP/START/HELP keywords, with watermark, overlap, pagination, SID dedupe, tenant matching and unmatched-sender review. No inbound body is retained.
- Provider-block detection (`21610`) at submission and during status polling, local opt-out persistence and audit evidence.
- SMS delivery status polling and mapping to the existing `SendLog` state machine, including asynchronous opt-out classification.
- Idempotent reservation/submission/finalization, stale-attempt recovery, owner retry and unknown-outcome reconciliation.
- SMS templates: landlord/business identity and STOP language required in every production template; GSM-7/length validation; one-time enrollment confirmation with frequency, rates, HELP and STOP; TEST envelope and TEST recipient isolation.
- Owner-only preview, TEST send, consent sync/backfill, enrollment confirmation, retry, resolve and status-sync RPCs.
- A2P registration-class validation conditional on verified EIN and legal status; the application never performs registration.
- Per-run, per-day and per-month recipient, segment and spend caps, a carrier-inclusive budget and usage cross-checks.
- A delivery status/exception panel in the existing UI.
- Synthetic tests, a sandbox verification design and a separately authorized single provider test to the owner's handset.
- Documentation, configuration inventory, rollback and an implementation report.

### 3.2 Out of scope

- Two-way SMS conversations, free-text inbound parsing, automated replies, or retaining inbound message bodies. The app classifies only exact STOP/START/HELP keyword classes for consent reconciliation.
- A public inbound webhook in the Apps Script application (§7 explains why).
- A guarantee that every carrier-level STOP is observable to the application. Twilio exposes no opt-out-list API; the provider block and `21610` remain authoritative.
- Marketing messages, promotional content, collections language or statutory notices.
- MMS, WhatsApp, RCS, voice, short codes, toll-free registration unless the owner selects it as an alternative (PD-37).
- International SMS beyond the owner-approved country codes; US/Canada 10DLC rules apply.
- Automatic retry of `UNKNOWN_REVIEW` or `UNDELIVERED`.
- A production trigger, production deployment, real tenant recipient or LIVE activation during the code-only phase.
- A new database, external server, Cloud Function, Cloud Run service, Twilio Function or other always-on component.
- Changes to eligibility dates, amount calculations, holds, reconciliation, fees or email behavior.

### 3.3 Requirements traceability

| Requirement | INC-08 responsibility | Evidence |
|---|---|---|
| FR-10 upcoming reminder (SMS) | Deliver the approved upcoming SMS decision | SMS send tests; oracle unchanged |
| FR-11 overdue notice (SMS) | Deliver only after the accepted reconciliation/hold/fee gates | Overdue guard tests; AT-04–AT-08 |
| FR-12 lease reminder (SMS) | Deliver the approved renewal SMS decision | Renewal SMS tests |
| FR-13 templates and preview | Approved SMS body, recipient/amount preview before enabling | Template tests; PRE-09 approval |
| FR-14 delivery/audit log | Event key, masked recipient, payload snapshot, timestamps, SID, status, error | `SendLog` + redacted `AuditLog` |
| FR-15 duplicate prevention | No second automated send for a blocking event key | Reservation/concurrency tests; AT-10 |
| FR-16 alerts and run history | Last run, failures, held/unknown events, owner alert | `RunLog`, alert tests, UI |
| FR-18 administration | Approved sender/test recipients/mode/consent; conditional brand class | Config tests; owner procedures |
| FR-20 SMS delivery polling (P1) | Poll Twilio status by SID; display delivered/undelivered where known; reconcile asynchronous opt-out | Status-sync and async-`21610` tests; FR-20 |
| Consent reconciliation | Poll inbound Messages for exact STOP/START/HELP; watermark, dedupe, fail closed | Inbound-sync tests; AT-11 |
| Initial-message disclosure | Landlord identity, STOP, frequency, rates, HELP in the enrollment confirmation | Template tests; campaign evidence |
| AT-10 double trigger/timeout | No automatic duplicate; ambiguous event `UNKNOWN_REVIEW` | Failure-injection tests |
| AT-11 missing phone/consent/opt-out | SMS suppressed; email unaffected; logged | Contact/consent tests |
| AT-12 provider error/expired credentials | Failure logged, owner alerted, safe retry | Adapter failure tests |
| AT-15 live test mode | Only designated test contact; production keys untouched | TEST-mode matrix |
| NFR reliability | Deterministic event keys, explicit unknown state, run log | State-machine tests |
| NFR security | Owner-only, minimal scope, no secrets/PII in logs or Git | Static/security tests |
| NFR operations | Balance/segment preflight, owner alerts, dashboard status | Runtime tests |

### 3.4 Acceptance criteria

| ID | Criterion |
|---|---|
| AC-01 | The SMS adapter submits exactly one plain-text SMS to one E.164 recipient through the configured Messaging Service; no media, no CC/BCC equivalent, no retry loop. |
| AC-02 | `SMS_SEND_MODE=DISABLED` refuses every send; `TEST` sends only to the DEV allowlist; `LIVE` is PROD-only; malformed or inconsistent flags fail closed. |
| AC-03 | A TEST SMS never writes `SendLog`, never uses a canonical production event key and never changes financial tabs. |
| AC-04 | An SMS is sent only when `sms_consent=true`, `sms_opt_out=false`, the tenant is active, the phone is a valid approved-country E.164 number and the template is approved. |
| AC-05 | A `21610` provider block sets `sms_opt_out=true`, records the source and timestamp, alerts the owner and prevents further automated sends until the owner clears it. |
| AC-06 | The canonical event key is reserved under lock before the provider call; a duplicate trigger, concurrent run or prior blocking row causes no second accepted send. |
| AC-07 | A timeout, 5xx or lost response becomes `UNKNOWN_REVIEW`; no automatic retry occurs. |
| AC-08 | A `FAILED` event can be retried only by the owner, with a reason, a payload digest and a full revalidation; `UNKNOWN_REVIEW` requires evidence to resolve. |
| AC-09 | Delivery status polling maps Twilio `queued/accepted/sending/sent` to application `ACCEPTED`, `delivered` to `DELIVERED`, and `undelivered/failed/canceled` to `UNDELIVERED`, with the SID and error code stored. |
| AC-10 | Overdue SMS requires effective `READY`, no blockers/holds, an eligible balance and the accepted amount snapshot. |
| AC-11 | SMS templates are one active approved row per notice type, contain only allowlisted placeholders, identify the landlord, include STOP language (HELP as well in the enrollment confirmation), and fit the configured length/encoding policy. |
| AC-12 | Consent and opt-out changes are audited with source, timestamp, actor and evidence reference; no consent is inferred from a phone number; a START observation never clears opt-out. |
| AC-13 | No `doPost`, anonymous deployment, public webhook or secret-in-URL endpoint is added to the owner-only project. |
| AC-14 | `SMS_KILL_SWITCH=true` stops SMS immediately, including between reservation and submission and before an owner alert; no redeploy is needed. |
| AC-15 | `RunLog` statuses and counts are accurate; owner alerts are aggregated, redacted and do not create `SendLog` rows. |
| AC-16 | Per-run, per-day and per-month recipient, segment, spend and time budgets stop the run before an uncontrolled partial batch; the remainder is held and reported. |
| AC-17 | The 300/300 decision oracle, 3/3 run rows, 194/194 balances and all existing Node/Python tests remain green, except the documented cross-channel flag assertions in `foundation`, `email-settings` and `trigger-installer`, which are replaced by the approved email × SMS matrix and listed in the report. |
| AC-18 | The manifest adds only `https://www.googleapis.com/auth/script.external_request`; no Gmail, Drive-wide, webhook or API-execution scope is added. |
| AC-19 | The code-only phase leaves `SMS_SEND_MODE=DISABLED`, `SMS_ENABLED=false`, no trigger, no deployment and no real SMS. |
| AC-20 | The single provider test is separately authorized, uses the owner's handset in TEST mode, sends at most one message, records redacted evidence and restores `DISABLED`. |
| AC-21 | PRE-01–PRE-10, D2 and the new SMS prerequisites are accurately recorded as open/partial, not silently resolved. |
| AC-22 | No tab/column schema migration is required for the default design; the only schema-layer change is the additive `SMS_ENROLLMENT` event-key alternative. If the owner selects a consent or event tab, the migration, import/export and backup path are tested. |
| AC-23 | Rollback is documented and exercisable: kill switch, disable mode, redeploy prior version, rotate credentials, preserve evidence. |
| AC-24 | Documentation, configuration inventory, test evidence and the implementation report are complete before any LIVE authorization is requested. |
| AC-25 | Inbound reconciliation polls Twilio Messages with a persisted UTC watermark, a bounded overlap window, explicit pagination limits, SID dedupe and client-side `direction=inbound` filtering; an exact STOP sets `sms_opt_out=true` with source, SID, timestamp and masked sender. |
| AC-26 | An exact START/UNSTOP is recorded as owner-review evidence only; it never clears `sms_opt_out`, never sets `sms_consent` and never triggers a send. |
| AC-27 | A synchronous or asynchronous Twilio error `21610` sets `sms_opt_out=true` with the correct source, marks the event failed/undelivered, alerts the owner and blocks further automated sends until the owner clears it with evidence. |
| AC-28 | Every production SMS template identifies the landlord/business and includes an opt-out instruction; the enrollment confirmation includes brand, purpose, frequency, “message and data rates may apply”, HELP and STOP, and is sent at most once per tenant/version using an `SMS_ENROLLMENT` key added additively to the event-key validator. |
| AC-29 | Per-run, per-day and per-month recipient, segment and spend caps are enforced before reservation; hitting any cap holds the remainder, records the reason, and never partially exceeds the cap. |
| AC-30 | LIVE configuration requires a verified brand class consistent with the owner's EIN and legal status; Sole Proprietor with an EIN, Low-Volume Standard without a verified EIN, or an unverified class blocks LIVE. |
| AC-31 | A LIVE run with a failed, incomplete or stale inbound consent sync is blocked before any send; the failure is recorded and alerted. TEST may continue with the failure recorded because no tenant is contacted. |
| AC-32 | Inbound bodies, raw phone numbers and secrets never appear in `SendLog`, `RunLog`, `AuditLog`, UI responses or logs; only keyword class, SID, timestamp and masked sender are retained. |

---

## 4. Twilio account, number, registration, credentials and pricing

> **Status:** none of this exists today. This section is an owner checklist and a cost design, not a completed setup. Fees and timelines are as published on 2026-11-23 and must be verified at purchase.

### 4.1 Account requirements

| Item | Requirement | Why |
|---|---|---|
| Account ownership | A paid Twilio account owned by the landlord, not a developer or agency | The brand/campaign and sender identity must match the business that sends the messages. |
| Account isolation | Prefer a dedicated Twilio subaccount named for this application if the owner uses Twilio elsewhere | Separates billing, API keys, sender pool and suspension blast radius. |
| Billing | A valid payment method, low-balance alert and optional auto-recharge | SMS and registration fees fail closed on insufficient balance. |
| Security | 2FA on the Twilio login; owner-only access; no shared credentials | The account can send messages and spend money. |
| Contact details | A monitored business email and phone number; a physical address | Brand/campaign registration and carrier review require contactable details. |
| Legal entity | Sole proprietor or registered business, with a matching legal name and address | A mismatch is a common campaign rejection cause. |
| Trial account | Do **not** use a trial account for production; trial messages are restricted and prefixed | The single provider test should validate the same paid path intended for production. |

### 4.2 Phone number options

| Option | Suitability for this project | Trade-offs |
|---|---|---|
| **US local 10DLC number** (recommended) | Best fit for ~50 US tenants and one landlord | Requires Brand + Campaign registration; monthly number and campaign fees; 10DLC throughput is adequate for 150 messages/month. |
| US toll-free number | Alternative if the owner has a public website with privacy/terms pages | No TCR campaign, but toll-free verification requires business registration details and public privacy/terms URLs; verification can take days to weeks. |
| Short code | Not justified | High monthly cost and a long approval process for ~150 messages/month. |
| Existing landlord mobile number | Not suitable for A2P | Consumer numbers are not a compliant automated sender; do not use a personal mobile as `From`. |

**Recommendation:** one Twilio-leased local 10DLC number in the property's area code, attached to a Messaging Service. A local number is familiar to tenants, supports two-way STOP/HELP at the carrier level and costs $1.15/month.

### 4.3 Registration sequence

1. Create/confirm the paid Twilio account and complete 2FA, billing and contact details.
2. Create a Trust Hub **Customer Profile** for the exact legal sender (registered entity or individual sole proprietor). The legal name, address and contact details must match the evidence the owner will register. Do **not** register under a developer or agency identity.
3. **Verify EIN and legal status, then select the brand class.** Twilio does not permit an applicant with an EIN to register as a Sole Proprietor. Apply this tree and record the evidence reference (never the EIN value itself):

| Verified facts | Permitted brand class | Notes |
|---|---|---|
| Registered legal entity; EIN verified; legal name/address match | **Low-Volume Standard** (recommended for ≤6,000 segments/day) or **Standard** if volume/trust-score requires it | A Sole Proprietor brand is **ineligible** when the applicant has an EIN. Low-Volume Standard costs about the same as Sole Proprietor and allows more numbers/throughput. |
| Individual/sole proprietor; **no** EIN | **Sole Proprietor** | One campaign and one number per campaign; ~1 MPS and carrier daily limits. A sole proprietor who later obtains an EIN can no longer use this class and must re-register. |
| Foreign-registered entity | **Low-Volume Standard** or **Standard** per Twilio's current rules | Requires legal review; do not assume US sole-proprietor eligibility. |
| EIN or legal status unverified or mismatched | **Do not register** | SMS stays `DISABLED`; record `SMS_BRAND_CLASS_UNVERIFIED`. |

   The application stores only `SMS_BRAND_CLASS`, `SMS_LEGAL_STATUS`, `SMS_EIN_VERIFIED`, `SMS_EIN_EVIDENCE_REF` and the approval timestamp. It never receives or stores the EIN, and it never performs registration.
4. Register the **Brand** in the selected class using the verified legal details. Do not send production traffic while the brand is pending or rejected.
5. Register a **Campaign** under the approved brand:
   - Use case: **Account Notifications** (rent and lease reminders) or the closest accurate available use case; do not label transactional notices as marketing.
   - Description: “Automated rent, overdue-rent and lease-renewal reminders to existing residential tenants who have given express SMS consent.”
   - Opt-in description: lease clause or separate signed consent form; consent is not a condition of tenancy; the tenant may opt out at any time.
   - Sample messages: the approved SMS templates and the enrollment confirmation with real brand/contact details, not fixture or “TEST” copy.
   - Opt-out/HELP: “Reply STOP to opt out. Reply HELP for help. Message frequency varies, up to 4 messages per month. Message and data rates may apply.”
   - Volume: approximately 50 tenants × up to 3 notices/month, plus at most one enrollment confirmation per tenant.
6. Create a **Messaging Service**, attach the approved local number, enable **Advanced Opt-Out**, and set a friendly name. Configure the standard STOP/START/HELP confirmations; the application does not send them.
7. Wait for brand and campaign approval. Do not send production traffic before approval.
8. Create a Twilio **API Key** (Standard) and store the SID and secret only in Apps Script Script Properties. Do not use the account Auth Token for routine sends.
9. Send one console test to the owner's handset and verify SID/status before configuring the application. This is a provider-console action, not an application send, and is covered by the separate owner authorization.

**Timelines:** brand registration is often minutes to days; campaign vetting commonly takes about 5 business days and can take several weeks; toll-free verification is commonly 3–5 business days but can take longer. Approval is not guaranteed. A rejected campaign must be corrected and resubmitted; do not send while pending.

### 4.4 Campaign content requirements

The campaign must truthfully describe the tenant experience. Prepare:

- the exact opt-in script or lease clause, with a date and version;
- the exact opt-out instruction and HELP instruction;
- the three notice types, the enrollment confirmation and sample copy;
- the frequency statement (“up to 4 messages per month”, including at most one enrollment confirmation);
- the “message and data rates may apply” statement;
- a public opt-in URL or a clear description/screenshot if Twilio requests one;
- the business name, address, contact email and phone;
- confirmation that consent is not a condition of tenancy;
- confirmation that the messages are account notifications, not marketing or collections.

The first message a tenant receives must identify the landlord/business, confirm the program, state the frequency and rates disclosure, and give HELP and STOP instructions. The enrollment confirmation template in §6.10 is the application's implementation of that requirement; the three recurring notices also identify the landlord and include STOP.

If the landlord has no public website, a 10DLC campaign under the applicable brand class is usually a better fit than toll-free verification, which expects public privacy/terms pages. The brand class itself is not a website decision: it follows the verified EIN/legal-status tree in §4.3 (PD-38).

### 4.5 Credentials and secret handling

| Key | Example shape | Secret? | Purpose |
|---|---|---|---|
| `TWILIO_ACCOUNT_SID` | `AC` + 32 hex | No (but private) | Account path in the REST URL. |
| `TWILIO_API_KEY_SID` | `SK` + 32 hex | No (identifier) | Basic-auth username. |
| `TWILIO_API_KEY_SECRET` | random string | **Yes** | Basic-auth password. |
| `TWILIO_MESSAGING_SERVICE_SID` | `MG` + 32 hex | No (but private) | Sender pool and Advanced Opt-Out. |
| `TWILIO_FROM` | `+1...` | No (but private) | Optional single-sender fallback; do not set together with a Messaging Service. |
| `TWILIO_AUTH_TOKEN` | random string | **Yes** | Not needed for Phase A; needed only by a future signature-validating proxy. |

Rules:

- Store all Twilio values in **Script Properties**, never in `Settings`, the Sheet, HTML, client responses, logs or Git.
- Use a dedicated API Key named `rent-manager-prod` (or `rent-manager-dev`); copy the secret once.
- Rotate the API Key on suspicion, staff change or at least annually. Revoke the old key in Twilio Console after the new key is verified.
- The adapter must never log the `Authorization` header, the key secret or the full request payload.
- The adapter must hard-code `https://api.twilio.com` and reject any other host; no URL may come from the workbook or the browser.
- If a future proxy validates `X-Twilio-Signature`, its Auth Token belongs in the proxy's secret store, not in the Apps Script project.

### 4.6 Pricing and budget

Published US pricing as of 2026-11-23 (verify at purchase; carrier fees change without notice):

| Item | Price | Notes |
|---|---:|---|
| Long-code rental | $1.15/month | Twilio-leased local number. |
| Toll-free rental | $2.15/month | Alternative; verification required. |
| SMS outbound | $0.0083/segment | Twilio base rate, long code/toll-free. |
| SMS inbound | $0.0083/segment | Inbound STOP/HELP is billed; Twilio's automatic confirmation is free. |
| Carrier fee, outbound | $0.0035–$0.005/segment | AT&T, T-Mobile, Verizon, US Cellular, others. |
| All-in outbound estimate | ~$0.012–$0.013/segment | Base + carrier; multi-segment messages multiply. |
| MMS outbound | $0.022/message + carrier | Out of scope. |
| Failed message fee | $0.001/message | Some failures; 21610 is rejected and unbilled. |
| Brand registration (Sole Proprietor / Low-Volume Standard) | $4–$4.50 one-time | TCR pass-through; verify current price at purchase. |
| Brand registration (Standard) | $44–$46 one-time | Includes secondary vetting; not needed at this volume. |
| Campaign vetting | $15 one-time | Non-refundable if denied; appeal fees may apply. |
| Campaign monthly (Sole Proprietor) | $2/month | One campaign; no EIN. |
| Campaign monthly (Low-Volume Standard/Mixed) | $1.50/month | Requires an EIN; one campaign is enough. |
| Campaign monthly (Standard) | $10/month | Higher volume/use case. |

**Realistic budget.** The operating volume is 50 tenants × 3 notices = 150 notice messages per month, plus at most 50 one-time enrollment confirmations in the first month and a few inbound STOP/HELP messages. Assume two segments per message for planning (the hard cap is two for notices; the enrollment confirmation may use up to three):

| Item | First month | Ongoing month |
|---|---:|---:|
| Outbound segments (200 messages × 2 segments × ~$0.013 all-in) | ~$5.20 | ~$3.90 (150 messages) |
| Enrollment confirmation segments (50 × 2 × ~$0.013) | included above | none |
| Inbound STOP/HELP (≈10 × $0.0083) | ~$0.08 | ~$0.08 |
| Twilio number | $1.15 | $1.15 |
| Campaign monthly (conservative $2) | $2.00 | $2.00 |
| One-time brand + campaign vetting | ~$19.50 | none |
| **Subtotal before tax** | **~$27.90** | **~$7.10** |
| **Conservative envelope (tax, carrier-fee changes, retries)** | **$40** | **$15** |

The PRD’s $5–$20/month planning range still holds. A Standard brand would add roughly $40 one-time and $8/month, and is not justified at this volume. Twilio prices exclude tax; 10DLC carrier fees are pass-through and can change without notice, so verify at purchase.

**Cost controls.** `SMS_MAX_RECIPIENTS_PER_RUN`, `SMS_MAX_SEGMENTS_PER_RUN`, `SMS_MAX_RECIPIENTS_PER_DAY`, `SMS_MAX_SEGMENTS_PER_DAY`, `SMS_MAX_SEGMENTS_PER_MONTH`, `SMS_MONTHLY_BUDGET_USD`, a balance preflight, a Twilio Usage Records cross-check and a low-balance alert. Do not enable auto-recharge without an owner-set cap. Hitting any cap holds the remainder and reports it; the run never partially exceeds the cap.

### 4.7 Trial account and testing constraints

- Twilio trial accounts prefix messages, restrict recipients to verified numbers and may not support the same 10DLC/Messaging Service path.
- Use the paid account, registered sender and Messaging Service for the single provider test so the test exercises the production path.
- A trial account is acceptable only for console experimentation, not for the application or tenant communication.
- The test recipient must be the owner's handset, not a tenant, and must not be a number stored on a tenant record.

### 4.8 Owner actions before implementation

1. Verify the legal entity/individual status and whether an EIN exists; record the evidence reference (not the EIN) and select the brand class from the §4.3 tree (PD-38). Decide local vs toll-free separately (PD-37).
2. Approve the legal entity, address, contact details, brand name and campaign use case.
3. Approve the opt-in script/lease clause, the enrollment confirmation, sample messages and STOP/HELP copy.
4. Register the brand, campaign, Messaging Service, Advanced Opt-Out and number in the approved class.
5. Create the API Key and store it in Script Properties only when implementation is authorized.
6. Approve the per-run/per-day/per-month caps and a conservative monthly budget with billing and low-balance alerts.
7. Confirm the single test handset and the named authorization terms; confirm it matches no tenant record.
8. Confirm legal/consent review, template disclosure review and data-retention review are complete.

---

## 5. Proposed SMS architecture

### 5.1 Component flow

```mermaid
flowchart TD
    T[Time-driven trigger<br/>dailyDispatcher_] --> M{SMS mode validator}
    R[Owner-only RPCs<br/>preview / test / consent sync / enrollment / retry / resolve / status] --> M
    M -- DISABLED --> D[INC-06 dry run]
    M -- TEST --> P[SMS planner]
    M -- LIVE --> I[Inbound consent sync<br/>Messages list, watermark, dedupe]
    I --> SS[Status sync<br/>SID polling, async 21610]
    SS --> P
    P --> C{Consent, opt-out,<br/>contact, template,<br/>run/day/month caps,<br/>balance and usage}
    C -- fail --> X[RunLog BLOCKED_* + owner alert]
    C -- pass --> E[INC-06 SMS decisions]
    E --> S[Per-event reservation<br/>under lock]
    S --> A[SmsAdapter.submitSms_<br/>UrlFetchApp, no lock held]
    A --> F[Finalize under lock<br/>ACCEPTED / FAILED / UNKNOWN_REVIEW]
    F --> L[RunLog + redacted AuditLog]
    L --> O[Owner alert if exceptions]
    A --> Q[Optional status sync<br/>GET message by SID]
    Q --> L
```

### 5.2 Proposed file layout

| File | Status | Responsibility |
|---|---|---|
| `src/notifications/SmsSettings.gs` | New | SMS mode matrix, flag consistency, credentials presence, kill switch, send window, per-run/day/month caps, budget, allowed country codes, conditional brand-class/EIN validation, inbound-sync configuration and consent/opt-out policy constants. Pure and testable. |
| `src/notifications/SmsConsent.gs` | New | **Step 2:** consent flag parsing, `evaluateSmsConsentGate_`, signed-lease authorization validation (tenant/lease binding and attestation), bulk validation, audit payload builders and redaction. **Later step, if authorized:** inbound keyword classification, watermark and SID-dedupe planning, tenant/phone matching, unmatched-sender queueing and fail-closed sync policy. Pure only; no network and no direct Sheet writes. The locked tenant write path applies the authorization. |
| `src/notifications/SmsAdapter.gs` | New | **The only module allowed to reference `UrlFetchApp` or `api.twilio.com`.** Strict payload validation, one POST, response parsing, error classification, status/balance GETs, **inbound Messages list pagination and Usage Records reads**. No retry loop. |
| `src/notifications/SmsPlanner.gs` | New | Pure planning: map INC-06 SMS decisions to work items, apply SMS suppression, TEST redirect, pilot, per-run/day/month recipient/segment/spend caps, ordering, budgets. No writes or sends. |
| `src/notifications/SmsDispatcher.gs` | New | Orchestration: inbound consent sync, run marker, stale-attempt recovery, status sync, pre-send guard, reservation/submission/finalization, asynchronous `21610` handling, run finalization, owner alerts. |
| `src/notifications/SmsTesting.gs` | New | Owner-only status, preview, TEST send, TEST dispatch, consent sync/backfill, enrollment confirmation, retry, unknown resolution, Twilio evidence lookup, status sync RPCs. |
| `src/notifications/Templates.gs` | Extended | SMS subject/body/approval/encoding/length checks; **landlord-name and STOP disclosure validation; enrollment-confirmation validation**; rendering unchanged. |
| `src/config/Config.gs` | Extended | Accept the validated SMS flag combinations while preserving every existing rejection when no SMS mode is configured. |
| `src/notifications/Settings.gs` | Extended | Additive SMS-aware validation; the accepted dry-run behavior remains the default. |
| `src/notifications/Templates.gs` | Extended | SMS subject/body/approval/encoding/length checks; rendering unchanged. |
| `src/notifications/Idempotency.gs` | Extended | Additive `ACCEPTED → DELIVERED/UNDELIVERED` status transition and `UNDELIVERED` classification; existing behavior preserved. |
| `src/services/Schema.gs` | Extended | Add `SMS_ENROLLMENT` to `EVENT_KEY_PATTERN_` so the one-time confirmation can use the same reservation/duplicate path; no tab or column change. |
| `src/notifications/Dispatcher.gs` | Extended | SMS-aware trigger branch; DISABLED/TEST keep the dry-run behavior. |
| `src/Code.gs` | Extended | Version/health; no generic send endpoint. |
| `src/ui/Index.html` | Extended | SMS delivery panel, consent/opt-out status, exceptions, confirmation-gated TEST/retry/resolve/status controls. |
| `src/appsscript.json` | Extended | Add only `script.external_request`. |
| `tests/sms-*.test.mjs` | New | Settings, consent, adapter, planner, dispatcher, failures, status, templates, testing, UI/security. |
| `tests/helpers/sms-runtime.mjs` | New | Fixture workbook plus an opt-in `UrlFetchApp` double; no network. |

### 5.3 Module boundaries

- **`SmsSettings.gs`** returns a frozen configuration object; it never reads the workbook during pure validation and never returns a secret value.
- **`SmsConsent.gs`** is pure for decisions: given a tenant, mode and prior state, it returns an allow/suppress decision and a reason code. In Step 2 it also validates owner authorization against the tenant's existing lease and builds the audit payload. A later authorized step may add inbound reconciliation: classifying exact keyword messages, matching sender numbers to tenants, planning ordered state changes, and returning the next watermark and processed-SID set. The locked tenant path applies writes; `SmsConsent.gs` performs no network call.
- **`SmsAdapter.gs`** receives a fully rendered payload and either returns a parsed Twilio result or throws one classified error. It also performs the read-only Messages-list and Usage-Records GETs and returns normalized records. It does not read Sheets, decide eligibility or write logs.
- **`SmsPlanner.gs`** is pure: decisions in, ordered work items out, plus cap/budget disposition. It makes no writes.
- **`SmsDispatcher.gs`** owns locks, state transitions, inbound and status synchronization, run lifecycle, recovery and alerts. It is the only module that composes the pieces.
- **`SmsTesting.gs`** is reachable only through owner RPCs in DEV/TEST or through LIVE recovery RPCs. It never writes `SendLog` for a TEST send.
- **`Code.gs`** exposes only owner-gated public functions; private helpers keep the trailing underscore.

### 5.4 Reuse of the decision engine — no rule change

The accepted `Eligibility.gs` already produces one decision per tenant/lease/channel for `UPCOMING_RENT`, `OVERDUE_RENT` and `LEASE_RENEWAL`, including:

- the canonical event key `NOTICE_TYPE|tenant_or_lease|period_or_date|SMS`;
- the SMS recipient and `recipient_masked`;
- the `SEND_IN_DRY_RUN` / `HOLD` / `SUPPRESS` / `ERROR` decision and reason code;
- the amount snapshot and breakdown;
- the selected template id/version and rendered `body_preview`;
- the existing readiness, hold, fee and amount rules.

INC-08 **does not change any of those rules**. It adds an SMS-specific planning layer, exactly as INC-07 added an email-specific planning layer:

1. Start from decisions where `channel === 'SMS'` and `decision === 'SEND_IN_DRY_RUN'`.
2. Apply the SMS mode/kill switch.
3. Refuse a LIVE plan when inbound consent sync is failed, incomplete or stale (§6.9).
4. Apply `sms_consent`, `sms_opt_out`, active status and approved-country E.164 validation.
5. Apply template approval, landlord-identity/STOP disclosure, GSM-7 and length checks.
6. Apply the TEST allowlist, pilot allowlist and prior-`SendLog` blocking check.
7. Apply per-run, per-day and per-month recipient/segment/spend caps, the balance/usage preflight and the time budget.
8. Produce deterministic work items ordered by notice type, tenant/lease id and event key.

Enrollment confirmations are not INC-06 notice decisions. They are planned separately from an owner RPC, one per tenant/template version, and count toward the daily/monthly caps and the per-tenant monthly frequency limit.

The 300-decision oracle remains the regression proof that the underlying decisions did not change. The SMS planner’s additional suppressions are reported separately in its own preview and tests.

### 5.5 SMS mode matrix

| `APP_ENV` | `SMS_SEND_MODE` | Allowed? | Scheduled trigger | Owner TEST RPC | Live retry/resolve/status |
|---|---|---|---|---|---|
| `DEV` | `DISABLED` | Yes | Dry run | No | No |
| `DEV` | `TEST` | Yes | Dry run only | Yes, allowlist | Verification only |
| `DEV` | `LIVE` | **No** | Refused | No | No |
| `PROD` | `DISABLED` | Yes | Dry run | No | No |
| `PROD` | `TEST` | **No** | Refused | No | No |
| `PROD` | `LIVE` | Only after §12 approvals | Sends SMS | No | Yes |

The matrix is enforced in `SmsSettings.gs` and at every RPC/trigger entry point. A combination outside this table throws a configuration error and records a redacted refusal.

**LIVE adds two preconditions beyond the matrix:** a recorded initial consent backfill (`SMS_INBOUND_BACKFILL_COMPLETED_AT`) and a successful inbound sync no older than `SMS_INBOUND_MAX_STALENESS_HOURS` before any outbound reservation. TEST does not require either, because it contacts only the owner allowlist.

**Cross-channel independence:** email and SMS modes are validated independently. The existing email flags remain email-specific. INC-08 adds SMS-specific live keys (`SMS_LIVE_SEND_ENABLED`, `SMS_DRY_RUN_DEFAULT`) so that “SMS only” LIVE does not require the email gate. The only shared change is relaxing the blanket `SMS_ENABLED=false` check to “`SMS_ENABLED` must match the validated SMS mode”; this is additive and must be covered by tests for every email × SMS combination (PD-40).

### 5.6 Trigger integration

`dailyDispatcher_` remains the single private trigger handler. Its behavior by mode:

| Email mode | SMS mode | Trigger behavior |
|---|---|---|
| `DISABLED` | `DISABLED` | Existing INC-06 dry run. |
| `TEST` | `DISABLED` | Existing dry run; no automatic email. |
| `DISABLED` | `TEST` | Existing dry run; no automatic SMS. |
| `TEST` | `TEST` | Existing dry run; TEST sends are owner RPCs only. |
| `LIVE` | `DISABLED` | Existing email dispatch. |
| `DISABLED` | `LIVE` | SMS dispatch. |
| `LIVE` | `LIVE` | SMS dispatch first, then email, under one shared run deadline. |

**Why SMS first:** at ~1 message/second, 50 SMS messages take about 50 seconds plus Sheet writes; email is slower and quota-sensitive. Running SMS first within a shared `RUN_TIME_BUDGET` reduces the chance that email consumes the platform’s 6-minute execution limit. Each channel keeps its own run marker, `RunLog` rows and kill switch; the shared deadline is passed explicitly, not inferred.

**SMS pre-send order:** inbound consent sync → status sync (including asynchronous `21610`) → planner/cap preflight → reservations. Both provider reads occur before any outbound call, are bounded by `SMS_INBOUND_MAX_PAGES`/`SMS_STATUS_SYNC_MAX`, and count against the same run deadline. If the consent sync fails or is stale, no SMS is sent; the run records `BLOCKED_CONSENT_SYNC` and the owner alert.

No trigger is installed by INC-08. The existing private `TriggerInstaller.gs` remains the only `ScriptApp` module and still installs one daily trigger. Production scheduling still requires the owner-controlled GCP/OAuth setup described in the INC-06 report.

### 5.7 Gate split and locking rule

- **Web RPC path:** `requireOwner_()` (active and effective owner) → operation.
- **Trigger path:** `requireScheduledOwner_()` (effective owner, no active user) → the same private operation.
- **TEST/retry/resolve/status RPCs:** `requireOwner_()`.
- No private operation may call a gate itself in a way that makes the trigger path impossible; the caller chooses the gate, and the operation is never public.

A Twilio call is a network operation. The dispatcher must:

1. acquire `LockService.getScriptLock()`;
2. re-read `SendLog`, verify the event key and append/transition;
3. release the lock and flush;
4. call `SmsAdapter.submitSms_` with **no lock held**;
5. re-acquire the lock, verify the row is still `SUBMITTING`, and finalize;
6. release and flush.

A lock timeout aborts the event before submission; it is recorded as an aborted run, not a failed send.

Inbound reconciliation follows the same split: the adapter lists and paginates Messages with **no lock held**; the dispatcher then takes one short lock to re-read the tenant rows, apply all keyword-driven state changes, append audit evidence, update the processed-SID set and advance the watermark. The watermark is advanced only after every state change in the batch commits. A write failure leaves the watermark unchanged, so the next run reprocesses the overlap; SID dedupe prevents duplicate state changes. No `UrlFetchApp` call ever runs inside `withLock_`.

### 5.8 Owner-only RPC surface

| RPC | Mode | Purpose | Confirmation | Writes |
|---|---|---|---|---|
| `getSmsDeliveryStatus(runDate)` | Any | Mode, last runs, counts, balance, consent-sync watermark, cap usage, exceptions; masked only | None | Nothing |
| `getSmsConsentStatus()` | Any | **Step 2:** consent summary, masked phones, latest signed-lease authorization evidence, legacy-unverified and malformed rows. **Later:** watermark, sync result, unmatched senders, START review queue. Masked only | None | Nothing |
| `recordSmsConsentAuthorization(request, confirmation)` | Any (owner) | Set `sms_consent=true` after the owner verifies affirmative initials in the tenant's signed lease; `request` carries `tenantId`, `leaseId`, optional document reference and `initialsAttested`; records `lease_id`; never sends | Exact phrase | Tenants + AuditLog |
| `recordSmsConsentAuthorizationBulk(items, confirmation)` | Any (owner) | Authorize selected tenants after per-tenant lease verification and `initialsAttested`; one audit row per tenant plus a batch summary; never sends | Exact phrase | Tenants + AuditLog |
| `revokeSmsConsentAuthorization(tenantId, reason, confirmation)` | Any (owner) | Set `sms_consent=false` with a reason; never changes `sms_opt_out` | Exact phrase | Tenants + AuditLog |
| `resetLegacySmsConsent(confirmation)` | Any (owner) | One-time reset of pre-Step-2 `sms_consent=true` values that have no signed-lease authorization; audited | Exact phrase | Tenants + AuditLog |
| `clearSmsOptOut(tenantId, evidence, reason, confirmation)` | Any (owner) | Clear `sms_opt_out` after verifying the tenant's request; START alone is insufficient. **Not part of Step 2**; retained for the later opt-out step | Exact phrase | Tenants + AuditLog |
| `previewSmsDispatch(runDate)` | TEST/LIVE | Reuse INC-06 SMS decisions and show the SMS work plan without sending | None | Nothing |
| `sendTestSms(noticeType, confirmation)` | TEST | Render the approved SMS template with synthetic values and send to one allowlisted handset | Exact phrase | AuditLog + RunLog `TEST_SEND` |
| `runTestSmsDispatch(runDate, maxSends, confirmation)` | TEST | Send at most three representative eligible SMS messages to allowlisted handsets | Exact phrase | AuditLog + RunLog `TEST_SEND` |
| `syncSmsConsentEvents(maxMessages, confirmation)` | TEST/LIVE | Poll inbound Messages, apply exact STOPs, queue STARTs for review, advance the watermark; no outbound SMS | Exact phrase | Tenants + AuditLog |
| `backfillSmsConsentEvents(fromDate, confirmation)` | LIVE | Mandatory initial reconciliation before the first LIVE send (default 30 days, maximum 90) | Exact phrase | Tenants + AuditLog + watermark |
| `sendSmsEnrollmentConfirmation(tenantId, confirmation)` | TEST/LIVE | Send the one-time approved enrollment confirmation to a consented tenant | Exact phrase | LIVE: SendLog + RunLog + AuditLog. TEST: RunLog + AuditLog only (no SendLog, no canonical key). |
| `retryFailedSmsEvent(eventKey, expectedPayloadDigest, reason, confirmation)` | LIVE | Revalidate, re-render and resubmit one `FAILED` event | Exact phrase | SendLog + AuditLog |
| `resolveUnknownSmsEvent(eventKey, resolution, evidence, reason, confirmation)` | LIVE | Owner attests `CONFIRMED_SENT` or `CONFIRMED_NOT_SENT` | Exact phrase | SendLog + AuditLog |
| `lookupTwilioEvidence(eventKey)` | LIVE | Read-only Twilio message lookup around the attempt; candidate SIDs/status/timestamps only | None | Nothing |
| `syncSmsDeliveryStatuses(maxRows)` | LIVE | Poll Twilio for terminal statuses of recent `ACCEPTED` rows; route asynchronous `21610` to consent | None | SendLog + AuditLog (+ Tenants for `21610`) |

Rules:

- There is **no** RPC that sends a full live batch. Live batches run only from the scheduled trigger.
- `sendTestSms` and `runTestSmsDispatch` require `APP_ENV=DEV` and `SMS_SEND_MODE=TEST`.
- `sendSmsEnrollmentConfirmation` requires the same LIVE/TEST mode as the template; in TEST it redirects to the allowlist, in LIVE it sends to the tenant.
- `syncSmsConsentEvents` is fake-tested in Node. In a DEV/TEST sandbox it requires a named read-only provider authorization because it reads the real account; otherwise it is skipped and recorded. In LIVE it runs before any send.
- `backfillSmsConsentEvents`, `retryFailedSmsEvent`, `resolveUnknownSmsEvent`, `lookupTwilioEvidence` and `syncSmsDeliveryStatuses` require `APP_ENV=PROD` and `SMS_SEND_MODE=LIVE`; a DEV/TEST verification path may be allowed only for synthetic data under explicit test configuration.
- Every RPC rechecks the owner gate, mode, kill switch and event state. A stale UI is never sufficient authorization.
- Private helpers keep the trailing underscore so they are absent from `google.script.run`.
- **Step 2 scope note (revision 1.3):** the earlier proposed `recordSmsConsent(tenantId, source, evidenceRef, consentTextVersion, confirmation)` signature was not adopted. The finalized owner requirement uses the tenant's existing `lease_id` and an initials attestation. `clearSmsOptOut` remains a later-step RPC and is not implemented by Step 2.

### 5.9 Example provider request

The adapter sends one form-encoded POST:

```text
POST https://api.twilio.com/2010-04-01/Accounts/{TWILIO_ACCOUNT_SID}/Messages.json
Authorization: Basic base64(TWILIO_API_KEY_SID:TWILIO_API_KEY_SECRET)
Content-Type: application/x-www-form-urlencoded

To=%2B1XXXXXXXXXX
&MessagingServiceSid=MGXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
&Body=Hello%2C%20...
&ValidityPeriod=3600
```

The response is parsed for `sid`, `status`, `error_code`, `error_message`, `num_segments` and `price`. The raw body is never logged. The `sid` becomes `SendLog.provider_id`; a terminal failure code becomes `SendLog.error_code`.

Adapter fetch rules:

- `muteHttpExceptions: true` so a 4xx/5xx body can be classified instead of throwing an opaque error;
- `followRedirects: false` so credentials and payload cannot be redirected to another host;
- `validateHttpsCertificates: true`;
- accept only HTTP 200/201 as acceptance;
- hard-code the `api.twilio.com` host and reject any other URL;
- use the account SID only in the path and the API Key SID/secret only in the `Authorization` header;
- never include the secret or the raw body in an error message, `AuditLog`, `RunLog` or UI response.

Balance preflight uses `GET /2010-04-01/Accounts/{AccountSid}/Balance.json`; if the balance cannot be read in LIVE, the run fails closed with `SMS_BALANCE_UNAVAILABLE` rather than guessing.

Inbound/status reconciliation uses only GET requests:

```text
GET https://api.twilio.com/2010-04-01/Accounts/{ACCOUNT_SID}/Messages.json
    ?DateSent%3E=2026-11-22
    &PageSize=100
    &PageToken=<next_page_token>
```

The response is parsed for `messages[]`, `next_page_uri`/`next_page_token`, and each message's `sid`, `direction`, `status`, `from`, `to`, `date_created`, `date_sent`, `date_updated`, `error_code`, `num_segments`, `price` and `body`. The adapter returns normalized records to `SmsConsent`/the dispatcher and never logs the body. The API has no `direction`, `status`, `error_code` or body filter, so inbound filtering and keyword classification happen in application code. A `next_page_uri` is followed only after the host is revalidated as `api.twilio.com`; an unexpected host aborts the sync.

Monthly usage uses `GET /2010-04-01/Accounts/{AccountSid}/Usage/Records/ThisMonth.json?Category=sms`; it is a cross-check and budget guard, not the sole cap counter (§9.1).

---

## 6. Tenant SMS consent, opt-out and suppression

### 6.1 Consent model

`Tenants.sms_consent` is the **operational permission**, not proof of legal consent. Before LIVE, the owner must document, for each tenant:

- why the tenant may receive automated rent/renewal texts (lease clause, signed consent form, recorded verbal consent, or inbound keyword);
- the exact consent wording and version the tenant saw;
- when consent was given and how it was recorded;
- how the tenant can revoke it and how quickly the flag changes;
- how a corrected phone number is verified;
- how replies, complaints and wrong-number reports are handled;
- the retention period for consent evidence and message logs.

**Recommended default (PD-43): no new tab.** Keep `sms_consent`/`sms_opt_out` as the current state and record every change in `AuditLog` with a structured payload. **Final owner requirements (revision 1.3)** replace the earlier "source + evidence reference + consent text version" proposal: the owner verifies affirmative initials in the signed lease, selects the tenant's existing `lease_id`, attests to the verification and confirms. The audit payload is:

```json
{
  "sms_consent": true,
  "sms_opt_out": false,
  "source": "SIGNED_LEASE",
  "lease_id": "L-2026-001",
  "document_reference": "signed-lease-2026-001.pdf",
  "initials_verified": true,
  "authorized_at": "2026-11-23T15:00:00Z",
  "phone_masked": "***0101"
}
```

The UI requires the lease, the per-tenant attestation and an exact confirmation phrase whenever the owner enables SMS consent. A checkbox without that evidence is refused. A bulk action repeats the lease and attestation per selected tenant. Unverified tenants default `sms_consent=false`. Current consent history is displayable from `AuditLog`; a dedicated `SmsConsent` tab remains a deferred schema decision. The earlier `SIGNED_FORM`/`evidence_ref`/`consent_text_version` payload is retained here only as decision history and was not implemented.

**Consent is not a send.** Enabling `sms_consent` records permission; it does not by itself text the tenant. Before the first notice SMS, the owner sends the approved enrollment confirmation (§6.10) through the owner-gated RPC. The confirmation records its own `SendLog` row and evidence; it does not change consent. A tenant who has consented but not received the confirmation is held for the first cycle rather than sent a notice first.

**Import rule:** a phone number alone never implies consent. Production import defaults `sms_consent=false` unless the owner supplies documented evidence. The synthetic fixture values are not production consent.

### 6.2 Opt-out and opt-in lifecycle

| Event | Twilio behavior | Application behavior |
|---|---|---|
| Tenant replies `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `REVOKE`, `OPTOUT` | Advanced Opt-Out blocks the From/To pair, sends the configured confirmation, and future sends fail with `21610` **synchronously or asynchronously** | Whichever path observes the block — inbound polling, a synchronous 400, or a status-SID poll — sets `sms_opt_out=true`, records `SMS_OPT_OUT_RECORDED`, and alerts the owner. The inbound path may lag or be unavailable; the provider block remains authoritative. |
| Tenant replies `START`, `UNSTOP` (or `YES` on some number types) | Twilio unblocks the pair and sends the configured confirmation | Local `sms_opt_out` remains **true** until the owner verifies the tenant wants messages and clears it with evidence. A START/UNSTOP observation is queued as `SMS_START_REQUIRES_OWNER_REVIEW`. This is deliberately sticky; it avoids re-subscribing a tenant who opted out for a different reason. `YES` is not treated as START. |
| Tenant replies `HELP` or `INFO` | Twilio sends the HELP response | No consent state change; record an informational audit only if observed inbound. |
| Owner reports an opt-out from a call/email | No provider change yet | Owner sets `sms_opt_out=true` with source `OWNER_REPORT` and evidence; audit. |
| Carrier/provider reports a block | Synchronous or asynchronous `21610`, or an inbound STOP that the carrier forwards | Suppress locally from any of these signals; do not auto-clear. |
| Async terminal status `undelivered`/`failed` with `error_code=21610` | The message was accepted and later blocked by the opt-out list | Mark `UNDELIVERED`, set `sms_opt_out=true` with source `PROVIDER_STATUS_21610`, audit and alert. No retry. |
| Async terminal status with `30003`/`30005`/`30006`/`30007`/`30008` | Delivery failed for a contact/carrier reason, not an opt-out | Mark `UNDELIVERED`; do **not** set opt-out. Queue contact review. Repeated `30007` (carrier filtering) pauses that tenant until the owner reviews the content/contact. |
| Async terminal status with `30034` | 10DLC registration/campaign problem | Stop the run, alert the owner and keep SMS disabled until registration is corrected. |
| Wrong number / not a mobile (`21614`) | Provider rejects or returns undelivered | Mark the contact for owner review; do not guess a new number; do not auto-set consent. |

**No automatic resubscription.** A `START` does not re-enable local SMS; the owner must clear `sms_opt_out` and confirm consent. This is a fail-closed choice and must be documented in the owner runbook.

### 6.3 Suppression precedence

For each SMS decision, apply in order:

1. Workflow/workflow-gate reason from INC-06 (unchanged).
2. Tenant active and lease eligibility (unchanged).
3. SMS mode and kill switch (`DISABLED`/`TEST`/`LIVE`).
4. Inbound consent-sync freshness and completeness (LIVE); a stale or failed sync blocks the run.
5. `sms_consent=true`.
6. `sms_opt_out=false`.
7. Approved-country E.164 validity.
8. Approved SMS template, landlord/STOP disclosure and GSM-7/length policy.
9. Enrollment confirmation completed before the first notice, where configured.
10. Prior blocking `SendLog` status for the canonical key.
11. TEST allowlist redirect/allowed check.
12. LIVE pilot tenant allowlist, if configured.
13. Per-run, per-day and per-month recipient/segment/spend caps, balance and usage preflight, and time budget.
14. Pre-send revalidation immediately before reservation.

| Condition | Decision/outcome | `SendLog` row? |
|---|---|---|
| INC-06 `SEND_IN_DRY_RUN` and all SMS checks pass | `SEND` in TEST/LIVE; `SEND_IN_DRY_RUN` in DISABLED | Only when a real attempt is reserved |
| Inbound sync failed, incomplete or stale (LIVE) | `BLOCKED_CONSENT_SYNC` for the run | No |
| `sms_consent=false` | `SUPPRESS` (`SMS_NO_CONSENT`) | No |
| `sms_opt_out=true` | `SUPPRESS` (`SMS_OPTED_OUT`) | No |
| Enrollment confirmation not yet sent (if required) | `HOLD` (`SMS_ENROLLMENT_REQUIRED`) | No |
| Invalid/missing phone or non-approved country | `SUPPRESS` (`SMS_INVALID_CONTACT`) | No |
| Prior blocking key | `HOLD`/`SUPPRESS` (`ALREADY_SUBMITTED`, `FAILED`, `UNKNOWN_REVIEW`, `UNDELIVERED`) | No new row |
| TEST recipient not allowed | `ERROR` (`SMS_TEST_RECIPIENT_NOT_ALLOWED`) | No |
| LIVE pilot excludes tenant | `SUPPRESS` (`SMS_PILOT_EXCLUDED`) | No |
| Financial hold (overdue only; PD-01/PD-02 preserved) | `HOLD` (`TENANT_HOLD`/period gate) | No |
| Readiness/stale/pending fee | `HOLD` (existing reason) | No |
| Per-run, per-day or per-month segment/recipient/spend cap, balance or time budget exhausted | `HOLD` (`SMS_RUN_CAP`/`SMS_DAILY_CAP`/`SMS_MONTHLY_CAP`/`SMS_BALANCE_INSUFFICIENT`/`SMS_USAGE_UNAVAILABLE`/`SMS_TIME_BUDGET`) | No |
| Provider returns synchronous `21610` | `FAILED` + local opt-out | Yes, one row |
| Provider returns a definite 4xx | `FAILED` | Yes, one row |
| Timeout/5xx/lost response | `UNKNOWN_REVIEW` | Yes, one row |
| Async status poll reports `21610` | `ACCEPTED → UNDELIVERED` + local opt-out | Existing row updated |
| Async status poll reports another terminal failure | `ACCEPTED → UNDELIVERED`; contact review only | Existing row updated |

**Schema rule:** do not write `SUPPRESSED` or `HELD` rows to `SendLog`. Eligibility outcomes belong in redacted `AuditLog`/`RunLog` evidence. `planReservation_` treats any existing row as already submitted; writing a suppression row would permanently block a later legitimate send. This rule must have an explicit regression test.

### 6.4 Contact validation

- Require a bare E.164 number: optional `+`, country code, 7–14 digits; no spaces, extensions, letters, punctuation or multiple numbers.
- For LIVE, require `SMS_ALLOWED_COUNTRY_CODES` (default `1` for NANP) and a valid US/Canada mobile-shaped number. Reject other country codes unless the owner explicitly adds them.
- Do not accept a landline as SMS-capable just because it is E.164; Twilio may reject it later (`21614`). Flag the contact for review.
- Mask the number in every response and evidence: `***1234`.
- Never auto-correct or guess a phone number. Suppress the channel and surface the tenant in the exception list.
- A phone number shared by two tenants produces two separate personalized messages; warn the owner in review if a shared handset is used.
- An inbound STOP applies to the **number**, not a guessed tenant. If one normalized number matches multiple tenant rows, set `sms_opt_out=true` on all matches, audit each with the same SID, and alert the owner that a shared handset was suppressed. This is the fail-closed choice.
- An inbound keyword from a number matching no tenant is recorded as `SMS_INBOUND_UNMATCHED` with a masked sender and queued for owner review. It never creates a tenant, consent or opt-out automatically. A number that later matches a tenant is re-evaluated on the next sync window; the owner can resolve the queue with evidence.

### 6.5 Preferred channel

`preferred_channel` is currently informational; the accepted eligibility engine sends to both channels when both are eligible. INC-08 keeps that behavior to avoid changing the 300-decision oracle.

- A tenant who wants email only should have `sms_consent=false` (or `sms_opt_out=true` if they opted out).
- The owner can use `preferred_channel` as a review aid, not a hard gate.
- If the owner later wants `preferred_channel` to gate SMS, that is a separate decision-rule change and requires a new oracle (PD-44).

### 6.6 Message content, frequency and quiet hours

- **Content:** landlord/business name, purpose, rent period/amount or lease end date, contact details and “Reply STOP to opt out.” No legal threats, no statutory-notice language, no eviction or collections wording, no URLs unless separately approved, no bank/SSN data.
- **Length:** target one GSM-7 segment (160 characters); hard cap two segments (320 characters) for notices and three segments (480 characters) for the enrollment confirmation, unless the owner approves otherwise. Reject non-GSM-7 characters (smart quotes, em dash, middle dot, emoji) unless the template is explicitly approved as UCS-2; non-GSM-7 reduces capacity to 70 characters/segment and increases cost.
- **Frequency:** up to three automated notice SMS per tenant per month (upcoming, overdue, renewal), plus at most one enrollment confirmation in the first month, plus Twilio’s automatic STOP/HELP replies. The campaign disclosure is “up to 4 messages per month.” No marketing. The application enforces a per-tenant cap of four `SMS`-channel event rows per local month.
- **Quiet hours:** send only inside `SMS_SEND_WINDOW_START`–`SMS_SEND_WINDOW_END` in the property time zone; recommended 09:00–17:00 `America/New_York`, matching the email window. Do not send outside the window even if a scheduled run is late; report `MISSED` and require owner review.
- **No late backfill:** a missed schedule date is reported, not sent late automatically.
- **Inbound content:** only an exact keyword class is retained; the inbound body is never stored. Non-keyword replies are counted in `RunLog`, not copied to evidence.
- **Content retention:** Twilio retains message content per its policy; the application stores only a digest, masked recipient and keyword class. The owner should include Twilio retention in the privacy review.

### 6.7 Provider block detection (`21610`), synchronous and asynchronous

Twilio's Advanced Opt-Out documentation is explicit that a blocked recipient causes future outbound messages to **fail with error code `21610` asynchronously**. In practice a blocked send can surface either as:

- a synchronous HTTP 400 with `error_code=21610` at Create Message (the message is not sent and is not billed); or
- an accepted message (`queued`/`accepted`/`sent`) that later reaches `undelivered`/`failed` with `error_code=21610` when status is polled.

The application must not assume only the synchronous path.

**Adapter.** Parse the error code from both the Create Message response and each polled Message resource. Return a classified `OPT_OUT_BLOCKED` result with `TWILIO_21610`, the SID if one exists and the provider status. Never retry automatically; never treat it as transient.

**Dispatcher, synchronous path.** Finalize the `SendLog` row as `FAILED` with `error_code=TWILIO_21610`, set `sms_opt_out=true` under lock, record `SMS_OPT_OUT_RECORDED` with source `PROVIDER_SUBMISSION_21610`, add the tenant to the exception list and owner alert, and continue with the next event.

**Dispatcher/status-sync, asynchronous path.** Transition the existing row `ACCEPTED → UNDELIVERED` with `error_code=TWILIO_21610`, set `sms_opt_out=true` under the same lock, record `SMS_OPT_OUT_RECORDED` with source `PROVIDER_STATUS_21610`, include the SID, provider status and timestamp, and alert. If the local flag is already true from an earlier signal, keep the evidence idempotent and still record the sync.

**Other terminal failures.** `30003/30004/30005/30006/30007/30008` are contact/carrier failures, not opt-outs: mark `UNDELIVERED`, queue review, do not change consent. `30007` repeated for a tenant pauses that tenant's SMS pending owner review. `30034` is a registration/campaign failure: stop the run and keep SMS disabled until corrected. `21614` marks the contact for review and does not set consent or opt-out.

If the local suppression write fails, the send is still failed/undelivered and the next attempt will also be blocked by Twilio; the failure is visible and no unwanted message is delivered. The provider block, not the local write, is the guarantee.

### 6.8 What the application must not claim

- It must not claim that a message was delivered when Twilio only accepted it.
- It must not claim that consent is legally sufficient; the owner and legal reviewer own that determination.
- It must not claim that STOP is processed inside the application; Twilio processes it at the provider level.
- It must not claim that the application observes every STOP. Twilio publishes no opt-out-list API and may filter keyword messages before Event Streams/webhooks; polling is best-effort and the provider block is the guarantee.
- It must not claim that a tenant who replied START has consented to all future messages; the owner must verify and clear local opt-out.
- It must not claim that an inbound message body was retained; the application stores only the keyword class, SID, timestamp and masked sender.
- It must not present a rent reminder as a statutory notice, eviction notice or legal demand.

### 6.9 Inbound STOP/START reconciliation by polling Messages

> **Scope note (revision 1.3):** the owner removed inbound reconciliation from Step 2. This section remains the approved design for a later, separately authorized step if the owner wants best-effort inbound visibility. Step 2 neither implements nor depends on it; the provider block and `sms_opt_out` remain the protections.

#### Why polling, and what it is not

Twilio Advanced Opt-Out is a Messaging Service setting. Twilio publishes **no REST or Console API to list blocked numbers** (verified 2026-11-23). The standard STOP-filtering path can intercept reserved keywords before a webhook or Event Streams event, while the message still appears in Messaging logs; inbound opt-out messages are not searchable by body through the Messages API. Toll-free carriers may act on STOP before Twilio receives it. Therefore inbound polling is **supplementary evidence**: it improves local state and audit quality, but the provider block is the guarantee.

#### Verified API behavior (2026-11-23)

- `GET /2010-04-01/Accounts/{AccountSid}/Messages.json` returns both outbound and inbound messages.
- Supported filters: `To`, `From`, `DateSent`, `DateSent<`, `DateSent>`, `PageSize` (default 50, maximum 1,000), `Page`/`PageToken`. Results are sorted by `DateSent` descending.
- There is **no** filter for `direction`, `status`, `error_code` or body. Inbound filtering and keyword classification happen in application code.
- `direction` values include `inbound`, `outbound-api`, `outbound-call` and `outbound-reply`.
- `date_sent` for an inbound message is the time Twilio dispatched it to the inbound webhook, not the sender's original send time. With no inbound webhook configured, the documentation does not guarantee it is populated.
- Pagination uses `next_page_uri`/`next_page_token`; the response also contains `page_size`, `start`, `end` and `messages[]`.
- The resource exposes `sid`, `status`, `direction`, `from`, `to`, `date_created`, `date_sent`, `date_updated`, `error_code`, `num_segments`, `price` and `body`. The adapter normalizes these and never logs `body`.

#### Algorithm (`SmsConsent.gs` plans; dispatcher applies)

1. Read and validate `SmsSettings`. `DISABLED` returns without a provider call. In the Node test harness, `TEST` uses the synthetic `UrlFetchApp` double. In a DEV/TEST Apps Script sandbox, inbound sync is skipped unless a named read-only authorization exists, because there is no synthetic inbound source in the real provider; a skipped sync is recorded and does not block a TEST send. `LIVE` requires `SMS_INBOUND_BACKFILL_COMPLETED_AT`.
2. Compute the window start as the stored watermark minus `SMS_INBOUND_OVERLAP_HOURS` (default 24, maximum 168). On a first run or backfill, use now minus `SMS_INBOUND_BACKFILL_DAYS` (default 30, maximum 90).
3. List with `DateSent>=YYYY-MM-DD` (UTC date derived from the window start) and `PageSize=100`. Follow `next_page_uri` until exhausted, or stop at `SMS_INBOUND_MAX_PAGES` (default 10) / `SMS_INBOUND_MAX_RECORDS` (default 500). Hitting a cap before exhaustion is an **incomplete sync** and blocks LIVE.
4. Perform one additional unfiltered, newest-first page (bounded by `SMS_INBOUND_MAX_RECORDS`) and dedupe by SID. This covers inbound records whose `date_sent` is null or arrives late.
5. Normalize each record: keep only `direction === 'inbound'`; drop records whose sender is our own Messaging Service number; trim and case-fold `body`; classify by **exact whole-body keyword**.
6. Sort candidates ascending by `date_created`, then SID, so a STOP and a later START in the same batch apply in chronological order.
7. Normalize `from` to E.164 and match it to `Tenants.phone_e164`. One match applies to that tenant; multiple matches apply to every matching tenant (shared handset); zero matches queue an unmatched-sender review.
8. Skip SIDs already in `SMS_INBOUND_PROCESSED_SIDS` or older than the window. Overlap plus dedupe makes the sync idempotent.
9. Under one short lock: re-read the tenant rows, apply the planned changes, append audit evidence, update the processed-SID set, and then advance the watermark. Advance only after every write commits.
10. Never send, never clear `sms_consent`, never clear `sms_opt_out`, never auto-reply, and never store the inbound body.

#### Keyword classes

| Class | Exact whole-body values (trimmed, case-insensitive) | Effect |
|---|---|---|
| `STOP` | `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `REVOKE`, `OPTOUT` | Set `sms_opt_out=true`; audit `PROVIDER_INBOUND_STOP`; alert. |
| `START` | `START`, `UNSTOP` | Queue `SMS_START_REQUIRES_OWNER_REVIEW`; **no state change**. `YES` is not START. |
| `HELP` | `HELP`, `INFO` | Informational audit only; no consent change. |
| `OTHER` | Anything else, including “STOP please” | No per-message record; increment a `RunLog` counter. |

The local STOP set is intentionally a superset of the provider's standard keywords. Over-suppression is fail-closed and reversible only by the owner with evidence; under-suppression is not acceptable. `YES` is excluded because Twilio documents that only START/UNSTOP fully undo a block.

#### Watermark, dedupe and storage

| Item | Storage | Rule |
|---|---|---|
| Watermark | `SMS_INBOUND_WATERMARK_UTC`, `SMS_INBOUND_WATERMARK_SID` | Set to the greatest processed `date_created`; if the window had no records, set to now minus 5 minutes. Overlap covers late arrivals. |
| Processed SIDs | `SMS_INBOUND_PROCESSED_SIDS` (bounded JSON, at most 100 newest keyword/unmatched SIDs) | Prevents duplicate state changes/evidence inside the overlap. Non-keyword messages are counted, not stored. Pruned by age; losing it causes re-reads, never re-enables a tenant. |
| Backfill marker | `SMS_INBOUND_BACKFILL_COMPLETED_AT` | Required before the first LIVE send. Set only after a complete backfill. |
| Last result | `SMS_INBOUND_LAST_SUCCESS_AT`, `SMS_INBOUND_LAST_ERROR` | Operational status for health/UI; never contains a body or raw number. |
| Audit history | `AuditLog` | One `SMS_CONSENT_SYNC_COMPLETED`/`FAILED` row per pass with window, counts, page count and new watermark. |

#### Fail-closed policy

- **LIVE:** any API error, malformed response, unexpected pagination host, page/record cap reached before exhaustion, state-write failure, or watermark older than `SMS_INBOUND_MAX_STALENESS_HOURS` (default 72) blocks the run with `BLOCKED_CONSENT_SYNC` and sends nothing.
- **LIVE:** a missing backfill marker blocks with `BLOCKED_CONSENT_BACKFILL_REQUIRED`.
- **TEST:** the failure is recorded and the TEST run may continue, because it contacts only the owner allowlist.
- **Unmatched keyword messages** do not block a run; they cannot be attributed, so they are queued and alerted. A STOP from an unknown number may indicate a changed tenant phone; the owner resolves it.
- **Kill switch:** consent reconciliation still runs while `SMS_KILL_SWITCH=true`, because it only suppresses sends and improves safety. The kill switch still blocks every outbound path.
- **Kill switch or mode change during sync:** re-read safety flags before applying writes; a change aborts the outbound run, not the suppression evidence.

#### Residual limitations

- A STOP handled entirely by a carrier may never reach Twilio; neither polling nor `21610` will observe it until a send is attempted, and the provider/carrier still blocks the send.
- Twilio may not expose filtered keyword messages through the Messages API in every number/configuration; the poller treats an empty result as “no evidence,” not “no STOP.”
- `DateSent` population for inbound records without a webhook is not guaranteed; the unfiltered recent-page pass mitigates but does not eliminate this gap.
- Polling latency means local state can lag the provider. The provider block prevents an unwanted delivery in the interim.
- These limitations are why the design never claims complete opt-out visibility and keeps the provider block authoritative.

### 6.10 Production template and initial-message requirements

Every production SMS template, including the three notices and the enrollment confirmation, must:

1. identify the landlord/business — `{{business_name}}` or an approved literal that matches `SMS_BUSINESS_NAME` and the registered brand name;
2. include an opt-out instruction: “Reply STOP to opt out.” (case-insensitive; punctuation may vary);
3. contain only allowlisted placeholders, no malformed braces, no test/fixture markers in LIVE;
4. be GSM-7, at most two segments (320 characters) for notices, at most three segments (480) for the enrollment confirmation, unless a separate owner approval records a UCS-2 exception;
5. have a non-empty `approved_by` and a version;
6. contain no legal/eviction/collections language, URLs (unless separately approved), bank data or SSN.

**Enrollment confirmation.** The first message a tenant receives is a one-time confirmation, not a rent notice. It is a separate approved template (`notice_type=SMS_ENROLLMENT`, `channel=SMS`) and is sent only by the owner RPC `sendSmsEnrollmentConfirmation` after consent is recorded:

> `[{{business_name}}]: You're signed up for rent and lease reminder texts for {{property_unit}}. Up to 4 msgs/month. Msg & data rates may apply. Reply HELP for help, STOP to opt out.`

Requirements:

- in LIVE, sent at most once per tenant and template version, using the canonical event key `SMS_ENROLLMENT|T-###|V#|SMS` (uppercase, matching the existing event-key character class) and an additive `SMS_ENROLLMENT` alternative in `EVENT_KEY_PATTERN_` (`Schema.gs`); no tab or column change;
- requires `sms_consent=true`, `sms_opt_out=false`, a valid phone, an approved template and mode eligibility;
- writes one `SendLog` row and `SMS_ENROLLMENT_SENT` evidence in LIVE only; in TEST it writes `RunLog`/`AuditLog` evidence under the `[TEST]` envelope and never consumes the canonical key or writes `SendLog`; it never changes consent;
- in TEST, uses the `[TEST]` envelope and the allowlist; in LIVE, requires the normal caps and window;
- a tenant who has consented but has no enrollment row is held with `SMS_ENROLLMENT_REQUIRED` before the first notice, unless the owner records an approved exemption (for example, a tenant who received the disclosure in a signed lease and explicitly waived the confirmation — legal review required).

The owner sends confirmations one tenant at a time. A batch enrollment RPC is deliberately **not** included: it would be a live batch outside the scheduled-trigger rule. If onboarding 50 tenants one at a time proves impractical, a capped, previewed batch is a separate decision (PD-70) and a separate test surface.

**Campaign consistency.** The sample messages submitted to Twilio must be the approved template and enrollment copy with real brand/contact details. A template change after campaign approval requires owner review and, where Twilio requires it, a campaign update before LIVE use.

---

## 7. Incoming STOP messages and delivery-status callbacks without exposing the owner-only application

### 7.1 Threat model

A public inbound endpoint would be reachable by anyone on the internet. The risks are:

- forged STOP/START events that suppress or re-enable a tenant;
- forged delivery-status events that corrupt `SendLog`;
- replay of a previously valid request;
- extraction of tenant data through error messages or responses;
- resource exhaustion of the Apps Script quota;
- accidental exposure of the owner-only application or its RPC surface;
- secret leakage through a URL or query string.

### 7.2 Critical Apps Script limitation: request headers are not exposed

Google Apps Script web apps do **not** expose HTTP request headers to `doPost(e)`/`doGet(e)`. The event object contains parameters, `postData` and query data, but no `e.headers`. Twilio sends its signature in the `X-Twilio-Signature` header. Therefore:

- an Apps Script `doPost` **cannot validate Twilio’s signature**;
- a public Apps Script webhook would have to rely on a shared secret in the URL or body, which is not a secure substitute;
- adding an anonymous deployment of the owner-only project would broaden exposure without providing a trustworthy authentication check.

This is a documented platform limitation, not a configuration problem. It drives the recommended design: **do not add a public webhook**.

### 7.3 Option A — selected: no public ingress

| Control | Design |
|---|---|
| STOP/START/HELP | Twilio Advanced Opt-Out handles the keywords at the provider. The application never receives a webhook. |
| Local opt-out | Detected from three signals: synchronous `21610` at submission, asynchronous `21610` during status polling, and best-effort inbound Messages polling (§6.9). Persisted with source, SID, timestamp and masked recipient. |
| Delivery status | Owner-triggered or run-start polling of Twilio message resources by SID; no callback URL. |
| Consent reconciliation | A bounded inbound Messages poll before every LIVE run, with watermark, overlap, pagination cap, SID dedupe and unmatched-sender review. It is supplementary, not authoritative. |
| Realtime awareness | The owner reviews Twilio Console → Monitor → Opt-outs and message logs; the application surfaces the exception on the next run. |
| Exposure | None: the owner-only web app remains `access=MYSELF`; no `doPost`, no anonymous deployment, no public URL. |
| Residual gap | A STOP may be unknown until the next poll or send attempt, and a carrier-handled STOP may never be observable to Twilio. The provider block prevents an unwanted delivery; the application records what it can observe and never claims complete visibility. |

**Why polling rather than a webhook.** A public Apps Script endpoint cannot validate `X-Twilio-Signature` because the platform does not expose request headers (§7.2). A secret-in-URL endpoint is not an acceptable substitute. Polling keeps the owner-only posture and adds no second runtime. Its limits are documented and accepted; the provider block remains the safety net.

This is the recommended design for INC-08. It satisfies “handle STOP securely without exposing the owner-only application” by not exposing anything and by relying on the provider’s authoritative block.

### 7.4 Option B — deferred: external signature-validating proxy

If the owner later requires real-time inbound events, the only secure option is a component that can read headers:

- a Google Cloud Function/Run service, Twilio Function, or equivalent;
- it validates `X-Twilio-Signature` as HMAC-SHA1 over the exact URL + sorted form parameters with the Twilio Auth Token (or a dedicated signing secret);
- it rejects missing/invalid signatures before any write;
- it deduplicates on `MessageSid` + status/`OptOutType`;
- it appends to a dedicated, append-only `SmsEvents` tab (or calls a narrow Apps Script function);
- it returns an empty HTTP 200 promptly; Twilio retries non-2xx responses;
- it never reads tenant/financial data in the request path and never returns tenant data;
- the owner-only application processes the event log on its next run and applies state changes under its own validation.

This adds a second runtime, credentials, deployment, monitoring and cost. It is **out of INC-08 scope** and requires a separate architecture decision. Do not approximate it with a secret-in-URL Apps Script endpoint.

### 7.5 Rejected options

| Option | Why rejected |
|---|---|
| Anonymous `doPost` on the owner-only project | No header access → no signature validation; broadens exposure of the owner app. |
| Shared secret in the webhook URL/query string | The URL is a bearer secret; anyone with it can forge events; it may appear in logs. |
| Twilio webhook to a Google Form/Sheet | No signature validation; no reliable dedupe; not an application endpoint. |
| Twilio Studio/Flow as the webhook processor | Adds a second workflow system and does not solve the Sheet-state problem cleanly. |
| Third-party automation (Zapier/Make) | External processor of tenant data; new vendor, cost and privacy surface. |

### 7.6 Delivery status model

Twilio message statuses and their application mapping:

| Twilio status | Meaning | Application `SendLog.status` | Notes |
|---|---|---|---|
| `accepted` | Twilio received the API request with a Messaging Service | `ACCEPTED` | Not delivered. |
| `scheduled` | Message scheduled | `ACCEPTED` | Not delivered. |
| `queued` | Queued for sending | `ACCEPTED` | Not delivered. |
| `sending` | Dispatching to the carrier | `ACCEPTED` | Not delivered. |
| `sent` | Nearest upstream carrier accepted | `ACCEPTED` | Still not handset delivery. |
| `delivered` | Carrier confirmed delivery | `DELIVERED` | Terminal success. |
| `undelivered` | Delivery receipt says not delivered | `UNDELIVERED` | Terminal failure; no auto-retry. |
| `failed` | Send failed | `UNDELIVERED` (post-submission) or `FAILED` (pre-acceptance) | Use `FAILED` for a synchronous 4xx; use `UNDELIVERED` for a later status. |
| `canceled` | Scheduled message canceled | `UNDELIVERED` | Terminal. |
| `read` | RCS/WhatsApp only | Not applicable | Ignore for SMS. |

The exact provider status, error code and timestamp are stored in redacted `AuditLog` evidence; `SendLog` keeps the application status, SID and error code. The UI must say “Accepted by Twilio — delivery not confirmed” until `DELIVERED`.

**Error-code precedence.** A terminal `undelivered`/`failed` status is classified by `error_code` before the generic mapping. `21610` is an opt-out block (set local opt-out and audit); `30034` is a registration/campaign failure (stop the run); `21614` is a contact problem (review, no opt-out); `30003`–`30008` are delivery/contact failures (review, no opt-out). The raw provider status and code are retained in audit evidence.

### 7.7 Status polling design

- At the start of an SMS-capable run, and on owner request, select `SendLog` rows with `channel=SMS`, `status=ACCEPTED`, a non-empty `provider_id`, and `updated_at` within `SMS_STATUS_SYNC_DAYS` (default 7), up to `SMS_STATUS_SYNC_MAX` (default 100).
- Prefer one `GET /2010-04-01/Accounts/{AccountSid}/Messages.json?DateSent=YYYY-MM-DD&PageSize=100` call and filter in memory by the SID set. Fall back to `GET /Messages/{Sid}.json` for a small number of missing SIDs.
- Update only terminal transitions: `ACCEPTED → DELIVERED` or `ACCEPTED → UNDELIVERED`. Leave `queued/sent` as `ACCEPTED`.
- Before the generic transition, classify `error_code`. A terminal `21610` sets `sms_opt_out=true` under the same lock, records `SMS_OPT_OUT_RECORDED` with source `PROVIDER_STATUS_21610`, and alerts. A terminal `30034` stops the run. Other codes queue contact review without changing consent.
- Audit each change with `SMS_STATUS_SYNCED`, the prior/new status, the provider status and the error code. No raw phone number or body.
- A SID not found after the configured window is reported as `SMS_STATUS_NOT_FOUND` for owner review; do not delete or rewrite the row.
- Status polling is read-only to Twilio. It writes `SendLog`/`AuditLog` and, only for an opt-out-class error, the tenant's `sms_opt_out` field.
- Polling is not a substitute for a provider callback; it is the accepted low-cost alternative.

### 7.8 If real-time callbacks become mandatory

Stop and reopen the architecture decision. The options are an external proxy (§7.4) or a different messaging provider with a webhook model that fits an environment with header access. Do not weaken the owner-only posture to satisfy a callback.

---

## 8. Idempotency, retries, ambiguous outcomes and audit

### 8.1 Event keys and `SendLog`

The accepted key format already includes the channel:

```text
UPCOMING_RENT|T-012|2026-12|SMS
OVERDUE_RENT|T-012|2026-12|SMS
LEASE_RENEWAL|L-045|2027-06-30|SMS
SMS_ENROLLMENT|T-012|V1|SMS
```

One row per canonical key. `SendLog` is the duplicate lock, the delivery record and the audit index. `provider_id` stores the Twilio Message SID (`SM...`); `error_code` stores `TWILIO_<code>` or an application code; `recipient_masked` stores `***1234`; `template_version` stores the SMS template version; `amount_snapshot_cents` stores the decision amount.

SMS run ids are channel-specific so they never collide with email run ids: `RUN-YYYYMMDD-<TYPE>-SMSLIVE` for a live scheduled run and `RUN-YYYYMMDD-TEST_SEND-SMSTEST` (or `-R2`, `-R3`) for a TEST run. `RunLog.job_name` remains the notice type; the `error_summary` records `channel=SMS` and the mode.

### 8.2 Submission sequence

1. Confirm the run's inbound consent sync is complete and fresh (§6.9); a LIVE failure stops the run before any reservation.
2. Recheck mode, kill switch, consent, opt-out, contact, template and per-run/day/month budgets.
3. Acquire the lock; re-read `SendLog`; classify the event key.
4. Append one `RESERVED` row with run id, metadata, masked recipient, amount, template version and `attempted_at`.
5. Transition to `SUBMITTING`; flush; release.
6. Call `SmsAdapter.submitSms_` exactly once. No retry loop. No lock held.
7. Re-acquire the lock; verify the row is still `SUBMITTING`; finalize:
   - success (2xx) → `ACCEPTED` with SID;
   - definite 4xx → `FAILED` with code; `21610` also sets local opt-out;
   - 5xx/timeout/lost response → `UNKNOWN_REVIEW`.
8. Audit the transition with the SID (if known), provider status, error code, segment count and payload digest.
9. Continue; update counts.

A lock timeout or reservation failure aborts the event before submission and is recorded as `ABORTED_LOCK_TIMEOUT`, not `FAILED`.

### 8.3 State transitions

| From | To | Actor | Condition |
|---|---|---|---|
| (none) | `RESERVED` | Trigger/RPC | Event key absent and guard passes |
| `RESERVED` | `SUBMITTING` | Trigger/RPC | Immediately before the provider call |
| `SUBMITTING` | `ACCEPTED` | Trigger/RPC | Twilio returned 2xx with a SID |
| `SUBMITTING` | `FAILED` | Trigger/RPC | Definite 4xx / invalid request / auth / `21610` |
| `SUBMITTING` | `UNKNOWN_REVIEW` | Trigger/RPC | Timeout, 5xx or ambiguous error |
| `RESERVED` | `FAILED` | Recovery sweep | Stale reservation, no submission recorded |
| `FAILED` | `RESERVED` | Owner retry RPC | Revalidated payload; explicit reason |
| `UNKNOWN_REVIEW` | `ACCEPTED` | Owner resolve RPC | Owner attests sent, with evidence |
| `UNKNOWN_REVIEW` | `FAILED` | Owner resolve RPC | Owner attests not sent, with evidence |
| `ACCEPTED` | `DELIVERED` | Status sync | Twilio reports delivered |
| `ACCEPTED` | `UNDELIVERED` | Status sync | Twilio reports undelivered/failed/canceled |

`UNDELIVERED` is terminal for automated processing. There is no automatic retry. When the transition is caused by `21610`, the same locked operation sets `sms_opt_out=true`; the row status and the consent state are committed together. A corrected contact requires a separately approved flow; INC-08 does not add a duplicate-risk resend.

### 8.4 Ambiguous submission outcomes

Twilio’s Create Message API has no documented client idempotency token on the Message resource (verified 2026-11-23). A timeout or 5xx may mean the message was created. Therefore:

1. Mark `UNKNOWN_REVIEW`; no automatic retry.
2. Alert the owner with the event key, attempt time, masked recipient and template.
3. Owner uses `lookupTwilioEvidence(eventKey)` (read-only) or the Twilio Console to list messages to the same number around the attempt time.
4. The lookup compares normalized body digest, recipient, time window and Messaging Service; it returns candidate SIDs/status/timestamps only, no raw body.
5. If exactly one match is confirmed sent, the owner resolves `CONFIRMED_SENT`; the app records the SID and sets `ACCEPTED`.
6. If no match is found, the owner resolves `CONFIRMED_NOT_SENT`; the app sets `FAILED`, and a separate `retryFailedSmsEvent` may follow with a fresh preview and digest.
7. If the owner cannot determine the outcome, the event stays `UNKNOWN_REVIEW` and blocks any automated duplicate. This is the intended fail-closed behavior.

### 8.5 Retry policy

`retryFailedSmsEvent` is the only way to resubmit a `FAILED` event:

- require an exact confirmation phrase, a non-empty reason and the payload digest the owner previewed;
- revalidate mode, kill switch, consent, opt-out, contact, template, amount and (for overdue) READY/holds/revision;
- refuse with `RETRY_REFUSED_OPT_OUT` while `sms_opt_out=true`; a retry after an opt-out requires the owner to clear opt-out with evidence first;
- refuse with `RETRY_REFUSED_ENROLLMENT` if the tenant has no enrollment confirmation and none is exempted;
- refuse with `RETRY_NOT_ELIGIBLE` if the event is no longer eligible;
- refuse with `RETRY_PAYLOAD_CHANGED` if the re-rendered digest differs;
- require per-run/day/month headroom;
- transition `FAILED → RESERVED` with an audit entry;
- submit once and finalize exactly like a normal event;
- never retry `UNKNOWN_REVIEW` or `UNDELIVERED` through this path.

### 8.6 Stale-attempt sweep

At the start of every SMS-capable run, under lock:

- `RESERVED` older than 15 minutes → `FAILED` with `ABANDONED_BEFORE_SUBMISSION`; no provider call is known to have occurred.
- `SUBMITTING` older than 15 minutes → `UNKNOWN_REVIEW` with `SUBMISSION_OUTCOME_UNKNOWN`; no auto-retry.
- `RUNNING` `RunLog` rows older than 15 minutes → `INTERRUPTED`.
- `ACCEPTED`/`FAILED`/`UNKNOWN_REVIEW`/`DELIVERED`/`UNDELIVERED` are left alone.
- A sweep never sends anything.

### 8.7 Duplicate rows and data conflicts

Multiple `SendLog` rows for one canonical key are a data conflict:

- no send occurs;
- the event is reported with `DUPLICATE_SENDLOG_KEY`;
- the owner must inspect the workbook and resolve the duplicate manually;
- the app never deletes or rewrites a delivery row to “fix” the conflict;
- a schema constraint or cleanup tool requires separate approval.

### 8.8 Audit actions and redaction

| Action | Entity | Content |
|---|---|---|
| `SMS_DISPATCH_STARTED` | `SMS_RUN` | run id, mode, date, planned count |
| `SMS_DISPATCH_COMPLETED` | `SMS_RUN` | counts, status, duration, balance |
| `SMS_DISPATCH_ABORTED` | `SMS_RUN` | reason code, counts |
| `NOTIFICATION_EVENT_RESERVED` | `SEND_EVENT` | event key, redacted row |
| `NOTIFICATION_EVENT_SUBMITTING` | `SEND_EVENT` | before/after status |
| `NOTIFICATION_EVENT_FINALIZED` | `SEND_EVENT` | outcome, SID, error code, payload digest |
| `SMS_EVENT_BLOCKED_AT_SEND` | `SEND_EVENT` | reason code, no row written |
| `SMS_STALE_RESERVATION_SWEPT` | `SEND_EVENT` | prior state, new state |
| `SMS_EVENT_RETRY_AUTHORIZED` | `SEND_EVENT` | reason, digest, prior state |
| `SMS_EVENT_RETRY_REFUSED` | `SEND_EVENT` | reason code |
| `SMS_UNKNOWN_RESOLVED` | `SEND_EVENT` | resolution, evidence note |
| `SMS_STATUS_SYNCED` | `SEND_EVENT` | prior/new status, provider status, error code |
| `SMS_OPT_OUT_RECORDED` | `TENANT` | source (`PROVIDER_SUBMISSION_21610`, `PROVIDER_STATUS_21610`, `PROVIDER_INBOUND_STOP`, `OWNER_REPORT`), SID, timestamp, masked recipient, evidence |
| `SMS_START_REQUIRES_OWNER_REVIEW` | `TENANT` | SID, timestamp, masked sender; no state change |
| `SMS_INBOUND_UNMATCHED` | `SMS_INBOUND` | SID, keyword class, timestamp, masked sender; no tenant state |
| `SMS_CONSENT_SYNC_STARTED` / `_COMPLETED` / `_FAILED` | `SMS_CONSENT_SYNC` | window, pages, records, keyword counts, new watermark, reason code |
| `SMS_CONSENT_BACKFILL_COMPLETED` | `SMS_CONSENT_SYNC` | window, counts, watermark, mode |
| `SMS_INBOUND_DUPLICATE_SKIPPED` | `SMS_INBOUND` | SID; counted, not re-applied |
| `SMS_OPT_OUT_CLEARED` | `TENANT` | evidence, reason, prior source, timestamp |
| `SMS_ENROLLMENT_SENT` | `SEND_EVENT` | tenant, template id/version, masked recipient, SID, digest |
| `SMS_ENROLLMENT_HELD` | `SEND_EVENT` | reason (`SMS_ENROLLMENT_REQUIRED`), tenant |
| `SMS_CONSENT_RECORDED` | `TENANT` | source `SIGNED_LEASE`, `lease_id`, optional document reference, `initials_verified=true`, before/after, masked phone, batch id (bulk) |
| `SMS_CONSENT_BATCH_RECORDED` | `SMS_CONSENT_BATCH` | batch id, item count, tenant ids, success/unchanged counts; no lease reference duplicated |
| `SMS_CONSENT_REVOKED` | `TENANT` | reason, before/after, masked phone |
| `SMS_CONSENT_RESET_UNVERIFIED` | `TENANT` | prior value, new `false`, reason `LEGACY_UNVERIFIED`, masked phone; one-time legacy reset |
| `SMS_PROVIDER_REFUSED` | `SEND_EVENT` | Twilio code, masked recipient, no raw body |
| `SMS_QUOTA_BLOCKED` / `SMS_BALANCE_BLOCKED` / `SMS_DAILY_CAP_BLOCKED` / `SMS_MONTHLY_CAP_BLOCKED` | `SMS_RUN` | planned, segments, balance/usage, reserve, cap |
| `SMS_CONFIG_REFUSED` | `SMS_RUN` | mode, reason code; no raw property values |
| `SMS_OWNER_ALERT_SENT` / `_FAILED` | `SMS_RUN` | subject class, outcome |
| `TEST_SMS_SENT` / `TEST_SMS_FAILED` | `TEST_SEND` | template id/version, masked tester, digest, outcome |

All free-text fields pass through `redactContactText_` or a stricter phone redactor. No raw phone number, body or secret appears in `AuditLog`.

### 8.9 `RunLog` counts

Extend the accepted PD-14 semantics:

- `eligible_count` = unique tenants/leases with at least one planned SMS event;
- `sent_count` = events finalized `ACCEPTED` in this run (not owner-resolved historical rows);
- `held_count` = SMS decisions with a workflow HOLD or pre-send block;
- `failed_count` = events finalized `FAILED` in this run;
- `unknown` = `UNKNOWN_REVIEW` count, reported in `error_summary`, not folded into `failed_count`;
- `suppressed` = consent/contact/opt-out/cap suppressions, reported in `error_summary`;
- `delivered`/`undelivered` = status-sync counts, reported when known;
- `inbound_observed`, `inbound_stop`, `inbound_start`, `inbound_help`, `inbound_other`, `inbound_unmatched`, `inbound_duplicate` = consent-sync counts, reported in `error_summary` with no bodies;
- `consent_sync_status` = `OK`/`STALE`/`FAILED` and the watermark; a LIVE run that is blocked reports `BLOCKED_CONSENT_SYNC` and zero sends;
- `cap_hit` = `RUN`/`DAILY`/`MONTHLY` with the planned and remaining values when a cap holds work.

---

## 9. Configuration and emergency kill switch

### 9.1 Script Properties

All SMS delivery settings live in Script Properties, never in HTML, Git or a Sheet tab. Values are strings.

| Key | Accepted values | Required | Purpose |
|---|---|---|---|
| `SMS_SEND_MODE` | `DISABLED`, `TEST`, `LIVE`; absent = `DISABLED` | Yes for INC-08 | Authoritative SMS mode. |
| `SMS_ENABLED` | `false` for `DISABLED`; `true` for `TEST`/`LIVE` | Consistency required | Mirrors the SMS mode for health and legacy checks. |
| `SMS_LIVE_SEND_ENABLED` | `false` for `DISABLED`/`TEST`; `true` for `LIVE` | Consistency required | Second live key; SMS-specific so email LIVE is independent. |
| `SMS_DRY_RUN_DEFAULT` | `true` for `DISABLED`/`TEST`; `false` only for `LIVE` | Consistency required | Describes the SMS scheduled default. |
| `SMS_KILL_SWITCH` | `false`; `true` stops all SMS | Yes | Emergency stop without redeploy. |
| `TWILIO_ACCOUNT_SID` | `AC...` | Yes for `TEST`/`LIVE` | Account path. |
| `TWILIO_API_KEY_SID` | `SK...` | Yes for `TEST`/`LIVE` | Basic-auth username. |
| `TWILIO_API_KEY_SECRET` | non-empty secret | Yes for `TEST`/`LIVE` | Basic-auth password; never logged. |
| `TWILIO_MESSAGING_SERVICE_SID` | `MG...` | Yes for `TEST`/`LIVE` | Sender pool and Advanced Opt-Out. |
| `TWILIO_FROM` | E.164 | No | Single-sender fallback; refuse if both `From` and Messaging Service are set. |
| `SMS_ALERT_RECIPIENT` | Strict email address; defaults to `ADMIN_EMAIL` | No | Operational alerts (email, not SMS). |
| `SMS_SENDER_APPROVED_BY` | Non-empty owner-approved identifier | Yes for `LIVE` | PRE-07/sender approval evidence. |
| `SMS_COPY_APPROVED_BY` | Non-empty owner-approved identifier | Yes for `LIVE` | PRE-09 copy approval evidence. |
| `SMS_CAMPAIGN_APPROVED_BY` | Non-empty owner-approved identifier | Yes for `LIVE` | Twilio campaign approval evidence. |
| `SMS_TEST_RECIPIENTS` | 1–3 comma-separated E.164 numbers | Yes for `TEST` | Sole TEST destinations; must not match any tenant phone. |
| `SMS_TEST_MAX_PER_DAY` | Integer 1–5; default 5 | No | Test send cap; separate from production caps. |
| `SMS_MAX_RECIPIENTS_PER_RUN` | Integer 1–50; default 50 | No | Per-run batch cap. |
| `SMS_MAX_SEGMENTS_PER_RUN` | Integer 1–200; default 100 | No | Per-run segment cap. |
| `SMS_MAX_RECIPIENTS_PER_DAY` | Integer 1–75; default 75 | No | All LIVE sends on the local calendar day, including owner retries and enrollment. |
| `SMS_MAX_SEGMENTS_PER_DAY` | Integer 1–150; default 150 | No | All LIVE segments on the local calendar day. |
| `SMS_MAX_SEGMENTS_PER_MONTH` | Integer 1–600; default 450 | No | All LIVE segments in the local calendar month; 450 covers the first-month notice + enrollment estimate at two segments each. |
| `SMS_MONTHLY_BUDGET_USD` | Decimal ≥ 1; default `15.00` | No | Spend cap for the local month, including estimated carrier fees. |
| `SMS_ESTIMATED_COST_PER_SEGMENT_USD` | Decimal ≥ 0; default `0.015` | No | Conservative planning cost when provider price is unavailable. |
| `SMS_ENROLLMENT_REQUIRED` | `true`/`false`; default `true` | No | Hold a tenant's first notice until the enrollment confirmation is sent or exempted. |
| `SMS_RUN_TIME_BUDGET_MS` | Integer 60000–300000; default 240000 | No | Reservation cutoff, including sync reads. |
| `SMS_INTER_MESSAGE_DELAY_MS` | Integer 0–5000; default 1000 for LIVE, 0 for TEST | No | Respect ~1 message/second 10DLC throughput. |
| `SMS_MIN_BALANCE_USD` | Decimal ≥ 0; default `5.00` | No | LIVE balance preflight. |
| `SMS_SEND_WINDOW_START` | `HH:MM` local, e.g. `09:00` | Yes for `LIVE` | PRE-08 window start. |
| `SMS_SEND_WINDOW_END` | `HH:MM` local, e.g. `17:00` | Yes for `LIVE` | PRE-08 window end. |
| `SMS_VALIDITY_PERIOD_SECONDS` | Integer 60–36000; default 3600 | No | Prevent stale late delivery. |
| `SMS_ALLOWED_COUNTRY_CODES` | Comma-separated, default `1` | No | Restrict destinations to approved countries. |
| `SMS_PILOT_TENANT_IDS` | 0–5 comma-separated `T-###`; empty = all eligible | No | First live cycle restriction. |
| `SMS_BRAND_CLASS` | `SOLE_PROPRIETOR`, `LOW_VOLUME_STANDARD` or `STANDARD` | Yes for `LIVE` | Must match the §4.3 EIN/legal-status tree. |
| `SMS_LEGAL_STATUS` | `REGISTERED_ENTITY` or `INDIVIDUAL_SOLE_PROPRIETOR` | Yes for `LIVE` | Used with `SMS_EIN_VERIFIED`. |
| `SMS_EIN_VERIFIED` | `true`/`false` | Yes for `LIVE` | Verification status only; never the EIN itself. |
| `SMS_EIN_EVIDENCE_REF` | Non-empty reference when `SMS_EIN_VERIFIED=true` | Conditional | Owner-held evidence pointer, not the EIN. |
| `SMS_BUSINESS_NAME` | Non-empty legal/brand name | Yes for `LIVE` | Must match the registered brand and rendered `{{business_name}}`. |
| `SMS_BRAND_APPROVED_AT` | ISO date | Yes for `LIVE` | Brand/campaign approval evidence. |
| `SMS_INBOUND_OVERLAP_HOURS` | Integer 1–168; default 24 | No | Re-read overlap before the watermark. |
| `SMS_INBOUND_MAX_PAGES` | Integer 1–20; default 10 | No | Hard pagination cap; reaching it before exhaustion blocks LIVE. |
| `SMS_INBOUND_MAX_RECORDS` | Integer 50–1000; default 500 | No | Hard record cap per sync. |
| `SMS_INBOUND_MAX_STALENESS_HOURS` | Integer 1–168; default 72 | Yes for `LIVE` | A stale watermark blocks LIVE outbound. |
| `SMS_INBOUND_BACKFILL_DAYS` | Integer 7–90; default 30 | No | Initial reconciliation window. |
| `SMS_STATUS_SYNC_MAX` | Integer 1–200; default 100 | No | Status polling cap. |
| `SMS_STATUS_SYNC_DAYS` | Integer 1–30; default 7 | No | Lookback window. |

Runtime state, written by the application and never configured as user settings: `SMS_INBOUND_WATERMARK_UTC`, `SMS_INBOUND_WATERMARK_SID`, `SMS_INBOUND_PROCESSED_SIDS`, `SMS_INBOUND_BACKFILL_COMPLETED_AT`, `SMS_INBOUND_LAST_SUCCESS_AT`, `SMS_INBOUND_LAST_ERROR`. These contain no tenant PII beyond masked or classified values. **Step 2 writes none of this runtime state**; it uses only `Tenants`, `Leases` and `AuditLog`.

### 9.2 Mode and flag consistency

- `DISABLED`: `SMS_ENABLED=false`, `SMS_LIVE_SEND_ENABLED=false`, `SMS_DRY_RUN_DEFAULT=true`.
- `TEST`: `SMS_ENABLED=true`, `SMS_LIVE_SEND_ENABLED=false`, `SMS_DRY_RUN_DEFAULT=true`, `APP_ENV=DEV`.
- `LIVE`: `SMS_ENABLED=true`, `SMS_LIVE_SEND_ENABLED=true`, `SMS_DRY_RUN_DEFAULT=false`, `APP_ENV=PROD`.
- `LIVE` brand consistency: `REGISTERED_ENTITY` requires `SMS_EIN_VERIFIED=true` and `SMS_BRAND_CLASS` of `LOW_VOLUME_STANDARD` or `STANDARD`; `INDIVIDUAL_SOLE_PROPRIETOR` with `SMS_EIN_VERIFIED=false` requires `SOLE_PROPRIETOR`; `INDIVIDUAL_SOLE_PROPRIETOR` with `SMS_EIN_VERIFIED=true` requires `LOW_VOLUME_STANDARD` or `STANDARD`; an unverified class blocks LIVE.
- `LIVE` requires `SMS_INBOUND_BACKFILL_COMPLETED_AT`, a valid window, a valid time zone and a fresh consent sync.
- `SMS_ENROLLMENT_REQUIRED` defaults to `true`; setting it to `false` requires an owner-recorded exemption reference and legal review.
- Always: `FEE_AUTO_POST_ENABLED=false`; `REQUIRE_RECONCILIATION_READY=true/absent`; `OVERDUE_FEE_ONLY_ENABLED=false/absent`.
- `EMAIL_*` flags remain email-specific. The cross-channel rule is only: `SMS_ENABLED` must match the validated SMS mode, and the email validator must not reject a valid SMS mode. A conflict between Script Properties and the `Settings` tab fails closed.

### 9.3 Validation algorithm

At the start of every SMS-capable path:

1. `requireOwner_()` or `requireScheduledOwner_()` first; authorization precedes configuration and any read.
2. Parse `APP_ENV`; reject anything other than `DEV`/`PROD`.
3. Parse `SMS_SEND_MODE`; absent means `DISABLED`; anything else rejects.
4. Enforce the mode matrix (§5.5).
5. Enforce flag consistency (§9.2), including brand-class/EIN consistency.
6. Reject malformed or unexpected values; no defaulting to a more permissive mode.
7. Validate the per-run/day/month caps, budget, usage and time settings; reject inverted or out-of-range values.
8. In `LIVE`, require sender/copy/campaign approvals, a verified brand class, a valid time zone, a valid window, the current local time inside the window, a positive balance, a completed backfill marker and a fresh consent sync.
9. In `TEST`, require 1–3 strict test recipients and no overlap with any tenant phone.
10. In `TEST`/`LIVE`, require the Twilio account SID, API key SID/secret and Messaging Service SID; never return the secret in a response.
11. In every mode, refuse if `SMS_KILL_SWITCH=true`; consent reconciliation may still run read-only.
12. Return a frozen object with mode, kill switch, sender approval, copy approval, brand class, alert recipient, test recipients, caps, budget, window, time zone, country codes, pilot ids, consent-sync and status-sync settings. No secret, EIN or raw phone number is included.

### 9.4 Kill switch

- `SMS_KILL_SWITCH=true` stops TEST and LIVE SMS at the next check, including mid-run.
- Consent reconciliation may still run with the kill switch active: it only reads messages and suppresses sends, so it cannot cause a message. Status polling is read-only apart from recording terminal outcomes and an observed opt-out.
- The dispatcher checks the kill switch at run start, before each reservation, before each submission and before an owner alert.
- The trigger records `RunLog` status `BLOCKED_KILL_SWITCH` and an `AuditLog` refusal; it sends no SMS.
- The UI shows a persistent “SMS KILL SWITCH ACTIVE” banner.
- Removing the switch requires an owner edit to Script Properties and a fresh run; no redeploy is needed.
- The kill switch does not delete pending `SendLog` rows; they remain for review.
- For a global stop, set both `SMS_KILL_SWITCH=true` and `EMAIL_KILL_SWITCH=true`. No new global flag is required (PD-57).

### 9.5 Health and UI

`getHealth()` must report the derived SMS mode, not a hardcoded value:

- `smsEnabled`: `true` for `TEST`/`LIVE`; `false` for `DISABLED`.
- `smsDeliveryMode`: `DISABLED`/`TEST`/`LIVE`.
- `smsKillSwitch`: boolean.
- `smsConsentSync`: `OK`/`STALE`/`FAILED`, the last success time and the watermark; no phone numbers or SIDs.
- `smsCaps`: per-run/day/month configured values and current usage; no tenant identities.
- `smsBrandClass`: the configured class and whether it is verified; never the EIN.
- No identities, phone numbers, SIDs, credentials or tenant data.
- In `DISABLED`, the response is the current response plus the additive SMS fields.

The Notifications page adds an SMS panel with mode badge, kill-switch banner, last run, counts, balance, masked recipients, exceptions and confirmation-gated TEST/retry/resolve/status controls. DISABLED has no send control; LIVE has no batch send.

**Owner alerts:** SMS operational alerts reuse the existing `MailApp` adapter to send to `SMS_ALERT_RECIPIENT`/`ADMIN_EMAIL`; they are operational email, not tenant notices, and do not depend on `EMAIL_SEND_MODE`. `EMAIL_KILL_SWITCH=true` blocks all email, including alerts, so the `RunLog`/`AuditLog`/UI exception list is the fallback. Do not send owner alerts by SMS; that would consume the same sender and confuse consent records.

### 9.6 Credential rotation

1. Create a new Twilio API Key with a new name.
2. Store the new SID/secret in Script Properties.
3. Run one authorized TEST send to the owner's handset.
4. Revoke the old key in Twilio Console.
5. Audit the rotation (no secret values).
6. If a secret is suspected compromised, set `SMS_KILL_SWITCH=true` first, revoke the key, rotate, then re-enable after review.

### 9.7 Manifest and OAuth scope

Add exactly one scope:

```json
"https://www.googleapis.com/auth/script.external_request"
```

Consequences:

- The owner must reauthorize the project after the manifest change; the consent screen will show permission to connect to external services.
- Add no Gmail, Drive-wide, webhook or API-execution scope.
- A time-driven trigger installed before reauthorization may fail; after reauthorization, verify any trigger with a manually authorized run before relying on a schedule.
- The existing scopes (`userinfo.email`, `spreadsheets`, `drive.file`, `script.locale`, `script.scriptapp`, `script.send_mail`) remain unchanged.

---

## 10. Synthetic testing strategy and the single provider test

### 10.1 Test pyramid

| Layer | What it proves | Provider? |
|---|---|---|
| Pure unit tests | Mode matrix, consent, suppression, templates, segment math, state machine, status mapping, redaction | No |
| Fake adapter integration | Request shape, error classification, retry/resolve, dispatcher loop, run evidence, alerts | No; in-process `UrlFetchApp` double |
| Fixture regression | 300/300 decisions, 3/3 run rows, 194/194 balances, existing email tests | No |
| Isolated sandbox | Configuration refusal, TEST allowlist, kill switch, read-only preview, byte-identical source | Optional read-only; no tenant send |
| Single provider test | Real Twilio path to the owner's handset in TEST mode | **Yes, separately authorized** |

### 10.2 Automated test categories

| Category | File | Coverage |
|---|---|---|
| A. SMS settings/modes | `tests/sms-settings.test.mjs` | Every mode × environment cell; flag consistency; cross-channel email × SMS matrix; kill switch; credentials presence; window; country codes; missing/invalid values. |
| B. Consent/opt-out | `tests/sms-consent.test.mjs` | Consent true/false/malformed; opt-out true/false; source/evidence required; synchronous and asynchronous `21610` auto-suppress; START does not auto-clear; START queues review; suppression precedence; no raw phone in evidence. |
| B2. Inbound reconciliation | `tests/sms-inbound.test.mjs` | Keyword exactness; direction filtering; watermark/overlap; pagination and cap behavior; SID dedupe; chronological STOP/START ordering; single/shared/unmatched sender; body never stored; incomplete sync blocks LIVE; TEST continues; backfill marker. |
| C. Contact validation | `tests/sms-contacts.test.mjs` | Valid/invalid E.164, country codes, landline-shaped, shared numbers, masking, tenant-overlap rejection for TEST. |
| D. Adapter | `tests/sms-adapter.test.mjs` | Exact URL/method/headers/payload; Messaging Service vs `From`; success 201; 400 codes; 401/403; 429; 5xx; timeout; malformed JSON; no retry; no lock; no secret in errors; Messages list pagination and Usage Records parsing. |
| E. Planner | `tests/sms-planner.test.mjs` | SMS-only work items; suppression precedence; TEST redirect; pilot; recipient/segment caps; ordering; no writes. |
| F. Idempotency/state machine | `tests/sms-idempotency.test.mjs` | Reservation, `SUBMITTING`, finalization, duplicate key, stale `RESERVED`/`SUBMITTING`, retry transitions, unknown resolution, `UNDELIVERED` classification, no `SUPPRESSED` rows. |
| G. Dispatcher | `tests/sms-dispatcher.test.mjs` | Run marker, preflight order (inbound sync → status sync → plan), pre-send guard, per-event loop, run finalization, alerts, no lock during network, partial/cap behavior, enrollment hold. |
| H. Failure injection | `tests/sms-failures.test.mjs` | Timeout/unknown, 5xx, 429, auth failure, invalid recipient, synchronous and asynchronous 21610, 30034, duplicate-row conflict, balance/usage/segment exhaustion, inbound sync failure, alert failure, concurrent runs. |
| I. Status sync | `tests/sms-status.test.mjs` | Status mapping table; terminal transitions; non-terminal no-op; error-code precedence; async 21610 sets opt-out; 30034 stops the run; SID not found; max rows/days; no financial writes; audit redaction. |
| J. Templates | `tests/sms-templates.test.mjs` | One active per type/channel; `approved_by`; LIVE test-copy rejection; GSM-7/UCS-2 segment math; 160/320/480-char limits; landlord identity; STOP language; enrollment confirmation; TEST envelope. |
| K. UI/security/static | `tests/ui.test.mjs`, `tests/tooling.test.mjs`, `tests/trigger-installer.test.mjs` | Mode display, controls, confirmation, masked data, no raw numbers, escapeHtml, RPC absence of private names, static provider boundary, scope list, no public `doPost`. |
| L. Regression | Existing suite | 514 Node + 15 Python; 300/300 decisions; 3/3 run rows; 194/194 balances; fixture hashes; email tests. |

Target additions: approximately 200–280 Node tests, concentrated in A–L. The exact count is not an acceptance criterion; every invariant above must have a test.

### 10.3 Required regression assertions

- The 300-decision oracle is byte-for-byte unchanged in every SMS mode combination.
- No SMS path writes `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds`, `FeePolicies`, `Templates` or `Settings`.
- `SendLog` row count is unchanged after every TEST SMS.
- Inbound reconciliation with fixture messages sends nothing, changes consent only for an exact STOP, never clears opt-out on START, and stores no body.
- Asynchronous `21610` changes `SendLog` and the tenant opt-out without creating a second row or a financial write.
- Every production template fixture includes landlord identity and STOP; the enrollment fixture includes frequency, rates, HELP and STOP.
- `npm run check` exits 0.
- The security scan passes with the new files and no non-synthetic contacts.
- Fixture integrity hashes are unchanged.
- The static boundary test fails if `UrlFetchApp` appears outside `SmsAdapter.gs`, if `api.twilio.com` appears outside `SmsAdapter.gs`, or if `doPost` appears in `src/`.
- The manifest scope list contains only `script.external_request` as an addition.

### 10.4 Isolated sandbox

Use a separate, owner-only Apps Script sandbox and a disposable synthetic workbook — not the accepted DEV project or workbook. The sandbox source must match the committed branch byte for byte. Verify:

- source and manifest (only the new scope);
- `getHealth` reports `smsDeliveryMode=DISABLED`, `smsEnabled=false`, dry run;
- unsafe flag combinations fail closed;
- DEV cannot enter LIVE; PROD cannot enter TEST;
- kill switch blocks every send path;
- TEST preview redirects every recipient to the allowlist and writes no `SendLog`;
- inbound reconciliation against fixture messages processes exact STOPs, dedupes SIDs, advances the watermark only after writes, queues STARTs and stores no body;
- a LIVE-shaped run with a missing/stale watermark or backfill marker is refused before any send;
- 300/300 decisions and 194/194 balances unchanged;
- all 15 workbook tabs unchanged after read-only checks;
- no trigger installed;
- temporary deployment deleted after verification.

### 10.5 Single provider test (owner-approved)

**This test is not authorized by this plan.** It requires a separate owner authorization naming the recipient, notice type, template, maximum message count, time window and environment.

#### Preconditions

1. Paid Twilio account, approved brand/campaign, Messaging Service, registered number, Advanced Opt-Out and API key.
2. `APP_ENV=DEV`; `SMS_SEND_MODE=TEST`; `SMS_ENABLED=true`; `SMS_LIVE_SEND_ENABLED=false`; `SMS_DRY_RUN_DEFAULT=true`; `FEE_AUTO_POST_ENABLED=false`; `SMS_KILL_SWITCH=false`.
3. One test recipient equal to the owner's handset; no tenant phone; no overlap with any tenant record.
4. Approved TEST copy under the `[TEST]` envelope; fixture `TMPL-0x` acceptable for TEST, not LIVE.
5. Balance at least `SMS_MIN_BALANCE_USD` plus the message cost.
6. Disposable synthetic workbook; the accepted DEV workbook is not written.
7. A runner that refuses a dirty tree, requires `DISABLED` + kill switch at start, stages TEST, releases the switch only for the single call, and restores `DISABLED` in `finally`.

#### Test matrix

| ID | Check | Pass condition |
|---|---|---|
| SLIVE-01 | Owner authorization recorded | Named handset, notice type, max 1 message, time window, sandbox |
| SLIVE-02 | Mode display | UI/health show `TEST`, SMS enabled, email unchanged, dry-run trigger |
| SLIVE-03 | Single SMS | Exactly one message submitted; arrives at the owner handset; `[TEST]` envelope |
| SLIVE-04 | Sender | Correct Messaging Service/number and brand; no trial prefix |
| SLIVE-05 | SID/status | Twilio SID recorded; initial status `queued`/`accepted`/`sent`; later `delivered` if available |
| SLIVE-06 | Segments/price | `num_segments` and `price` match the approved copy and budget |
| SLIVE-07 | Production keys untouched | `SendLog` row count/content unchanged; canonical keys absent |
| SLIVE-08 | Financial tabs unchanged | Charges/payments/allocations/reconciliation/holds/fees identical |
| SLIVE-09 | Evidence | One `RunLog` `TEST_SEND` row and one `AuditLog` `TEST_SMS_SENT`; masked recipient; digest; no raw number/body |
| SLIVE-10 | Kill switch | Next test refuses with `BLOCKED_KILL_SWITCH`; no SMS |
| SLIVE-11 | Opt-out simulation | Fake adapter synchronous and asynchronous `21610` both set local opt-out and block the next send; no real STOP sent |
| SLIVE-12 | Cleanup | Mode restored to `DISABLED`; kill switch active; test property removed; no trigger; no deployment; source matches branch |
| SLIVE-13 | Inbound reconciliation (separate authorization) | Owner sends one exact STOP from the owner handset to the registered number; the poller records `sms_opt_out=true` with the SID and no body; owner sends START; local opt-out remains true and a review item is created; owner clears with evidence; no notice is sent |

SLIVE-13 exercises a real inbound keyword and changes provider/carrier opt-out state for the owner handset. It requires its own named authorization after SLIVE-01–12, uses the owner handset only, and must restore the local flag and any provider state before cleanup. It is not part of the single outbound-message authorization.

#### Authorization terms to record

- recipient: the owner's handset only;
- notice type: one of `UPCOMING_RENT`, `OVERDUE_RENT`, `LEASE_RENEWAL`;
- template id/version and exact copy;
- maximum messages: 1;
- time window: a named local window on a named date;
- environment: disposable sandbox, `APP_ENV=DEV`, `SMS_SEND_MODE=TEST`;
- no tenant, no LIVE, no trigger, no production deployment, no second send.

#### Post-test evidence

Record the masked handset, SID, provider status, `num_segments`, `price`, template id/version, payload digest, timestamp, balance before/after, `RunLog`/`AuditLog` row IDs, and confirmation that `SendLog` and financial tabs are unchanged. Then restore `DISABLED` and the kill switch.

### 10.6 What must remain unchanged

- `SendLog` row count and contents after every TEST send.
- All financial tabs.
- `Templates` and `Settings` read-only during tests.
- The 300-decision oracle and 194 balances.
- Email behavior and the INC-07 tests.
- No production recipient, trigger or deployment.

---

## 11. Implementation tasks, files, tests and rollback

### 11.1 Implementation sequence

Each step ends with focused tests and a reviewable result. No step enables LIVE or installs a trigger.

| Step | Deliverable | Files | Gate |
|---|---|---|---|
| 0 | Plan review and owner decisions PD-36–PD-69 | This document | Owner approves; no code |
| 1 | SMS mode/settings validator, kill switch, brand-class validation, caps parsing, cross-channel flag matrix — **implemented and merged** (PR #5, `3e49476`) | `SmsSettings.gs`, `Config.gs`, `Settings.gs`, `EmailSettings.gs` (only the blanket SMS flag check), `Code.gs` health, tests | Every mode × environment and email × SMS cell; DISABLED unchanged. **Closed at `1fbff42`; see [`INC-08-STEP1-REPORT.md`](INC-08-STEP1-REPORT.md).** |
| 2a | Owner authorization: signed-lease validation, single/bulk/revoke RPCs, legacy reset, `AuditLog` lease evidence, tenant-screen checkbox, save/import guards — **proposed, not authorized** | `SmsConsent.gs`, `TenantLease.gs`, `Import.gs`, `Code.gs`, `Index.html`, tests | Lease/attestation required; defaults false; no send. **Revision 1.3 supersedes the earlier consent-service, ledger, journal and state-machine proposal.** |
| 2b | Send gate and regression: `evaluateSmsConsentGate_`, opt-out preservation, status aggregation, no-send proof — **proposed, not authorized** | `SmsConsent.gs`, tests | Gate reason codes; opt-out never auto-cleared; 300/3/194 unchanged; no provider call. **Revision 1.3 supersedes the earlier inbound-reconciliation Step 2b proposal; inbound polling remains a later authorized step.** |
| 3 | SMS template approval, landlord/STOP disclosure, enrollment confirmation, additive enrollment event key | `Templates.gs`, `Schema.gs`, tests | Template tests green; oracle unchanged |
| 4 | Twilio adapter and opt-in `UrlFetchApp` double | `SmsAdapter.gs`, `tests/helpers/sms-runtime.mjs`, `tests/sms-adapter.test.mjs` | Adapter tests green; static boundary updated |
| 5 | State-machine recovery, status transitions, retry/resolve | `Idempotency.gs`, tests | All transitions and duplicate cases green |
| 6 | Pure planner: work items, consent suppression, per-run/day/month caps, segment/spend budget | `SmsPlanner.gs`, tests | Planner tests green; no writes |
| 7 | Dispatcher: inbound/status preflight, run marker, pre-send guard, loop, finalization, async `21610`, alerts | `SmsDispatcher.gs`, tests | Dispatcher/failure tests green; no network under lock |
| 8 | Status sync and delivery mapping, including opt-out classification | `SmsDispatcher.gs`, `SmsTesting.gs`, tests | Status tests green; no financial writes |
| 9 | Trigger integration and shared budget | `Dispatcher.gs`, tests | LIVE branch; DISABLED/TEST dry run unchanged |
| 10 | Owner RPCs and UI panel: consent sync/backfill, enrollment, retry/resolve/status | `SmsTesting.gs`, `Code.gs`, `Index.html`, tests | TEST controls; no LIVE batch control |
| 11 | Manifest scope, config examples, docs, version | `appsscript.json`, `config/*.example`, `CONFIGURATION.md`, `DEPLOYMENT.md`, `READINESS-CHECKLIST.md`, `README.md`, `package.json`, `Code.gs` | Owner reauthorization plan; no deployment |
| 12 | Full local gate and readiness report | `docs/INC-08-REPORT.md` | `npm run check` green; stop |
| 13 | Optional isolated sandbox read-only/TEST verification | Temporary deployment only | SLIVE-01–12, as authorized; no LIVE, no trigger, baseline unchanged |
| 14 | Single provider test and separate inbound reconciliation test | Separate named authorizations | One outbound message to the owner handset; optional SLIVE-13 inbound; restore DISABLED |

**Definition of done for the code-only phase**

- All acceptance criteria in §3.4 pass, except those that explicitly require LIVE authorization.
- The 300/300 oracle, 3/3 run rows and 194/194 balances are unchanged.
- `npm run check` passes, including the security scan and fixture integrity.
- The adapter is fake-tested; no real SMS is sent without authorization.
- The manifest addition is documented; no deployment or trigger is performed.
- `docs/INC-08-REPORT.md` records files, tests, evidence, defects and open gates.
- Work stops at the review gate; LIVE remains disabled and no production trigger is installed.

### 11.2 New source files

- `src/notifications/SmsSettings.gs`
- `src/notifications/SmsConsent.gs`
- `src/notifications/SmsAdapter.gs`
- `src/notifications/SmsPlanner.gs`
- `src/notifications/SmsDispatcher.gs`
- `src/notifications/SmsTesting.gs`

### 11.3 Modified source files

- `src/config/Config.gs` — accept validated SMS flag combinations; preserve existing rejections when no SMS mode is configured.
- `src/services/TenantLease.gs` — Step 2 locked authorization/revocation/legacy-reset writes and the tenant-save consent guard.
- `src/services/Import.gs` — Step 2 consent default and coercion for imported tenants.
- `src/notifications/Settings.gs` — additive SMS-aware validation; the accepted dry-run default remains.
- `src/notifications/EmailSettings.gs` — only the blanket `SMS_ENABLED=false` check is relaxed to a cross-channel consistency check; email behavior is otherwise unchanged.
- `src/notifications/Templates.gs` — SMS approval, encoding and length checks; rendering unchanged.
- `src/notifications/Idempotency.gs` — additive status transitions and `UNDELIVERED` classification.
- `src/services/Schema.gs` — additive `SMS_ENROLLMENT` event-key validation; no tab or column change.
- `src/notifications/Dispatcher.gs` — SMS-aware trigger branch and shared budget.
- `src/Code.gs` — version `0.0.0-inc08`; health fields.
- `src/ui/Index.html` — SMS delivery panel and controls.
- `src/appsscript.json` — add `script.external_request`.
- `config/dev.script-properties.json.example`, `config/prod.script-properties.json.example` — add SMS placeholders and disabled flags.
- `package.json` — version `0.0.0-inc08`.
- `docs/CONFIGURATION.md`, `docs/DEPLOYMENT.md`, `docs/READINESS-CHECKLIST.md`, `README.md` — status, properties, scope, gates.
- `tests/helpers/apps-script.mjs` — add the new source files; keep the default fail-closed proxy.

### 11.4 New tests

- `tests/sms-settings.test.mjs`
- `tests/sms-consent.test.mjs`
- `tests/sms-consent-authorization.test.mjs` (Step 2 single/bulk/revoke/reset and gate)
- `tests/sms-inbound.test.mjs` (later authorized inbound step)
- `tests/sms-contacts.test.mjs`
- `tests/sms-adapter.test.mjs`
- `tests/sms-planner.test.mjs`
- `tests/sms-idempotency.test.mjs`
- `tests/sms-dispatcher.test.mjs`
- `tests/sms-failures.test.mjs`
- `tests/sms-status.test.mjs`
- `tests/sms-templates.test.mjs`
- `tests/sms-testing.test.mjs`
- `tests/helpers/sms-runtime.mjs`

Existing `tests/ui.test.mjs`, `tests/tooling.test.mjs`, `tests/trigger-installer.test.mjs`, `tests/notifications.test.mjs` and the email tests are extended only additively.

### 11.5 Rollback procedure

**Immediate stop**

1. Set `SMS_KILL_SWITCH=true` in Script Properties.
2. Set `SMS_SEND_MODE=DISABLED` and `SMS_ENABLED=false`.
3. Confirm the UI banner and the next `RunLog` `BLOCKED_KILL_SWITCH`.
4. If a trigger is installed, remove it with the private installer or pause it.
5. Do not delete `SendLog`, `RunLog` or `AuditLog`.

**Consent-sync incident**

1. Set `SMS_KILL_SWITCH=true`; outbound stops. Consent reconciliation may continue because it only suppresses.
2. If the poller is misclassifying or failing, leave the watermark unchanged and do not run the sync RPC until fixed.
3. Inspect `AuditLog` `SMS_CONSENT_SYNC_*`, the unmatched/START queues and the tenant flags.
4. If a tenant was wrongly opted out, the owner clears it with evidence after verifying the tenant's request; never bulk-clear.
5. If the watermark is lost, run the backfill RPC; re-reading is safe and never re-enables a tenant.
6. Add a regression test before re-enabling LIVE.

**Code rollback**

1. Redeploy the last known good script version.
2. Re-run `npm run check` on the restored source.
3. Verify `getHealth` reports `smsDeliveryMode=DISABLED` and no trigger.
4. Do not automatically repeat messages sent by the interrupted version.

**Credential incident**

1. Kill switch first.
2. Revoke the Twilio API Key in the Console.
3. Create a new key; update Script Properties.
4. Run one authorized TEST to the owner.
5. Review `AuditLog` and Twilio logs; notify affected tenants if required.

**Data incident**

1. Kill switch; disable SMS.
2. Restore the workbook from a protected backup to a new file; verify totals.
3. Update `SHEET_ID` only after verification.
4. Review all `UNKNOWN_REVIEW` and `UNDELIVERED` events before any resend.

**Already-sent SMS cannot be recalled.** The owner follows the incident procedure: document, notify if appropriate, correct the contact/consent, and add a regression test.

### 11.6 Incident procedures

| Incident | Immediate action | Follow-up |
|---|---|---|
| Wrong recipient | Kill switch; stop the trigger | Notify the owner; document; correct the contact; review how the guard missed it |
| Duplicate accepted SMS | Kill switch; inspect `SendLog`/SIDs | Do not delete rows; identify the state-machine path; add a regression test |
| STOP received but app still sends | Twilio blocks with `21610`; confirm local opt-out | Fix the suppression sync; verify the owner process; no resend |
| Inbound sync failed or stale | LIVE run blocked `BLOCKED_CONSENT_SYNC` | Restore the API path; re-run sync; verify watermark; no blind send |
| Inbound STOP not observed | Provider block still prevents the send; owner reviews Messaging logs | Document the carrier/API gap; do not weaken the design; verify with the provider |
| False STOP / shared handset | Suppress all matching tenants; alert | Owner verifies with the tenant; clears only with evidence; document the shared number |
| START observed | No auto-clear; review item | Owner verifies the tenant wants messages, records evidence, clears opt-out |
| 21610 on a valid tenant | Auto-suppress; alert | Owner verifies with the tenant; clears opt-out only with evidence |
| Balance exhausted | Run stops `BLOCKED_BALANCE` | Top up; review the budget; no partial replay |
| 429 rate limit | Run stops | Wait; reduce the batch or delay; no blind retry |
| Timeout/unknown | `UNKNOWN_REVIEW` | Twilio lookup; resolve with evidence; no auto-retry |
| Auth/scope failure | Kill switch; stop the run | Reauthorize `script.external_request`; verify the consent screen; rotate if needed |
| Workbook edited during run | Stop; re-preview | Re-run same date only if safe; no blind replay |
| Suspected credential compromise | Kill switch; revoke key | Rotate; review audit; notify if required |

---

## 12. External prerequisites and owner decisions

### 12.1 Existing PRE gates

| Gate | Current status | INC-08 impact | Blocking? |
|---|---|---|---|
| PRE-01 — source workbook sample | Partial: synthetic only | SMS can be developed/tested with synthetic data | Blocks production migration, not TEST |
| PRE-02 — actual roster/contacts | Pending: fictional tenants | No real recipient selection | Blocks LIVE |
| PRE-03 — signed lease terms | Pending: synthetic | No production amounts/renewal dates | Blocks LIVE |
| PRE-04 — fee policy/legal authorization | Partial: $150/timing; per-lease/legal open | SMS includes only authorized posted fees | Blocks fee-inclusive LIVE notices |
| PRE-05 — reconciliation procedure | Implemented; formal sign-off pending | Overdue SMS depends on READY | Blocks LIVE overdue |
| PRE-06 — sender identity/account | Partial: one TEST email only | SMS sender is Twilio; the brand class, legal sender identity and EIN status must be verified | Blocks LIVE SMS |
| PRE-07 — Twilio/consent | **Open** | Account, registration, consent evidence and the inbound reconciliation policy are required | Blocks TEST and LIVE |
| PRE-08 — timezone/sending window | **Open** | LIVE SMS window required | Blocks LIVE scheduling |
| PRE-09 — templates/test destinations/retry policy | **Open** | Production copy, enrollment confirmation, landlord/STOP disclosure, test handset and retry policy are required | Blocks TEST and LIVE |
| PRE-10 — backup folder | Implementation present; not configured | A disposable workbook test needs a recoverable backup | Non-blocking for code; required for live operations |
| D2 — no $150 policy in DEV | Open from INC-04 | INC-08 does not post a fee | Blocks production fee posting |
| Legal/consent review | **Open** | SMS copy, opt-in, opt-out, quiet hours | Blocks LIVE |
| Owner authorization for provider tests | **Not granted** | Required before any SMS | Blocks TEST |
| GCP/OAuth trigger invocation | **Blocked** per INC-06 | Required for a production schedule | Blocks LIVE scheduling |

### 12.2 SMS-specific prerequisites

| ID | Needed item | Used for | Safe fallback |
|---|---|---|---|
| SMS-PRE-01 | Paid Twilio account, owner-owned, 2FA, billing and low-balance alert | Provider access | SMS disabled |
| SMS-PRE-02 | Verified legal status and EIN status; selected brand class per §4.3 | Brand/campaign registration | SMS disabled |
| SMS-PRE-03 | Campaign use case, opt-in description, sample messages, STOP/HELP and frequency | Campaign approval | SMS disabled |
| SMS-PRE-04 | Number type and area code decision | Sender number | SMS disabled |
| SMS-PRE-05 | Messaging Service with Advanced Opt-Out | STOP/HELP behavior | SMS disabled |
| SMS-PRE-06 | API Key SID/secret stored only in Script Properties | Authentication | SMS disabled |
| SMS-PRE-07 | Approved notice copy for each type, plus landlord identity and STOP disclosure | Template validation | TEST copy only |
| SMS-PRE-08 | Documented tenant consent evidence | Consent gate | `sms_consent=false` |
| SMS-PRE-09 | Owner test handset and named authorization | Single provider test | No test |
| SMS-PRE-10 | Approved per-run/day/month caps, monthly budget and balance monitoring | Cost control | SMS disabled |
| SMS-PRE-11 | Legal/consent, disclosure and retention review | Compliance | SMS disabled |
| SMS-PRE-12 | Twilio brand/campaign approval evidence | LIVE sender | SMS disabled |
| SMS-PRE-13 | Owner reauthorization for `script.external_request` | Runtime access | SMS disabled |
| SMS-PRE-14 | Confirmation that real-time inbound callbacks are not required; otherwise reopen the architecture | §7 | No public webhook |
| SMS-PRE-15 | EIN/legal-status evidence reference recorded (not the EIN value) | Conditional brand class | SMS disabled |
| SMS-PRE-16 | Approved enrollment confirmation copy with frequency, rates, HELP and STOP | Initial-message disclosure | Notices held |
| SMS-PRE-17 | Inbound Messages API behavior verified in the authorized sandbox (date_sent, keyword visibility, pagination) | Reconciliation design | Polling marked best-effort; provider block remains authoritative |

### 12.3 Decision register

These continue the INC-06/INC-07 `PD` numbering. Each needs an owner decision before the corresponding step. Recommended defaults are listed for explicit approval.

| ID | Decision | Why it matters | Recommended default | Needed by |
|---|---|---|---|---|
| PD-36 | Use Twilio Programmable Messaging over `UrlFetchApp` with a Messaging Service? | Provider, scope and operational model | Yes; one adapter module; no external server | Step 1 |
| PD-37 | Local 10DLC number, toll-free number or short code? | Cost, registration path, throughput | One local 10DLC number in the property area code | Before purchase |
| PD-38 | Which A2P brand class? | EIN eligibility, campaign limits, fees, vetting | **Conditional on verified facts:** registered entity + verified EIN → Low-Volume Standard (or Standard above the volume threshold); individual sole proprietor without an EIN → Sole Proprietor; unverified/mismatched → no registration and SMS stays DISABLED. An applicant with an EIN is not eligible for Sole Proprietor. | Before registration |
| PD-39 | Campaign use case | Approval accuracy | Account Notifications (or the closest accurate transactional use case) | Before registration |
| PD-40 | SMS mode gate and cross-channel flag design | Prevents accidental live sending and email/SMS flag conflicts | `SMS_SEND_MODE` + `SMS_ENABLED` + `SMS_LIVE_SEND_ENABLED` + `SMS_DRY_RUN_DEFAULT` + `SMS_KILL_SWITCH`; email flags stay independent | Step 1 |
| PD-41 | Inbound STOP/status callback strategy | Security and architecture | No public webhook. Advanced Opt-Out is authoritative; synchronous and asynchronous `21610` update local opt-out; inbound Messages polling is best-effort reconciliation with watermark, overlap, pagination cap, SID dedupe and unmatched review. | Step 1 |
| PD-42 | Delivery status: polling or callback? | FR-20 and operational visibility | Polling by SID/list-by-date; no callback; status polling also routes asynchronous `21610` to consent | Step 6 |
| PD-43 | Consent evidence storage | Compliance and audit | No new tab or column; `AuditLog` evidence per authorization with the tenant's `lease_id` and initials attestation; no consent-specific storage in Step 2. The earlier watermark/processed-SID proposal applies only if inbound polling is later authorized. | Step 2 |
| PD-44 | Does `preferred_channel` gate SMS? | Decision-rule change risk | No; it remains informational; use `sms_consent` for email-only | Step 3 |
| PD-45 | Auto-suppress on `21610`? | STOP safety | Yes, on both synchronous submission and asynchronous SID/status polling; set `sms_opt_out=true`, audit, alert; never retry | Step 5 |
| PD-46 | Does START/UNSTOP auto-clear local opt-out? | Re-subscription risk | No; sticky local opt-out until the owner verifies with evidence; START queues a review item; `YES` is not START | Step 5 |
| PD-47 | Ambiguous-outcome reconciliation | Duplicate risk | Owner-triggered read-only Twilio lookup + evidence resolution | Step 7 |
| PD-48 | Retry policy | Duplicate risk | Only `FAILED`, owner-only, digest, full revalidation; no auto-retry; `UNDELIVERED` not retryable | Step 7 |
| PD-49 | Test recipient and scope | Prevent tenant contact | Owner handset only; max 1; DEV TEST mode; no tenant | Step 10 |
| PD-50 | Test copy | Approval and safety | Fixture SMS template under `[TEST]` envelope; production copy later | Step 10 |
| PD-51 | Encoding/length policy | Cost and deliverability | GSM-7 only; target 1 segment; hard cap 2 segments (320 chars) for notices and 3 segments (480) for the enrollment confirmation; reject non-GSM-7 unless approved | Step 3 |
| PD-52 | SMS content privacy | Tenant privacy | Keep approved amounts; no prior balance, legal language, URLs or sensitive data; landlord identity and STOP required | Step 3 |
| PD-53 | Send window/quiet hours | Compliance and courtesy | 09:00–17:00 `America/New_York`, same as email | Step 1 |
| PD-54 | Frequency cap | Consent scope | Up to 3 automated notices/tenant/month plus at most 1 enrollment confirmation in the first month; campaign copy says “up to 4 messages per month” | Step 3 |
| PD-55 | Per-run, per-day and per-month caps and delay | Cost, throughput, runtime | Run: 50 recipients/100 segments/240s. Day: 75 recipients/150 segments. Month: 450 segments and $15 budget. 1 msg/sec delay. Owner may lower, not raise, without a new decision. | Step 4 |
| PD-56 | Balance preflight | Avoid partial sends | Require `SMS_MIN_BALANCE_USD` (default $5) in LIVE; fail closed if unavailable | Step 4 |
| PD-57 | Kill-switch scope | Emergency stop | Independent `SMS_KILL_SWITCH`; global stop = both channel switches; no new global flag | Step 1 |
| PD-58 | Status sync and consent reconciliation cadence/cap | Runtime, cost and opt-out safety | At run start + owner RPC; status max 100 SIDs/7-day lookback, terminal only; inbound sync max 10 pages/500 records, 24h overlap, 72h max staleness | Step 6 |
| PD-59 | Twilio account ownership, billing and 2FA | Financial/security | Owner-owned paid account; 2FA; billing alerts; dedicated API key | Before registration |
| PD-60 | Retention of SID/status/phone/consent/inbound evidence | Privacy and operations | Owner-defined; no deletion in INC-08; no inbound body stored; document before LIVE | Step 12 |
| PD-61 | Allowed destination countries | Compliance | US only (`1`) initially; add others only with approval | Step 2 |
| PD-62 | SMS validity period | Prevent stale late delivery | 3600 seconds (1 hour) for time-sensitive reminders | Step 4 |
| PD-63 | Trigger order and shared budget when both channels are LIVE | Avoid 6-minute execution overrun | SMS consent sync → status sync → SMS dispatch, then email, under one shared deadline | Step 9 |
| PD-64 | Inbound consent reconciliation and watermark strategy | Detect STOP/START without a public webhook | Best-effort Messages-list polling; UTC watermark + overlap; pagination/record caps; SID dedupe; exact keyword classes; unmasked body never stored. **Not implemented by Step 2 (revision 1.3); remains available for a later authorized step.** | Later step |
| PD-65 | Fail-closed policy when consent sync fails or is stale | Prevent sending on stale consent state | LIVE blocks with `BLOCKED_CONSENT_SYNC`; TEST records and continues; kill switch still allows reconciliation; backfill required before first LIVE send. **Not implemented by Step 2 (revision 1.3); remains available for a later authorized step.** | Later step |
| PD-66 | Production template disclosure and enrollment confirmation | Meet initial-message opt-out/campaign expectations | Every template identifies the landlord and includes STOP; a one-time enrollment confirmation carries brand, purpose, frequency, rates, HELP and STOP; notices held until it is sent or exempted | Step 3 |
| PD-67 | Asynchronous opt-out error classification | Advanced Opt-Out blocks can arrive after acceptance | `21610` on status polling sets opt-out and `UNDELIVERED`; `30034` stops the run; `30003–30008`/`21614` queue contact review without changing consent | Step 8 |
| PD-68 | Monthly usage and budget source | Enforce a realistic carrier-inclusive budget | Local finalized `num_segments` from audit evidence plus Twilio Usage Records `ThisMonth` `Category=sms` as a cross-check; $15/month default cap; fail closed if LIVE usage is unavailable | Step 6 |
| PD-69 | Consent-sync and template evidence retention | Audit and privacy | Retain classifications, SIDs, timestamps and masked senders; never retain inbound bodies; owner defines any deletion after INC-08 | Step 12 |
| PD-70 | Batch enrollment confirmations (deferred) | Operational onboarding versus the no-live-batch rule | Not in INC-08; one tenant at a time. A capped, previewed owner batch requires a separate decision and tests. | Deferred |

If a decision is unresolved when its step begins, stop and record it rather than implementing an assumption.

### 12.4 Approval checklist

- [ ] Plan reviewed against the PRD, architecture, implementation backlog, INC-06/INC-07 plans and reports, configuration, deployment and readiness checklist.
- [ ] Owner selects Twilio, the number type, registration type and campaign use case (PD-36–PD-39).
- [ ] Owner approves the SMS mode/flag matrix and kill switch (PD-40, PD-57).
- [ ] Owner approves the no-public-webhook design and accepts the polling/`21610`/best-effort inbound model (PD-41, PD-42).
- [ ] Owner approves the inbound reconciliation algorithm, watermark, caps, keyword classes and unmatched-sender policy (PD-64).
- [ ] Owner approves the fail-closed consent-sync policy and the mandatory pre-LIVE backfill (PD-65).
- [ ] Owner approves consent evidence, opt-out stickiness, `21610` suppression and START review (PD-43, PD-45, PD-46).
- [ ] Owner approves the template disclosure rules and the enrollment confirmation (PD-66).
- [ ] Owner approves the asynchronous opt-out error classification (PD-67).
- [ ] Owner approves the retry/reconciliation and unknown-outcome policy (PD-47, PD-48).
- [ ] Owner approves the encoding/length, content, window, frequency, per-run/day/month caps and budget policies (PD-51–PD-56, PD-61, PD-62, PD-68).
- [ ] Owner approves the TEST plan, owner handset and prohibition on tenant tests (PD-49, PD-50).
- [ ] Owner confirms the evidence-retention policy, including no inbound body storage (PD-60, PD-69).
- [ ] Owner confirms PRE-01–PRE-10, D2 and SMS-PRE-01–17 remain open/partial where applicable.
- [ ] Owner confirms no real SMS, Twilio purchase, registration, trigger, LIVE flag or production deployment is authorized by approving this plan.
- [ ] Implementation is authorized only after this checklist is complete and a separate provider-test authorization is recorded.

---

## 13. Risk assessment

| ID | Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| R-01 | Duplicate SMS after a timeout | Medium | High | Reserve before submit; `SUBMITTING`; no auto-retry; sweep; Twilio lookup | Low–Medium; manual reconciliation |
| R-02 | SMS to an opted-out tenant | Low | Critical | Twilio Advanced Opt-Out; synchronous and asynchronous `21610` auto-suppress; inbound STOP reconciliation; local opt-out; no START auto-clear | Low |
| R-03 | SMS without valid consent | Medium | High | `sms_consent` + evidence; default false on import; enrollment confirmation; TEST allowlist | Low–Medium; owner evidence quality |
| R-04 | Wrong recipient / transposed number | Low | Critical | E.164 + country validation; masked evidence; pre-send recheck; TEST first | Low |
| R-05 | Campaign rejection or delay | Medium | Medium | Accurate use case, samples and opt-in description; submit early | Medium; external timeline |
| R-06 | Cost overrun | Low | Medium | Segment/recipient caps; balance preflight; low-balance alert; budget | Low |
| R-07 | Public webhook exposure | Low | Critical | No public endpoint; no secret URL; external proxy only if reopened | Low |
| R-08 | Raw phone/body in logs | Medium | High | Masking; digest; redaction; security scan; static tests | Low |
| R-09 | Credential leakage | Low | Critical | Script Properties; API key; rotation; no logs/HTML/Git | Low |
| R-10 | Stale amount or stale READY | Medium | High | Fresh snapshot; pre-send READY/revision/hold/amount guard; digest | Low–Medium |
| R-11 | `ACCEPTED` mistaken for delivered | High | Medium | UI/report wording; status polling; `DELIVERED` only on carrier confirmation | Medium; inherent |
| R-12 | 10DLC throughput/rate limit | Low | Medium | 1 msg/sec delay; 50-recipient cap; stop on 429 | Low |
| R-13 | Consumer/account balance exhaustion | Low | Medium | Balance preflight; alert; no partial batch | Low |
| R-14 | Email/SMS flag conflict | Medium | High | Independent matrices; cross-channel tests; fail closed | Low |
| R-15 | Trigger runtime overrun with both channels | Medium | Medium | SMS first; shared deadline; caps; no network under lock | Low–Medium |
| R-16 | STOP known late (no webhook) | Medium | Low–Medium | Twilio blocks the send; `21610` suppression; owner Console review | Medium; inherent to no-public-endpoint design |
| R-17 | `UNDELIVERED` with no retry path | Medium | Medium | Owner review; corrected contact requires a separate approved flow | Medium; fail-closed |
| R-18 | Legal/consent wording insufficient | Medium | High | PRE-09 + legal review; accurate campaign registration | Medium until approved |
| R-19 | Apps Script header limitation blocks callbacks | High | Medium | Accepted design; no workaround; document | Low; design constraint |
| R-20 | Test SMS reaches a tenant | Low | Critical | DEV TEST only; owner handset allowlist; tenant-overlap rejection; TEST envelope; no `SendLog` | Low |
| R-21 | Inbound STOP never observed (carrier/Twilio filtering) | Medium | Medium | Provider block and `21610` remain authoritative; poll as best-effort; document the gap; owner Console review | Medium; inherent |
| R-22 | Asynchronous `21610` treated as a generic delivery failure | Medium | High | Error-code precedence in status polling; dedicated tests; audit source `PROVIDER_STATUS_21610` | Low |
| R-23 | Watermark/dedupe loss causes duplicate evidence | Low | Low | State changes are idempotent; overlap + SID list; re-read never re-enables; audit duplicates acceptable | Low |
| R-24 | Inbound sync outage blocks LIVE reminders | Medium | Medium | Bounded staleness (72h); owner alert; provider reads and sends usually fail together; no silent override | Medium |
| R-25 | Budget drift from multi-segment messages or carrier-fee changes | Medium | Medium | Segment caps; conservative per-segment cost; Usage Records cross-check; monthly budget; low-balance alert | Low–Medium |
| R-26 | Campaign rejection for missing opt-in/first-message disclosure | Medium | Medium | Enrollment confirmation; landlord identity + STOP in every template; sample/copy consistency; submit early | Medium; external review |
| R-27 | Brand-class mismatch (EIN vs Sole Proprietor) causes rejection or re-registration | Low | Medium | Conditional verified tree; evidence reference; no LIVE until consistent; document transition cost | Low |

---

## 14. Readiness assessment and stop point

### 14.1 Ready today

- The decision engine already produces SMS decisions, event keys, amounts, templates and reason codes.
- The `SendLog` state machine, reservation/finalization primitives and duplicate classification exist and are tested.
- `Tenants` already has `phone_e164`, `sms_consent`, `sms_opt_out` and `preferred_channel`.
- The email implementation provides a proven pattern for mode gates, planners, dispatchers, TEST isolation, stale recovery, owner RPCs and redacted evidence.
- The test harness, fixture oracle, security scan and static boundaries are in place.
- Twilio’s requirements, credentials, pricing and operational behavior are documented.

### 14.2 Gaps INC-08 must close

1. SMS mode/kill-switch configuration that composes with the accepted validators and preserves email behavior; conditional brand-class validation; per-run/day/month caps.
2. A Twilio adapter with strict payload validation, error classification, SID capture, read-only Messages/Usage GETs and no secret leakage.
3. Consent authorization, `AuditLog` lease evidence and suppression precedence. Step 2's simplified scope implements the signed-lease authorization, checkbox/bulk controls and send gate; best-effort inbound reconciliation with a watermark and dedupe remains a later authorized step (PD-64/PD-65).
4. A pure SMS planner with TEST isolation, pilot, per-run/day/month recipient/segment/spend caps and usage preflight.
5. A dispatcher with inbound/status preflight, run markers, pre-send guards, stale recovery, finalization, asynchronous `21610` handling and alerts.
6. Owner consent/backfill/enrollment/retry/resolve/lookup/status RPCs and a delivery panel.
7. Templates with landlord identity and STOP disclosure, plus the enrollment confirmation.
8. Tests for every invariant, plus docs and the implementation report.
9. A separate provider-test authorization and, before LIVE, all PRE/SMS-PRE gates.

### 14.3 External blockers

- **PRE-07 / SMS-PRE-01–17** — Twilio account, verified EIN/legal status, registration, consent, credentials, test handset, legal/disclosure review. Blocks any real SMS.
- **PRE-02/03/05/08/09** — real roster, signed leases, reconciliation sign-off, window, production copy. Blocks LIVE.
- **PD-34** — email quota/Workspace decision still open; independent of SMS but part of the overall pilot.
- **GCP/OAuth trigger invocation** — still blocked per INC-06; no production schedule.
- **Owner authorization for a provider test** — not granted by this plan.
- **Legal/consent/disclosure review** — required before LIVE.
- **Twilio brand/campaign approval** — external timeline and possible rejection.
- **Inbound API behavior verification** — `date_sent` population and keyword visibility must be confirmed in the authorized sandbox before relying on polling for local freshness; the provider block remains authoritative regardless.

### 14.4 Recommendation and stop point

**Planning readiness: complete for the revised design.** The design reuses the accepted engine, adds no schema migration by default, isolates TEST from production keys, keeps the no-public-webhook posture, and documents the inbound-polling limitation instead of overclaiming it.

**Step 1 status: complete.** The configuration gate, mode matrix, kill switch, brand-class validation, caps/budget parsing and cross-channel flag matrix were implemented, reviewed, merged in PR #5 (merge `3e49476`) and closed at `1fbff42`. See [`INC-08-STEP1-REPORT.md`](INC-08-STEP1-REPORT.md). Step 1 makes no provider call and cannot send.

**Implementation readiness for Step 2: conditional.** Step 2 (simplified SMS authorization) is proposed in [`INC-08-STEP2-PROPOSAL.md`](INC-08-STEP2-PROPOSAL.md). The revised design uses the existing tenant checkbox, bulk authorization, `AuditLog` lease evidence and a pure send gate; it adds no consent service, suppression ledger, journal, inbound engine or consent-specific storage. Do not implement it until the owner approves that proposal and records the legal determination in its §12/§13. Do not purchase Twilio services, register a sender, send an SMS, enable LIVE, install a trigger or deploy to PROD under this plan.

**Suggested next action:** owner reviews §12 and the simplified Step 2 proposal, records the legal and operational determinations, then authorizes Step 2 in `DISABLED` code-only form. A separate, explicit authorization is required for Step 13 (sandbox TEST verification) and Step 14 (one provider SMS to the owner's handset, plus an optional separate inbound reconciliation test).

### 14.5 Step 1 implementation proposal (implemented and merged — historical record)

**Status.** Implemented, reviewed, merged in PR #5 (merge `3e49476`) and closed at `1fbff42`. The approved scope record below is retained unchanged for traceability; see [`INC-08-STEP1-REPORT.md`](INC-08-STEP1-REPORT.md) for implementation and test evidence.

**Goal.** Add a pure, fail-closed SMS configuration gate and additive health fields. Step 1 makes **no network call**, writes no consent, sends no SMS, adds no template, adapter, dispatcher, RPC, trigger or deployment, and does not change the manifest. In `DISABLED`/absent mode the application behaves exactly as `main`.

**Files.**

| File | Change | Notes |
|---|---|---|
| `src/notifications/SmsSettings.gs` | **New**, pure | Mode constants; `resolveSmsMode_`; `buildSmsDeliverySettings_`; property parsers; mode × `APP_ENV` matrix; flag consistency; kill switch; test-recipient allowlist and tenant-overlap rejection; window; country codes; pilot ids; per-run/day/month caps; monthly budget; conditional brand-class/EIN validation; inbound-sync configuration; enrollment flag; frozen config with redacted refusals. No secret or EIN returned. |
| `src/config/Config.gs` | Small additive change | Parse `SMS_SEND_MODE`; **do not return early on email `DISABLED`** — compose email and SMS modes; preserve every existing rejection when no SMS mode is configured; accept only the validated combinations; keep `FEE_AUTO_POST_ENABLED=false` and the dry-run defaults. |
| `src/notifications/EmailSettings.gs` | One cross-channel change | Replace the blanket `SMS_ENABLED=false` requirement with a consistency check that accepts a valid SMS mode. Email behavior is otherwise unchanged. |
| `src/notifications/Settings.gs` | Additive composition | Compose email and SMS modes for the existing preview/trigger settings; `DISABLED`/`TEST` keep the accepted dry-run behavior; no eligibility change. |
| `src/Code.gs` | Additive health | `smsDeliveryMode`, `smsEnabled`, `smsKillSwitch`, `smsBrandClass`, `smsConsentSync` (`NOT_CONFIGURED` in Step 1), cap summary. No send control. |
| `tests/foundation.test.mjs`, `tests/email-settings.test.mjs`, `tests/trigger-installer.test.mjs` | Intentional assertion update | Replace only the blanket `SMS_ENABLED=true` rejection assertions with the approved cross-channel matrix; document each changed assertion. |
| `tests/helpers/apps-script.mjs`, `tests/tooling.test.mjs` | Additive | Add the new file to the source list; assert `UrlFetchApp` and `api.twilio.com` still appear nowhere and `doPost` is absent. |
| `tests/sms-settings.test.mjs` | **New** | All Step 1 invariants. |
| `package.json`, `docs/CONFIGURATION.md` | Documentation | Version `0.0.0-inc08`; property inventory and disabled examples. No scope change. |

**Behavior.**

- **`DISABLED`/absent:** identical dry-run and email behavior. Health adds fields only.
- **`TEST`:** DEV only; `SMS_ENABLED=true`, `SMS_LIVE_SEND_ENABLED=false`, `SMS_DRY_RUN_DEFAULT=true`; 1–3 allowlisted E.164 test recipients that match no tenant; credentials present in Script Properties; no send path exists yet.
- **`LIVE`:** PROD only; requires approvals, a verified and consistent brand class, window, caps, budget and inbound-sync/backfill configuration. Step 1 validates the configuration but **still cannot send**, because no adapter/dispatcher is wired. In Step 1, `dailyDispatcher_` remains the accepted dry run in every SMS mode; the SMS trigger branch is added in Step 9. Health exposes `smsDeliveryMode=LIVE` with the no-send behavior; the owner is not expected to set LIVE before Step 7.
- **Kill switch:** every SMS entry point refuses when true; health shows it; no SMS path exists in Step 1.
- **Cross-channel:** all email × SMS mode combinations are tested. A conflict fails closed; a valid SMS mode no longer makes the email validator reject the project.
- **Static boundary:** `SmsSettings.gs` contains no `UrlFetchApp`, `MailApp`, `api.twilio.com` or credential value. The existing static test's case-sensitive `Twilio`/`twilio` guard still applies in Step 1, so comments say “provider” while the property keys use uppercase `TWILIO_*`; Step 4 narrows the boundary to `SmsAdapter.gs` and updates the test accordingly. `doPost` remains absent.

**Test matrix (target 60–90 local tests).**

1. Mode × `APP_ENV`: 6 cells; DEV→LIVE and PROD→TEST refused.
2. Flag consistency per mode; empty, malformed and conflicting values refused; no permissive default.
3. Kill switch true/false/invalid; refusal code and no side effect.
4. Test recipients: missing, too many, malformed, duplicate, tenant overlap.
5. Send window: valid, inverted, malformed, outside-window in LIVE, unresolvable time zone.
6. Caps and budget: defaults, bounds, inverted values, per-run/day/month parsing, estimated cost.
7. Brand class: each row of the §4.3 tree, including EIN + Sole Proprietor refusal and unverified refusal.
8. Inbound-sync configuration: overlap, page/record caps, staleness, backfill settings; missing LIVE values refused.
9. Enrollment flag and exemption reference.
10. Email × SMS: DISABLED/TEST/LIVE combinations; email-only configs unchanged.
11. `DISABLED` identity: existing 300 decisions, 3 run rows, 194 balances, all 514 Node + 15 Python tests pass after the documented cross-channel assertion updates.
12. Static/tooling: source list, provider boundaries, no `doPost`, no new scope.
13. Health: additive fields, no secrets/PII; disabled response unchanged plus fields.

**Exit criteria.**

- `npm run check` exits 0; all existing Node/Python tests pass, with only the documented cross-channel assertions changed; 300/300 decisions, 3/3 run rows and 194/194 balances unchanged.
- Only the files listed above change; no `appsscript.json` scope addition; no trigger; no deployment; no provider call.
- Every unsafe or inconsistent configuration is refused with a redacted reason code.
- The diff contains no secret, EIN, raw phone number or tenant data.
- Owner approval is recorded for PD-38 (config portion), PD-40, PD-55/PD-68 and PD-64/PD-65 configuration keys before Step 1 starts.

**Non-goals.** Consent state changes; inbound polling; adapter or `UrlFetchApp`; templates or enrollment sends; dispatcher; planner; RPCs; UI controls; manifest scope; any Twilio account action.

**Estimate.** One new pure module (about 600–800 lines), four small modifications, one test file (about 500–700 lines). No external dependency or credential is required.

---

## 15. References

- [`01-PRD.md`](01-PRD.md) — FR-10–FR-16, FR-20, §6.3–6.5, §8, §10 AT-10/11/12/15.
- [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md) — notification engine, event keys, state model, adapters, scheduler, security model.
- [`03-IMPLEMENTATION-PLAN.md`](03-IMPLEMENTATION-PLAN.md) — INC-08 definition, PRE-07/PRE-09, release gates.
- [`INC-06-PLAN.md`](INC-06-PLAN.md) and [`INC-06-REPORT.md`](INC-06-REPORT.md) — accepted decision engine, policy amendments, evidence, trigger blocker.
- [`INC-07-PLAN.md`](INC-07-PLAN.md) and [`INC-07-REPORT.md`](INC-07-REPORT.md) — email mode/dispatch pattern, TEST isolation, state machine, owner RPCs.
- [`INC-08-STEP1-REPORT.md`](INC-08-STEP1-REPORT.md) — Step 1 implementation, tests, static checks and merge record.
- [`INC-08-STEP2-PROPOSAL.md`](INC-08-STEP2-PROPOSAL.md) — Step 2 simplified SMS authorization proposal: owner checkbox, bulk authorization, `AuditLog` lease evidence and send gate (planning only; not authorized).
- [`CONFIGURATION.md`](CONFIGURATION.md) — Script Properties, flag policy, secret inventory.
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — owner-only deployment, scope and access checks.
- [`READINESS-CHECKLIST.md`](READINESS-CHECKLIST.md) — PRE-01–PRE-10, D2, PD-15.
- Twilio US SMS pricing: https://www.twilio.com/en-us/sms/pricing/us
- Twilio A2P 10DLC overview: https://www.twilio.com/docs/messaging/compliance/a2p-10dlc
- Twilio A2P 10DLC pricing/fees: https://help.twilio.com/articles/1260803965530-Pricing-and-Fees-for-A2P-10DLC-Service
- Twilio Advanced Opt-Out: https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out
- Twilio `OptOutType` tracking: https://support.twilio.com/hc/en-us/articles/31560110671259-How-to-Track-Opt-Out-Opt-In-and-Help-Messages-Using-the-OptOutType-Parameter
- Twilio missing inbound Event Streams for opt-outs: https://help.twilio.com/articles/55718684406939
- Twilio Message resource/statuses and list filters: https://www.twilio.com/docs/messaging/api/message-resource
- Twilio Usage Records: https://www.twilio.com/docs/usage/api/usage-record
- Twilio A2P 10DLC brand comparison: https://help.twilio.com/articles/4407882914971
- Twilio A2P 10DLC opt-in/campaign requirements (error 30924): https://www.twilio.com/docs/api/errors/30924
- Twilio webhook security (`X-Twilio-Signature`): https://www.twilio.com/docs/usage/api-security-reference-guide/webhook
- Twilio opt-out keyword support: https://help.twilio.com/articles/223134027-Twilio-support-for-opt-out-keywords-SMS-STOP-filtering
- Twilio error 21610: https://help.twilio.com/articles/223133627-Error-21610-The-message-From-To-pair-violates-when-sending-SMS
- Twilio toll-free verification: https://help.twilio.com/articles/13264118705051-Required-Information-for-Toll-Free-Verification
- Google Apps Script web apps (no request-header access): https://developers.google.com/apps-script/guides/web
- Google Apps Script issue tracker, request headers: https://issuetracker.google.com/issues/67764685
- Google Apps Script `UrlFetchApp`: https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app
- Google Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas

---

**End of plan. Step 1 is the only INC-08 implementation completed. No Twilio purchase, registration, credential, SMS, trigger, deployment or production configuration change has been performed; Steps 2–14 remain unauthorized.**
