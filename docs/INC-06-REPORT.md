# INC-06 Implementation Report — Scheduled Reminder Decision Engine (Dry Run)

**Baseline:** accepted `main` at `893e905` (INC-00 through INC-05 technically accepted)  
**Branch:** `feature/inc-06-` + `scheduled-reminders-dry-run`  
**Commits:** `1e00bd9` (implementation), `86448fe` (flush-before-release), `16bcd16` (serialized recorded runs), `9f7a9f7` (I6-09 owner-gated installer and tests), plus this report update commit  
**Pull request:** #3 (**merged**; merge commit `e7f8015`, 2026-11-22)  
**Merge test result:** `npm run check` passed on the merged `main` — 424 Node + 15 Python tests, ESLint, independent fixture validation and the security scan.  
**Status:** **TECHNICALLY ACCEPTED AND MERGED TO `main` (merge commit `e7f8015`)** — dry-run engine implemented and isolated-live verified; I6-09 installer implemented and automated-verified; S4 scheduled-trigger invocation verified in the isolated sandbox and cleaned up (2026-11-22)  
**Plan:** [`INC-06-PLAN.md`](INC-06-PLAN.md)  
**Authorization:** owner approved PD-01 through PD-17 on 2026-11-22, with amendments to PD-01, PD-07 and PD-12; independent 300-decision oracle validation and isolated DEV scheduling verification approved; I6-09 remediation (private, owner-gated `ScriptApp.newTrigger` installer) approved and implemented on 2026-11-22. A temporary, uncommitted, strict-owner-gated sandbox verification runner was authorized to install, observe and remove the trigger in the disposable sandbox only, then deleted. Implementation remains authorized in DRY_RUN mode only.  
**Not authorized or performed:** actual email, SMS, provider calls, production scheduling, automatic fee posting, or production deployment.

---

## 1. Outcome

INC-06 builds the deterministic, read-only decision engine that answers, for a property-local date, which upcoming-rent, overdue-rent and lease-renewal notices would be sent, to which tenant/lease and channel, with which amount and rendered message, and with which evidence — without sending anything.

The primary functional gate passed:

| Simulated run date | Workflow | Eligible tenants | Email | SMS | Total | Suppressed rows |
|---|---|---:|---:|---:|---:|---:|
| 2026-11-20 | `LEASE_RENEWAL` | 3 | 3 | 2 | 5 | 95 |
| 2026-11-25 | `UPCOMING_RENT` | 47 | 43 | 42 | 85 | 15 |
| 2026-12-06 | `OVERDUE_RENT` | 32 | 28 | 29 | 57 | 43 |

- **300/300** channel-level decisions match `test-data/csv/ExpectedNotifications.csv` on `should_send`, `reason_code`, `event_key`, `amount_snapshot_cents` and `rent_period_or_lease_end`, both locally and against the isolated live sandbox.
- **3/3** aggregate rows match `test-data/csv/ExpectedRuns.csv`; repeated previews are semantically identical.
- **194/194** expected balances match the live sandbox export using the application's own ledger math.
- `npm run check` exits 0: **424 Node tests + 15 Python tests** (400 at the original INC-06 gate plus 24 I6-09 tests), ESLint, independent fixture validation and the security scan all pass.
- The fixture is read only; no `test-data/` file changed.
- Isolated DEV verification passed **63/63 read-only checks** on a temporary deployment; a separate isolated sandbox then recorded five dry runs, one failed-config run, a two-session concurrency test and 26/26 live UI checks.
- Isolated recording wrote **only `RunLog` and `AuditLog`**. `SendLog` stayed at 6 rows; every financial tab and the 194-balance oracle were unchanged; `sent_count` was 0 in every run.
- A real concurrency defect was found and fixed: two simultaneous recorded runs produced duplicate evidence. `16bcd16` serializes the whole recorded run (snapshot read through flush) under the script lock; the retest produced one `RunLog` row, one `AuditLog` row and an `already_recorded` response for the second caller.
- **S4 verified in the isolated sandbox:** the owner installed the daily scheduler and a sanctioned one-shot through a temporary, strict-owner-gated sandbox runner, then observed a completed time-driven `dailyDispatcher_` execution in the Apps Script Executions UI. The execution recorded `RUN-20261122-NONE-DRY` (`DRY_RUN_NO_WORKFLOW`) plus one redacted audit row; a repeated recorded run returned `already_recorded` and wrote nothing. All test triggers were removed, the temporary runner was deleted, the sandbox source was restored to the committed branch, and the baseline DEV project/workbook were not touched. See §5.4–§5.7.

---

## 2. Approved policy decisions

All PD-01–PD-17 were implemented with the recommended defaults except these owner amendments:

| Decision | Owner amendment | Implementation |
|---|---|---|
| PD-01 | Ordinary upcoming-rent and renewal reminders are **not** automatically suppressed by financial dispute holds. Overdue notices remain subject to the applicable holds and reconciliation gate. | Upcoming/renewal attach the covering hold ids informationally and emit `FINANCIAL_HOLD_NOT_APPLIED_TO_UPCOMING_REMINDER` / `FINANCIAL_HOLD_NOT_APPLIED_TO_RENEWAL_REMINDER`; eligibility is unchanged. Overdue keeps the INC-04 period-level gate and `TENANT_HOLD` per-candidate check. |
| PD-07 | Unreconciled payments must prevent overdue eligibility through the existing period READY requirement. Unreconciled money does not reduce rent balances. | `computeReconciliationBlockers_` remains authoritative: an unreconciled payment allocated to the period blocks the workflow as `PERIOD_REVIEW_REQUIRED`. An unallocated unreconciled payment produces a warning only and changes no amount. |
| PD-12 | A corrected lease-end date may create a new reminder event, but any repeated delivery requires owner review. | A new `LEASE_RENEWAL|<lease>|<new end>|<channel>` key is produced. If a blocking prior send exists for the same lease/channel under a different end date, the decision is `HOLD` with reason `CORRECTED_END_DATE_OWNER_REVIEW`. |

Other implemented defaults: PD-02 whole-period overdue hold block preserved; PD-03 no automatic charge generation; PD-04 `STALE_READINESS` check; PD-05 separate prior balance; PD-06 no invented zero-fee wording; PD-08 consent/contact only; PD-09 template conflict fails closed; PD-10 existing schema only; PD-11 missed dates reported only; PD-13 only `ACTIVE` renewal leases; PD-14 documented count semantics; PD-15 no baseline DEV evidence write; PD-16 per-lease fee authorization only; PD-17 POSTED charge amount with mismatch warning.

---

## 3. Delivered files

### New application modules

| File | Responsibility |
|---|---|
| `src/notifications/Calendar.gs` | Pure date-only upcoming/overdue/renewal arithmetic, month-end/leap clamps, due-workflow detection, time-zone resolution and timestamp comparison. |
| `src/notifications/Settings.gs` | Read-only Settings/Script Property normalization; refuses live-delivery, auto-post, malformed dry-run and unsafe fee-only flags. |
| `src/notifications/Templates.gs` | Fail-closed template selection, allowlisted placeholder rendering, SMS segmentation warning, recipient masking. |
| `src/notifications/Idempotency.gs` | Event keys, SendLog status classification, state machine, deterministic run ids, digest, locked reservation/finalization primitives (never called by a dry run). |
| `src/notifications/Eligibility.gs` | Deterministic per-tenant/lease/channel decision engine, reason taxonomy, readiness gate, stale-readiness check, amount breakdown, template preview. |
| `src/notifications/Dispatcher.gs` | Owner-gated preview/record/schedule RPCs, idempotent `RunLog`/`AuditLog` evidence, redaction, trigger-safe private entry point. |
| `src/notifications/TriggerInstaller.gs` | **I6-09:** the only module permitted to reference `ScriptApp`. Private, strict-owner-gated `installDailyScheduler_()` and `removeDailyScheduler_()`. Installs one daily time-driven trigger for `dailyDispatcher_` at 09:00 `America/New_York`, refuses unapproved environments and unsafe configuration, prevents duplicates, and removes only the application's own handler. Never sends, posts a fee or writes workbook evidence. |

### Modified application files

- `src/security/Auth.gs` — added private `requireScheduledOwner_()` (effective-user gate for a future trigger; never used by web RPCs).
- `src/services/Storage.gs` — `withLock_()` now flushes pending Spreadsheet writes before releasing the lock. Isolated live testing showed that an execution could otherwise release the lock before its append was visible, allowing a competing recorded run to read pre-write state.
- `src/services/Dashboard.gs` — latest-run `mode`, dry-run presentation, notification exceptions (`NOTIFICATION_PREVIEW_DUE`, `NOTIFICATION_MISSED`, `NOTIFICATION_TEMPLATE_MISSING`, `NOTIFICATION_TEMPLATE_CONFLICT`, `NOTIFICATION_DATA_CONFLICT`, `NOTIFICATION_PERIOD_BLOCKED`).
- `src/ui/Index.html` — Notifications page with date/type selection, preview, recorded dry run, summary cards, decision filters, masked recipients, per-decision amount breakdown/template/duplicate/hold details, workflow readiness and a permanent `DRY RUN — NO MESSAGE SENT` badge on the page and every workflow; dashboard latest-run mode display. The page exposes no trigger control.
- `src/appsscript.json` — added only `https://www.googleapis.com/auth/script.scriptapp`, required by `ScriptApp.newTrigger`, `getProjectTriggers` and `deleteTrigger`. No mail, URL Fetch, Drive-wide or API-execution scope was added.
- `src/Code.gs`, `package.json` — version `0.0.0-inc06`.
- `eslint.config.mjs`, `tests/helpers/apps-script.mjs`, `tests/tooling.test.mjs` — new globals/files/push list and the trigger module boundary.

### New tests

- `tests/notification-calendar.test.mjs` — calendar, leap/year-boundary/clamp, DST, time-zone and timestamp matrix.
- `tests/notifications.test.mjs` — 300-decision oracle, per-tenant anchors, upcoming/overdue/renewal edge cases, PD amendments, templates, idempotency/state machine, dry-run evidence, redaction, owner gating, provider absence, lock-before-first-read, and write → flush → release ordering.
- `tests/trigger-installer.test.mjs` — **I6-09:** successful installation, exact handler name, daily cadence and `America/New_York` timezone, duplicate-install prevention, unauthorized install/removal refusal, unapproved-environment refusal, timezone and live-flag configuration conflicts, non-clock handler conflict, safe and repeated removal, unrelated-trigger preservation, creation/inspection/removal failures, private-RPC isolation, no automatic install on load, and the manifest scope allowlist.

### Documentation

- `docs/INC-06-PLAN.md` — approval record and implementation status.
- `docs/INC-06-REPORT.md` — this report.
- `README.md`, `docs/READINESS-CHECKLIST.md`, `docs/CONFIGURATION.md` — status, gates and Settings description.

---

## 4. Acceptance criteria evidence

| ID | Result |
|---|---|
| AC-01 / CAL-01–20 | Pass: 28/29/30/31-day months, leap February, year boundaries, end-of-month clamps, DST local dates, multiple due workflows, invalid dates, missing timezone. |
| AC-02 | Pass: APP_TIME_ZONE → Settings.timezone → script timezone; no valid zone returns `TIME_ZONE_UNAVAILABLE` and no due workflow. |
| AC-03 | Pass: upcoming 47 / 43 / 42 / 85; 15 suppressed. |
| AC-04 | Pass: overdue 32 / 28 / 29 / 57; 43 suppressed. |
| AC-05 | Pass: renewal 3 / 3 / 2 / 5; 95 suppressed. |
| AC-06 | Pass: `OPEN` → `PERIOD_NOT_READY`; stored `READY` with blockers → `PERIOD_REVIEW_REQUIRED`; stale marker → `STALE_READINESS`; zero eligible overdue sends in each case. |
| AC-07 | Pass: period/lease holds are reported with ids; PD-01 keeps upcoming/renewal unsuppressed; cleared and unrelated holds do not suppress. |
| AC-08 | Pass: unreconciled allocated money and proposed fees block overdue; unreconciled money never reduces a balance. |
| AC-09 | Pass: only POSTED, per-lease-authorized fees appear; no fee is generated or posted; `$150` is policy data, not code. |
| AC-10 | Pass: prior-period balances are separate; T-026 and the prior-debt test cannot create a false current-month claim. |
| AC-11 | Pass: email and SMS are independent; `"False"` strings are not consent. |
| AC-12 | Pass: event keys deterministic; repeated preview semantically identical; repeated dry run idempotent; forced run creates a sequence id only; concurrent recorded runs serialize to one evidence pair. |
| AC-13 | Pass: template selection fails closed; unknown/malformed placeholders rejected; no executable text. |
| AC-14 | Pass: previews are JSON-safe, owner-only and write nothing. |
| AC-15 | Pass: `RunLog`/`AuditLog` are accurate, redacted, append-only and idempotent, including under a two-session concurrent retest; raw contacts never appear. |
| AC-16 | Pass: no email, SMS, provider API or fee posting; delivery flags remain disabled and are re-checked from Settings. The only trigger was the isolated sandbox S4 trigger, which produced dry-run evidence only and was removed. |
| AC-17 | Pass: Notifications page and dashboard integration render dry-run status, decisions, counts and exceptions; no send control. |
| AC-18 | Pass: missing/conflicting/malformed data produces explicit reason codes and fail-closed decisions. |
| AC-19 | Pass: all three RPCs reject anonymous, non-owner and effective-only identities. |
| AC-20 | Pass: existing INC-00–INC-05 tests, 194-balance oracle, fixture integrity and security scan remain green. |
| AC-21 | Pass for read-only DEV verification, isolated live recording and sandbox scheduled-trigger verification; see §5. |
| AC-22 | Pass locally: 50 tenants × 3 workflows × 2 channels in one snapshot read; JSON-safe response. |
| AC-23 | This report records branch, commits, PR #3, files, tests, evidence, defects and gates; INC-07 was not started. |
| AC-24 | PRE-01, PRE-04, PRE-05 and D2 remain open and are not silently resolved. |
| AC-25 | PD-01–PD-17 are recorded as approved with the three amendments. |

### Reason-code and anchor checks

The fixture anchors pass locally and live: T-001 overdue `45,000` cents (40,000 rent + 5,000 fee); T-010/T-026 `PAID_CURRENT_RENT` with prior balance separate; T-018 `FEE_ONLY_DISABLED`; T-009 fee balance zero; T-007 SMS `ALREADY_SUBMITTED` while email remains eligible; T-003/T-004 `RENEWAL_CLOSED`; T-006 `NOT_RENEWAL_DATE`; T-015/T-019 email suppressed with SMS eligible; T-016/T-044 SMS suppressed with email eligible; T-048–T-050 `INACTIVE` in all workflows.

### I6-09 automated verification

`tests/trigger-installer.test.mjs` adds 24 tests, all passing:

| Requirement | Test evidence |
|---|---|
| Successful installation | Exactly one trigger; handler `dailyDispatcher_`; `.timeBased().everyDays(1).atHour(9).inTimezone('America/New_York')`; positive result and log entry. |
| Duplicate-install prevention | A second call and a pre-existing daily trigger create no new trigger; `already_installed` is reported. |
| Unauthorized installation refusal | Non-owner active user, non-owner effective user, and effective-owner-only identities all throw `Access denied` before any `ScriptApp` access. |
| Unauthorized removal refusal | The same identities cannot delete a trigger. |
| Configuration conflict refusal | PROD, a different time zone, no usable time zone, every live-delivery Script Property, a live-delivery Settings row, and a non-clock trigger on the app handler all refuse with no trigger created. |
| Correct handler name | The builder receives exactly `dailyDispatcher_`. |
| Correct timezone | The builder receives exactly `America/New_York`; the manifest time zone is also `America/New_York`. |
| Safe removal | Deletes only triggers whose handler is `dailyDispatcher_`; unrelated clock and edit triggers remain. |
| Repeated removal | Second removal returns `removed: 0` and `already_absent: true` without throwing. |
| Unrelated triggers preserved | Install leaves unrelated triggers untouched; removal does not delete them. |
| Trigger-creation failures | A create error throws `Scheduler installation failed`, leaves no partial trigger, and logs the failure. Inspection and deletion failures are also handled. |
| Private RPC isolation | `installDailyScheduler_`, `removeDailyScheduler_` and `dailyDispatcher_` keep the trailing underscore; no public twin or `google.script.run` call exists in server source; the UI never references them; `ScriptApp` appears only in `TriggerInstaller.gs`. |
| No automatic activation | Loading the project and calling `getHealth` touches no trigger; no `onOpen`/`onInstall`/`onEdit` hook exists; deployment and page load cannot install. |
| Scope minimality | The manifest contains exactly `userinfo.email`, `spreadsheets`, `drive.file`, `script.locale` and `script.scriptapp`; `executionApi` is not enabled. |

**Regression:** `npm run check` exits 0 with **424 Node tests + 15 Python tests**, ESLint, synthetic-fixture validation (**300** expected notifications, three aggregate rows, **194** balances) and the security scan (106 files, protected fixtures unchanged). The 300/300 decision oracle and all prior INC-00–INC-05 assertions remain green.

---

## 5. Isolated DEV verification

### 5.1 Read-only DEV verification (63/63)

**Method:** temporary versioned deployment on the existing owner-authorized DEV project, driven with the owner bearer token and headless Chrome (`puppeteer-core`, system Chrome), calling only read-only RPCs.

- Anonymous `/exec` returned HTTP 302 to `accounts.google.com` (LIVE-01).
- `/exec` with the owner token returned 200; health reported `0.0.0-inc06`, `DEV`, dry run, live send/email/SMS disabled (LIVE-02).
- Preview 2026-11-20: 3 / 3 / 2 / 5 (LIVE-03).
- Preview 2026-11-25: 47 / 43 / 42 / 85 (LIVE-04).
- Preview 2026-12-06: 32 / 28 / 29 / 57 (LIVE-05).
- All per-tenant anchors passed (LIVE-06).
- `getNotificationScheduleStatus('2026-12-06')` reported `OVERDUE_RENT` due, `NOT_RECORDED` dry-run evidence, two missed fixture dates and `scheduler_configured: false`.
- `getDashboard('2026-12')` reported stored/effective `READY` and the notification exception surface.
- `exportAllData` row counts for every tab were identical before and after all previews: **no write occurred**.
- Source scan (at that time, before I6-09): no `MailApp`, `GmailApp`, `UrlFetchApp` or `ScriptApp`; no trigger installed (LIVE-09). The I6-09 module now confines `ScriptApp` to `TriggerInstaller.gs` (§5.5). No trigger remains installed in any environment after the S4 cleanup (§5.4–§5.7).
- **Cleanup:** the temporary deployment was deleted; `list-deployments` shows only the pre-existing HEAD and versions 9 and 10; `projects.getContent` shows 17 files and no notification modules.

### 5.2 Isolated live recording

**Environment.** A separate owner-only Apps Script test project (previously authorized for INC-04) with a disposable synthetic workbook. The workbook was reset to the canonical fixture with the application's own `importData` RPC (15 canonical tabs, outcome `COMMITTED`); **the accepted DEV project and workbook were not called or changed**. Source version 5 was verified byte-for-byte against the committed branch: 23 local files, 23 remote files, **0 mismatches**. Every deployment was `access: MYSELF`, `executeAs: USER_DEPLOYING`.

**Backups.** A pre-mutation backup, a clean-baseline backup and a final evidence backup were created with `createBackup()` and each verified restorable (`20` sheets, no errors) **before** any recording.

**Oracle.** The live previews reproduced **300/300** channel decisions and **3/3** aggregate rows, with zero extra or mismatched rows. Repeated previews were semantically identical. The application's own ledger math reproduced **194/194** expected balances from the final live export.

**Recording.** Five recorded dry runs were appended:

| Run id | Job | Status | Eligible | Sent | Held | Failed |
|---|---|---|---:|---:|---:|---:|
| `RUN-20261206-OVERDUE_RENT-DRY` | `OVERDUE_RENT` | `DRY_RUN_COMPLETE` | 32 | 0 | 43 | 0 |
| `RUN-20261206-OVERDUE_RENT-DRY` (forced `-R2`) | `OVERDUE_RENT` | `DRY_RUN_COMPLETE` | 32 | 0 | 43 | 0 |
| `RUN-20261120-LEASE_RENEWAL-DRY` | `LEASE_RENEWAL` | `DRY_RUN_COMPLETE` | 3 | 0 | 95 | 0 |
| `RUN-20261125-UPCOMING_RENT-DRY` | `UPCOMING_RENT` | `DRY_RUN_COMPLETE` | 47 | 0 | 15 | 0 |
| `RUN-20261115-NONE-DRY` | `NONE` | `DRY_RUN_NO_WORKFLOW` | 0 | 0 | 0 | 0 |

Each run wrote exactly one redacted `AuditLog` row (`NOTIFICATION_DRY_RUN`). The delta from the clean baseline was **only `RunLog` and `AuditLog`**: `SendLog` stayed at 6 rows and every financial tab was unchanged. The 194-balance oracle and all `Unpaid Rent` data were unchanged.

**Idempotency.** Repeating the same request returned the existing run id, reported `already_recorded`, and wrote nothing. A forced run required a reason and produced one `-R2` row as designed; a forced request without a reason wrote nothing.

**Concurrency.** The first two-session test **failed**: both calls appended a `RunLog`/`AuditLog` pair for the same run id. Root cause: each execution read the workbook before acquiring the lock, and Spreadsheet writes are queued, so the second execution could read pre-write state. `86448fe` flushes before releasing the lock; `16bcd16` serializes the entire recorded run (snapshot read through evidence flush). The retest with two simultaneous sessions produced **one `RunLog` row**, **one `AuditLog` row**; the second caller returned `already_recorded`. Regression tests pin lock-before-first-read and write → flush → release.

**Failed execution.** With `Settings.LIVE_SEND_ENABLED=true` temporarily set (then restored from the fixture), both preview and recorded run were refused with `CONFIG_CONFLICT`. The recorded attempt appended one `DRY_RUN_FAILED` `RunLog` row (`failed_count = 1`) and one `NOTIFICATION_DRY_RUN_FAILED` audit row; `SendLog` did not change. After restore, preview succeeded again with the exact overdue counts.

**UI and security.** 26/26 live UI checks passed: Notifications page and permanent dry-run badge, summary counts (32 / 28 / 29 / 43), 100 decision rows, 57/57 non-empty recipients masked and 43 rows with no recipient, readiness display, filters (57 planned, 28 planned email, 28 paid), dashboard dry-run mode and “scheduler not installed” note, audit history, and no send/retry/provider/fee control. `escapeHtml` escaped an injected `<img onerror>` payload; `dailyDispatcher_` and `reserveNotificationEvent_` were `undefined` on `google.script.run`. Anonymous `/exec` returned 302 to `accounts.google.com`; an invalid bearer token returned 401. Observed network hosts were Google-only; no provider host was contacted.

### 5.3 Cleanup and DEV integrity

- The three versioned sandbox deployments created for this run were deleted; their `/exec` endpoints return **404**. Only the pre-existing read-only HEAD deployment remains.
- Immutable project versions remain (Apps Script offers no per-version deletion). They contain no data.
- The sandbox project and workbook remain for owner-UI cleanup; exact identifiers are kept outside Git with the sanitized evidence.
- The accepted DEV project is unchanged: `projects.getContent` shows **17 files** and **no notification modules**; deployments are HEAD plus versions 9 and 10. No DEV RPC was called in this verification, so the DEV workbook was not touched.

### 5.4 Real scheduled-trigger verification — VERIFIED (2026-11-22)

A real time-driven invocation was observed in the isolated sandbox. The owner confirmed in the Apps Script Executions UI that a `dailyDispatcher_` execution with type **Time-driven** completed with status **Completed**. The run was produced by the daily scheduler plus a sanctioned one-shot installed through a temporary, strict-owner-gated sandbox verification runner (§5.5); the runner added no permission bypass and was deleted after use.

**Execution evidence.** The scheduled run wrote exactly one `RunLog` row and one redacted `AuditLog` row:

| Field | Value |
|---|---|
| `run_id` | `RUN-20261122-NONE-DRY` |
| `job_name` / `scheduled_for` | `NONE` / `2026-11-22` |
| Window | `2026-11-23T02:06:54.025Z` → `2026-11-23T02:06:54.610Z` |
| Status | `DRY_RUN_NO_WORKFLOW` |
| Eligible / sent / held / failed | `0 / 0 / 0 / 0` |
| `error_summary` | `reasons: none` |
| Audit | `AUD-00204`, `NOTIFICATION_DRY_RUN`, entity `RUN-20261122-NONE-DRY`, actor owner |

The `after_redacted` audit payload records `run_date=2026-11-22`, all-zero counts and `decisions: []`; it contains no tenant email, phone or other contact data.

**Before/after counts.** The baseline was the last workbook export captured before the trigger install (the intervening source push does not touch the workbook), and the workbook was exported again after the scheduled execution:

| Tab | Before | After | Delta |
|---|---:|---:|---:|
| `RunLog` | 9 | 10 | **+1** |
| `AuditLog` | 203 | 204 | **+1** |
| `SendLog` | 6 | 6 | 0 |
| `Charges` | 210 | 210 | 0 |
| `Payments` | 184 | 184 | 0 |
| `Allocations` | 184 | 184 | 0 |
| `Holds` | 2 | 2 | 0 |
| `Reconciliation` | 4 | 4 | 0 |

Every financial, configuration and contact tab was also byte-identical by canonical hash. `SendLog` stayed at its original **6** rows; no `Charges`, `Payments`, `Allocations`, `Holds` or `Reconciliation` row changed; and `sent_count` was 0, so no email, SMS, provider call or fee posting occurred.

**Repeat execution.** The owner-only recorded path was exercised a second time for the same date and returned `already_recorded: { NONE: RUN-20261122-NONE-DRY }`; no row was appended, and `RUN-20261122-NONE-DRY` remained a single `RunLog` row and a single audit entity. A second sanctioned one-shot was also installed and the workbook was re-exported after its scheduled fire time with no delta. Because a correct repeat writes nothing, the workbook alone cannot prove that the second one-shot fired; the `already_recorded` owner-RPC run is the direct duplicate-prevention evidence.

**Cleanup.** The temporary cleanup function reported 3 application-owned clock triggers before removal, removed all 3, confirmed a second removal was a no-op (`removed: 0`, `already_absent: true`), and returned an **empty** final inventory. No `dailyDispatcher_` trigger remains.

### 5.5 I6-09 remediation — implemented

`src/notifications/TriggerInstaller.gs` is the only application module permitted to reference `ScriptApp`.

| Control | Implementation |
|---|---|
| Private entry points | `installDailyScheduler_()` and `removeDailyScheduler_()` keep the trailing underscore. There is no public twin and no RPC, menu or UI path. |
| Authorization | Both call `requireOwner_()` (active **and** effective identity must equal `ADMIN_EMAIL`). The installer never uses `requireScheduledOwner_()`, which is trigger-only and effective-user-only. |
| Approved environment | Installation requires `APP_ENV === 'DEV'` via `SCHEDULER_APPROVED_ENVIRONMENTS_`. `parseFoundationConfig_` still allowlists `DEV`/`PROD`; the scheduler allowlist is separately restricted. |
| Configuration safety | Installation re-validates the same Settings/Script Property safety flags as the dry-run engine (`LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED`, `FEE_AUTO_POST_ENABLED`, `DRY_RUN_DEFAULT`, `REQUIRE_RECONCILIATION_READY`, `OVERDUE_FEE_ONLY_ENABLED`). Any unsafe value refuses installation before `ScriptApp` is touched. |
| Timezone | Uses the same precedence as the notification engine (`APP_TIME_ZONE` → `Settings.timezone` → script time zone) and refuses unless the resolved zone is exactly `America/New_York`. The builder calls `.inTimezone('America/New_York')`. |
| Handler and cadence | `ScriptApp.newTrigger('dailyDispatcher_').timeBased().everyDays(1).atHour(9).inTimezone('America/New_York').create()`. The private handler is verified to exist before creation. |
| Duplicate prevention | Any existing clock trigger for `dailyDispatcher_` is reported as `already_installed`; no second trigger is created. Pre-existing duplicates are reported and never multiplied. |
| Conflict refusal | A non-clock trigger on the app handler refuses installation and is preserved. |
| Removal | Deletes only triggers whose `getHandlerFunction()` is `dailyDispatcher_`; unrelated handlers are never touched. Removal is idempotent and remains available in any environment so an accidental trigger can always be deactivated. |
| Logging | Stackdriver `Logger` records install/no-op/removal outcomes and sanitized failure text. The installer writes no workbook row. |
| Failure handling | Trigger inspection, creation and deletion failures are logged and re-thrown as sanitized errors; no partial trigger is left by a failed create. |
| Scope | `src/appsscript.json` adds only `https://www.googleapis.com/auth/script.scriptapp`. `executionApi` is deliberately not enabled in the committed manifest. |

**Sandbox invocation method.** Because `ScriptApp` can only be reached from an Apps Script execution context, the sandbox verification used a temporary, uncommitted `Inc06TempSchedulerVerification.gs` runner. Its two public wrappers called the private installer/remover only after `requireOwner_()` passed, and the installer's own environment, configuration and timezone gates remained in force. The file was never committed, is absent from the application source, and was deleted from the sandbox after verification; the committed branch contains no public installer path.

**Known limitation:** the Apps Script `Trigger` object exposes the handler and event type but not the cadence, hour or timezone. An existing clock trigger for `dailyDispatcher_` is therefore treated as the intended scheduler; the installer cannot distinguish an owner-modified schedule. The report records this rather than deleting or recreating a trigger it cannot inspect.

### 5.6 Installation invocation gate — RESOLVED IN THE SANDBOX; STANDARD PATH REMAINS UNAVAILABLE

The task required verifying that the owner's existing `clasp run` setup can securely invoke the private installer before installing anything. It cannot. The sandbox verification therefore used the temporary owner-gated runner described in §5.5; the checks below document why the standard CLI/API path was not used and why no public wrapper was added to the committed source.

| Check | Result |
|---|---|
| Existing sandbox GCP association | `projects.get` returns no `parentId`: the script is not associated with a standard GCP project. |
| `clasp run getHealth` (dev mode) | Fails: `server error occurred while reading from storage. Error code NOT_FOUND`. |
| `clasp run getHealth --nondev` | Fails with the same `NOT_FOUND` error. |
| clasp OAuth token | Has `script.projects`, `script.deployments`, `script.webapp.deploy`, `cloud-platform` and `service.management`; it does **not** have `script.scriptapp`. |
| API executable deployment | The sandbox has only the HEAD deployment; no API-executable or versioned deployment exists. |
| Apps Script API surface | The discovery document exposes no trigger method and no way to associate an existing script with a GCP project. `scripts.run` requires an associated project and an API-executable deployment. |
| Editor/trigger UI | Functions with a trailing underscore are excluded from the editor Run menu and the trigger-function picker. The owner cannot invoke the installer from either UI. |
| Committed manifest | `executionApi` is not enabled; enabling it would expand the invocation surface and is not part of this remediation. |

**Conclusion.** The standard `clasp run`/API-executable path remains unavailable in the owner's existing setup, and no public installer RPC or unauthenticated administrative endpoint was added to the committed source. The sandbox used instead a temporary, strict-owner-gated verification runner that was visible only in the disposable project's editor, invoked the same private installer, and was deleted after the run. That method cannot be used from DEV or production without an equivalent owner-controlled invocation path.

**Additional prerequisite beyond a GCP project.** The new `script.scriptapp` scope requires owner consent. A bearer-token `/exec` call cannot supply that consent, and a new scope requires reauthorization even on an already-authorized project. In addition, `Session.getActiveUser().getEmail()` must be confirmed to return the owner in the chosen execution context. If it returns blank, `requireOwner_()` correctly refuses the install; the gate must not be weakened to work around it.

**Production prerequisites (owner-controlled, in order):**

1. Create or select a standard GCP project and associate the disposable sandbox with it through the Apps Script editor's Project Settings (owner UI).
2. Enable the Apps Script API and create a Desktop OAuth client for the verification login.
3. In a **temporary, uncommitted** verification manifest, set `executionApi.access` to `MYSELF`, push, and create an API-executable deployment.
4. Log in with the project-scoped OAuth client, run `installDailyScheduler_()` once, and confirm both active and effective identity resolve to `ADMIN_EMAIL`.
5. Observe one real time-driven execution; confirm `DRY_RUN_COMPLETE`, one `RunLog`/`AuditLog` pair, unchanged `SendLog`/financial tabs, and no email/SMS.
6. Run `removeDailyScheduler_()`, confirm no test trigger remains, restore the environment content, and delete the verification deployment.

These steps remain required before any production or non-sandbox scheduled execution. The isolated-sandbox S4 gate is **VERIFIED** (§5.4).

### 5.7 Live verification status and integrity

- The sandbox was updated to the committed I6-09 branch and the temporary runner was used to install, observe and remove the trigger. After cleanup, `projects.getContent` shows **24 files**, the temporary runner is **absent**, and every committed source file matches the branch byte for byte (**0 mismatches**).
- Only the pre-existing HEAD deployment remains; no versioned deployment was created or left behind.
- **Trigger removal:** the cleanup function removed all 3 application-owned clock triggers, a second removal returned `removed: 0` / `already_absent: true`, and the final inventory was empty. No test trigger remains in the sandbox.
- The accepted DEV project is unchanged: **17 files**, no notification modules, deployments HEAD + versions 9 and 10, and the project `updateTime` is unchanged. The DEV workbook was not called or written.
- No trigger exists in DEV or production; the only scheduled execution observed was the isolated sandbox run in §5.4.
- Automated evidence: **424 Node + 15 Python tests** pass; ESLint, fixture validation and the security scan pass over 106 files with protected fixtures unchanged; `npm run check` exits 0.

**Evidence files (sanitized; outside Git):**

- `/tmp/inc06-s4-evidence.json` — S4 execution, repeat, trigger inventory, cleanup and integrity evidence.
- `/tmp/inc06-i609-invocation-gate.json` — invocation-gate checks, no identifiers or credentials.
- `/tmp/inc06-verify/inc06-isolated-evidence.json` — earlier isolated dry-run evidence.
- `/tmp/inc06-live-evidence-final/inc06-live.json` — earlier read-only DEV evidence.

---

## 6. Safety and configuration

- No `MailApp`, `GmailApp`, `UrlFetchApp` or Twilio reference exists in application source. `ScriptApp` is confined to `TriggerInstaller.gs`; no decision, delivery, evidence or financial path references it.
- No trigger is currently installed in DEV or production. `dailyDispatcher_()` is defined but dormant; `installDailyScheduler_()` is never called by deployment, startup, page load or RPC. The isolated sandbox trigger used for S4 was installed through the temporary owner-gated runner and removed during cleanup (§5.4).
- The trigger-safe entry point and both installer helpers are deliberately **private** (trailing underscore) so they are not exposed through `google.script.run`, the editor Run menu or the trigger picker. This preserves the foundation invariant that every public endpoint uses the strict active-and-effective owner gate.
- The installer requires the strict active-and-effective owner gate, `APP_ENV === 'DEV'`, the dry-run safety flags and the approved `America/New_York` timezone. Removal also requires the owner and deletes only the application's own handler.
- `src/appsscript.json` adds only `script.scriptapp`; no mail, SMS, URL Fetch, Drive-wide or API-execution scope exists.
- `LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED` and `FEE_AUTO_POST_ENABLED` must be absent or exactly `false` in both Script Properties and Settings. A true/malformed value refuses the run.
- `DRY_RUN_DEFAULT` must be absent or `true`; `REQUIRE_RECONCILIATION_READY` must be absent or `true`; `OVERDUE_FEE_ONLY_ENABLED` must be absent or `false`.
- Dry-run evidence writes `RunLog` and `AuditLog` only. No `SendLog`, `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds` or `Templates` row is written.
- A recorded run acquires the script lock before its first workbook read, writes evidence under that lock, flushes queued Spreadsheet writes, and only then releases it. Two simultaneous sessions therefore produce one evidence pair; the second caller receives `already_recorded`.
- `AuditLog` evidence contains masked recipients only; free-text force reasons are contact-redacted, and a compact digest/key summary is stored if a cell would exceed the safe size.
- Live configuration cannot be activated accidentally: a true or malformed `LIVE_SEND_ENABLED` / `EMAIL_ENABLED` / `SMS_ENABLED` / `FEE_AUTO_POST_ENABLED` value in Script Properties or Settings refuses the run with `CONFIG_CONFLICT`. This was exercised live and then restored.

---

## 7. Defects, deviations and observations

| ID | Item | Status |
|---|---|---|
| I6-01 | The plan named the trigger entry point `dailyDispatcher()`. Implemented as `dailyDispatcher_()` to keep it off the web RPC surface and preserve the public-endpoint owner-gate invariant. | Accepted deviation, documented in the plan §4.3. |
| I6-02 | Live recording (LIVE-07/08) was not performed against the baseline DEV workbook under PD-15. | **Resolved for the isolated environment:** five recorded dry runs, idempotent repeat, forced run, no-workflow run and a failed-config run were recorded on a disposable synthetic workbook. The baseline DEV workbook was still not written. |
| I6-03 | Immutable Apps Script versions 15 and 16 remain after the temporary DEV deployments were deleted, and versions 3–5 remain in the isolated sandbox. | Owner-UI cleanup only; no deployment points to them and no workbook data is stored. |
| I6-06 | Concurrent recorded dry runs produced duplicate `RunLog`/`AuditLog` rows. | **Fixed** in `86448fe` and `16bcd16`; live retest produced one evidence pair and `already_recorded` for the second caller. |
| I6-07 | A real time-driven trigger invocation was not observed in the earlier gate. | **RESOLVED — VERIFIED (S4).** The owner installed and observed a completed time-driven `dailyDispatcher_` execution in the isolated sandbox; `RUN-20261122-NONE-DRY` and `AUD-00204` were recorded, `SendLog`/financial tabs were unchanged, and all test triggers were removed (§5.4). The standard CLI/API invocation path remains unavailable in DEV/production (§5.6). |
| I6-08 | The sandbox `Settings.LIVE_SEND_ENABLED` value was temporarily set to `true` to prove fail-closed refusal, then restored from the fixture. | Documented intentional mutation; final export shows the synthetic `false` value and a successful preview. |
| I6-09 | The Apps Script trigger editor does not list `dailyDispatcher_` in its function picker, so an owner UI trigger cannot be created. | **REMEDIATION IMPLEMENTED (`9f7a9f7`) AND SANDBOX-VERIFIED.** `TriggerInstaller.gs` adds private, strict-owner-gated install/remove functions with duplicate detection, environment/configuration/timezone gates and a minimal `script.scriptapp` scope. 24 tests pass. A temporary owner-gated runner invoked the private installer in the isolated sandbox; it was deleted after the trigger was observed and removed. The standard `clasp run`/API path remains unavailable in DEV/production (§5.6). |
| I6-04 | The fixture's dashboard shows `NOTIFICATION_MISSED` because no dry-run evidence is recorded for historical schedule dates. | Intended behavior; it proves the exception surface and never backfills or sends. |
| I6-05 | The `ExpectedRuns` suppression count includes every non-send channel row (inactive, channel, balance and duplicate reasons). | Implemented consistently with the oracle; documented in the report. |

No functional defect remains in INC-06 behavior; no fixture, balance oracle or prior-increment assertion was changed. Test files were extended only by adding the notification source files to the runtime, appending new UI/notification cases, and adding `tests/trigger-installer.test.mjs` for I6-09.

---

## 8. Outstanding gates

| Gate | Status after INC-06 |
|---|---|
| PRE-01 — actual source workbook sample | **Open:** synthetic data only. |
| PRE-02 — actual roster | **Open:** fictional tenants only. |
| PRE-03 — signed lease terms | **Open:** synthetic terms only. |
| PRE-04 — fee policy/legal authorization | **Partially open:** $150 amount/timing confirmed; per-lease authorization and legal review still open. INC-06 previews only POSTED, authorized fees and never posts. |
| PRE-05 — reconciliation procedure | **Implemented; formal sign-off pending.** INC-06 honors the existing READY gate. |
| PRE-06 — sender identity/reply details | **Open:** no send path. |
| PRE-07 — Twilio/consent | **Open:** no SMS path. |
| PRE-08 — timezone/sending window | **Open:** dry-run uses the property-local date; live scheduling still needs approval. |
| PRE-09 — template approval/test destinations/retry policy | **Open:** test-only templates; no send or retry. |
| PRE-10 — backup folder | **Implementation present; folder not configured.** |
| D2 — no $150 policy in DEV | **Open** from INC-04; INC-06 does not create one or post fees. |
| PD-15 — disposable workbook evidence write | **Resolved for isolated evidence:** five dry runs and one failed run recorded on a disposable synthetic workbook; the baseline DEV workbook was untouched. Production dry-run evidence still needs owner approval. |
| S4 — real scheduled-trigger invocation | **VERIFIED IN THE ISOLATED SANDBOX; CLEANED UP.** The owner observed a completed time-driven `dailyDispatcher_` execution; `RUN-20261122-NONE-DRY` and `AUD-00204` were recorded, `SendLog` stayed at 6 rows, all financial tabs were unchanged, a repeat returned `already_recorded`, and all 3 test triggers were removed. The temporary runner was deleted and the sandbox source matches the branch (§5.4–§5.7). Production invocation still needs the owner-controlled setup in §5.6. |
| Concurrency evidence | **Resolved** by `16bcd16` and a live two-session retest. |

**Final technical recommendation:** INC-06 is technically acceptable for its authorized DRY_RUN scope: the oracle, balances, evidence, idempotency, concurrency, UI and S4 scheduled-trigger gates pass in isolation, and no send/provider/financial path exists. A real time-driven `dailyDispatcher_` execution was observed in the sandbox, recorded only `RunLog`/`AuditLog`, and was cleaned up; the I6-09 installer is scope-minimal and covered by 24 automated tests. Production scheduling still requires the owner-controlled invocation setup in §5.6 and confirmation that the strict active-and-effective owner gate resolves correctly in that execution context. Do **not** weaken `requireOwner_()`, add a public wrapper, or enable `executionApi` in the committed manifest to work around the gate. PRE-01, PRE-04, PRE-05, PRE-08, PRE-09 and D2 remain open before live delivery. **PR #3 remains open and unmerged. Do not merge PR #3, install a production trigger, or start INC-07 without explicit owner authorization.**

**Stop point:** INC-07 (email adapter) has not been started. No production deployment, live send, production trigger or fee posting exists; the isolated sandbox trigger was removed.
