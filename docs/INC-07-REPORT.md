# INC-07 Implementation Report — Email Notifications

**Product:** Rent & Lease Reminder Manager  
**Increment:** INC-07 — Email sender, alerts and error handling  
**Baseline:** `main` at `4397ff3` (INC-00 through INC-06 technically accepted)  
**Status:** **Implemented, isolated-live verified, TEST-delivered once under explicit owner authorization, technically accepted and merged to `main` (2026-11-23).** The sandbox was returned to fail-closed `DISABLED`; no TEST/LIVE configuration or trigger is active. Merge commit `f45cf86` (PR #4); both GitHub `validate` checks passed and `npm run check` passed on the merged result.  
**Authorization:** Owner authorization dated 2026-11-22 approving PD-18 through PD-35 with the PD-23 (whole-batch quota) and PD-34 (account capacity) amendments, plus the 2026-11-22 authorization for version control and isolated read-only live verification. Separately, the owner authorized **one** named TEST exercise on 2026-11-23: one `UPCOMING_RENT` message, one recipient equal to the owner-approved `ADMIN_EMAIL`, the approved template/copy and sender identity, inside the 2026-11-23 12:55–13:15 America/New_York window, in the disposable sandbox only. That authorized message was submitted once and the owner confirmed inbox receipt. On 2026-11-23 the owner separately approved merging PR #4 after the pre-merge gates passed. **No second send, LIVE activation, production trigger or production deployment was authorized.**  
**Commit:** `02f7c63` (implementation) on the INC-07 feature branch, based on `4397ff3`; `cea454d` recorded the implementation and read-only verification; `a185868` recorded the authorized TEST delivery and final acceptance; merge commit `f45cf86` merged PR #4 into `main`; a documentation-only closure commit records this merge record.  
**Date:** Implementation 2026-11-22; commit and isolated read-only verification 2026-11-23; authorized TEST delivery 2026-11-23; merge and closure 2026-11-23  
**Audience:** Landlord/owner, developer, QA/reviewer

## 1. Outcome

INC-07 is implemented in source and covered by automated tests. It passed the local gate, the isolated read-only live gate, and — under a separate named owner authorization — one controlled TEST delivery. The sandbox has been restored to `DISABLED` with the kill switch active.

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
- **One authorized TEST message** submitted once on 2026-11-23 at 12:56:57 ET, accepted by Google, with the owner confirming the message arrived in the intended inbox (see §11).

**What does not exist**

- Exactly one `MailApp.sendEmail()` call has been made — the authorized TEST message in §11. No other provider call, TEST message or retry exists.
- No TEST or LIVE Script Property is active; the sandbox and the committed examples are `EMAIL_SEND_MODE=DISABLED`, and the sandbox kill switch is enabled.
- `script.send_mail` was reauthorized **only** in the disposable sandbox. The accepted DEV project has not been reauthorized.
- No trigger is installed by INC-07; the production scheduler remains disabled.
- No DEV, PROD or production deployment. A temporary versioned deployment existed only in the isolated sandbox for verification and was deleted; its `/exec` now returns 404.
- No workbook migration or financial mutation. The TEST exercise wrote one `RunLog` row and one `AuditLog` row, and left `SendLog` and every financial tab unchanged (§11.4).
- No LIVE email, real tenant recipient or production message has been transmitted.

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
| Security scan | **PASS** (124 files; protected fixtures unchanged) |
| Synthetic data validation | **PASS** |
| Static provider boundary | MailApp referenced only in `EmailAdapter.gs`; no GmailApp, UrlFetchApp, Twilio or new ScriptApp use |
| Manifest scope list | Accepted scopes plus only `script.send_mail`; `members: []`; `access=MYSELF`; no `executionApi` |
| Commit gate | `npm run check` re-run on a clean tree before commit: 514 Node + 15 Python pass, data validation passes, security scan passes (124 files). Commit `02f7c63`; no credentials or real tenant data staged. |
| Isolated live verification | **PASS (read-only/fail-closed only).** Deployed source 29/29 byte-identical; default `DISABLED`; mode matrix, kill switch, allowlist and tenant-overlap refusals verified; 300/300 decisions unchanged; all 15 workbook tabs identical; no send path reached. See §9. |
| Authorized TEST delivery | **PASS.** One `UPCOMING_RENT` message submitted once at 12:56:57 ET on 2026-11-23, `ACCEPTED_BY_GOOGLE`, approved subject/body/digest, one recipient equal to `ADMIN_EMAIL`; owner confirmed the message arrived in the intended inbox. Sandbox restored to `DISABLED`; `RunLog` +1, `AuditLog` +1, `SendLog` and all financial tabs unchanged. See §11. |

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

## 7. Open gates (status after the TEST exercise)

- **PRE-01** actual source workbook sample — production mapping blocked.
- **PRE-02/PRE-03** real roster/contacts and signed lease terms — block real recipients.
- **PRE-04/D2** per-lease fee authorization and legal review — block fee-inclusive LIVE notices.
- **PRE-05** formal reconciliation sign-off — blocks LIVE overdue.
- **PRE-06** sender identity/account approval — the sender display name, reply-to and owner consumer account were approved for the single 2026-11-23 TEST message only. LIVE sender/account capacity approval remains open.
- **PRE-07** SMS consent/registration — SMS remains disabled.
- **PRE-08** approved time zone/sending window — blocks LIVE scheduling.
- **PRE-09** approved copy, test destinations and retry policy — the fixture `TMPL-01` copy and owner recipient were accepted for the single TEST message under the TEST envelope; production copy, LIVE destinations and the retry/escalation policy remain unapproved.
- **PRE-10** configured backup folder — required for live operations.
- **Workspace/quota decision (PD-34)** — required for a reliable LIVE pilot; consumer use needs explicit owner approval of demonstrated capacity.
- **Legal/consent review** — required for copy, opt-out and courtesy-notice wording.
- **Owner authorization for named TEST sends** — granted once for 2026-11-23 and consumed; any further TEST send requires a new explicit authorization.
- **GCP/OAuth trigger invocation** — still unavailable in the web-app grant; no production schedule.
- **Separate LIVE authorization and deployment approval** — not granted.

## 8. Stop point and next action

The authorized TEST exercise is complete, and the sandbox has been returned to `DISABLED` with the kill switch active. **The stop point remains immediately before any LIVE configuration, production trigger or second delivery.** INC-07 has since been technically accepted and merged to `main` after explicit owner approval (merge commit `f45cf86`); see §12. The one-message TEST authorization was consumed; no further TEST or LIVE email, trigger or deployment may be activated without a new explicit owner authorization that names the recipients, notice types, maximum message count and time window. INC-08 must not begin without separate owner approval.

Suggested next action: none is required for INC-07. Any further TEST exercise, LIVE pilot or scheduler installation requires separate authorization.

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
| TEST cannot consume production event keys | TEST previews are read-only: `SendLog` stayed at 6 rows, no `TEST_SEND` run row and no `TEST_EMAIL_*` audit row was created. A real TEST send was **not** executed during Phase 2, so the live send path was not exercised then; Phase 3 (§11) exercised it once and still wrote no `SendLog` row. |
| No public RPC bypasses owner authorization | Anonymous `/exec` is denied; private helpers are not callable; every public email RPC calls `requireOwner_` before any read or provider access. A second-account negative test was not possible in the owner-only sandbox and remains a code/automated-test result. |

### 9.4 Decision and financial invariants

| Check | Result |
|---|---|
| Notification decisions | **300 expected / 300 actual, 0 mismatches** against `ExpectedNotifications.csv` for `2026-11-20`, `2026-11-25` and `2026-12-06`, comparing notice type, tenant, lease, channel, `should_send`, reason code, reference/period and amount. |
| Workflow coverage | The three previews returned 100 decisions each for `LEASE_RENEWAL`, `UPCOMING_RENT` and `OVERDUE_RENT`. |
| Financial and operational tabs | **All 15 tabs identical before and after** the read-only checks: `Charges` 210, `Payments` 184, `Allocations` 184, `Reconciliation` 4, `Holds` 2, `FeePolicies` 3, `Tenants` 50, `Leases` 51, `SendLog` 6, `RunLog` 3, `AuditLog` 197, `Templates` 6, `Settings` 21, `Properties` 12, `Landlords` 1. |
| No email transmitted (Phase 2 only) | During the read-only Phase 2 checks, no `MailApp.sendEmail()` call was made. No `TEST_EMAIL_SENT`/`TEST_EMAIL_FAILED` audit row and no `TEST_SEND` run row existed at that point. `SendLog` remained 6 rows. **This row is superseded by the separately authorized Phase 3 TEST delivery in §11.** |
| Provider quota | During Phase 2, `MailApp.getRemainingDailyQuota()` returned unavailable (`ok=false`, `remaining=null`) in every TEST configuration because the project had not been reauthorized for `script.send_mail`. The owner reauthorized the **sandbox** project afterwards, and the quota read returned 100 before the authorized Phase 3 TEST send (§11). |

### 9.5 Cleanup and isolation

- The temporary versioned sandbox deployment was deleted through the Apps Script API; its `/exec` now returns **404**. Only the pre-existing owner-only HEAD deployment remains.
- The temporary property helper was removed and the sandbox source restored to the committed branch (29/29 files, 0 mismatches).
- Script Properties were restored exactly to their pre-verification values; the diff check returned no differences.
- The sandbox workbook's Settings tab was restored from the baseline fixture; all 15 tabs are identical to the pre-check baseline.
- The accepted DEV project and workbook were **not** modified. Every push, deployment and RPC in this phase targeted the sandbox. The DEV project's last update predates this verification and its existing deployments (HEAD, v9, v10) are unchanged.
- The sandbox project and workbook remain for owner-UI cleanup; their identifiers are retained outside Git with the sanitized evidence. They contain synthetic data only.

### 9.6 Limitations of the live gate

1. **No TEST or LIVE send was executed during Phase 2.** That read-only gate covered only the configuration-refusal and kill-switch paths. The actual adapter call, acceptance handling, `ACCEPTED` finalization and evidence paths were exercised once during the separately authorized Phase 3 TEST delivery (§11); the retry/resolve paths remain covered by automated tests only.
2. No second Google account was available, so non-owner denial is proven by the owner gate, the anonymous `/exec` denial and automated tests rather than a live second-account call.
3. `PROD`/`DISABLED` and `LIVE` dispatch were not exercised beyond the mode-matrix refusals.
4. No trigger, schedule, Workspace quota or real tenant recipient was involved.
5. `script.send_mail` consent had not been granted at the Phase 2 gate; the provider quota read failing closed confirmed the send dependency was not yet authorized. It was granted for the sandbox before Phase 3 (§11).

## 10. TEST prerequisites and their status after the 2026-11-23 exercise

The authorized exercise satisfied items 1–9 and 11 for that single message; item 10 (no LIVE) remains in force. Any further TEST send requires a new named authorization and re-satisfaction of these conditions.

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

## 11. Authorized TEST delivery (Phase 3) — 2026-11-23

### 11.1 Authorization and method

The owner authorized exactly one TEST email under these terms: notice type `UPCOMING_RENT`; one recipient equal to the owner-approved `ADMIN_EMAIL`; template `TMPL-01` version `1.0-fixture`; the approved subject, body, sender display name and reply-to from the authorization package; maximum one message; window 2026-11-23 12:55–13:15 America/New_York; the disposable owner-only sandbox and its synthetic workbook only; no production trigger; no merge.

The runner (`execute-test-send.mjs`) enforced the window, refused a dirty tree, required the sandbox to start `DISABLED` with the kill switch active, refused if a prior `TEST_SEND` row or `TEST_EMAIL_*` audit existed, staged TEST with the kill switch on, released the kill switch only for the single `sendTestEmail` call, and restored `DISABLED` in `finally`. The send was invoked once; no retry path was called and none exists.

### 11.2 Execution and delivery

| Item | Recorded value |
|---|---|
| Run start / finish | 12:55:01 ET / 12:58:11 ET (2026-11-23) |
| Single submission | 12:56:57.070 ET (`2026-11-23T17:56:57.070Z`) |
| RPC result | `success=true`, `outcome=ACCEPTED_BY_GOOGLE` (accepted by Google; delivery itself is not observable from Apps Script) |
| Recipient | One recipient equal to the approved `ADMIN_EMAIL` (masked in the evidence) |
| Template | `TMPL-01`, `UPCOMING_RENT`, version `1.0-fixture` |
| Subject | `[TEST] Upcoming rent reminder: 2026-12` |
| Body | The approved TEST-envelope body, exactly as staged |
| Payload digest | `172a8470…87bf7` (the full digest is retained in the sanitized evidence outside Git; it matches the approved digest) |
| Owner confirmation | **The owner confirmed the message arrived in the intended inbox.** Delivery to the inbox is owner-attested, not machine-verified. |

The message used the fixture `TMPL-01` copy under the TEST envelope (“This is a TEST TEMPLATE.”). It is not production copy and would be rejected in LIVE.

### 11.3 Final sandbox configuration

After the send, the runner restored the kill switch, `EMAIL_SEND_MODE=DISABLED` and `EMAIL_ENABLED=false`, restored the Settings tab, and removed the temporary verification helper. A **fresh read-only re-check after cleanup** confirmed:

| Check | Result |
|---|---|
| `getHealth` | `deliveryMode=DISABLED`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`, `environment=DEV`, `version=0.0.0-inc07` |
| `getEmailDeliveryStatus` | `mode=DISABLED`, `environment=DEV`, `kill_switch=true`, `configuration_ok=false`, `configuration_reason=BLOCKED_KILL_SWITCH` |
| Send controls | `previewEmailDispatch` refused with `BLOCKED_KILL_SWITCH`; no TEST recipients, sender or reply-to active |
| Quota | Not read in `DISABLED` mode (by design); reported unavailable |
| Exceptions | Only the two pre-existing synthetic `SendLog` exceptions (`FAILED`, `UNKNOWN_REVIEW`) |
| Source | 29/29 committed files byte-identical; no helper or extra file; only the pre-existing owner-only HEAD deployment remains; the temporary versioned deployment was deleted and its `/exec` returns 404 |
| Triggers | No trigger was created by this exercise. The sandbox web-app grant cannot call `ScriptApp.getProjectTriggers()` (no `script.scriptapp` in its grant), and the Apps Script API exposes no trigger-inventory endpoint. The `scheduler_installed=false` status field is a static label, not a live enumeration. INC-06 cleanup on the same sandbox verified three test triggers removed and an empty inventory on 2026-11-22; no trigger has been installed since. **Final trigger inventory confirmation remains an owner-UI check.** |

The TEST-only allowlist and sender/reply-to properties were retained in the sandbox by the restore procedure, but they are inert: the mode is `DISABLED`, `EMAIL_ENABLED=false`, the Settings tab is restored, and no send path is reachable. Removing those properties is optional and would be a separate sandbox mutation.

### 11.4 Workbook evidence

The final workbook was compared with the fully staged pre-send snapshot and with the canonical synthetic baseline. Only the two evidence logs changed:

| Tab | Before | After | Result |
|---|---:|---:|---|
| `RunLog` | 3 | 4 | **+1**, `RUN-20261123-TEST_SEND-TEST`, `job_name=TEST_SEND`, `status=TEST_SEND_COMPLETE`, `eligible_count=1`, `sent_count=1`, `failed_count=0`, `held_count=0`, `scheduled_for=2026-11-23`, `error_summary=test_emails=1` |
| `AuditLog` | 197 | 198 | **+1**, `AUD-00198`, `action=TEST_EMAIL_SENT`, `entity_type=TEST_SEND`, `entity_id=UPCOMING_RENT`, actor `ADMIN_EMAIL`, reason “Test email accepted by the provider”, redacted payload evidence containing the template, masked tester, digest and `outcome=ACCEPTED_BY_GOOGLE` |
| `SendLog` | 6 | 6 | **Unchanged**, row-for-row |
| `Charges` / `Payments` / `Allocations` | 210 / 184 / 184 | 210 / 184 / 184 | **Unchanged** |
| `Reconciliation` / `Holds` / `FeePolicies` | 4 / 2 / 3 | 4 / 2 / 3 | **Unchanged** |
| `Tenants` / `Leases` | 50 / 51 | 50 / 51 | **Unchanged** |
| `Templates` / `Properties` / `Landlords` | 6 / 12 / 1 | 6 / 12 / 1 | **Unchanged** |
| `Settings` | 21 | 21 | **Restored exactly** after the exercise (`EMAIL_ENABLED` returned to `false`) |

No prior log row was modified: all 3 original `RunLog` rows and all 197 original `AuditLog` rows are content-identical, differing at most in JSON key order. No financial record changed.

### 11.5 Evidence-summary artifact (corrected)

The runner's top-level summary reported `new_run_rows=4` and `new_audit_rows=81`. **Those counts are wrong.** The runner computes “new” rows with a `JSON.stringify(preSendTab).includes(JSON.stringify(row))` substring check, and the Sheets export does not guarantee consistent JSON key order between reads. Verified by comparing records by ID with key-sorted serialization:

| Tab | Reported “new” | Correct new | Key-order-only differences | Content changes |
|---|---:|---:|---:|---:|
| `RunLog` | 4 | **1** (`RUN-20261123-TEST_SEND-TEST`) | 3 pre-existing rows (`scheduled_for`/`started_at` order) | 0 |
| `AuditLog` | 81 | **1** (`AUD-00198`) | 80 pre-existing rows | 0 |

The runner's internal `final_workbook` comparison (canonical key order) already reported `run_rows_added=1` and `audit_rows_added=1`. The raw evidence file was preserved unmodified; this section is the authoritative corrected summary. The artifact has no security or delivery implication. A future runner should diff by `run_id`/`audit_id`, not serialized substrings.

### 11.6 Quota observation

`MailApp.getRemainingDailyQuota()` read **100** immediately before the send (both staged and armed) and **98** immediately after. The authorization package expected a one-recipient message to consume one unit. This two-unit decrease is recorded as an **unexplained provider-side observation**, not as proof of a duplicate send:

- The RPC was invoked once; `sendTestEmail` contains exactly one `submitEmail_` call and no loop.
- The adapter submits one `to` address with no CC, BCC, attachments, HTML or retry.
- The workbook recorded exactly one `RunLog` row and one `TEST_EMAIL_SENT` audit row, and `SendLog` was unchanged.
- The owner confirmed the message arrived; no duplicate receipt was reported.

Google quota accounting is not documented at per-call granularity, so the extra decrement is treated as a monitoring item for any future send, not as evidence of a second transmission.

### 11.7 Restrictions honored

- No second email was sent; the one-message authorization was consumed.
- TEST and LIVE messaging are not enabled; the sandbox is `DISABLED` with the kill switch active and the Settings tab restored.
- No production trigger was created, and no production deployment exists.
- At the time of the TEST exercise, INC-07 had not been merged and INC-08 had not been started; INC-07 was later merged under separate owner approval (§12).
- No real tenant data, financial mutation, SMS message or provider credential was involved.

### 11.8 Merge readiness and completion

INC-07 is **technically accepted and merged to `main`**. The implementation, automated gate, isolated read-only verification, and the single authorized TEST delivery all pass; the final sandbox state is fail-closed; documentation and evidence are recorded. The merge was completed after explicit owner approval and did not activate email in the accepted DEV or production environments. Remaining conditions are procedural, not technical: separate authorization before any further TEST send, LIVE configuration, trigger installation or deployment.

## 12. Merge and closure record — 2026-11-23

### 12.1 Pre-merge gates

| Gate | Result |
|---|---|
| Feature HEAD | `a185868` — matched the authorized SHA; local, remote and PR `headRefOid` agreed |
| PR #4 | OPEN, not draft, targeting `main`, `MERGEABLE` / `CLEAN` |
| GitHub CI `validate` ×2 | Both `COMPLETED` / `SUCCESS` (runs 45234964204, 45234997319) |
| Working tree | Clean; exactly the accepted INC-07 commits |
| `origin/main` before merge | `4397ff32` — no drift |
| Unexpected changes | None; diff confined to the INC-07 plan scope |

### 12.2 Merge and post-merge verification

| Item | Recorded value |
|---|---|
| Owner approval | Explicit merge approval given 2026-11-23 before the merge |
| Method | Merge commit via PR #4 (no squash, no rebase) |
| Merge commit | `f45cf861` |
| Merge parents | `4397ff32` (`main`) and `a18586852` (feature HEAD) |
| Merged at | 2026-11-23T18:12:15Z |
| Accepted commits in `main` | `02f7c63`, `cea454d`, `a185868` — all verified ancestors of merged `main` |
| Merged tree | Byte-identical to the feature HEAD tree (same tree object) |
| `npm run check` on merged result | **PASS** — lint, 514 Node + 15 Python tests, synthetic-data validation, security scan (124 files, protected fixtures unchanged) |
| Local / remote `main` | Both `f45cf861` — synchronized |

### 12.3 Preserved closure conditions

- **Quota observation preserved.** The unexplained two-unit `getRemainingDailyQuota()` decrease (100 → 98) around the single authorized send remains recorded in §11.6 as a monitoring item, not as evidence of a duplicate send.
- **Sandbox cleanup preserved.** The sandbox project and workbook remain only for owner-UI cleanup and contain synthetic data only (§10); the temporary deployment stays deleted (`/exec` 404) and the helper stays removed.
- **Production delivery flags remain disabled** in code, committed examples and the sandbox (`EMAIL_SEND_MODE=DISABLED`, `EMAIL_ENABLED=false`, kill switch active). No TEST/LIVE property, trigger or DEV/PROD deployment exists.
- **All PRE gates and production email authorization requirements are preserved**, including PRE-06 (LIVE sender/account), PRE-08 (scheduling window), PRE-09 (production copy/destinations/retry policy), PD-34 (Workspace/quota capacity) and legal/consent review.
- **No production trigger was installed and no further email was sent** as part of this merge and closure.
- **INC-08 was not started.**
