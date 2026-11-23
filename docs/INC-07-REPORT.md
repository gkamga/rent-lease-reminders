# INC-07 Implementation Report — Email Notifications (code and tests only)

**Product:** Rent & Lease Reminder Manager  
**Increment:** INC-07 — Email sender, alerts and error handling  
**Baseline:** `main` at `4397ff3` (INC-00 through INC-06 technically accepted)  
**Authorization:** Owner authorization dated 2026-11-22 approving PD-18 through PD-35 with the PD-23 (whole-batch quota) and PD-34 (account capacity) amendments. Implementation and automated testing were authorized; **no `MailApp.sendEmail()` call, TEST/LIVE activation, trigger installation, deployment or real transmission was authorized.**  
**Date:** 2026-11-22  
**Audience:** Landlord/owner, developer, QA/reviewer

## 1. Outcome

INC-07 is implemented in source and covered by automated tests. The implementation stops at the local verification and read-only live acceptance gate defined in the plan.

**What exists now**

- A mode-gated email configuration layer (`DISABLED` / `TEST` / `LIVE`) with the exact PD-19 flag matrix and an immediately effective kill switch.
- A single MailApp adapter confined to one module; one strict plain-text recipient per call; no CC/BCC, attachments, HTML, retry loop or mailbox scope.
- Strict contact validation, consent/`email_allowed` suppression, reserved-test-domain rejection in LIVE and TEST-recipient isolation from tenant contacts.
- Approved-template selection and LIVE test-copy rejection, plus the TEST envelope.
- A pure planner with deterministic ordering, batch cap, pilot restriction and whole-batch quota disposition.
- A dispatcher with a run marker, stale-attempt recovery, pre-send revalidation, locked reservation/submission/finalization, run finalization and aggregated redacted alerts.
- Owner-only RPCs for delivery status, email plan preview, one-off/representative TEST sends, one-event retry and unknown-outcome resolution.
- A Notifications delivery panel with mode badge, kill-switch banner, quota, exceptions, masked recipients and confirmation-gated actions.
- `script.send_mail` added to the manifest as the only new scope.

**What does not exist**

- No `MailApp.sendEmail()` call has been made.
- No TEST or LIVE Script Property is active; the committed examples remain `EMAIL_SEND_MODE=DISABLED`.
- No `script.send_mail` consent/reauthorization has been performed.
- No trigger is installed; `EMAIL_KILL_SWITCH=false` and the production scheduler remains disabled.
- No deployment, workbook migration, financial mutation, SMS path or provider credential.
- No TEST email, real tenant recipient or production message has been transmitted.

## 2. Authorization safeguards honored

| Owner safeguard | Implementation evidence |
|---|---|
| Preserve the exact PD-19 mode and flag matrix | `EmailSettings.gs` enforces every mode × environment cell and exact flag consistency; `Config.gs` preserves the INC-06 rejections when the mode is absent/`DISABLED`. Tests `email-settings.test.mjs`. |
| Whole-batch quota preflight; send nothing if insufficient | `applyEmailQuotaPreflight_` runs before any reservation; `BLOCKED_QUOTA` records and alerts. Dispatcher and failure tests. |
| No claim of atomic delivery; stop on post-send failure; no automatic retry of ambiguous outcomes | Reserve → `SUBMITTING` → submit → finalize; unknown outcomes become `UNKNOWN_REVIEW`; stale `SUBMITTING` becomes `UNKNOWN_REVIEW`; only explicit owner retry resolves `FAILED`. |
| Kill switch effective immediately before each submission | Config refusal, dispatcher recheck before every reservation/submission, and alert suppression while active. Tests cover mid-run activation. |
| Recheck consent, recipient and eligibility immediately before submission | `validateEmailEventBeforeSend_` re-reads tenant contact/consent, template, prior `SendLog`, decision/amount and (overdue) READY/revision/holds from a fresh snapshot with a 120-second freshness budget. |
| TEST recipients completely separate from tenant contacts and production keys | 1–3 strict allowlist entries, tenant-overlap rejection, TEST envelope, no `SendLog` writes, no canonical event keys. Tests prove `SendLog` is unchanged. |
| Never automatically retry `UNKNOWN_REVIEW` | `evaluateSendStateTransition_` permits only owner-authorized `UNKNOWN_REVIEW → ACCEPTED/FAILED`; the dispatcher never selects a blocking row. |
| Keep the production scheduler disabled | `dailyDispatcher_` remains the only trigger handler; no trigger is installed. TEST/`DISABLED` paths remain dry-run. |
| Preserve the INC-06 decision oracle and financial logic | The 300/300 channel decisions and 194/194 balances remain green; eligibility, reconciliation, fee and ledger logic were not changed. |

## 3. Files

### New source

| File | Responsibility |
|---|---|
| `src/notifications/EmailSettings.gs` | Mode matrix, flag consistency, kill switch, strict address/from-name validation, send window, budgets, pilot ids, preview settings bridge. |
| `src/notifications/EmailAdapter.gs` | The only MailApp reference: payload validation, one submission, error classification, quota read, TEST envelope. |
| `src/notifications/EmailPlanner.gs` | Pure decision → work-item mapping, suppression precedence, TEST redirect, pilot, cap, digest, quota/time helpers. |
| `src/notifications/EmailDispatcher.gs` | Run marker, recovery sweep, pre-send guard, per-event loop, run finalization, owner alerts, LIVE entry point. |
| `src/notifications/EmailTesting.gs` | Owner RPCs: status, preview, TEST send, TEST dispatch, retry, unknown resolution. |

### Extended source

| File | Additive change |
|---|---|
| `src/config/Config.gs` | Accepts the validated TEST/LIVE flag combinations; preserves INC-00 rejections for absent/`DISABLED`. |
| `src/security/Auth.gs` | Unchanged; existing owner and scheduled-owner gates reused. |
| `src/notifications/Idempotency.gs` | Trigger-safe internal reservation/submission/finalization, recovery transitions, redacted row evidence, stale-attempt classification. Existing public behavior preserved. |
| `src/notifications/Dispatcher.gs` | Mode-aware trigger branch; `DISABLED`/`TEST` keep the INC-06 dry run, `LIVE` calls the email dispatcher. |
| `src/notifications/Eligibility.gs` | Preview selects the email-aware settings validator only when a mode is configured; `DISABLED` uses the unchanged baseline validator. No decision-rule change. |
| `src/notifications/Templates.gs` | Email subject/body/placeholder/approval and LIVE test-copy checks; TEST values; rendering unchanged. |
| `src/Code.gs` | Version `0.0.0-inc07`; health reports the derived `deliveryMode`. |
| `src/ui/Index.html` | Delivery panel, mode/kill-switch display, exception list, confirmation-gated TEST/retry/resolve controls; no batch-send control. |
| `src/appsscript.json` | Adds only `https://www.googleapis.com/auth/script.send_mail`. |
| `config/*.script-properties.json.example` | Adds `EMAIL_SEND_MODE=DISABLED` and `EMAIL_KILL_SWITCH=false`; no activation. |
| `package.json` | Version `0.0.0-inc07`. |

### New tests

`tests/email-settings.test.mjs`, `tests/email-contacts.test.mjs`, `tests/email-adapter.test.mjs`, `tests/email-planner.test.mjs`, `tests/email-idempotency.test.mjs`, `tests/email-dispatcher.test.mjs`, `tests/email-failures.test.mjs`, `tests/email-overdue.test.mjs`, `tests/email-templates.test.mjs`, `tests/email-testing.test.mjs`, and `tests/helpers/email-runtime.mjs` (workbook fake plus an opt-in MailApp double). Existing UI, tooling and trigger tests were extended for the new panel, files and scope.

## 4. Verification evidence

| Check | Result |
|---|---|
| `npm run check` | **PASS** |
| Node tests | **514 pass, 0 fail** (424 accepted baseline + 90 INC-07 additions) |
| Python tests | **15 pass** |
| Fixture channel-decision oracle | **300/300 unchanged** |
| Aggregate run rows | **3/3 unchanged** |
| Balance oracle | **194/194 unchanged** |
| Security scan | **PASS** (123 files; protected fixtures unchanged) |
| Synthetic data validation | **PASS** |
| Static provider boundary | MailApp referenced only in `EmailAdapter.gs`; no GmailApp, UrlFetchApp, Twilio or new ScriptApp use |
| Manifest scope list | Accepted scopes plus only `script.send_mail`; `members: []`; `access=MYSELF`; no `executionApi` |

Key behaviour tests include: every mode × environment cell; strict address/header-injection rejection; adapter argument shape and no-lock-during-send; recognized failure vs unknown outcome; duplicate/blocked event keys; stale `RESERVED`/`SUBMITTING` recovery; whole-batch quota refusal and mid-run quota stop; kill switch mid-run (including alert suppression); time budget; pre-send READY/revision/hold/amount/contact/template revalidation; TEST isolation with no `SendLog` writes; retry payload-drift refusal; unknown-outcome evidence requirement; masked/escaped UI evidence; and non-owner denial on every new RPC.

## 5. Defects found and fixed during implementation

| Defect | Fix |
|---|---|
| Cross-realm `Date` checks made the LIVE send-window use the host clock in tests and could misclassify in other runtimes | Replaced `instanceof Date` with a structural date check (`isEmailDateLike_`). |
| A retry revalidation saw its own `FAILED` row and refused as `RETRY_NOT_ELIGIBLE` | Retry revalidates from a snapshot that omits only the owner-authorized row, while still applying READY, holds, fees, amount and contact gates; duplicate-key rows are refused. |
| INC-06 preview rejected every TEST/LIVE configuration | Added an email-aware preview settings bridge; `DISABLED` still uses the unchanged baseline validator. |
| The kill switch could still allow an operational alert | Alert submission now rechecks the kill switch and records `EMAIL_OWNER_ALERT_FAILED` with `BLOCKED_KILL_SWITCH`; no email is sent. |
| An explicitly empty Script Property was treated as absent | Empty flag values are now malformed and fail closed, matching the accepted INC-06 behaviour. |
| Stray or malformed braces could pass email-template validation | Email template validation rejects any brace left after token parsing; INC-06 rendering is unchanged. |
| A lock/write error during reservation, submission transition or finalization could abort the run before evidence and alerting | Reservation and submission-transition errors stop the run as `ABORTED_LOCK_TIMEOUT`; a finalization error after a successful provider call is counted as `UNKNOWN_REVIEW` and the row is left for the recovery sweep. Run finalization and alerting always execute. |
| The kill switch could change in the interval between the pre-send guard and the provider call | A final safety recheck runs immediately before each submission; an active switch or changed mode closes the `SUBMITTING` row as `FAILED` with `BLOCKED_KILL_SWITCH` and sends nothing. |

## 6. Deliberate limitations (unchanged from the approved plan)

- `ACCEPTED` means accepted by Google, not delivered. There is no provider message ID and no bounce/complaint feed; the owner resolves bounces manually via `email_allowed=false`.
- A process kill after submission is recovered as `UNKNOWN_REVIEW`; there is no automatic retry and no "resend anyway" path.
- There is no schema change and no per-attempt table; `AuditLog`/`RunLog` carry attempt and TEST evidence.
- There is no live batch RPC. A LIVE batch runs only from the scheduled trigger.
- TEST sends are owner-triggered only; the trigger remains dry-run in TEST.
- Consumer Gmail remains marginal at 50 tenants. LIVE requires the owner to verify actual capacity and provide an explicit PD-34 decision; an appropriate higher-capacity account is otherwise required.
- No new Cloud project, API execution, Gmail mailbox scope or external provider was added.

## 7. Open gates (unchanged by this implementation)

- **PRE-01** actual source workbook sample — production mapping blocked.
- **PRE-02/PRE-03** real roster/contacts and signed lease terms — block real recipients.
- **PRE-04/D2** per-lease fee authorization and legal review — block fee-inclusive LIVE notices.
- **PRE-05** formal reconciliation sign-off — blocks LIVE overdue.
- **PRE-06** sender identity/account approval — blocks TEST and LIVE.
- **PRE-07** SMS consent/registration — SMS remains disabled.
- **PRE-08** approved time zone/sending window — blocks LIVE scheduling.
- **PRE-09** approved copy, test destinations and retry policy — blocks TEST and LIVE.
- **PRE-10** configured backup folder — required for live operations.
- **Workspace/quota decision (PD-34)** — required for a reliable LIVE pilot; consumer use needs explicit owner approval of demonstrated capacity.
- **Legal/consent review** — required for copy, opt-out and courtesy-notice wording.
- **Owner authorization for named TEST sends** — not granted by this implementation.
- **GCP/OAuth trigger invocation** — still unavailable; no production schedule.
- **Separate LIVE authorization and deployment approval** — not granted.

## 8. Stop point and next action

The implementation stops at the local verification gate and read-only acceptance review. No real TEST email may be transmitted, and no LIVE configuration, trigger or deployment may be activated, without a separate explicit owner authorization that names the recipients, notice types, maximum message count and time window.

Suggested next action: review this report, run `npm run check`, and perform the read-only live acceptance checks in `docs/DEPLOYMENT.md`. Then decide whether to authorize the `script.send_mail` reauthorization and a named DEV TEST-mode exercise (ELIVE-01–ELIVE-12). INC-07 must not be merged and INC-08 must not begin without explicit approval.
