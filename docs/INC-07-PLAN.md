# INC-07 Implementation Plan — Email Notifications

**Product:** Rent & Lease Reminder Manager  
**Increment:** INC-07 — Email sender, alerts and error handling  
**Status:** **Implemented, isolated-live verified, and TEST-delivered once** under the owner authorization dated 2026-11-22 (PD-18–PD-35 approved with the PD-23/PD-34 amendments; version control and isolated read-only verification approved 2026-11-22) and a separate one-message TEST authorization dated 2026-11-23. One authorized `UPCOMING_RENT` TEST email was submitted once, accepted by Google and owner-confirmed in the intended inbox. No second send exists; no TEST or LIVE configuration is active; the sandbox is `DISABLED` with the kill switch active; no trigger is installed; no DEV/PROD deployment occurred. A temporary versioned deployment in the isolated sandbox was used for checks and deleted. See [`INC-07-REPORT.md`](INC-07-REPORT.md) §9–§11.  
**Baseline:** `main` at `4397ff3` (INC-00 through INC-06 technically accepted)  
**Date:** 2026-11-22  
**Audience:** Landlord/owner, developer, QA/reviewer

## 0. Authorization and scope statement

This document prepares INC-07. It does not implement it. In particular, this plan:

- does **not** enable production email or SMS;
- does **not** install a trigger or schedule;
- does **not** send a test or production email;
- does **not** change accepted financial or notification decision rules;
- does **not** add provider credentials or real recipient data;
- preserves PRE-01 through PRE-10, D2 and PD-15 as open where they are open today.

Any real `MailApp` call — including a TEST-mode message to the owner — requires explicit owner authorization after the approvals in §16 are complete. The implementation sequence in §15 stops at code, automated tests and a disposable DEV readiness review unless that authorization is granted separately.

---

## 1. Executive summary

INC-06 answers *who should receive what, and why*, using a deterministic dry-run engine. INC-07 adds the first delivery path: an email-only adapter that can submit the already-approved decision to Google Mail, record what happened, and stop safely when anything is uncertain. SMS remains off.

### 1.1 Selected design

| Decision | Selection | Reason |
|---|---|---|
| Email provider | `MailApp` | Narrow `script.send_mail` scope, no mailbox access, adequate for one owner and ~50 tenants. |
| Message format | Plain text, one recipient per call | Avoids HTML injection, BCC privacy leaks and multi-recipient quota surprises. |
| Sending identity | Executing owner account, with approved display name and `replyTo` | `MailApp` has no `from` alias parameter; PRE-06 must approve the owner account. |
| Delivery states | Existing `RESERVED → SUBMITTING → ACCEPTED / FAILED / UNKNOWN_REVIEW` | Already implemented and tested in INC-06. |
| Schema | No new tabs or columns | `SendLog`, `RunLog`, `AuditLog`, `Templates`, `Tenants` and `Settings` already carry the required fields. |
| Test isolation | `EMAIL_SEND_MODE=TEST` in DEV only; owner allowlist; separate audit namespace | Test sends can never create or consume a production event key. |
| Live gating | `EMAIL_SEND_MODE=LIVE` + `LIVE_SEND_ENABLED=true` in PROD only; kill switch | Two independent keys plus an emergency stop; no web RPC for a full live batch. |
| Quota policy | Preflight the whole batch; send nothing on insufficient quota | Prevents an uncontrolled partial batch. |
| Unknown outcomes | Never auto-retry; owner resolves from Gmail Sent evidence | A Sheet write and a MailApp call cannot be atomic. |

### 1.2 Safety invariants

These invariants must hold in code, tests and review:

1. **No send without a validated mode.** `DISABLED` sends nothing. `TEST` sends only to the owner allowlist in DEV. `LIVE` is PROD-only.
2. **No production key from TEST.** A test message never writes `SendLog` and never marks a production event key accepted.
3. **No duplicate submission.** The canonical event key is reserved under lock before any provider call. Any blocking prior row prevents another automated submission.
4. **No network while a script lock is held.** Reservation and finalization are short locked Sheet operations; the MailApp call happens between them.
5. **No automatic retry after an ambiguous outcome.** `UNKNOWN_REVIEW` waits for the owner.
6. **No stale amount.** Every send revalidates eligibility and the amount snapshot immediately before reservation; a changed payload refuses the send.
7. **No overdue send outside the accepted gates.** Effective `READY`, no blockers, no active hold, no pending fee review, authorized fees only.
8. **No fee posting, balance change or reconciliation mutation.** INC-07 writes only `SendLog`, `RunLog` and `AuditLog` in its delivery path.
9. **No raw recipient or body at rest in delivery logs.** Store masked recipients, metadata and a redacted payload.
10. **No SMS, no `UrlFetchApp`, no Twilio, no Gmail mailbox scope.** `MailApp` is confined to one adapter module.
11. **No production trigger.** INC-07 does not install one; scheduling remains an operational prerequisite.
12. **No weakening of INC-06 dry-run safety.** With email mode `DISABLED`, every existing flag rejection and all 300 fixture decisions are unchanged.

---

## 2. Confirmed baseline and integration points

### 2.1 Accepted components INC-07 must reuse

| Component | Location | INC-07 use | Change allowed? |
|---|---|---|---|
| Calendar/time zone | `src/notifications/Calendar.gs` | Same run date and due-workflow rules | No |
| Notification settings | `src/notifications/Settings.gs` | Baseline flag validation; email-mode extension composes with it | Additive only |
| Templates | `src/notifications/Templates.gs` | Select, approve and render approved email copy | Add email-specific validation |
| Eligibility | `src/notifications/Eligibility.gs` | Per-tenant/lease/channel decisions, readiness gate, holds, amount breakdown | **No decision-rule change** |
| Event keys and state machine | `src/notifications/Idempotency.gs` | Reservation, submission, finalization, duplicate classification | Add owner-only recovery transitions |
| Dry-run orchestrator | `src/notifications/Dispatcher.gs` | Snapshot, redaction, `RunLog`/`AuditLog`, trigger entry point | Add mode-aware email branch |
| Trigger installer | `src/notifications/TriggerInstaller.gs` | Existing private installer remains the only `ScriptApp` module | No change |
| Auth | `src/security/Auth.gs` | `requireOwner_`; `requireScheduledOwner_` for triggers | No weakening |
| Storage | `src/services/Storage.gs` | Locks, append, row update, flush-before-release | No change |
| Ledger/reconciliation | `src/services/RentLedger.gs`, `Reconciliation.gs`, `LateFee.gs` | Read-only inputs to eligibility | No change |
| UI | `src/ui/Index.html` | Delivery status, TEST controls, event-scoped retry/resolve | Additive |

### 2.2 Data model reused without migration

| Tab | Relevant columns | INC-07 use |
|---|---|---|
| `SendLog` | `event_key`, `run_id`, `notice_type`, `tenant_id`, `lease_id`, `rent_period`, `channel`, `recipient_masked`, `amount_snapshot_cents`, `template_version`, `status`, `provider_id`, `error_code`, `attempted_at`, `updated_at` | One row per real delivery attempt. `provider_id` stays empty: MailApp returns no message ID. |
| `RunLog` | `run_id`, `job_name`, `scheduled_for`, `started_at`, `ended_at`, `status`, `eligible_count`, `sent_count`, `held_count`, `failed_count`, `error_summary` | One row per due workflow per run; status transitions from `RUNNING` to terminal. |
| `AuditLog` | `audit_id`, `at`, `actor`, `action`, `entity_type`, `entity_id`, `reason`, `before_redacted`, `after_redacted` | Transition evidence, redacted payload, retries, resolutions, alerts. |
| `Templates` | `template_id`, `notice_type`, `channel`, `subject`, `body`, `version`, `approved_by`, `active` | Approved email copy; one active row per notice type/channel. |
| `Tenants` | `email`, `email_allowed`, `active`, `name`, `property`, `unit` | Contact/consent eligibility and rendering. |
| `Reconciliation` | `rent_period`, `status`, `ledger_revision`, `marked_ready_at`, `invalidated_at` | Overdue readiness and freshness guard. |
| `Holds` | `tenant_id`, `rent_period_or_lease_id`, `active` | Overdue suppression and informational hold ids. |
| `Settings` | `timezone`, `RUN_WINDOW_LOCAL`, safety flags | Read-only baseline; no INC-07 delivery value required from the Sheet. |

**No schema change is proposed.** A durable per-attempt table, an `attempt_count` column or an `is_test` column would require a separate schema-migration approval. INC-07 keeps the accepted schema and uses `AuditLog` for attempt history and test evidence.

### 2.3 Tooling constraints

- Node.js 24 LTS, npm, Python 3.10+; `npm run check` is the local gate.
- The test helper `tests/helpers/apps-script.mjs` currently makes `MailApp`, `GmailApp`, `UrlFetchApp`, `ScriptApp`, `SpreadsheetApp` and `DriveApp` fail on any access. INC-07 adds an **opt-in** MailApp double for email tests; every other test keeps the fail-closed proxy.
- Static tests currently assert that no application source references `MailApp`, `GmailApp`, `UrlFetchApp` or Twilio outside approved boundaries. INC-07 changes the boundary to permit `MailApp` **only** in `src/notifications/EmailAdapter.gs`.
- The security scan rejects non-synthetic contact details. This plan and all evidence use placeholders or `.test` addresses only.

### 2.4 Accepted baseline counts

- 424 Node tests + 15 Python tests pass on `main` at `4397ff3`.
- 300/300 fixture channel decisions and 3/3 aggregate run rows match `ExpectedNotifications.csv`.
- 194/194 balances match the fixture oracle.
- No email, SMS, provider call, fee posting or production trigger exists.

INC-07 must keep every one of these results green. The 300-decision oracle is the regression lock for "no decision-rule change."

---

## 3. Requirements traceability

| Requirement | INC-07 responsibility | Evidence |
|---|---|---|
| FR-10 upcoming reminder | Deliver the approved upcoming email decision | Email send test + fixture oracle unchanged |
| FR-11 overdue notice | Deliver only after the accepted reconciliation/hold/fee gates | Overdue guard tests; AT-04–AT-08 |
| FR-12 lease reminder | Deliver the approved renewal email decision | Renewal email tests |
| FR-13 templates and preview | Approved email subject/body, recipient/amount preview before enabling | Template tests; PRE-09 approval record |
| FR-14 delivery/audit log | Event key, masked recipient, payload snapshot, timestamps, status, error | `SendLog` + redacted `AuditLog` |
| FR-15 duplicate prevention | No second automated send for a blocking event key | Reservation/concurrency tests; AT-10 |
| FR-16 alerts and run history | Last run, failures, held/unknown events, owner alert | `RunLog`, alert tests, UI |
| FR-18 administration | Approved sender/test recipients/mode | Config tests; owner procedures |
| AT-10 double trigger/timeout | No automatic duplicate; ambiguous event `UNKNOWN_REVIEW` | Failure-injection tests |
| AT-11 missing email/consent | Email channel suppressed; other channels unaffected (SMS still disabled) | Contact/consent tests |
| AT-12 provider error/expired credentials | Failure logged, owner alerted, safe retry | Adapter failure tests |
| AT-15 live test mode | Only designated test contacts; production keys untouched | TEST-mode live matrix |
| NFR reliability | Deterministic event keys, explicit unknown state, run log | State-machine tests |
| NFR security | Owner-only, minimal scope, no secrets/PII in logs or Git | Static/security tests |
| NFR operations | Quota preflight, owner alerts, dashboard status | Quota/runtime tests |

### 3.1 Explicit non-goals

- SMS, Twilio, `UrlFetchApp`, inbound message parsing, STOP handling.
- HTML email, attachments, inline images, CC/BCC, marketing content.
- Automatic fee posting, late-fee changes, reconciliation changes, balance changes.
- A generic "send email" RPC, bulk live send from the browser, or a production trigger.
- Bounce/complaint webhooks, delivery receipts, open/click tracking.
- A production migration or real tenant recipient selection.
- Legal advice or statutory-notice compliance claims.

---

## 4. Delivery option evaluation

### 4.1 Options considered

| Option | OAuth scope | Sender/alias | Provider ID | Delivery feedback | Operational cost | Verdict |
|---|---|---|---|---|---|---|
| `MailApp.sendEmail` | `script.send_mail` (narrow) | Executing account; `name` and `replyTo` only; no `from` alias | None (returns `void`) | None; no DSN/bounce feed | Lowest; no Cloud project | **Selected** |
| `GmailApp.sendEmail` | `https://mail.google.com/` (full mailbox) | `from` alias from `getAliases()` | None (returns the GmailApp service) | None | Higher; broad mailbox access | Rejected for MVP |
| Gmail Advanced Service (`Gmail.Users.Messages.send`) | `gmail.send` (restricted) + Cloud project/API enablement | Full MIME control, custom headers | Message/thread ID | Optional Gmail API integration | Highest; requires GCP association and advanced-service setup | Deferred |
| External ESP (SendGrid/Mailgun/SES) via `UrlFetchApp` | `script.external_request` + vendor key | Verified domain/sender | Vendor message ID | Webhooks/bounce events | Vendor, DNS, deliverability, secret management | Out of scope |

### 4.2 Why `MailApp`

- It satisfies the product need: one owner, ~50 tenants, three plain-text notice types.
- It requests only `https://www.googleapis.com/auth/script.send_mail`; it cannot read the mailbox, threads, contacts or attachments.
- It works for consumer Gmail and Google Workspace accounts.
- It avoids a Cloud project association, API enablement, vendor onboarding and a second credential store.
- The accepted architecture already names `MailApp` for email.

### 4.3 Delivery semantics that must be stated in the UI and reports

1. **`ACCEPTED` means accepted by Google, not delivered to the inbox.** MailApp returns without an exception; it does not prove delivery.
2. **There is no provider message ID.** `SendLog.provider_id` stays empty. Correlation is by event key, run id, timestamp, masked recipient and template version.
3. **There is no bounce, complaint or delivery-receipt feed.** Hard bounces must be handled manually (§7.4).
4. **`FAILED` is used only when the platform clearly rejected the call before acceptance.** Any other exception is `UNKNOWN_REVIEW`, because the message may have been accepted before the error surfaced.
5. **A process kill after submission is ambiguous.** The row remains `SUBMITTING`; the recovery sweep converts it to `UNKNOWN_REVIEW` (§9.4).
6. **Quota is recipient-based and per user.** `MailApp.getRemainingDailyQuota()` returns the remaining recipients for the day; the value can change between executions.
7. **The sending identity is the executing owner account.** In a time-driven trigger the effective user is the owner; in the owner-only web app both active and effective users are the owner.
8. **One recipient per call.** No `cc`, `bcc` or comma-separated recipient lists. This protects tenant privacy and avoids the 50-recipient-per-message limit.
9. **Execution time is finite.** The platform allows six minutes per execution; the run has a four-minute internal reservation cutoff, leaving time for finalization and alerts (§11.4).
10. **Deliverability is not guaranteed.** The owner should configure SPF/DKIM/DMARC where a custom domain is used and keep the mailbox in good standing.

### 4.4 Sender identity requirements (PRE-06)

| Item | Requirement | Source |
|---|---|---|
| Sending account | Permanent owner Google account, 2FA enabled, recovery configured | Owner record |
| Display name | Approved business/landlord name, no CR/LF, ≤100 chars | `EMAIL_FROM_NAME` |
| Reply-to | Approved monitored address; defaults to `ADMIN_EMAIL` if absent | `EMAIL_REPLY_TO` |
| Business identity in copy | Approved business name and contact details | Approved template + PRE-09 |
| Physical postal address | Included where required by applicable commercial-email rules | Approved template + legal review |
| Opt-out/contact instruction | Approved sentence telling the tenant how to stop or change email notices | Approved template + PRE-09 |

`MailApp` cannot send from an alias other than the executing account. If the owner requires a different `From` address, the options are a Gmail send-as alias with `GmailApp` (broad scope) or a verified ESP — both outside INC-07.

### 4.5 Why not GmailApp

`GmailApp` requires `https://mail.google.com/`, which grants read/write access to the entire mailbox. The MVP does not need mailbox reading, attachments, threads or aliases. The broad scope would enlarge the blast radius of a compromised owner session and the consent surface for no product benefit.

### 4.6 Future option

If provider IDs, custom headers, bounce processing or a verified domain become mandatory, implement a new adapter behind the same interface (`submitEmail_`) in a later increment. The state machine, event keys and audit actions do not depend on MailApp. That decision is intentionally deferred.

---

## 5. Architecture and module design

### 5.1 Component flow

```mermaid
flowchart TD
    T[Time-driven trigger<br/>dailyDispatcher_] --> M{Email mode validator}
    R[Owner-only RPCs<br/>test / retry / resolve] --> M
    M -- DISABLED --> D[INC-06 dry run]
    M -- TEST --> P[Email planner]
    M -- LIVE --> P
    P --> Q{Quota, time window,<br/>template and contact preflight}
    Q -- fail --> X[RunLog BLOCKED_* + owner alert]
    Q -- pass --> E[INC-06 eligibility snapshot]
    E --> S[Per-event reservation<br/>under lock]
    S --> A[EmailAdapter.submitEmail_<br/>MailApp, no lock held]
    A --> F[Finalize under lock<br/>ACCEPTED / FAILED / UNKNOWN_REVIEW]
    F --> L[RunLog + redacted AuditLog]
    L --> O[Owner alert if exceptions]
```

### 5.2 Proposed file layout

| File | Status | Responsibility |
|---|---|---|
| `src/notifications/EmailSettings.gs` | New | Email mode, flag consistency, kill switch, sender/test-recipient validation, quota/run budgets. Pure and testable. |
| `src/notifications/EmailAdapter.gs` | New | **The only module allowed to reference `MailApp`.** Strict payload validation and one-call submission. No retry loop. |
| `src/notifications/EmailPlanner.gs` | New | Pure planning: map INC-06 decisions to email work items, apply email suppression, quota/time budget, ordering. No writes or sends. |
| `src/notifications/EmailDispatcher.gs` | New | Orchestration: run marker, pre-send guard, reservation/submission/finalization, recovery sweep, run finalization, owner alerts. |
| `src/notifications/EmailTesting.gs` | New | TEST-mode allowlist, one-off template send, representative test dispatch, test evidence namespace. |
| `src/notifications/Idempotency.gs` | Extended | Owner-only recovery transitions and stale-state classification. Existing behavior preserved. |
| `src/notifications/Dispatcher.gs` | Extended | Mode-aware trigger branch; the dry-run path remains the default. |
| `src/notifications/Templates.gs` | Extended | Email subject/body validation for TEST/LIVE; no rendering-rule change. |
| `src/notifications/Eligibility.gs` | Unchanged decision logic | Optional hook only if a suppression source is added; must not alter the 300-decision oracle. |
| `src/config/Config.gs` | Extended | Email-mode-aware flag validation; DISABLED behavior unchanged. |
| `src/security/Auth.gs` | Unchanged | Existing owner and scheduled-owner gates. |
| `src/Code.gs` | Extended | Owner-only RPC wrappers; no generic send endpoint. |
| `src/ui/Index.html` | Extended | Delivery status, TEST controls, event-scoped retry/resolve. |
| `src/appsscript.json` | Extended | Add `script.send_mail`; no Gmail/URL Fetch/Twilio scope. |
| `tests/email-*.test.mjs` | New | Config, adapter, planner, dispatcher, failure, recovery, UI/security tests. |
| `tests/helpers/apps-script.mjs` | Extended | Opt-in MailApp double; default remains fail-closed. |

### 5.3 Module boundaries

- **`EmailSettings.gs`** returns a frozen configuration object; it never reads the workbook during pure validation.
- **`EmailAdapter.gs`** receives a fully rendered payload and either returns `{ok:true}` or throws one classified error. It does not read Sheets, decide eligibility or write logs.
- **`EmailPlanner.gs`** is pure: decisions in, ordered work items out, plus quota/time disposition. It makes no writes.
- **`EmailDispatcher.gs`** owns locks, state transitions, run lifecycle, recovery and alerts. It is the only module that composes the pieces.
- **`EmailTesting.gs`** can only be reached through owner-only RPCs in DEV/TEST mode. It never writes `SendLog`.
- **`Code.gs`** wrappers call `requireOwner_()` directly. No public wrapper may expose a private helper or a bulk live send.

### 5.4 Owner-only RPC surface

| RPC | Mode | Purpose | Confirmation | Writes |
|---|---|---|---|---|
| `getEmailDeliveryStatus(runDate)` | Any | Mode, last runs, counts, quota, exceptions; masked only | None | Nothing |
| `previewEmailDispatch(runDate)` | TEST/LIVE | Reuse INC-06 decisions and show the email work plan without sending | None | Nothing |
| `sendTestEmail(noticeType, confirmation)` | TEST | Render the approved email template with representative fixture values and send to one allowlisted address | Exact phrase | AuditLog + RunLog `TEST_SEND` |
| `runTestEmailDispatch(runDate, maxSends, confirmation)` | TEST | Send at most three representative eligible emails to allowlisted addresses | Exact phrase | AuditLog + RunLog `TEST_SEND` |
| `retryFailedEmailEvent(eventKey, expectedPayloadDigest, reason, confirmation)` | LIVE | Revalidate, re-render and resubmit one `FAILED` event | Exact phrase | SendLog + AuditLog |
| `resolveUnknownEmailEvent(eventKey, resolution, evidence, reason)` | LIVE | Owner attests `CONFIRMED_SENT` or `CONFIRMED_NOT_SENT` | Exact phrase | SendLog + AuditLog |

Rules:

- There is **no** RPC that sends a full live batch. Live batches run only from the scheduled trigger.
- `sendTestEmail` and `runTestEmailDispatch` require `APP_ENV=DEV` and `EMAIL_SEND_MODE=TEST`.
- `retryFailedEmailEvent` and `resolveUnknownEmailEvent` require `APP_ENV=PROD` and `EMAIL_SEND_MODE=LIVE`; an owner may also use them in DEV/TEST against synthetic data for verification.
- Every RPC rechecks the owner gate, mode, kill switch and event state. A stale UI is never sufficient authorization.
- Private helpers keep the trailing underscore so they are absent from `google.script.run`.

### 5.5 Trigger integration

`dailyDispatcher_` remains the single private trigger handler and the only `ScriptApp` surface. Its behavior by mode:

| Mode | Trigger behavior |
|---|---|
| `DISABLED` | Existing INC-06 dry run: compute decisions, record redacted `RunLog`/`AuditLog`, send nothing. |
| `TEST` | Compute decisions, record dry-run evidence, **send nothing automatically**. TEST sends are owner RPCs only. |
| `LIVE` | Compute decisions, record the plan, then run the email dispatch path. SMS decisions are ignored. |

The trigger never installs, removes or mutates itself. `TriggerInstaller.gs` is unchanged. The I6-09 invocation blocker (no GCP association / `clasp run` unavailable) remains an operational prerequisite for production scheduling; INC-07 does not work around it and does not add a public wrapper or `executionApi`.

### 5.6 Authorization gate split

INC-06's reservation primitives call `requireOwner_()`, which needs an active user and therefore cannot run inside a time-driven trigger. INC-07 separates the operation from the gate:

- **Web RPC path:** `requireOwner_()` (active and effective owner) → operation.
- **Trigger path:** `requireScheduledOwner_()` (effective owner, no active user) → the same private operation.
- **Test/retry/resolve RPCs:** `requireOwner_()`.
- No private operation may call a gate itself in a way that makes the trigger path impossible; the caller chooses the gate, and the operation is never public.
- `requireScheduledOwner_` must never be reachable from `google.script.run`. The private names and the existing UI boundary tests enforce this.

### 5.7 Locking rule

A MailApp call is a network operation. The dispatcher must:

1. acquire `LockService.getScriptLock()`;
2. re-read `SendLog`, verify the event key and append/transition;
3. release the lock and flush;
4. call `MailApp.sendEmail` with **no lock held**;
5. re-acquire the lock, verify the row is still `SUBMITTING`, and finalize;
6. release and flush.

A lock timeout aborts the event before submission; it is recorded as an aborted run, not as a failed send.

---

## 6. Configuration, modes and authorization scopes

### 6.1 Manifest and OAuth scope

Add exactly one scope:

```json
"https://www.googleapis.com/auth/script.send_mail"
```

Consequences:

- The owner must reauthorize the project after the manifest change; the consent screen will show permission to send email as the owner.
- Add no `https://mail.google.com/`, no `script.external_request`, no Gmail API scope.
- The owner-only deployment does not require public OAuth verification, but the owner must still review the consent screen.
- A time-driven trigger installed before reauthorization may fail; after reauthorization, verify the trigger with a manual owner-authorized run before relying on a schedule.
- The existing scopes (`userinfo.email`, `spreadsheets`, `drive.file`, `script.locale`, `script.scriptapp`) remain unchanged.

### 6.2 Mode matrix

| `APP_ENV` | `EMAIL_SEND_MODE` | Allowed? | Scheduled trigger | Owner TEST RPC | Live retry/resolve |
|---|---|---|---|---|---|
| `DEV` | `DISABLED` | Yes | Dry run | No | No |
| `DEV` | `TEST` | Yes | Dry run only | Yes, allowlist | Verification only |
| `DEV` | `LIVE` | **No** | Refused | No | No |
| `PROD` | `DISABLED` | Yes | Dry run | No | No |
| `PROD` | `TEST` | **No** | Refused | No | No |
| `PROD` | `LIVE` | Only after §16 approvals | Sends email | No | Yes |

The matrix is enforced in `EmailSettings.gs` and in every RPC/trigger entry point. A combination outside this table throws a configuration error and records a redacted `AuditLog` refusal.

### 6.3 Script Properties

All INC-07 delivery settings live in Script Properties (never in HTML, Git or a Sheet tab). Values are strings.

| Key | Accepted values | Required | Purpose |
|---|---|---|---|
| `EMAIL_SEND_MODE` | `DISABLED`, `TEST`, `LIVE` | Yes for INC-07; absence = `DISABLED` | Authoritative email mode. |
| `EMAIL_ENABLED` | `false` for `DISABLED`; `true` for `TEST`/`LIVE` | Consistency required | Mirrors the mode for health and legacy checks. |
| `LIVE_SEND_ENABLED` | `false` for `DISABLED`/`TEST`; `true` for `LIVE` | Consistency required | Second live gate; never enables SMS. |
| `SMS_ENABLED` | `false` only | Yes | INC-07 never enables SMS. |
| `FEE_AUTO_POST_ENABLED` | `false` only | Yes | INC-07 never posts fees. |
| `DRY_RUN_DEFAULT` | `true` for `DISABLED`/`TEST`; `false` only for `LIVE` | Consistency required | Describes the scheduled default. |
| `EMAIL_KILL_SWITCH` | `false`; `true` stops all email | Yes | Emergency stop without redeploy. |
| `EMAIL_FROM_NAME` | Approved display name, no CR/LF, ≤100 chars | Yes for `TEST`/`LIVE` | MailApp `name` option. |
| `EMAIL_REPLY_TO` | Strict email address; defaults to `ADMIN_EMAIL` | No | MailApp `replyTo` option. |
| `EMAIL_TEST_RECIPIENTS` | Comma-separated strict addresses, 1–3, masked in evidence | Yes for `TEST` | Only destinations a test may use. |
| `EMAIL_TEST_MAX_PER_DAY` | Integer 1–5; default 5 | No | Test send cap. |
| `EMAIL_ALERT_RECIPIENT` | `ADMIN_EMAIL` or an owner-approved address | No | Operational alert destination. |
| `EMAIL_MIN_QUOTA_RESERVE` | Integer ≥2; default 2 | No | Recipients held back for alerts. |
| `EMAIL_MAX_RECIPIENTS_PER_RUN` | Integer 1–50; default 50 | No | Batch cap and runtime protection. |
| `EMAIL_RUN_TIME_BUDGET_MS` | Integer 60000–300000; default 240000 | No | Reservation cutoff. |
| `EMAIL_SEND_WINDOW_START` | `HH:MM` local, e.g. `09:00` | Yes for `LIVE` | PRE-08 window start. |
| `EMAIL_SEND_WINDOW_END` | `HH:MM` local, e.g. `17:00` | Yes for `LIVE` | PRE-08 window end. |
| `EMAIL_SENDER_APPROVED_BY` | Non-empty owner-approved identifier | Yes for `LIVE` | PRE-06 approval evidence. |
| `EMAIL_COPY_APPROVED_BY` | Non-empty owner-approved identifier | Yes for `LIVE` | PRE-09 approval evidence; templates also carry `approved_by`. |
| `EMAIL_PILOT_TENANT_IDS` | Comma-separated `T-###`, empty = all eligible | No | First live cycle may be restricted to a small pilot. |

`EMAIL_FROM_NAME`, `EMAIL_REPLY_TO` and the sender/copy approval keys are not secrets, but keeping them out of the Sheet avoids a second editable source of truth. If the owner later prefers the `Settings` tab, both sources must be read and disagreement must fail closed.

### 6.4 Validation algorithm

At the start of every email-capable path:

1. `requireOwner_()` or `requireScheduledOwner_()` first; authorization precedes configuration and any read.
2. Parse `APP_ENV`; reject anything other than `DEV`/`PROD`.
3. Parse `EMAIL_SEND_MODE`; absent means `DISABLED`; anything else rejects.
4. Enforce the mode matrix (§6.2).
5. Enforce flag consistency:
   - `DISABLED`: `EMAIL_ENABLED=false`, `LIVE_SEND_ENABLED=false`, `DRY_RUN_DEFAULT=true`.
   - `TEST`: `EMAIL_ENABLED=true`, `LIVE_SEND_ENABLED=false`, `DRY_RUN_DEFAULT=true`.
   - `LIVE`: `EMAIL_ENABLED=true`, `LIVE_SEND_ENABLED=true`, `DRY_RUN_DEFAULT=false`.
   - Always: `SMS_ENABLED=false`, `FEE_AUTO_POST_ENABLED=false`.
6. Reject any malformed or unexpected value; no defaulting to a more permissive mode.
7. In `LIVE`, require sender/copy approvals, a valid time zone, a valid send window, and the current local time inside the window.
8. In `TEST`, require 1–3 strict test recipients and no overlap with any tenant email.
9. In every mode, refuse if `EMAIL_KILL_SWITCH=true`.
10. Return a frozen object with `mode`, `killSwitch`, `senderName`, `replyTo`, `alertRecipient`, `quotaReserve`, `maxRecipients`, `timeBudgetMs`, `window`, `testRecipients` and `pilotTenantIds`.

### 6.5 Preserving INC-06 behavior

`parseFoundationConfig_` currently rejects any non-`false` `LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED` or `FEE_AUTO_POST_ENABLED`, and requires `DRY_RUN_DEFAULT=true`. INC-07 must extend it to accept the validated email combinations while preserving every rejection when `EMAIL_SEND_MODE` is absent or `DISABLED`.

Recommended refactor:

- Extract a pure `buildNotificationSettingsCore_(settingsRows, properties, permittedEmailKeys)` helper.
- `buildNotificationSettings_` calls it with an empty permitted set; its observable behavior is unchanged.
- `buildEmailDeliverySettings_` calls it with `EMAIL_ENABLED` and, only for `LIVE`, `LIVE_SEND_ENABLED` permitted.
- Both validators still reject `SMS_ENABLED=true`, `FEE_AUTO_POST_ENABLED=true`, `REQUIRE_RECONCILIATION_READY=false`, `OVERDUE_FEE_ONLY_ENABLED=true` and malformed values.
- Tests pin the baseline behavior for every unsafe combination and the new behavior for every mode combination.

The Notifications page's read-only preview selects the email-aware validator when a validated email mode is configured. `runNotificationDryRun` remains read-only in TEST/LIVE and still writes only `RunLog`/`AuditLog`. The baseline `buildNotificationSettings_` path remains unchanged and is still used for `DISABLED` and for regression tests, so the INC-06 safety behavior is independently pinned.

This is the only change to an accepted safety module. It is additive and must be reviewed as such; it does not modify eligibility, amounts, holds, readiness or the 300-decision oracle.

### 6.6 Kill switch and emergency stop

- `EMAIL_KILL_SWITCH=true` stops both TEST and LIVE email at the next check, including mid-run.
- The dispatcher checks it at run start, before each reservation and before each submission.
- The trigger records `RunLog` status `BLOCKED_KILL_SWITCH` and an `AuditLog` refusal; it sends no email.
- The UI shows a persistent "EMAIL KILL SWITCH ACTIVE" banner.
- Removing the switch requires an owner edit to Script Properties and a fresh run; no redeploy is needed.
- The kill switch does not delete pending `SendLog` rows; they remain for review.

### 6.7 Health and reporting

`getHealth()` must report the derived mode, not a hardcoded value:

- `dryRun`: `true` for `DISABLED` and `TEST`; `false` for `LIVE`.
- `emailEnabled`: `true` for `TEST`/`LIVE`; `false` for `DISABLED`.
- `smsEnabled`: always `false`.
- `deliveryMode`: `DISABLED`/`TEST`/`LIVE`.
- No identities, addresses, IDs, credentials or tenant data.

In `DISABLED`, the health response is identical to today's except for the added `deliveryMode` field (which must be documented as an additive response field).

### 6.8 No production enablement in INC-07

This plan defines the `LIVE` gate so the implementation is reviewable and testable, but INC-07 implementation must leave:

- `EMAIL_SEND_MODE=DISABLED` or, at most for authorized DEV testing, `TEST`;
- `LIVE_SEND_ENABLED=false`;
- `SMS_ENABLED=false`;
- `FEE_AUTO_POST_ENABLED=false`;
- no production trigger installed;
- no real tenant recipient contacted.

---

## 7. Consent, contact validation, suppression and templates

### 7.1 Consent model

The application flag `Tenants.email_allowed` is the operational permission. It is **not** proof of legal consent. The owner must document, before LIVE:

- why each tenant may receive email rent/renewal notices (lease contact clause, prior relationship, or express permission);
- how a tenant opts out and how quickly the flag is changed;
- how a corrected email address is verified;
- how replies and complaints are handled;
- the retention period for `SendLog`/`AuditLog` and message content.

Operational rules:

- `email_allowed=false` suppresses the email channel immediately; the tenant remains active for other workflows.
- An opt-out request is honored before the next run; the owner updates the tenant and records the reason in the audit trail.
- The application does not parse inbound email. The owner must review replies and update suppression manually.
- The approved template must include an approved contact/opt-out sentence. A courtesy reminder must not be presented as a statutory notice.
- Email consent does not imply SMS consent; SMS remains disabled and separately gated by PRE-07.

### 7.2 Strict contact validation

The existing `isValidEmail_` accepts a display-name prefix (`Name <address>`), which is unsafe for a direct `MailApp` recipient. INC-07 introduces `isStrictEmailAddress_` and uses it on the **whole** stored value, with no display-name or list parsing:

- trim surrounding whitespace; reject internal whitespace;
- reject `<`, `>`, `,`, `;`, quotes, backslashes, CR, LF and all control characters;
- exactly one `@`;
- local part 1–64 characters; total address ≤254 characters;
- domain 1–253 characters, at least one dot, each label 1–63 characters, no leading/trailing hyphen, no empty label;
- final label 2–63 letters or a valid punycode label;
- reject leading/trailing dots and consecutive dots;
- reject non-ASCII in the MVP; flag it for owner review instead of guessing;
- lowercase the domain for comparison; preserve the original local part for the payload and mask it in evidence.

Additional send-time checks:

- the address must not contain a comma or semicolon, even if `isValidEmail_` would accept a list;
- the address must not be a role/group alias unless the owner approved it;
- LIVE mode rejects reserved-test domains (`.test`, `.invalid`, `.example`, `example.com`) in tenant contact data and flags the tenant for correction;
- the display name and reply-to are checked separately for CR/LF and length.

Invalid contact handling: suppress the email channel with `EMAIL_INVALID_CONTACT`, keep the rest of the tenant's eligibility unchanged, log a masked reason, and surface the tenant in the exception list. Do not auto-correct or guess an address.

### 7.3 Suppression and decision precedence

For each channel decision, apply in order:

1. Workflow/workflow-gate reason from INC-06 (unchanged).
2. Tenant active/lease eligibility (unchanged).
3. Email mode/kill switch (`DISABLED`/`TEST`/`LIVE`).
4. `email_allowed` permission.
5. Strict address validity.
6. Existing `SendLog` blocking status for the canonical key.
7. TEST-mode recipient redirect/allowed check.
8. LIVE pilot tenant allowlist, if configured.
9. Contact-change or freshness guard immediately before reservation.

Outcome mapping:

| Condition | Decision/outcome | SendLog row? |
|---|---|---|
| INC-06 `SEND_IN_DRY_RUN` / `ELIGIBLE` and all email checks pass | `SEND` in TEST/LIVE; `SEND_IN_DRY_RUN` in DISABLED | Only when a real attempt is reserved |
| `email_allowed=false` | `SUPPRESS` (`EMAIL_UNAVAILABLE_OR_DISABLED`) | No |
| Invalid address | `SUPPRESS` (`EMAIL_INVALID_CONTACT`) | No |
| Prior blocking key | `HOLD`/`SUPPRESS` (`ALREADY_SUBMITTED`, `FAILED`, `UNKNOWN_REVIEW`) | No new row |
| TEST recipient not allowed | `ERROR` (`EMAIL_TEST_RECIPIENT_NOT_ALLOWED`) | No |
| LIVE pilot excludes tenant | `SUPPRESS` (`EMAIL_PILOT_EXCLUDED`) | No |
| Financial hold (overdue only; PD-01/PD-02 preserved) | `HOLD` (`TENANT_HOLD`/period gate) | No |
| Readiness/stale/pending fee | `HOLD` (existing reason) | No |
| Quota/time budget exhausted | `HOLD` (`EMAIL_QUOTA_INSUFFICIENT`/`EMAIL_TIME_BUDGET`) | No |
| Mode disabled | dry-run only | No |

**Critical schema rule:** do not write `SUPPRESSED` or `HELD` rows to `SendLog`. `planReservation_` treats any existing row for the key as already submitted, even a non-blocking one; writing eligibility outcomes would permanently block a later legitimate send and create duplicate-key conflicts. Eligibility outcomes belong in the redacted `AuditLog`/`RunLog` evidence. This rule must have an explicit regression test.

### 7.4 Bounce and complaint handling

MailApp provides no bounce/complaint feed. The MVP process is manual:

1. The owner monitors the sending mailbox for bounce notices and tenant complaints.
2. A hard bounce or opt-out is recorded by setting `email_allowed=false` with an audit reason.
3. The owner verifies a corrected address before re-enabling.
4. The exception list shows suppressed contacts so the owner can review them.
5. A future increment may add a provider with webhook feedback; it must not guess at MailApp internals.

This limitation must be stated in the owner runbook and the readiness record.

### 7.5 Template approval requirements (PRE-09)

For every notice type, exactly one active `EMAIL` template must exist:

- `approved_by` non-empty and traceable to the owner's PRE-09 approval;
- `version` non-empty and bumped for every copy change;
- `subject` non-empty, single-line, ≤200 characters, no CR/LF;
- `body` non-empty, plain text, ≤4,000 characters;
- only allowlisted placeholders; no malformed braces; no unresolved token;
- no HTML, script, attachment or tracking content;
- LIVE mode rejects fixture/test copy: `approved_by`, `version` or `body` containing `TEST`, `FIXTURE`, `FICTIONAL` or `FOR TESTING ONLY`;
- the body must contain the approved business identity, contact details and opt-out/contact sentence (checked in the PRE-09 review and, where practical, by a configured phrase check);
- one active template per type/channel; zero or multiple active templates fail closed with `TEMPLATE_MISSING`/`TEMPLATE_CONFLICT`;
- an inactive or unapproved template is never selected.

TEST mode uses the same template but the dispatcher wraps it:

- subject: `[TEST] ` + approved subject;
- body: a fixed first line `TEST MESSAGE — NO ACTION REQUIRED` plus the approved body;
- no tenant is a recipient; the allowlisted tester is.

The TEST envelope is the only permitted deviation from production copy. It is recorded in the test evidence and is not written back to the `Templates` tab.

### 7.6 Rendering and payload integrity

- Reuse `renderNotificationTemplate_` unchanged.
- Build the payload once per event from the current decision: `to`, `subject`, `body`, `name`, `replyTo`.
- Compute a SHA-256 digest of the canonical payload (recipient normalized + subject + body + template id/version) using `Utilities.computeDigest`; store the digest in the redacted audit evidence, never the raw body.
- The digest is used for retry drift detection: a retry must present the same digest the owner previewed; otherwise it refuses with `RETRY_PAYLOAD_CHANGED`.
- Never log the raw recipient, raw body, full test allowlist or sender credentials.

### 7.7 PII minimization

| Location | Allowed content |
|---|---|
| `SendLog.recipient_masked` | Masked address (existing `maskNotificationRecipient_`) |
| `SendLog.amount_snapshot_cents` | Amount only |
| `SendLog.template_version` | Version only |
| `AuditLog.after_redacted` | Event key, masked recipient, amount, template id/version, payload digest, reason code, status; no raw address or body |
| `RunLog.error_summary` | Counts, reason codes, run id, quota/duration; no tenant names |
| Owner alert | Run id, counts, reason codes, event keys (bounded); no names, addresses or amounts |
| UI | Masked recipient; amount only where already shown by INC-06 |
| Git/docs | Placeholders and `.test` addresses only |

---

## 8. Live send workflow

### 8.1 Run start sequence

1. **Authorize.** Trigger: `requireScheduledOwner_()`. RPC: `requireOwner_()`.
2. **Validate configuration.** `buildEmailDeliverySettings_` (§6.4). Refuse on any conflict.
3. **Check kill switch.** Refuse with `BLOCKED_KILL_SWITCH`.
4. **Resolve local date and window.** Valid time zone; LIVE must be inside `EMAIL_SEND_WINDOW_START`–`END`.
5. **Acquire the run marker.** Under `withLock_`:
   - read `RunLog`;
   - if a fresh `RUNNING` row exists for the same job/date/mode, exit `RUN_IN_PROGRESS`;
   - if a stale `RUNNING` row exists, mark it `INTERRUPTED` with an audit entry and continue with a new sequence id;
   - append `RUNNING` rows for each due workflow (or `NONE` for a no-workflow day).
6. **Recovery sweep.** Under the same lock, classify stale `RESERVED` and `SUBMITTING` rows (§9.4) and audit them. This happens before planning so a crashed attempt cannot block a legitimate event silently.
7. **Read one snapshot.** `readLedgerSnapshot_()`; compute INC-06 decisions for the local date, EMAIL channel only.
8. **Plan.** Apply email suppression/test/pilot rules; produce an ordered work list; count recipients.
9. **Quota preflight.** `MailApp.getRemainingDailyQuota()`; require `remaining ≥ planned + EMAIL_MIN_QUOTA_RESERVE`. If not, mark `BLOCKED_QUOTA`, alert, and send nothing.
10. **Template preflight.** One approved email template per due notice type; render a sample with the first planned decision; reject on any error.
11. **Commit to send.** Only now enter the per-event loop.

If any step 1–10 fails, no reservation and no send occurs. The run row is finalized with a terminal `BLOCKED_*`/`FAILED` status, the reason is audited, and one aggregated owner alert is attempted if quota allows.

### 8.2 Run identifiers and idempotency

- Live run id: `RUN-YYYYMMDD-<TYPE>-LIVE`; a later attempt on the same date uses `-R2`, `-R3`, etc.
- Test run id: `RUN-YYYYMMDD-TEST_SEND-TEST` (or `-R2`).
- A duplicate trigger on the same date:
  - sees a fresh `RUNNING` row → `RUN_IN_PROGRESS`, no send;
  - sees a terminal `COMPLETE` row → `ALREADY_COMPLETE`, no send;
  - sees `PARTIAL`/`FAILED`/`INTERRUPTED` → may process events that have **no** `SendLog` row; it never retries `FAILED` or `UNKNOWN_REVIEW` automatically.
- An event with any blocking `SendLog` row is skipped, regardless of run id.
- No event is sent twice under the same canonical key in one day or across runs.

### 8.3 Per-event algorithm

For each work item in deterministic order (notice type, tenant/lease id, event key):

1. **Recheck mode/kill switch.** Abort remaining work if either changed.
2. **Time budget.** If `Date.now() - runStart > EMAIL_RUN_TIME_BUDGET_MS`, stop before reserving; mark the run `PARTIAL` with `TIME_BUDGET_EXHAUSTED`.
3. **Quota recheck** (every event or every 10 events). If `remaining < alertReserve + 1`, stop before reserving; mark `PARTIAL` with `QUOTA_EXHAUSTED`.
4. **Acquire lock.**
5. **Re-read `SendLog`** and classify the event key:
   - any blocking row → skip (`ALREADY_SUBMITTED`/`FAILED`/`UNKNOWN_REVIEW`);
   - duplicate rows → skip and flag `DUPLICATE_SENDLOG_KEY`;
   - no row → continue.
6. **Pre-send guard** (§8.5): revalidate tenant contact, template, mode, and (for overdue) readiness/holds/revision. On failure, record a redacted `EMAIL_EVENT_BLOCKED_AT_SEND` audit entry, release, and count as held/suppressed.
7. **Reserve:** append one `SendLog` row with `status=RESERVED`, `run_id`, metadata, masked recipient, amount snapshot, template version, `attempted_at=now`. Write `NOTIFICATION_EVENT_RESERVED`.
8. **Transition to SUBMITTING:** update the same row under the same lock (or a second short lock) and write `NOTIFICATION_EVENT_SUBMITTING`. **Flush and release.**
9. **Submit:** call `EmailAdapter.submitEmail_(payload)` exactly once. No retry loop. No lock held.
10. **Finalize under a new lock:**
    - success → `ACCEPTED` (`ACCEPTED_BY_GOOGLE`; provider id empty);
    - recognized pre-acceptance rejection → `FAILED` with a code;
    - any other throw → `UNKNOWN_REVIEW` with `PROVIDER_OUTCOME_UNKNOWN`.
    - Verify the row is still `SUBMITTING`; a stale/duplicate finalize must not overwrite.
11. **Audit** the transition with redacted before/after and the payload digest.
12. **Update in-memory counts.** Continue.

A lock timeout or reservation failure aborts the event before submission and is recorded as `ABORTED_LOCK_TIMEOUT`, not `FAILED` (no provider call occurred). The run continues or stops according to the error policy; a repeated lock failure stops the run.

### 8.4 State transitions

| From | To | Actor | Condition |
|---|---|---|---|
| (none) | `RESERVED` | Trigger/RPC | Event key absent and guard passes |
| `RESERVED` | `SUBMITTING` | Trigger/RPC | Immediately before the provider call |
| `SUBMITTING` | `ACCEPTED` | Trigger/RPC | MailApp returned without exception |
| `SUBMITTING` | `FAILED` | Trigger/RPC | Recognized pre-acceptance rejection |
| `SUBMITTING` | `UNKNOWN_REVIEW` | Trigger/RPC | Ambiguous error or recovery sweep |
| `RESERVED` | `FAILED` | Recovery sweep | Stale reservation, no submission recorded |
| `FAILED` | `RESERVED` | Owner retry RPC | Revalidated payload; explicit reason |
| `UNKNOWN_REVIEW` | `ACCEPTED` | Owner resolve RPC | Owner attests sent, with evidence |
| `UNKNOWN_REVIEW` | `FAILED` | Owner resolve RPC | Owner attests not sent, with evidence |
| `ACCEPTED` | `DELIVERED`/`UNDELIVERED` | Not used | No delivery feedback from MailApp |

No transition may originate from `SUPPRESSED`/`HELD` because those rows are never written. `ACCEPTED` is terminal for INC-07; there is no "force resend" of an accepted event.

### 8.5 Pre-send guard

Immediately before reservation, verify from the freshest available data:

- mode is still TEST/LIVE and the kill switch is off;
- tenant is active and `email_allowed` is true;
- the email address is still the same as the planned recipient and passes strict validation;
- the template is still active, approved and the same `template_id`/`version`;
- for `OVERDUE_RENT`: the period is still effectively `READY`, `ledger_revision` matches the plan, no blockers, no active period/tenant hold, no pending fee review;
- for `UPCOMING_RENT`/`LEASE_RENEWAL`: the amount/lease-end reference matches the plan; PD-01 keeps financial holds informational only;
- the canonical key is still absent from `SendLog`.

On any mismatch: do not reserve, do not send; audit `EMAIL_EVENT_BLOCKED_AT_SEND` with the reason; add the event to `exceptions`; continue with the next event. This is safer than sending a stale amount and preserves the PRD's "re-read immediately before sending" rule.

**Freshness budget:** the whole send phase must complete within the run time budget. If the planner's snapshot is older than 120 seconds before a reservation, stop and mark `SNAPSHOT_STALE`; do not send from a stale plan. This bounds the race with an owner editing the workbook during the run.

### 8.6 Run finalization

After the loop, under lock:

- update each due workflow's `RunLog` row from `RUNNING` to:
  - `COMPLETE` — every planned event reached a terminal state and no exceptions;
  - `PARTIAL` — some events were blocked, quota/time stopped the batch, or exceptions remain;
  - `FAILED` — configuration/auth/run-start failure or no event could be attempted;
  - `BLOCKED_KILL_SWITCH` / `BLOCKED_QUOTA` / `BLOCKED_CONFIG` / `INTERRUPTED` as applicable.
- set `ended_at`, `eligible_count`, `sent_count` (ACCEPTED), `held_count` (EMAIL hold/suppress outcomes), `failed_count` (FAILED), and a deterministic `error_summary` containing counts, reason codes, unknown count, quota remaining and duration. No PII.
- write `EMAIL_DISPATCH_COMPLETED`/`EMAIL_DISPATCH_ABORTED` audit entries.

`RunLog` count semantics (extending PD-14):

- `eligible_count` = unique tenants/leases with at least one planned EMAIL event;
- `sent_count` = events finalized `ACCEPTED` in this run (not owner-resolved historical rows);
- `held_count` = EMAIL decisions with a financial/workflow HOLD, plus pre-send guard blocks;
- `failed_count` = events finalized `FAILED` in this run;
- unknown events are reported in `error_summary` as `unknown=N`, not folded into `failed_count`;
- suppressed contacts are reported as `suppressed=N` in `error_summary`.

### 8.7 Owner alerts

One aggregated alert per run when any of the following is true:

- run-start failure (config, auth, kill switch, quota, time zone);
- `FAILED` > 0 or `UNKNOWN_REVIEW` > 0;
- stale reservation/submission sweep made changes;
- run ended `PARTIAL` or `INTERRUPTED`;
- quota fell below the alert reserve.

Alert rules:

- send to `EMAIL_ALERT_RECIPIENT` (default `ADMIN_EMAIL`) with MailApp, one recipient, no CC/BCC;
- subject: `[Rent Manager] Email run <run_id> requires review`;
- body: mode, status, counts, reason codes, up to 20 event keys, and the dashboard instruction; no tenant names, addresses or amounts;
- best effort: a failed alert writes `EMAIL_OWNER_ALERT_FAILED` and the UI/audit remains the fallback;
- alerts do not create `SendLog` rows; they are operational mail, not tenant notices;
- an alert itself consumes quota; the reserve exists for this purpose.

### 8.8 Ordering and batching

- Order by notice type (`OVERDUE_RENT` first, then `UPCOMING_RENT`, then `LEASE_RENEWAL`), then tenant/lease id and event key, for deterministic evidence and fair quota distribution.
- No parallel submissions; Apps Script executes sequentially.
- No BCC batches; each recipient gets a personalized message.
- `EMAIL_MAX_RECIPIENTS_PER_RUN` caps the batch. If the plan exceeds it, send the first N deterministically, mark the remainder `HELD` with `EMAIL_RUN_CAP`, and alert. This is an operator safeguard, not a partial-quota failure; the owner can raise the cap after review.
- A duplicate tenant email shared by two tenants produces two separate messages; this is intentional because the body is personalized. The owner should be warned in review if a shared mailbox is used.

### 8.9 Pseudocode

```js
function dispatchEmailForDate_(runDate, gate) {
  const config = buildEmailDeliverySettings_(/* rows, properties */);
  if (config.mode === 'DISABLED') return dryRunOnly_(runDate);
  if (config.killSwitch) return blockedRun_(runDate, 'BLOCKED_KILL_SWITCH');

  const marker = beginLiveRunUnderLock_(runDate, config); // RUNNING or exit
  if (!marker.proceed) return marker.result;

  sweepStaleEmailAttemptsUnderLock_(runDate); // RESERVED->FAILED, SUBMITTING->UNKNOWN_REVIEW

  const data = readLedgerSnapshot_();
  const preview = buildNotificationPreview_(data, runDate, { types: ['UPCOMING_RENT','OVERDUE_RENT','LEASE_RENEWAL'], scriptProperties: properties });
  const plan = buildEmailWorkPlan_(preview, data, config); // pure
  if (!plan.ok) return finalizeBlockedRun_(marker, plan.reasonCode);

  const quota = readRemainingQuota_(); // MailApp.getRemainingDailyQuota()
  if (quota < plan.recipients + config.quotaReserve) {
    return finalizeBlockedRun_(marker, 'BLOCKED_QUOTA');
  }

  const result = executeEmailPlan_(plan, config, gate); // per-event loop

  finalizeRunLogsUnderLock_(marker, result);
  maybeSendOwnerAlert_(result, config);
  return result;
}
```

The helper functions are private. No public wrapper sends a batch.

---

## 9. Failure handling, unknown outcomes, retries and manual review

### 9.1 Classification

| Situation | State | Automatic action | Owner action |
|---|---|---|---|
| Preflight config/mode/kill-switch refusal | No row | Stop before any reservation; `RunLog BLOCKED_*`; alert | Fix configuration; rerun |
| Time zone/window invalid | No row | Stop; `BLOCKED_CONFIG`; alert | Fix PRE-08 settings |
| Quota below planned + reserve | No row | Send nothing; `BLOCKED_QUOTA`; alert | Wait for reset, reduce batch, or move to Workspace |
| Template missing/conflict/unapproved | No row | Stop; `BLOCKED_CONFIG`; alert | Fix PRE-09 template |
| Contact invalid/disabled | No row | Suppress that channel; audit; continue | Correct or re-enable contact |
| Pre-send guard mismatch | No row | Skip event; audit `EMAIL_EVENT_BLOCKED_AT_SEND`; continue | Re-preview; fix data |
| Lock timeout before reservation | No row | Skip event; audit `ABORTED_LOCK_TIMEOUT`; stop if repeated | Retry the run |
| MailApp success | `ACCEPTED` | Continue | None; ACCEPTED ≠ delivered |
| Recognized invalid recipient/auth/quota rejection | `FAILED` | Continue or stop on auth/quota; record code | Fix contact/config; retry if eligible |
| Unknown/ambiguous throw | `UNKNOWN_REVIEW` | Stop that event; continue others; alert | Inspect Gmail Sent; resolve |
| Process killed after `SUBMITTING` | `UNKNOWN_REVIEW` after sweep | No auto-retry; alert | Inspect Gmail Sent; resolve |
| Process killed after `RESERVED` | `FAILED` after sweep | No provider call recorded; alert | Retry if eligible |
| Duplicate `SendLog` key | No send | Skip; `DUPLICATE_SENDLOG_KEY`; alert | Resolve data conflict manually |
| Time budget exhausted | No row for remaining | Stop; `PARTIAL`; alert | Re-run same date if safe or report missed |
| Run already complete | No send | `ALREADY_COMPLETE` | None |
| Run in progress | No send | `RUN_IN_PROGRESS` | Wait |
| Missed schedule date | No row | Report `MISSED`; no automatic late send | Owner review; late send is out of scope |

### 9.2 Failure retry

`retryFailedEmailEvent` is the only way to resubmit a `FAILED` event.

Required inputs: canonical event key, the payload digest the owner previewed, a non-empty reason, and an exact confirmation phrase.

Flow:

1. Owner gate; mode/kill switch; LIVE or DEV-verification.
2. Load the row; require `status=FAILED`.
3. Recompute eligibility from a fresh snapshot for the event's notice type/reference.
4. If no longer eligible (paid, held, not ready, contact disabled): refuse with `RETRY_NOT_ELIGIBLE`; no state change; audit.
5. Re-render the approved template with current values; compute the payload digest; require it to equal `expectedPayloadDigest`. If changed: refuse with `RETRY_PAYLOAD_CHANGED`; the owner must preview again.
6. Quota preflight for one recipient plus reserve.
7. Transition `FAILED → RESERVED` under lock with an audit entry containing the reason and digest.
8. Submit and finalize exactly like a normal event; no automatic loop.
9. If the retry fails again, it returns to `FAILED`; the owner may retry again after review.

The retry never bypasses the READY/hold/fee gates. A retry of an overdue notice when the period is no longer READY is refused.

### 9.3 Unknown-outcome resolution

`resolveUnknownEmailEvent` requires `status=UNKNOWN_REVIEW`, an exact confirmation phrase, a non-empty reason, and an evidence note (for example, "checked Gmail Sent at 09:12; message present").

- `CONFIRMED_SENT` → `ACCEPTED`; audit the owner attestation; no resend.
- `CONFIRMED_NOT_SENT` → `FAILED`; a separate `retryFailedEmailEvent` may follow.

There is no direct "resend anyway" option. If the owner cannot determine the outcome, the event stays `UNKNOWN_REVIEW` and blocks any automated duplicate; this is the intended fail-closed behavior. A future increment may add a duplicate-risk resend with a separate event-key namespace, but INC-07 does not.

### 9.4 Recovery sweep

At the start of every email-capable run, under lock:

- `RESERVED` older than 15 minutes → `FAILED` with `ABANDONED_BEFORE_SUBMISSION`; audit; no provider call is known to have occurred.
- `SUBMITTING` older than 15 minutes → `UNKNOWN_REVIEW` with `SUBMISSION_OUTCOME_UNKNOWN`; audit; no auto-retry.
- `RUNNING` `RunLog` rows older than 15 minutes → `INTERRUPTED`; audit.
- `ACCEPTED`/`FAILED`/`UNKNOWN_REVIEW` are left alone.
- A sweep never sends anything.
- The threshold is a constant in `EmailSettings.gs`; it must be longer than the maximum expected submission latency and shorter than the daily interval.

This prevents a crashed execution from blocking an event forever while preserving no-duplicate behavior.

### 9.5 Partial run, time budget and missed schedule

- A partial run is terminal for that run id; the owner alert lists what was not attempted.
- A later trigger on the **same local date** may process events with no `SendLog` row (never-attempted), but never retries `FAILED`/`UNKNOWN_REVIEW` automatically.
- A missed date is reported, not backfilled. Late sending requires a separately approved flow, which INC-07 does not add.
- There is no batch-completion RPC. The owner can resolve/retry individual events; a full late batch is out of scope.
- If `EMAIL_MAX_RECIPIENTS_PER_RUN` splits a plan, the remainder is held with `EMAIL_RUN_CAP`, not silently dropped.

### 9.6 Duplicate rows and data conflicts

Multiple `SendLog` rows for one canonical key are a data conflict:

- no send occurs;
- the event is reported with `DUPLICATE_SENDLOG_KEY`;
- the owner must inspect the workbook and resolve the duplicate manually;
- the app never deletes or rewrites a delivery row to "fix" the conflict;
- a future schema constraint or cleanup tool requires separate approval.

### 9.7 Audit actions

| Action | Entity | Content |
|---|---|---|
| `EMAIL_DISPATCH_STARTED` | `EMAIL_RUN` | run id, mode, date, planned count |
| `EMAIL_DISPATCH_COMPLETED` | `EMAIL_RUN` | counts, status, duration, quota |
| `EMAIL_DISPATCH_ABORTED` | `EMAIL_RUN` | reason code, counts |
| `NOTIFICATION_EVENT_RESERVED` | `SEND_EVENT` | event key, redacted row |
| `NOTIFICATION_EVENT_SUBMITTING` | `SEND_EVENT` | before/after status |
| `NOTIFICATION_EVENT_FINALIZED` | `SEND_EVENT` | outcome, error code, payload digest |
| `EMAIL_EVENT_BLOCKED_AT_SEND` | `SEND_EVENT` | reason code, no row written |
| `EMAIL_STALE_RESERVATION_SWEPT` | `SEND_EVENT` | prior state, new state |
| `EMAIL_EVENT_RETRY_AUTHORIZED` | `SEND_EVENT` | reason, digest, prior state |
| `EMAIL_EVENT_RETRY_REFUSED` | `SEND_EVENT` | reason code |
| `EMAIL_UNKNOWN_RESOLVED` | `SEND_EVENT` | resolution, evidence note |
| `EMAIL_QUOTA_BLOCKED` | `EMAIL_RUN` | remaining, planned, reserve |
| `EMAIL_CONFIG_REFUSED` | `EMAIL_RUN` | mode, reason code; no raw property values |
| `EMAIL_OWNER_ALERT_SENT` / `_FAILED` | `EMAIL_RUN` | subject class, outcome |
| `TEST_EMAIL_SENT` / `TEST_EMAIL_FAILED` | `TEST_SEND` | template id/version, masked tester, digest, outcome |

All free-text fields pass through `redactContactText_` or a stricter email redactor. No raw address, phone, body or secret appears in `AuditLog`.

---

## 10. Overdue and financial safety

### 10.1 Reused gates (unchanged)

INC-07 does not reimplement or relax any financial rule. It consumes the INC-06 decision:

- period-level `READY` required;
- unresolved payments, pending fee reviews, active holds and other blockers prevent READY;
- `STALE_READINESS` checked;
- only `POSTED`, lease-authorized fees are included;
- `OVERDUE_FEE_ONLY_ENABLED` remains false;
- amount breakdown remains rent, fee and prior balance separate;
- PD-01: upcoming/renewal are not suppressed by financial holds; overdue is;
- PD-02: a whole-period hold remains a period-level blocker;
- PD-07: unreconciled money never reduces rent; an allocated unreconciled payment blocks overdue through READY;
- PD-16: only leases with an active authorized policy include a fee; `$150` is never hard-coded;
- PD-17: the amount is the POSTED charge, with a warning on lease-rent mismatch.

### 10.2 Additional pre-send guard for overdue

Immediately before reservation, re-check from the freshest small-table read:

- `Reconciliation.status=READY` for the target period;
- `ledger_revision` equals the revision used by the plan;
- no active hold covers the tenant/period or lease;
- no pending fee review or unresolved payment appeared since the plan;
- the amount snapshot and breakdown still match the decision.

If any check fails, the overdue event is held with `EMAIL_PRE_SEND_RECONCILIATION_CHANGED` (or the specific existing reason), no `SendLog` row is written, and the run is marked `PARTIAL`. This is an additional safety check, not a change to the accepted READY rules.

### 10.3 Amount and payload snapshot

- `SendLog.amount_snapshot_cents` records the total amount used for the message.
- `AuditLog` records the rent/fee/prior-balance breakdown and the payload digest.
- The body is rendered from the same decision object; no second balance calculation exists in the email path.
- A retry re-renders from fresh data and refuses if the digest changed.
- No email path calls `generateLateFeeCandidates`, `approveLateFee`, `generateRentCharges`, `recordPayment`, `reconcilePayment`, `markPeriodReady`, `placeHold` or any other mutation.

### 10.4 What INC-07 must not change

| Module | Prohibited change |
|---|---|
| `Eligibility.gs` | Any change to due dates, eligibility reasons, amount math, hold semantics or template selection for existing fixtures |
| `Reconciliation.gs` | Any change to READY/invalidation rules |
| `LateFee.gs` | Any fee posting, policy, approval or waiver change |
| `RentLedger.gs` | Any ledger, payment or balance change |
| `Templates.gs` | Any placeholder-allowlist or rendering change; only add email-specific approval/live checks |
| `Settings.gs` | Any relaxation of `SMS_ENABLED`, `FEE_AUTO_POST_ENABLED`, `REQUIRE_RECONCILIATION_READY` or `OVERDUE_FEE_ONLY_ENABLED` |

The fixture oracle (300/300) and balance oracle (194/194) are the regression proof.

---

## 11. Quotas, runtime and performance

### 11.1 Quota math at ~50 tenants

Published limits (verified against Google's quota page on 2026-11-22):

| Limit | Consumer Gmail | Google Workspace |
|---|---|---|
| Email recipients per day | 100 | 1,500 |
| Recipients per message | 50 | 50 |
| Script runtime per execution | 6 min | 6 min |
| Total trigger runtime per day | 90 min | 6 hr |
| Daily recipients in the same domain | 100 | 2,000 |

Quotas are per user and reset 24 hours after the first request.

Typical worst-case day:

| Workflow | Recipients (email) |
|---|---|
| Upcoming rent | up to 50 |
| Overdue rent | up to 50 |
| Lease renewal | typically a few, up to 50 |
| Owner alerts | 1–2 |
| **Single-run worst case** | **~102** |

Upcoming and overdue normally fall on different dates (month-end-minus-five vs the sixth), but renewal can coincide with either, and a retry/test can add more. A consumer account's 100/day is therefore marginal for a single 50-tenant run plus alerts and is insufficient if two batches or a test occur the same day.

**Recommendation:** use Google Workspace for LIVE. If the owner stays on consumer Gmail, configure `EMAIL_MAX_RECIPIENTS_PER_RUN` conservatively, avoid same-day tests, and accept that a quota-exhausted batch is held rather than partially sent. This is a PRE-06/operational decision.

### 11.2 Quota preflight

- Call `MailApp.getRemainingDailyQuota()` once at run start and periodically during the loop.
- Planned recipients = all email events that would be submitted after suppression, test/pilot rules and the run cap.
- Required = planned + `EMAIL_MIN_QUOTA_RESERVE` (default 2).
- If `remaining < required`: send nothing; `RunLog BLOCKED_QUOTA`; alert; no reservation.
- If quota drops mid-run below `remaining planned + reserve`: stop before the next reservation; `PARTIAL`; alert.
- If `getRemainingDailyQuota()` throws or is unavailable, refuse the run (fail closed); do not guess.
- TEST mode uses the same preflight with a cap of `EMAIL_TEST_MAX_PER_DAY` (default 5).
- Never send a partial batch to "use up" quota; the PRD explicitly forbids an uncontrolled partial batch.

### 11.3 Alert reserve

Reserve at least two recipients for the run alert and a possible failure alert. Alerts are aggregated, not per event. If the reserve would be consumed by the batch, reduce the batch or hold it. If even the alert cannot be sent, the `RunLog`/UI exception list is the fallback.

### 11.4 Runtime budget

- Hard platform limit: 6 minutes per execution.
- Internal budget: `EMAIL_RUN_TIME_BUDGET_MS` default 240,000 ms (4 minutes) from run start.
- Before each reservation, check the budget. Stop before reserving more; never leave a reserved-but-unsent row due to the budget.
- The finalization and alert phase gets the remaining time; a run killed at 6 minutes leaves any in-flight `SUBMITTING` row for the sweep.
- No artificial sleeps. No network calls while locked.
- If a single submission hangs, the platform kills the execution; the sweep handles the row. The owner alert may not send; the next run or the UI surfaces it.

### 11.5 Performance target

- Planning is in-memory over one snapshot; no per-tenant `getRows_` calls.
- Per-event write cost: one append, one update, audit appends, and a small pre-send guard read for overdue.
- Target: 50 events complete in under 3 minutes on a normal DEV deployment.
- If the benchmark exceeds 3 minutes, optimize in this order: batch the audit append per event group, batch reservation of the next small group (10) with per-event finalization, reduce repeated small-table reads by caching per run and re-reading only `Reconciliation`/`Holds` before overdue events. Any batching must preserve the state machine and no-lock-during-network rule.
- A Node fake benchmark (50 events, no network) must complete in under 5 seconds to catch accidental quadratic work.

---

## 12. Isolated live test design (TEST mode)

### 12.1 Preconditions

- `APP_ENV=DEV`; the DEV workbook is synthetic or a disposable copy.
- `EMAIL_SEND_MODE=TEST`; `EMAIL_ENABLED=true`; `LIVE_SEND_ENABLED=false`; `SMS_ENABLED=false`; `FEE_AUTO_POST_ENABLED=false`; `DRY_RUN_DEFAULT=true`.
- `script.send_mail` scope authorized by the owner.
- 1–3 owner-approved test recipient addresses in `EMAIL_TEST_RECIPIENTS`; no tenant address.
- Explicit owner authorization naming the recipients, the notice types, the maximum number of messages and the time window.
- Quota available: at least `test cap + 2`.

### 12.2 Test recipient allowlist

- Stored only in Script Properties.
- Strict address validation; no display names, lists or CC/BCC.
- Maximum 3.
- Must not match any `Tenants.email` value in the workbook; the code refuses with `EMAIL_TEST_RECIPIENT_IS_TENANT`.
- Masked in UI, `RunLog` and `AuditLog`.
- The owner verifies receipt in each inbox before declaring pass.

### 12.3 Test send variants

**A. One-off template test (`sendTestEmail`)**

- Owner selects a notice type.
- The code selects the approved email template, builds representative values from synthetic fixture data (or a fixed safe sample), prepends the TEST envelope, and sends one message to the first allowlisted recipient (or a selected one).
- It records `TEST_EMAIL_SENT`/`TEST_EMAIL_FAILED` in `AuditLog` and a `RunLog` `TEST_SEND` row.
- It never writes `SendLog` and never touches a canonical event key.

**B. Representative plan test (`runTestEmailDispatch`)**

- Owner selects a run date and a maximum of 3 sends.
- The code computes the real INC-06 email decisions, chooses at most one eligible decision per due workflow (deterministic first), redirects each recipient to the allowlist, adds the TEST envelope, and submits.
- It exercises the planner, adapter, quota preflight, template rendering and a pure state-machine simulation; it never writes `SendLog`.
- It records test evidence only.
- It refuses if no eligible decision exists or if the plan's amount/readiness changed during the test.

**C. Full-plan dry run**

- The existing `previewNotifications`/`runNotificationDryRun` remains the way to inspect all 300 decisions; no test email is needed for that.

### 12.4 Test namespace and evidence

- Test delivery state is recorded in `AuditLog` actions `TEST_EMAIL_*` and `RunLog` job `TEST_SEND`.
- Test attempts do not use `SendLog` at all; the production event-key namespace is untouched.
- The test evidence includes: test run id, notice type, template id/version, masked tester, payload digest, outcome, timestamp, quota before/after.
- No raw tester address, tenant address or body is stored.
- If a durable test history tab is later required, it is a schema change with separate approval.

### 12.5 What must remain unchanged

- `SendLog` row count and contents.
- All financial tabs (`Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds`, `FeePolicies`, `Unpaid Rent`).
- `Templates` and `Settings` (read-only).
- The 300-decision oracle and 194 balances.
- No production recipient receives anything.
- No trigger, no LIVE flag, no SMS.

### 12.6 Limits and cleanup

- Maximum 5 test emails per day (`EMAIL_TEST_MAX_PER_DAY`).
- No scheduled TEST sends; the trigger stays dry-run.
- Test emails in Gmail Sent cannot be recalled; the owner acknowledges this in the authorization.
- The test does not modify the workbook except `AuditLog`/`RunLog`; if the baseline DEV workbook must remain byte-stable, run the test against a disposable copy and export evidence outside Git.
- Remove test recipient properties after verification or keep them only while TEST mode is authorized.

### 12.7 TEST exit criteria

- Each approved notice type rendered and arrived with the TEST envelope.
- Subject/body match the approved template apart from the TEST envelope.
- Sender display name and reply-to are correct.
- No tenant recipient was used; `SendLog` unchanged; financial tabs unchanged.
- Quota decremented by the expected recipient count.
- Audit/RunLog test evidence is complete and redacted.
- Kill switch stops the next test immediately.
- No LIVE mode, no trigger, no SMS.

---

## 13. Operational safeguards and UI

### 13.1 Delivery status panel

Add to the Notifications page:

- mode badge (`DISABLED`, `TEST`, `LIVE`) and kill-switch banner;
- last email run id, date, status, started/ended;
- counts: planned, accepted, failed, unknown, held, suppressed;
- remaining quota (if available) and the configured reserve;
- exception list with event key, notice type, masked recipient, amount, status, reason code and permitted action;
- scheduler status: installed/not installed; no trigger control.

The panel is read-only except for the explicitly confirmed TEST/retry/resolve actions.

### 13.2 Controls

| Mode | Controls |
|---|---|
| `DISABLED` | Preview/record dry run only; no send, retry or resolve. |
| `TEST` | Preview; "Send test email" and "Run test dispatch" with an exact confirmation phrase; masked allowlist. |
| `LIVE` | Preview/status; per-event "Retry failed" and "Resolve unknown" with confirmation, reason and payload preview. No batch send. |

All actions recheck mode, kill switch, event state and owner gate server-side. The UI cannot widen the recipient set or amount.

### 13.3 Kill-switch procedure

1. Project Settings → Script Properties → `EMAIL_KILL_SWITCH=true`.
2. Confirm the UI banner and the next `RunLog` `BLOCKED_KILL_SWITCH`.
3. If a trigger is installed, optionally remove it with the private installer; no production trigger is installed during INC-07.
4. Investigate; fix; set the switch back to `false` only after a fresh review.
5. Record the incident in owner notes.

### 13.4 Rollback

- Set `EMAIL_KILL_SWITCH=true` immediately.
- Set `EMAIL_SEND_MODE=DISABLED`.
- Redeploy the prior version if a code defect is suspected; no schema migration is needed.
- Remove the trigger if scheduling is the problem.
- `SendLog`/`RunLog`/`AuditLog` remain as evidence; do not delete rows to "clean up."
- Already-sent emails cannot be recalled; the owner follows the incident procedure.

### 13.5 Monitoring and retention

- Owner reviews the delivery panel after each scheduled run and the exception list daily during a pilot.
- Alerts are aggregated and redacted.
- Retain `SendLog`/`RunLog`/`AuditLog` per the owner's retention policy; INC-07 does not add deletion.
- Logs are in the private workbook, not external monitoring. Google Apps Script execution logs are supplementary and must not contain PII.

### 13.6 Owner runbook (LIVE, after approval)

**Before the first live run**

- Confirm PRE-06 sender, PRE-09 copy, PRE-08 window, PRE-05 sign-off and PRE-02/03 data.
- Confirm quota and choose Workspace if needed.
- Confirm no SMS flag is true and no fee auto-post is enabled.
- Confirm the kill switch is reachable and documented.
- Confirm a backup exists (PRE-10) and the workbook is not being edited during the window.

**During the window**

- Do not edit tenant contacts, charges, payments or reconciliation while the run is in progress.
- Watch the delivery panel for `RUNNING` → `COMPLETE`/`PARTIAL`.
- If an alert arrives, review the exceptions; do not blindly resend.

**After the run**

- Review counts and exceptions; resolve/retry only after checking the data and, for unknown outcomes, Gmail Sent.
- Record any opt-out/bounce suppression.
- Export or note evidence outside Git if needed.

### 13.7 Incident procedures

| Incident | Immediate action | Follow-up |
|---|---|---|
| Wrong recipient | Kill switch; stop the trigger | Notify the owner; document; correct the contact; review how the guard missed it |
| Duplicate accepted sends | Kill switch; inspect `SendLog` | Do not delete rows; identify the state-machine path; add a regression test |
| Quota exhausted mid-batch | Let it stop; do not force | Review partial run; wait for reset; consider Workspace |
| Auth/scope failure | Kill switch | Reauthorize; verify the consent screen; reinstall/verify the trigger |
| Unknown outcomes | Do not resend | Inspect Gmail Sent; resolve each event with evidence |
| Workbook edited during run | Stop the run; re-preview | Re-run same date only if safe; no blind replay |
| Suspected credential compromise | Kill switch; rotate the Google account password/sessions | Review audit; reauthorize; notify affected tenants if required |

---

## 14. Test matrix

### 14.1 Acceptance criteria

| ID | Criterion |
|---|---|
| AC-01 | `MailApp` adapter sends one plain-text email with the approved subject/body, display name and reply-to; no CC/BCC/attachments; no retry loop. |
| AC-02 | `DISABLED` refuses every send; `TEST` sends only to the DEV allowlist; `LIVE` is PROD-only; `SMS_ENABLED=true` and `FEE_AUTO_POST_ENABLED=true` always fail closed. |
| AC-03 | TEST never writes `SendLog`, never uses a canonical production key and never changes financial tabs. |
| AC-04 | Quota preflight sends nothing when `remaining < planned + reserve`; no partial batch; `BLOCKED_QUOTA` is recorded and alerted. |
| AC-05 | The event key is reserved under lock before submission; a duplicate trigger/concurrent run causes no second accepted send. |
| AC-06 | A kill after `SUBMITTING` leaves `UNKNOWN_REVIEW` after the sweep; no automatic retry. |
| AC-07 | A `FAILED` retry requires the owner, revalidates eligibility and refuses on payload drift. |
| AC-08 | `UNKNOWN_REVIEW` requires owner evidence to become `ACCEPTED` or `FAILED`; no direct duplicate-risk resend. |
| AC-09 | Overdue email requires effective `READY`, no blockers/holds and an eligible balance; the amount snapshot matches the decision. |
| AC-10 | A hold, pending fee review or stale readiness suppresses the overdue event; no fee posting occurs. |
| AC-11 | Strict validation rejects malformed, header-injection and list addresses; invalid contacts are suppressed without affecting other workflows. |
| AC-12 | `email_allowed=false` and opt-out suppression are honored before reservation. |
| AC-13 | Missing/duplicate/unapproved/template-conflict/test-copy cases fail closed in LIVE; unknown placeholders and empty subjects are rejected. |
| AC-14 | Sender display name and reply-to are validated; no alias is attempted. |
| AC-15 | Owner alerts are aggregated, redacted and quota-reserved; a failed alert leaves audit/UI evidence. |
| AC-16 | `RunLog` statuses and counts are accurate; `ACCEPTED` counts only finalized accepted events; unknown is reported separately. |
| AC-17 | The time budget stops before overrun; no reserved-but-unsent row is created by the budget. |
| AC-18 | No network call holds the script lock; reservation precedes submission and finalization verifies `SUBMITTING`. |
| AC-19 | The UI shows mode, status, counts, quota and exceptions; DISABLED has no send control; LIVE has no batch send; TEST controls require confirmation. |
| AC-20 | Static boundary: `MailApp` only in `EmailAdapter.gs`; no `GmailApp`, `UrlFetchApp`, Twilio or new `ScriptApp` use; scope list contains only `script.send_mail` as an addition. |
| AC-21 | AT-10, AT-12 and AT-15 have explicit automated or authorized live evidence. |
| AC-22 | All existing Node/Python tests, the 300-decision oracle, the 194 balances and fixture hashes remain green. |
| AC-23 | No production email, SMS, fee posting or trigger is enabled by the implementation. |
| AC-24 | PRE-01/02/03/04/05/06/07/08/09/10 and D2 remain accurately recorded as open/partial. |

### 14.2 Automated test categories

| Category | File | Coverage |
|---|---|---|
| A. Email settings/modes | `tests/email-settings.test.mjs` | Every mode × environment cell; flag consistency; kill switch; sender/test recipients; window; missing/invalid values; DISABLED behavior identical to INC-06. |
| B. Strict contact validation | `tests/email-contacts.test.mjs` | Valid/invalid addresses, display names, lists, CR/LF, length, dots, punycode, non-ASCII, masking, tenant-overlap rejection. |
| C. Email adapter | `tests/email-adapter.test.mjs` | Exact `MailApp.sendEmail` arguments; one recipient; no CC/BCC; name/replyTo; success; recognized rejection; unknown throw; no retry; no lock. |
| D. Planner | `tests/email-planner.test.mjs` | Decision-to-work mapping; email-only; suppression precedence; caps; ordering; quota/time disposition; no writes. |
| E. Idempotency/state machine | `tests/email-idempotency.test.mjs` | Reservation, `SUBMITTING`, finalization, duplicate key, stale `RESERVED`/`SUBMITTING`, retry transitions, unknown resolution, no `SUPPRESSED` rows. |
| F. Dispatcher | `tests/email-dispatcher.test.mjs` | Run marker, preflight order, pre-send guard, per-event loop, run finalization, alerts, no lock during network, partial/cap behavior. |
| G. Failure injection | `tests/email-failures.test.mjs` | Quota exception, auth failure, invalid recipient, timeout/unknown, process-kill simulation, stale sweep, duplicate-row conflict, alert failure. |
| H. Overdue/financial guard | `tests/email-overdue.test.mjs` | READY, blockers, holds, stale revision, pending fee, amount drift; no financial writes; oracle unchanged. |
| I. Templates | `tests/email-templates.test.mjs` | One active per type/channel; `approved_by`; live test-copy rejection; subject/body limits; TEST envelope; digest stability. |
| J. UI/security/static | `tests/ui.test.mjs`, `tests/tooling.test.mjs`, `tests/trigger-installer.test.mjs`, `tests/notifications.test.mjs` | Mode display, controls, confirmation, masked data, no raw addresses, escapeHtml, RPC absence of private names, static provider boundary, scope list, test-helper default fail-closed. |
| K. Regression | Existing suite | 424 Node + 15 Python; 300/300 decisions; 3/3 run rows; 194/194 balances; fixture hashes. |

Target additions: approximately 150–220 Node tests, concentrated in A–J. The exact count is not an acceptance criterion; every invariant above must have a test.

### 14.3 Required regression assertions

- The 300-decision oracle is byte-for-byte unchanged in `DISABLED` and `TEST` modes.
- No email path writes `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds`, `FeePolicies`, `Templates` or `Settings`.
- `SendLog` row count is unchanged after every TEST run.
- `npm run check` exits 0.
- Security scan passes with the new file and no non-synthetic contacts.
- Fixture integrity hashes are unchanged.
- The static boundary test fails if `MailApp` appears outside `EmailAdapter.gs`, or if `GmailApp`/`UrlFetchApp`/Twilio appears anywhere.

### 14.4 Live DEV TEST-mode matrix (requires explicit owner authorization)

| ID | Check | Pass condition |
|---|---|---|
| ELIVE-01 | Owner authorization recorded | Named testers, notice types, max messages, time window |
| ELIVE-02 | Mode display | UI/health show `TEST`, email enabled, SMS disabled, dry-run trigger |
| ELIVE-03 | One-off upcoming email | Arrives; TEST envelope; correct sender/reply-to |
| ELIVE-04 | One-off overdue email | Arrives; amounts match the preview; no fee posting |
| ELIVE-05 | One-off renewal email | Arrives; lease date correct; no renewal offer implied |
| ELIVE-06 | Representative plan dispatch | ≤3 sends; at most one per due workflow; allowlist only |
| ELIVE-07 | Production keys untouched | `SendLog` row count/content unchanged; canonical keys absent |
| ELIVE-08 | Financial tabs unchanged | Charges/payments/allocations/reconciliation/holds/fees identical |
| ELIVE-09 | Quota | Decremented by the expected recipient count; preflight blocks a simulated over-cap |
| ELIVE-10 | Kill switch | Next test refuses; `BLOCKED_KILL_SWITCH` recorded; no email |
| ELIVE-11 | Unknown/failed path | Fake adapter or controlled failure produces `UNKNOWN_REVIEW`/`FAILED`; no auto-retry |
| ELIVE-12 | Evidence | Redacted `AuditLog`/`RunLog`; no raw address or body; scheduler not installed |

The live matrix does **not** include a LIVE send, a real tenant, a production deployment or a trigger install.

---

## 15. Implementation sequence

Each step ends with focused tests and a reviewable result. No step enables LIVE or installs a trigger.

| Step | Deliverable | Files | Gate |
|---|---|---|---|
| 0 | Plan review and owner decisions PD-18–PD-33 | This document | Owner approves; no code |
| 1 | Email mode/settings validator and kill switch | `EmailSettings.gs`, `tests/email-settings.test.mjs` | All mode × environment cells; DISABLED unchanged |
| 2 | Strict contact validation and suppression precedence | `Validation.gs` or `EmailSettings.gs`, tests | Contact tests green; no decision-rule change |
| 3 | Email template live/test validation | `Templates.gs`, tests | TPL/email tests green; oracle unchanged |
| 4 | MailApp adapter and opt-in fake | `EmailAdapter.gs`, `tests/helpers/apps-script.mjs`, `tests/email-adapter.test.mjs` | Adapter tests green; static boundary updated |
| 5 | State-machine recovery/retry transitions | `Idempotency.gs`, `tests/email-idempotency.test.mjs` | All transitions and duplicate cases green |
| 6 | Pure planner: work items, caps, quota/time disposition | `EmailPlanner.gs`, tests | Planner tests green; no writes |
| 7 | Dispatcher: run marker, pre-send guard, loop, finalization | `EmailDispatcher.gs`, tests | Dispatcher/failure tests green; no network under lock |
| 8 | Owner alerts and run/audit evidence | `EmailDispatcher.gs`, tests | Alert tests green; redaction proven |
| 9 | TEST-mode RPCs and UI | `EmailTesting.gs`, `Code.gs`, `Index.html`, tests | TEST controls; no LIVE batch control |
| 10 | LIVE retry/resolve RPCs and UI | `Code.gs`, `Index.html`, tests | Event-scoped, confirmed, revalidated |
| 11 | Manifest scope and docs | `appsscript.json`, `CONFIGURATION.md`, `DEPLOYMENT.md`, `README.md`, `READINESS-CHECKLIST.md` | Owner reauthorization plan; no deployment |
| 12 | Full local gate and readiness report | `package.json`, `APP_VERSION_`, `docs/INC-07-REPORT.md` | `npm run check` green; stop |
| 13 | Optional authorized DEV TEST verification | Temporary deployment only | ELIVE-01–12; no LIVE, no trigger, baseline unchanged |

**Definition of done for INC-07 implementation**

- All acceptance criteria in §14.1 pass, except those that explicitly require LIVE authorization.
- The 300/300 oracle and 194/194 balances are unchanged.
- `npm run check` passes, including security scan and fixture integrity.
- The MailApp adapter is fake-tested; no test or production email is sent without authorization.
- The manifest addition is documented; no deployment or trigger is performed.
- `docs/INC-07-REPORT.md` records files, tests, evidence, defects and open gates.
- Work stops at the review gate; LIVE remains disabled and no production trigger is installed.

---

## 16. External prerequisites and approvals

| Gate | Current status (accepted baseline) | INC-07 impact | Blocking? |
|---|---|---|---|
| PRE-01 — source workbook sample | Partial: synthetic only | Email delivery can be developed/tested with synthetic data | Blocks production migration, not TEST |
| PRE-02 — actual roster/contacts | Pending: fictional tenants | No real recipient selection | Blocks LIVE |
| PRE-03 — signed lease terms | Pending: synthetic | No production amounts/renewal dates | Blocks LIVE |
| PRE-04 — fee policy/legal authorization | Partial: $150/timing; per-lease/legal open | Email includes only authorized posted fees | Blocks fee-inclusive LIVE notices |
| PRE-05 — reconciliation procedure | Implemented; formal sign-off pending | Overdue email depends on READY | Blocks LIVE overdue |
| PRE-06 — sender identity/account | **Open** | Required for any real send | Blocks TEST and LIVE |
| PRE-07 — Twilio/consent | Open | No SMS path | Blocks SMS only |
| PRE-08 — timezone/sending window | **Open** | LIVE window required | Blocks LIVE scheduling |
| PRE-09 — templates/test destinations/retry policy | **Open** | Required for any real send | Blocks TEST and LIVE |
| PRE-10 — backup folder | Implementation present; not configured | A disposable workbook test needs a recoverable backup | Non-blocking for code; required for live operations |
| D2 — no $150 policy in DEV | Open from INC-04 | INC-07 does not create/post a fee | Blocks production fee posting |
| Workspace/quota decision | **Open** | Consumer 100/day is marginal at 50 tenants | Blocks a reliable LIVE pilot |
| Owner authorization for test sends | **Not granted** | Required before any MailApp call | Blocks TEST |
| GCP/OAuth trigger invocation | **Blocked** per INC-06 | Required for a production schedule | Blocks LIVE scheduling |
| Legal/consent review | **Open** | Email content/opt-out/courtesy-notice wording | Blocks LIVE |

### 16.1 What can be implemented without new external approval

- All pure modules and automated tests with a fake MailApp adapter.
- Mode/settings validation, contact validation, template checks, planner, dispatcher, state-machine recovery, retry/resolve flows, UI, docs.
- Static boundary tests and the full local gate.
- A disposable DEV deployment of the code, as long as no real email is sent and no trigger is installed.

### 16.2 What requires explicit authorization

- Adding `script.send_mail` and reauthorizing the owner account (owner action).
- Any TEST-mode email, including to the owner.
- Any LIVE-mode email, any real tenant recipient, any production deployment.
- Installing a production trigger or schedule.
- Configuring real sender/test/alert addresses or real tenant contacts.

No approval in this plan is implied by the INC-06 acceptance or by the repository merge. Each requires a fresh owner decision.

---

## 17. Risk assessment

| ID | Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| R-01 | Duplicate email after a crash | Medium | High | Reserve before submit; `SUBMITTING`; no auto-retry; sweep to `UNKNOWN_REVIEW` | Low; manual resolution |
| R-02 | Stale amount after a payment/hold change | Medium | High | Fresh snapshot; pre-send READY/revision/hold guard; payload digest; retry drift refusal | Low–Medium; direct Sheet edits remain a governance risk |
| R-03 | Quota exhaustion mid-batch | Medium | Medium | Whole-batch preflight; no partial batch; stop before reservation; alert | Medium on consumer; low on Workspace |
| R-04 | Execution timeout with an in-flight send | Low | High | 4-minute cutoff; no reservation near the limit; sweep | Low |
| R-05 | Test email reaches a tenant | Low | Critical | DEV/TEST only; allowlist; tenant-overlap rejection; TEST envelope; no `SendLog` | Low |
| R-06 | Production flag enabled accidentally | Low | Critical | Mode matrix; two live keys; kill switch; DISABLED default; tests | Low |
| R-07 | `MailApp` scope broadens beyond expectation | Low | High | Only `script.send_mail`; no Gmail/URL Fetch; static test | Low |
| R-08 | Header injection via tenant name/address | Low | High | Strict validation; CR/LF rejection; plain text; no display-name parsing | Low |
| R-09 | Raw PII in logs/alerts | Medium | High | Masking; digest; redaction; no body at rest; security scan | Low |
| R-10 | Duplicate `SendLog` rows block a send | Low | Medium | Never write eligibility rows; duplicate conflict fails closed; test | Low |
| R-11 | MailApp acceptance mistaken for delivery | High | Medium | UI/report wording `ACCEPTED_BY_GOOGLE`; no delivery claim | Medium; inherent |
| R-12 | No bounce/complaint feedback | High | Medium | Manual process; suppression guidance; future provider | Medium; inherent |
| R-13 | Consumer quota insufficient at 50 tenants | Medium | High | Workspace recommendation; cap; no partial batch | Medium if consumer |
| R-14 | Configuration drift between Script Properties and Settings | Low | High | Both read; conflict fails closed; tests | Low |
| R-15 | Owner edits workbook during a run | Medium | Medium | Freshness budget; READY invalidation; pre-send guard; runbook | Medium; operational |
| R-16 | Trigger invocation remains blocked | High | Medium | Documented prerequisite; no workaround; TEST mode does not need a trigger | Medium; scheduling blocked |
| R-17 | Template copy/consent not legally reviewed | Medium | High | PRE-09 + legal review; courtesy-notice wording; no statutory claim | Medium until approved |
| R-18 | Alert email consumes the last quota | Low | Medium | Reserve; aggregated alerts; UI fallback | Low |
| R-19 | `runNotificationDryRun`/preview accidentally sends | Low | Critical | Preview path has no adapter access; static/test boundary | Low |
| R-20 | Kill switch not reachable during an incident | Low | High | Documented Script Property; UI banner; owner runbook | Low |

---

## 18. Unresolved policy decisions

These continue the INC-06 PD numbering. Each needs an owner decision before the corresponding implementation step. Recommended defaults are listed for explicit approval.

| ID | Decision | Why it matters | Recommended default | Needed by |
|---|---|---|---|---|
| PD-18 | `MailApp` or `GmailApp` for the first delivery path? | Scope, alias and mailbox access differ materially | `MailApp`; no alias; plain text | Step 1 |
| PD-19 | What is the authoritative live-email enable mechanism? | Today every live flag is rejected; INC-07 must introduce a controlled gate without weakening SMS/fee safety | `EMAIL_SEND_MODE` (`DISABLED`/`TEST`/`LIVE`) plus flag consistency and a kill switch; LIVE only PROD | Step 1 |
| PD-20 | Where is TEST evidence stored? | A new tab is a schema migration; `AuditLog` has cell limits | No schema change: `AuditLog` + `RunLog` `TEST_SEND`; defer a test tab | Step 9 |
| PD-21 | How are retries recorded for one event key? | A second row would trigger the duplicate-key conflict | One `SendLog` row per key; `FAILED → RESERVED` with audit history; no attempt-count column | Step 5 |
| PD-22 | What is the stale `RESERVED`/`SUBMITTING` policy? | A crashed run must not block an event forever, but auto-retry risks duplicates | Stale `RESERVED → FAILED` (no submission recorded); stale `SUBMITTING → UNKNOWN_REVIEW`; 15-minute threshold; no auto-retry | Step 5 |
| PD-23 | May a quota-limited run send a partial batch? | The PRD forbids an uncontrolled partial batch | No; whole-batch preflight; send nothing on insufficiency; alert | Step 6 |
| PD-24 | What happens to events not attempted because of the time budget? | The PRD forbids silent late sends | Same-date re-run may process only never-attempted events; no next-day automatic backfill; report `MISSED` | Step 7 |
| PD-25 | Is a separate email suppression list required, or is `email_allowed` enough? | Bounces/complaints need somewhere to live; a new tab is a schema change | Use `email_allowed=false` + audit reason + manual bounce process for MVP; defer a suppression tab | Step 2 |
| PD-26 | Plain text or HTML email? | HTML needs escaping, a second template field and approval | Plain text only; no HTML/attachments/inline images | Step 3 |
| PD-27 | Where do sender name/reply-to live? | Script Properties vs Sheet editability | Script Properties; PRE-06 approval recorded; no alias | Step 1 |
| PD-28 | Should owner alerts consume email quota and how many? | Alerts can exhaust the last recipients | Aggregated alerts; reserve 2; UI/audit fallback | Step 8 |
| PD-29 | Does TEST mode include a representative plan dispatch or only one-off template sends? | A full plan sends many emails; one-off does not exercise the planner | Both, capped at 3 representative sends, DEV only, owner-triggered | Step 9 |
| PD-30 | May TEST mode run on a schedule? | Scheduled test sends could surprise the owner and consume quota | No; TEST is owner-triggered only; the trigger stays dry-run | Step 9 |
| PD-31 | What does `ACCEPTED` mean in the UI/report? | Users may read it as delivered | Display `Accepted by Google — delivery not confirmed`; never claim inbox delivery | Step 9 |
| PD-32 | Is a first-live-cycle pilot allowlist required? | A 50-tenant first live run is riskier than a 3-tenant pilot | `EMAIL_PILOT_TENANT_IDS` (max 5), empty only after owner approval | Step 10 |
| PD-33 | Is a same-date batch-completion RPC allowed? | A partial run otherwise leaves tenants unnotified | No batch-completion RPC; individual retry/resolve only; full late send is out of scope | Step 7 |
| PD-34 | What is the consumer-vs-Workspace decision? | 100/day is marginal for 50 tenants plus alerts/tests | Require Workspace for LIVE unless the owner explicitly accepts consumer limits and caps | Step 0 |
| PD-35 | How long are `SendLog`/`RunLog`/`AuditLog` retained? | Operational and privacy policy | Owner-defined; no deletion in INC-07; document before LIVE | Step 12 |

If a decision is unresolved when its step begins, stop and record it rather than implementing an assumption.

---

## 19. Approval checklist

- [ ] Plan reviewed against the PRD, architecture, implementation backlog, INC-06 plan/report and readiness checklist.
- [ ] Owner selects `MailApp` and accepts that `ACCEPTED` is not delivery (PD-18, PD-31).
- [ ] Owner approves the mode/kill-switch design and the exact accepted flag combinations (PD-19).
- [ ] Owner approves the no-schema-change decision and the `AuditLog` test/attempt evidence (PD-20, PD-21).
- [ ] Owner approves the stale-state, quota, time-budget and no-late-send policies (PD-22–PD-24, PD-33).
- [ ] Owner approves plain-text email, the TEST envelope and the sender-identity rules (PD-26, PD-27).
- [ ] Owner approves the TEST plan, recipient allowlist and the prohibition on scheduled tests (PD-29, PD-30).
- [ ] Owner decides the Workspace/quota and first-live-pilot approach (PD-32, PD-34).
- [ ] Owner confirms PRE-06, PRE-09, PRE-08, PRE-05 sign-off and PRE-02/03 data are still open and not implied by this plan.
- [ ] Owner confirms no real email, test email, trigger, LIVE flag or production deployment is authorized by approving this plan.
- [ ] Implementation is authorized only after this checklist is complete and a separate TEST-send authorization is recorded.

---

## 20. Readiness assessment

### 20.1 Ready today

- **Decision logic:** the 300-decision engine, event keys, templates, amount snapshots, holds, readiness gate and dry-run evidence are implemented, oracle-verified and accepted.
- **State machine:** `RESERVED/SUBMITTING/ACCEPTED/FAILED/UNKNOWN_REVIEW` primitives, duplicate classification and locked reservation/finalization exist and are tested.
- **Schema:** `SendLog`, `RunLog`, `AuditLog`, `Templates`, `Tenants`, `Reconciliation`, `Holds` already carry the needed fields; no migration is required for the planned design.
- **Scheduling control:** the private, owner-gated installer is implemented and tested; no trigger is installed.
- **Test harness:** 424 Node + 15 Python tests, fixture oracle, balance oracle, security scan and static boundaries are in place.
- **Safety posture:** owner-only access, narrow scopes, redaction helpers and fail-closed flags are established.

### 20.2 Gaps INC-07 must close

1. MailApp adapter and the `script.send_mail` scope/reauthorization path.
2. Email mode/kill-switch configuration that composes with the INC-06 fail-closed validator.
3. Trigger-safe gate split so the scheduled path can reserve/finalize without weakening `requireOwner_`.
4. Whole-batch quota preflight, time budget and no-partial-batch behavior.
5. Stale-attempt recovery, owner-only retry and unknown-outcome resolution.
6. TEST namespace, allowlist and representative test dispatch.
7. Aggregated redacted owner alerts and the delivery/exception UI.
8. Tests for every invariant, plus docs and the implementation report.

### 20.3 External blockers

- **PRE-06** sender identity/account approval — blocks any real send.
- **PRE-09** approved copy, test destinations and retry/escalation policy — blocks any real send.
- **PRE-08** timezone/sending window — blocks LIVE scheduling.
- **PRE-05** formal reconciliation sign-off — blocks LIVE overdue.
- **PRE-02/03** real roster and signed lease terms — block real recipients.
- **Workspace/quota decision** — consumer 100/day is marginal at 50 tenants.
- **Owner authorization for a named TEST send** — not granted by this plan.
- **GCP/OAuth trigger invocation** — still blocked per INC-06; no production schedule.
- **Legal/consent review** — email copy, opt-out and courtesy-notice wording.

### 20.4 Recommendation

**Planning readiness: complete.** The design reuses the accepted engine, requires no schema migration, and isolates TEST from production keys. **Implementation readiness: conditional.** Do not implement until the owner resolves PD-18 through PD-35 and confirms that implementation may proceed in `DISABLED`/`TEST` code-only form. Do not send any email, enable LIVE, install a trigger or deploy to PROD under this plan.

**Suggested next action:** owner reviews §18 and §19, records decisions, then authorizes Step 1 (configuration/mode validator) and the code-only tests through Step 12. A separate, explicit authorization is required for Step 13 (DEV TEST-mode delivery).

---

## 21. References

- [`01-PRD.md`](01-PRD.md) — FR-13–FR-16, §6.3–6.5, §8, §10 AT-10/12/15.
- [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md) — notification engine, event keys, state model, adapters, scheduler.
- [`03-IMPLEMENTATION-PLAN.md`](03-IMPLEMENTATION-PLAN.md) — INC-07 definition, PRE-06/PRE-09, release gates.
- [`INC-06-PLAN.md`](INC-06-PLAN.md) and [`INC-06-REPORT.md`](INC-06-REPORT.md) — accepted decision engine, policy amendments, evidence, trigger blocker.
- [`READINESS-CHECKLIST.md`](READINESS-CHECKLIST.md) — PRE-01–PRE-10, D2, PD-15.
- [`CONFIGURATION.md`](CONFIGURATION.md) — Script Properties, flag policy, secret inventory.
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — owner-only deployment, scope and access checks.
- Google Apps Script `MailApp`: https://developers.google.com/apps-script/reference/mail/mail-app
- Google Apps Script `GmailApp`: https://developers.google.com/apps-script/reference/gmail/gmail-app
- Google Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas
- Google Apps Script web apps: https://developers.google.com/apps-script/guides/web
