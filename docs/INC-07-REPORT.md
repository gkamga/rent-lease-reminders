# INC-07 Implementation Report — Email Notifications (code and tests only)

**Product:** Rent & Lease Reminder Manager  
**Increment:** INC-07 — Email sender, alerts and error handling  
**Baseline:** `main` at `4397ff3` (INC-00 through INC-06 technically accepted)  
**Status:** **Implemented, committed and isolated-live verified read-only.** No TEST or LIVE delivery was activated.  
**Authorization:** Owner authorization dated 2026-11-22 approving PD-18 through PD-35 with the PD-23 (whole-batch quota) and PD-34 (account capacity) amendments, plus the 2026-11-22 authorization for version control and isolated read-only live verification. **No `MailApp.sendEmail()` call, TEST/LIVE activation, trigger installation, real transmission or merge was authorized.**  
**Commit:** `02f7c63` on the INC-07 feature branch, pushed to `origin`; based on `4397ff3`.  
**Date:** Implementation 2026-11-22; commit and isolated live verification 2026-11-23  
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
- No DEV, PROD or production deployment. A temporary versioned deployment existed only in the isolated sandbox for read-only verification and was deleted; its `/exec` now returns 404.
- No workbook migration, financial mutation, SMS path or provider credential.
- No TEST email, real tenant recipient or production message has been transmitted.
- No `script.send_mail` reauthorization has been granted; the provider quota read still fails closed.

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
| Commit gate | `npm run check` re-run on a clean tree before commit: 514 Node + 15 Python pass, data validation passes, security scan passes (124 files). Commit `02f7c63`; no credentials or real tenant data staged. |
| Isolated live verification | **PASS (read-only/fail-closed only).** Deployed source 29/29 byte-identical; default `DISABLED`; mode matrix, kill switch, allowlist and tenant-overlap refusals verified; 300/300 decisions unchanged; all 15 workbook tabs identical; no send path reached. See §9. |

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

The implementation is committed and the isolated read-only live gate has passed. **The stop point is immediately before `MailApp.sendEmail()`.** No real TEST email may be transmitted, and no LIVE configuration, trigger or deployment may be activated, without a separate explicit owner authorization that names the recipients, notice types, maximum message count and time window.

Suggested next action: review §9 and §10, then decide whether to authorize the `script.send_mail` reauthorization and a named DEV TEST-mode exercise (ELIVE-01–ELIVE-12). INC-07 must not be merged and INC-08 must not begin without explicit approval.

## 9. Isolated live verification (Phase 2)

### 9.1 Environment and method

Verification used a **separate, owner-only Apps Script sandbox** and its disposable synthetic workbook — not the accepted DEV project or workbook. The sandbox source was replaced with the committed branch, and a temporary versioned owner-only web-app deployment was created and driven with the owner's bearer token from headless Chrome through `google.script.run`.

The workbook was reset to the canonical synthetic baseline through the application's own `importData` RPC (15 canonical fixture tabs, `COMMITTED`, 0 errors). Before property scenarios, the baseline was: 50 tenants, 51 leases, 210 charges, 184 payments, 184 allocations, 4 reconciliation rows, 2 holds, 3 fee policies, 6 templates, 6 `SendLog` rows, 3 `RunLog` rows and 197 `AuditLog` rows.

A temporary, uncommitted sandbox helper was used only to read/set/delete Script Properties while exercising fail-closed configurations. Each helper still required the active **and** effective user to equal `ADMIN_EMAIL`; it skipped flag validation only so a deliberately invalid configuration could be restored. The helper file was removed and the sandbox source restored to the committed branch before the final source comparison.

### 9.2 Deployed source and manifest

| Check | Result |
|---|---|
| Versioned deployment source | **29/29 committed files byte-identical; 0 missing; 0 extra.** The Apps Script API file names omit `.gs`/`.html`, and the content was compared after normalising those names. |
| Restored HEAD source after helper removal | **29/29 byte-identical; 0 missing; 0 extra.** |
| OAuth scopes | Exactly `userinfo.email`, `spreadsheets`, `drive.file`, `script.locale`, `script.scriptapp`, `script.send_mail`. No Gmail, URL Fetch, Drive-wide or API-execution scope. |
| Manifest web-app settings | `access=MYSELF`; no `executionApi`. |
| Anonymous access | Versioned `/exec` without credentials returned **302** to Google sign-in. |
| Private RPC surface | `submitEmail_`, `runEmailDispatchForDate_`, `dailyDispatcher_`, `reserveNotificationEventInternal_`, `emailTestConfigOrRefusal_` and the temporary helper returned **“RPC method not found.”** Only the owner-gated public RPCs are exposed; each calls `requireOwner_` before configuration or workbook access. |

### 9.3 Safety checks

| Requirement | Live result |
|---|---|
| Default mode is `DISABLED` | `getHealth` returned `deliveryMode=DISABLED`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`; `getEmailDeliveryStatus` returned `configuration_ok=true`, `kill_switch=false`, no TEST/LIVE controls active. |
| Unsafe flag combinations fail closed | `EMAIL_SEND_MODE=TEST` with `EMAIL_ENABLED=false`; TEST with `LIVE_SEND_ENABLED=true`; TEST with `SMS_ENABLED=true`; and an invalid mode all failed with **`Application configuration is unavailable.`** before any workbook read or provider call. |
| DEV cannot enter LIVE | LIVE flags with `APP_ENV=DEV` failed with **`LIVE email is permitted only in PROD.`** |
| PROD cannot enter TEST | TEST flags with `APP_ENV=PROD` failed with **`TEST email is permitted only in DEV.`** |
| Kill switch prevents sending | With a valid DEV TEST configuration and `EMAIL_KILL_SWITCH=true`, status reported `BLOCKED_KILL_SWITCH`; `sendTestEmail` and `runTestEmailDispatch` both returned `BLOCKED_KILL_SWITCH`. No `TEST_SEND` run row, no `TEST_EMAIL_*` audit row and no `SendLog` row was written. |
| Only allowlisted recipients qualify for TEST | With one allowlisted tester, `previewEmailDispatch` planned 43 email events and **every item was redirected to the masked allowlist address**; `is_test=true` for every item; the raw tenant address did not appear in the response. |
| TEST cannot use a tenant address | Setting `EMAIL_TEST_RECIPIENTS` to a real synthetic tenant address was refused with **`EMAIL_TEST_RECIPIENT_IS_TENANT`**; no send occurred. |
| TEST cannot consume production event keys | TEST previews are read-only: `SendLog` stayed at 6 rows, no `TEST_SEND` run row and no `TEST_EMAIL_*` audit row was created. A real TEST send was **not** executed, so the live send path was not exercised. |
| No public RPC bypasses owner authorization | Anonymous `/exec` is denied; private helpers are not callable; every public email RPC calls `requireOwner_` before any read or provider access. A second-account negative test was not possible in the owner-only sandbox and remains a code/automated-test result. |

### 9.4 Decision and financial invariants

| Check | Result |
|---|---|
| Notification decisions | **300 expected / 300 actual, 0 mismatches** against `ExpectedNotifications.csv` for `2026-11-20`, `2026-11-25` and `2026-12-06`, comparing notice type, tenant, lease, channel, `should_send`, reason code, reference/period and amount. |
| Workflow coverage | The three previews returned 100 decisions each for `LEASE_RENEWAL`, `UPCOMING_RENT` and `OVERDUE_RENT`. |
| Financial and operational tabs | **All 15 tabs identical before and after** the read-only checks: `Charges` 210, `Payments` 184, `Allocations` 184, `Reconciliation` 4, `Holds` 2, `FeePolicies` 3, `Tenants` 50, `Leases` 51, `SendLog` 6, `RunLog` 3, `AuditLog` 197, `Templates` 6, `Settings` 21, `Properties` 12, `Landlords` 1. |
| No email transmitted | No `MailApp.sendEmail()` call was made. No `TEST_EMAIL_SENT`/`TEST_EMAIL_FAILED` audit row and no `TEST_SEND` run row exists. `SendLog` remained 6 rows. |
| Provider quota | `MailApp.getRemainingDailyQuota()` returned unavailable (`ok=false`, `remaining=null`) in every TEST configuration. The manifest requests `script.send_mail`, but the owner has not reauthorized the project for it. A send would therefore fail closed at quota preflight even if the other TEST gates were opened. |

### 9.5 Cleanup and isolation

- The temporary versioned sandbox deployment was deleted through the Apps Script API; its `/exec` now returns **404**. Only the pre-existing owner-only HEAD deployment remains.
- The temporary property helper was removed and the sandbox source restored to the committed branch (29/29 files, 0 mismatches).
- Script Properties were restored exactly to their pre-verification values; the diff check returned no differences.
- The sandbox workbook's Settings tab was restored from the baseline fixture; all 15 tabs are identical to the pre-check baseline.
- The accepted DEV project and workbook were **not** modified. Every push, deployment and RPC in this phase targeted the sandbox. The DEV project's last update predates this verification and its existing deployments (HEAD, v9, v10) are unchanged.
- The sandbox project and workbook remain for owner-UI cleanup; their identifiers are retained outside Git with the sanitized evidence. They contain synthetic data only.

### 9.6 Limitations of the live gate

1. **No TEST or LIVE send was executed.** The live evidence covers the read-only, configuration-refusal and kill-switch paths. The actual adapter call, acceptance handling, `ACCEPTED` finalization, owner alert and retry/resolve paths remain covered by automated tests only.
2. No second Google account was available, so non-owner denial is proven by the owner gate, the anonymous `/exec` denial and automated tests rather than a live second-account call.
3. `PROD`/`DISABLED` and `LIVE` dispatch were not exercised beyond the mode-matrix refusals.
4. No trigger, schedule, Workspace quota or real tenant recipient was involved.
5. `SCRIPT.send_mail` consent was not granted; the provider quota read failing closed confirms the send dependency is not yet authorized.

## 10. Exact remaining TEST prerequisites

A real TEST send remains blocked until every item below is satisfied and separately authorized.

1. **Owner reauthorization of `script.send_mail`.** Reauthorize the sandbox or DEV project in a real browser and confirm the consent screen. `getRemainingDailyQuota()` must return a number rather than `EMAIL_QUOTA_UNAVAILABLE`.
2. **PRE-06 sender approval.** Approve the owner Google account, display name (`EMAIL_FROM_NAME`) and monitored reply-to (`EMAIL_REPLY_TO`).
3. **PRE-09 copy and destinations.** Approve non-fixture email copy for each notice type, the exact test destinations and the retry/escalation policy. LIVE rejects `TEST`, `FIXTURE`, `FICTIONAL` and `FOR TESTING ONLY` copy; TEST accepts the approved copy under the TEST envelope.
4. **Named TEST authorization.** A separate owner authorization naming the tester address(es), notice types, maximum number of messages and time window. This report does not grant it.
5. **Mode and flags.** Set `APP_ENV=DEV`, `EMAIL_SEND_MODE=TEST`, `EMAIL_ENABLED=true`, `LIVE_SEND_ENABLED=false`, `DRY_RUN_DEFAULT=true`, `SMS_ENABLED=false`, `FEE_AUTO_POST_ENABLED=false`, `EMAIL_KILL_SWITCH=false`, `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `EMAIL_ALERT_RECIPIENT` and 1–3 `EMAIL_TEST_RECIPIENTS`.
6. **Align the Settings tab and Script Properties.** Live verification found that the fixture `Settings` tab can disagree with Script Properties; disagreement is refused as `EMAIL_CONFIG_CONFLICT`. Both sources must carry the same `EMAIL_ENABLED`, `LIVE_SEND_ENABLED`, `DRY_RUN_DEFAULT`, `SMS_ENABLED` and `FEE_AUTO_POST_ENABLED` values.
7. **Recipient isolation.** Every TEST recipient must pass strict address validation, must not match any tenant email and must not be a tenant address; the code refuses with `EMAIL_TEST_RECIPIENT_IS_TENANT`.
8. **Disposable workbook.** Use the isolated or a disposable synthetic workbook, keep the accepted DEV workbook out of the exercise, and verify after each test that `SendLog` and every financial tab are unchanged.
9. **Quota and caps.** Keep at least the alert reserve available; `EMAIL_TEST_MAX_PER_DAY` remains 1–5 and the batch remains owner-triggered only. The scheduled trigger stays dry-run; no trigger is installed.
10. **No LIVE.** `LIVE_SEND_ENABLED` stays false, `EMAIL_SEND_MODE` never becomes `LIVE` in DEV, `SMS_ENABLED` stays false, and no production deployment or trigger is created.
11. **Post-test evidence.** Record which message arrived, sender display name, reply-to, TEST envelope, masked tester, template id/version, payload digest and quota change; then remove the test properties if TEST is no longer authorized.

Even after TEST passes, LIVE remains blocked by PRE-02/03/05/08/09, the legal/consent review, the Workspace/quota decision and a separate LIVE authorization and deployment approval.
