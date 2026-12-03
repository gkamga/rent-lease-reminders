# INC-13 Report — Production Hardening

**Status: ACCEPTED — owner engineering acceptance 2026-12-03.** DEV deployment v29 confirmed, schema 1.3. Accepted baseline `8c2e94a`; annotated tag `inc-13-accepted`. PR #32 merged with a normal merge commit (`d68353d`) on 2026-12-03. INC-13 owner authorization 2026-12-02; INC-12 formally **ACCEPTED** by the owner on 2026-12-02. This report is synthetic/local evidence. No DEV or PROD deployment, Script Property change, trigger installation, provider call, email, SMS or automatic fee posting occurred. Delivery remains `DISABLED` end-to-end. Production commissioning Stage 1 is recorded in `docs/PRODUCTION-COMMISSIONING.md`; **production remains NO-GO**.

| Item | Value |
|---|---|
| Base | `main` @ `7f293c8` (INC-12 acceptance recorded) |
| Branch | `inc-13-production-hardening` |
| Implementation commit | `b5102bf` |
| Final-verification correction commit | `e383b61` |
| Merge commit | **`d68353d`** (PR #32 → `main`, normal merge commit, 2026-12-03) |
| Owner acceptance | **2026-12-03**; DEV deployment versions 29 confirmed, schema 1.3; accepted baseline `8c2e94a` |
| Annotated tag | **`inc-13-accepted`** at `8c2e94a` (created locally 2026-12-03; not pushed without authorization) |
| Pull request | **#32** — https://github.com/gkamga/rent-lease-reminders/pull/32 → `main` (MERGED) |
| Local gates (post-merge `main`) | **PASS** — 949 Node + 15 Python = 964 tests, 0 failures; lint, data validation and security scan pass (164 files); protected fixtures unchanged; `npm audit --audit-level=high` 0 vulnerabilities |
| Oracles | Notifications 300/300; aggregate runs 3/3; financial balances 194/194; protected fixtures 24/24 |
| Remote CI | **Run 47183633615 / 47183645352 — success** on PR HEAD `e383b61` (both `validate` jobs); post-merge run **47183900807 — success** on `d68353d` |

---

## 1. Authorization and requirement traceability

INC-13 was authorized on 2026-12-02 with the requirement areas A–F below. Delivery, deployment, trigger installation, OAuth scopes, provider activation and automatic fee posting remain outside the authorization.

| Area | Requirement | Implementation | Evidence |
|---|---|---|---|
| A | Tenant reminder pauses (`reminders_paused`, reason, until); temporary/indefinite; manual and automatic resumption; all workflows/channels; dispatch-time revalidation; consent/opt-out/holds preserved; Ledger events without duplicates or read-side writes; additive migration; preserve T-007/T-016 scenarios | `Tenants` schema `1.3` adds three columns; `tenantReminderPauseState_` is a pure boundary resolver; `pauseTenantReminders_`/`resumeTenantReminders_` are owner-gated, locked, tracked and audited; all three workflows and both dispatch guards suppress a paused tenant; automatic resumption evidence is appended once per pause window only from existing locked write paths; generic tenant saves preserve pause fields | `TenantLease.gs`, `Schema.gs`, `Eligibility.gs`, `EmailDispatcher.gs`, `SmsDispatcher.gs`, `Dispatcher.gs`, `Index.html`; `tests/inc13.test.mjs` |
| B | Preserve schedule/timezone/identities; safe identity/concurrency/idempotency/durable evidence/health; distinguish completed/failed/partial/unknown/missed/disabled; bounded missed-run detection and owner review; no replay; no automatic retry of ambiguous outcomes | Existing scheduler identity, run markers, locks and run ids are unchanged; `classifyNotificationRunState_` and `buildSchedulerRunHealth_` classify recorded runs; `getNotificationScheduleStatus` marks missed dates `review_required` or `intentionally_disabled`; `getMissedRunReview_` recomputes current eligibility and prior submission evidence read-only; no dispatch/replay path was added | `Dispatcher.gs`, `Index.html`; `tests/inc13.test.mjs` |
| C | Integrate INC-12 recovery evidence into eligibility and dispatch revalidation; suppress affected notifications; acknowledgement must not lift suppression; require evidence; keep unrelated tenants eligible; fail closed when scope is unknown; preserve formulas | `computeUnresolvedOperationScope_` maps unresolved tracked operations to tenant/lease/property scope; unreadable or unscoped operations suppress the whole run; `operationIsNotificationBlocking_` ignores acknowledgement-only recovery; `reconcileOperationByEvidence_` records explicit evidence; guards run in every workflow and in both pre-send guards | `Operations.gs`, `Eligibility.gs`, `EmailDispatcher.gs`, `SmsDispatcher.gs`, `Dashboard.gs`, `Reporting.gs` |
| D | Fix `BACKUP_CREATED` persistence; distinguish creation/verification/failure/missing-audit recovery; executable verification procedure; restore must not erase `AuditLog`/`SendLog`/`RunLog` or duplicate evidence; preserve newer business changes; synthetic failure tests | `createBackup` now appends the audit row under the lock with the owner actor; `verifyBackup` records `BACKUP_VERIFIED`/`BACKUP_FAILED`; `recordBackupAudit` recovers missing evidence idempotently; `restoreFromBackup_` preserves the three evidence tabs, merges newer current rows and restores backup-only rows; `docs/OPERATIONS.md` gives the executable procedure | `Backup.gs`, `Code.gs`, `docs/OPERATIONS.md`; `tests/inc13.test.mjs` |
| E | Resolve reachable security issues including tenant/lease inline handlers; verify owner-only RPCs, DEV/PROD isolation, workbook binding, fail-closed config, consent and delivery restrictions; read-only data readiness (Tenant Rent, Late Fee Amount, relationships, unresolved operations); review PRE gates; document external prerequisites | Tenant/lease/dashboard actions use escaped data attributes and delegated handlers; every new RPC reaches `requireOwner_`; existing scope/manifest tests still pass; Settings adds a read-only readiness check; READINESS-CHECKLIST and OPERATIONS document current evidence and external prerequisites | `Code.gs`, `Index.html`, `Reporting.gs`, `docs/READINESS-CHECKLIST.md`, `docs/OPERATIONS.md` |
| F | Reuse existing interfaces; preserve the eight dashboard metrics; concise operating procedures | Dashboard `Needs attention` surfaces unresolved operations; the eight metrics are unchanged; `docs/OPERATIONS.md` covers onboarding/monthly operations, scheduler/missed-run review, backup/reconciliation/rollback, emergency disablement and controlled activation | `Dashboard.gs`, `Index.html`, `docs/OPERATIONS.md` |

## 2. Behaviour detail

### 2.1 Tenant reminder pauses

- Stored on `Tenants`: `reminders_paused` (`True`/`False`), `reminders_paused_reason` (required when paused, ≤500 characters) and `reminders_paused_until` (date-only, optional).
- Effective state: paused while `runDate < reminders_paused_until`; on or after the date the pause has automatically expired and eligibility resumes on the next normally scheduled date. An empty date is indefinite; a malformed stored date fails closed as an indefinite pause.
- The pause applies to upcoming rent, overdue rent and lease renewal on both channels. It is checked after vacancy/inactivity and before the remaining eligibility logic; it never changes consent, opt-out or an independent hold.
- `pauseTenantReminders`/`resumeTenantReminders` are owner-gated, lock-protected tracked operations with `TENANT_REMINDERS_PAUSED`/`TENANT_REMINDERS_RESUMED` audit rows. Identical re-saves write nothing and do not audit.
- A generic tenant edit preserves the stored pause verbatim; new tenants start unpaused.
- Effective automatic resumption is recorded once per tenant/resume-date from the already-locked recorded-run, email-run-marker and SMS-run-marker paths. Previews, list views and readiness checks never write.
- Migration is additive: `migrateTenantsTabUnderLock_` adds the columns in schema order, backfills `reminders_paused='False'` and preserves every existing value. The protected synthetic fixtures are unchanged; the intended `T-007`/`T-016` pause scenarios are exercised through synthetic tests rather than by editing the baseline.

### 2.2 Scheduler and missed runs

- Existing schedules, `America/New_York` business timezone, run-id formats and event keys are unchanged.
- Run state vocabulary: `COMPLETED`, `FAILED`, `PARTIAL`, `UNKNOWN`, `RUNNING`, `DISABLED`. Current health is judged from the latest run; historical counts remain visible.
- Missed-run detection remains bounded to 31 days. The assessment starts at the earliest recorded non-preview scheduled run (there is no persisted trigger-install timestamp, so this is the evidence boundary); earlier dates are not assessed. Each remaining entry states whether review is required (a live channel is configured) or delivery is intentionally disabled; intentionally disabled entries are informational and excluded from the actionable assessment. Nothing is replayed.
- A recorded preview (dry run, `-DRY` run id or `DRY_RUN_*` status) never establishes scheduled completion, so a previewed date still appears as missed by the scheduler.
- `getMissedRunReview` is read-only and returns the current per-workflow decisions plus a count of prior submission matches, so the owner can decide whether an ordinary preview/dispatch is appropriate. A requested date before recorded scheduling activation returns `BEFORE_SCHEDULING_ACTIVATION`.
- Existing `UNKNOWN_REVIEW` handling still requires an owner decision; no automatic retry was added.

### 2.3 Unresolved operations

- A tracked operation that is unresolved blocks notifications when its intent can affect notification eligibility.
- Tenant, lease, property, charge, payment, allocation, hold and outstanding-rent records are mapped to the affected tenant(s) where the record can be identified reliably. A replacement/import of a notification-relevant tab, a period-level reconciliation write, an unreadable intent or a missing record makes the scope unknown.
- Scoped operations suppress only the affected tenants; unknown scope suppresses every candidate (`UNRESOLVED_OPERATION_SCOPE_UNKNOWN`).
- `OPERATION_COMMITTED` and trustworthy recovery outcomes (`AUDIT_COMPLETED`, `AUDIT_ALREADY_PRESENT`, `MARKED_NOT_APPLIED`) clear suppression. `ACKNOWLEDGED_*` does not.
- `reconcileOperationByEvidence_` records `OPERATION_RECONCILED` with a required evidence reference, reason and explicit confirmation, but only after re-deriving the live state. Every recorded write must match exactly its before- or after-state. A `CONFLICT` (a record matches neither), an `UNREADABLE` intent, or a business change whose audit is still missing (`COMPLETE_AUDIT_PENDING`) cannot be cleared by an owner note: the first two must be repaired or completed, and the last uses the safe reconcile that writes the missing business audit. `NOT_APPLIED`/`FAILED_NOT_APPLIED` use the safe reconcile as well. Only a verified `PARTIAL` or `FAILED_REVIEW` state can be closed with evidence, and the reconciled audit row records the verified per-write states. A free-text reference alone never restores eligibility.
- The same guards run immediately before an email or SMS submission. No financial formula was changed.

### 2.4 Backup and restore

- `createBackup` appends `BACKUP_CREATED` under the script lock with the owner actor and reports `audit_recorded:false` if the evidence cannot be written. A creation failure records `BACKUP_FAILED` and still throws.
- `verifyBackup` records `BACKUP_VERIFIED` or `BACKUP_FAILED`. `recordBackupAudit` verifies an existing backup and records missing `BACKUP_CREATED` evidence exactly once.
- `restoreBackup` requires the owner and the exact confirmation phrase. The restore never replaces `AuditLog`, `SendLog` or `RunLog`; it skips protected legacy `Unpaid Rent`; it keeps current business rows newer than the backup capture time; it keeps current rows absent from the backup; it restores backup-only rows; it reconciles SMS consent so a backup never grants consent or clears a sticky opt-out; and it writes the canonical schema header before the data to prevent column misalignment.
- Failures are reported truthfully (`BACKUP_RESTORE_FAILED`) and the evidence tabs remain intact.

### 2.5 Security and readiness

- Tenant, lease, tenant-detail and dashboard actions use `data-*` attributes and delegated listeners; identifiers are escaped and never interpolated into executable strings.
- All new RPCs are owner-gated: `pauseTenantReminders`, `resumeTenantReminders`, `reconcileOperationByEvidence`, `getMissedRunReview`, `getSchedulerHealth`, `getDataReadinessReport`, `recordBackupAudit`, `restoreBackup`.
- No `doPost`, webhook, `UrlFetchApp`, provider call, new OAuth scope, dependency, trigger or delivery mode was added.
- `getDataReadinessReport` is read-only and reports unrecorded/invalid Tenant Rent, invalid Late Fee Amount, orphan relationships, pause-record issues and unresolved operations, with the suppression scope (`NONE`/`AFFECTED_RECORDS`/`WHOLE_RUN`).

### 2.6 Changed-file inventory (implementation commit `b5102bf`)

| File | Purpose |
|---|---|
| `src/services/Schema.gs` | Schema `1.3`; three additive `Tenants` pause columns and typed columns. |
| `src/services/TenantLease.gs` | Pause state/resolver, pause/resume services, automatic resumption, additive tenant migration, atomic tab rebuild, generic-save preservation. |
| `src/notifications/Eligibility.gs` | Pause and unresolved-operation guards in all three workflows; operation-scope wiring. |
| `src/notifications/Dispatcher.gs` | Run-state classification, scheduler health, bounded missed-run status/review, resume-evidence write hooks, INVALID mode handling. |
| `src/notifications/EmailDispatcher.gs` / `SmsDispatcher.gs` | Dispatch-time pause and unresolved-operation revalidation; resume-evidence hook. |
| `src/services/Operations.gs` | Pause fields in the Tenants digest, notification-blocking scope, evidence reconciliation, blocking-operation report. |
| `src/services/Backup.gs` | `BACKUP_CREATED` persistence, verification/failure/missing-audit recovery, evidence-preserving restore, immutable capture timestamp, atomic header+row restore. |
| `src/services/Reporting.gs` | Read-only data readiness; pause-action labels/descriptions. |
| `src/services/Dashboard.gs` | `UNRESOLVED_OPERATION` attention item. |
| `src/Code.gs` | Owner-gated pause/resume, evidence reconciliation, missed-run review, scheduler health, readiness, backup audit/restore RPCs. |
| `src/ui/Index.html` | Pause UI, readiness panel, scheduler/missed-run review, evidence action, data-attribute delegation, Ledger attention routing. |
| `eslint.config.mjs` | Global inventory for the new modules/helpers/RPCs. |
| `tests/inc13.test.mjs` (new) | 51 focused pause, operation, scheduler, backup/restore, readiness and security tests (including the final-verification regressions). |
| `tests/email-dispatcher.test.mjs`, `tests/sms-dispatcher.test.mjs` | Dispatch-time pause/operation guard cases. |
| `tests/schema.test.mjs`, `tests/tenants.test.mjs` | Schema `1.3` and additive-migration expectations. |
| `README.md`, `docs/01-PRD.md`, `docs/CONFIGURATION.md`, `docs/INC-12-REPORT.md`, `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md`, `docs/READINESS-CHECKLIST.md`, `docs/OPERATIONS.md` | Status, INC-12 acceptance, requirement clarification, operator procedures and readiness evidence. |

No protected fixture, manifest, dependency, Script Property or deployment file changed. The branch commits are `b5102bf` (implementation), `fdaf0d4`, `6d0a438`, `20a312b` (report/CI records), `0baf53f` (inventory) and `e383b61` (final-verification corrections); the PR merge commit is `d68353d`.

## 3. Schema, migration and rollback

- `SCHEMA_VERSION_` moves from `1.2` to `1.3`.
- `TAB_SCHEMAS_.Tenants` adds `reminders_paused`, `reminders_paused_reason` and `reminders_paused_until` immediately before `updated_at`; `reminders_paused_until` is date-only and the reason is a text column. Existing columns keep their values and relative order.
- Migration is additive and idempotent. It fails closed on an unexpected/unknown column instead of guessing. Existing rows and all existing columns (including `sms_consent`, `sms_opt_out`, `email_allowed`) are preserved; the only backfill is `reminders_paused='False'`. `Holds` and the other tabs are not touched by this migration. The header and every row are written in one `Range.setValues` call; a failed write leaves the legacy header and rows intact, and a retry migrates correctly. This is atomicity of a single Sheets range write, not a general transactional guarantee across tabs.
- **Executable migration.** The migration runs inside the first owner-authorized tenant save or pause/resume after deployment (`saveTenant_`, `pauseTenantReminders_`, `resumeTenantReminders_` call `migrateTenantsTabUnderLock_` before reading). `initializeTabs()` is not used. Verification: (a) the `Tenants` header contains the three columns immediately before `updated_at`; (b) an existing tenant row still shows its original `name`, contact, consent and opt-out values with `reminders_paused='False'`; (c) `getRows_('Tenants')` returns the same row count; (d) Settings → Data readiness reports no new header/schema finding. Reads remain header-mapped before migration, so a not-yet-migrated 1.2 tab is safe to read.
- **Rollback is not a plain code revert.** The 1.3 build writes `Tenants` rows in canonical schema order, and so does the 1.2 build; the pause columns sit before `updated_at`. Leaving the 1.3 columns in place and redeploying 1.2 would make the older writer place `updated_at` values into the `reminders_paused` position and leave later columns stale. The safe procedure is:
  1. Keep delivery `DISABLED`, suspend all tenant/lease mutations, and take a workbook backup.
  2. Prefer a **forward-fix** (deploy a corrected 1.3 build); it preserves pause data.
  3. If a code rollback is required, restore the pre-migration DEV workbook backup taken before deployment, **or** remove the three `reminders_paused*` columns from the `Tenants` header and every row in one controlled edit. Then redeploy the previous version.
  4. Verify the resulting header is exactly the deployed build's schema, run a tenant/lease save round-trip with delivery `DISABLED`, and confirm `getHealth()`/`verifyTabs()` are clean before re-enabling mutations.
  No tab, Script Property, OAuth scope or dependency was added; the only workbook change is the additive `Tenants` columns.

## 4. Tests, failure injection and oracles

### 4.1 Automated results (actual run)

| Gate | Result |
|---|---|
| `npm run lint` | PASS |
| Node tests | **949 pass, 0 fail** (946 at PR open plus 3 final-verification regression cases: evidence-state refusal, activation boundary, preview completion) |
| Python tests | **15/15 pass** |
| Combined | **964 passing** |
| Notification oracle | 300/300 |
| Aggregate run oracle | 3/3 |
| Financial balance oracle | 194/194 |
| Protected fixture pins | 24/24 unchanged |
| `npm run validate:data` | PASS |
| `npm run security:scan` | PASS (164 files; protected fixtures unchanged) |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| `npm run check` | **PASS** |

### 4.2 INC-13 test coverage

`tests/inc13.test.mjs` (51 tests) covers:

- Pause suppression across all three workflows and both channels; unrelated tenants stay eligible.
- Resume boundary: paused before the date, resumed on the date, no catch-up.
- Indefinite pause; malformed resume date fails closed.
- Pause/resume audit idempotency and consent preservation; generic save preserves the pause; legacy-header migration backfills safely.
- Automatic resumption persists the resumed state, records once, and records a new event for a re-paused window with the same resume date.
- Public pause/resume RPCs exist, delegate and are owner-gated.
- A failed pause write is classified `NOT_APPLIED`, produces no pause audit and leaves the tenant unpaused.
- Evidence reconciliation refuses a completed change whose business audit is missing; the safe reconcile completes it.
- An acknowledged operation remains in the blocking list until evidence is recorded.
- Owner gating for pause/resume; generic save cannot clear a pause even when conflicting pause fields are submitted; a plain preview of an expired pause writes nothing; pause precedence preserves an independent SMS opt-out.
- Migration writes header and rows atomically; an injected write failure leaves the legacy header/rows intact and a retry migrates correctly.
- Unresolved tenant-scoped and lease-scoped operations; unknown/unreadable scope fails closed; committed operations do not suppress; acknowledgement does not restore eligibility; evidence reconciliation does for a verified PARTIAL state; an arbitrary evidence note cannot clear CONFLICT or UNREADABLE; trustworthy recovery outcomes clear suppression; evidence action validation; an acknowledged operation remains visible as blocking until evidence; the verified per-write state is recorded.
- Run-state classification and scheduler health; missed entries intentionally disabled vs review-required; the assessment excludes dates before recorded scheduling activation; preview rows do not establish scheduled completion; missed-run review is read-only.
- Backup creation audit with the owner actor; audit-write failure reported; verification outcome; missing-audit recovery idempotency; immutable capture time preferred over mutable Drive metadata; restore evidence preservation and newer-change retention; restore write failure reported; a non-canonical target header is refused; restore reconciles SMS consent and keeps opt-out sticky; restore audit failure is surfaced; confirmation phrase required.
- Data readiness flags an invalid pause resume date and remains read-only.
- A malformed delivery mode is reported as `INVALID`, not silently treated as disabled.
- Read-only data readiness (rent/fee/relationship/operation findings) and a no-write assertion.
- Owner gating for all new RPCs and data-attribute/no-inline-handler assertions.

The added case in `tests/email-dispatcher.test.mjs` proves that a pause or unresolved operation recorded *after* the preview blocks the email pre-send guard.

### 4.3 Failure-injection evidence

| Injected condition | Result |
|---|---|
| Backup audit append fails | Backup file is created; `audit_recorded:false` and a warning are returned; no false success |
| Restore write fails on Tenants | `success:false`, the tab is reported, `BACKUP_RESTORE_FAILED` is recorded, evidence tabs untouched |
| Unreadable operation intent | Whole run suppressed; nothing sendable |
| Missing affected record for a lease/charge/payment intent | Whole run fails closed |
| Acknowledgement of a partial operation | Notifications remain suppressed until evidence is recorded |
| Pause recorded after preview | Email and SMS pre-send guards block the event |
| Pause business write fails after its STARTED marker | Classified `NOT_APPLIED`; safe reconcile adds no pause audit; the tenant stays unpaused |
| Business change landed but its audit append fails | Classified `COMPLETE_AUDIT_PENDING`; evidence reconciliation refuses until the safe reconcile completes the audit |
| A malformed delivery mode is unreadable | Missed-run review reports the mode invalid and requires review instead of treating it as deliberately disabled |
| Schema-migration write fails | The header and rows are unchanged (single atomic write); a retry migrates correctly |
| Restore target has a duplicate/surplus header | The tab is skipped with an explicit error; no row is shadowed |
| Restore audit append fails | The business restore result is returned with `audit_recorded:false` and a warning |

The existing INC-12 abrupt-interruption, duplicate-recovery and import failure-injection suites continue to pass unchanged.

### 4.4 Final verification (2026-12-03)

Five gates were re-checked against the merged code. Two did not hold and were corrected in `e383b61` with focused regression tests; three held and are evidenced without further change.

| Gate | Result | Evidence |
|---|---|---|
| `reconcileOperationByEvidence` cannot restore eligibility through an arbitrary evidence reference; actual record consistency must be established; acknowledged operations stay blocked | **Corrected.** Before the fix, a free-text note cleared a `CONFLICT` or `UNREADABLE` operation. Now the operation is re-classified under the lock; only a verified `PARTIAL` or `FAILED_REVIEW` state (every write exactly matches its before- or after-state) can be reconciled. `CONFLICT`/`UNREADABLE` are refused with a repair instruction, `COMPLETE_AUDIT_PENDING` keeps using the safe audit-completing reconcile, and `NOT_APPLIED` uses the safe no-op reconcile. The `OPERATION_RECONCILED` row stores the verified per-write states. `ACKNOWLEDGED_*` remains non-trustworthy. | `src/services/Operations.gs`; `tests/inc13.test.mjs` — `an arbitrary evidence note cannot clear a conflicting or unreadable operation`, `an acknowledged operation stays blocking until evidence establishes its records`, `evidence reconciliation cannot close a completed change with a missing audit` |
| Schema 1.3 preserves data, consent and holds; interrupted writes are safe; migration and rollback are executable; no general transactional claim | **Holds, with a corrected rollback statement.** The migration is additive, header-mapped and written as one `setValues` range; existing values are preserved and only `reminders_paused='False'` is backfilled; `Holds` is untouched. The previous "columns are harmless to old code" rollback claim was wrong because the older writer is positional; §3 now gives the accurate procedure. Atomicity is claimed only for the single range write. | `src/services/TenantLease.gs` (`migrateTenantsTabUnderLock_`, `rebuildTabFromRowsUnderLock_`); `tests/inc13.test.mjs` — atomic-failure migration test, pause/consent preservation test |
| T-007/T-016 keep their approved synthetic pause/hold semantics; protected expectations unchanged | **Holds.** The protected `Tenants.csv` has no pause columns, so both rows remain unpaused; `T-007` SMS is still `ALREADY_SUBMITTED` and `T-016` SMS still `SMS_NO_CONSENT_OPTOUT_OR_NUMBER`, and their email decisions are unchanged. The pause mechanism is exercised by synthetic in-memory overrides, not fixture edits; changing the baseline would require the D4 process. | `test-data/csv/ExpectedNotifications.csv`; `tests/inc13.test.mjs` — `the intended T-007/T-016 pause scenarios are enforceable without fixture changes`; 300/300 oracle |
| The 31-day missed-run assessment excludes dates before scheduling activation and intentionally disabled periods; previews do not establish scheduled completion | **Corrected.** The assessment now starts at the earliest recorded non-preview scheduled run and does not run at all when no scheduled execution is recorded. Preview rows (`-DRY` id or `DRY_RUN_*` status) are ignored for completion and review. Intentionally disabled entries remain informational and are excluded from `review_required`. | `src/notifications/Dispatcher.gs` (`isPreviewRunRow_`, `findScheduledRunRowByJobDate_`, `schedulingActivationDate_`); `tests/inc13.test.mjs` — activation-boundary and preview-completion tests |
| Backup/restore preserves audit history, notification identities and newer legitimate business changes | **Holds.** `AuditLog`, `SendLog` and `RunLog` are never replaced; current rows newer than the immutable `INC13_BACKUP_AT` capture time are kept; current rows absent from the backup are kept; backup-only rows are restored; SMS consent is reconciled so a backup never grants consent or clears opt-out. Untimestamped configuration tabs (`Templates`, `FeePolicies`, `Landlords`) take the explicitly confirmed snapshot value — a documented limitation, not a claim of newer-change preservation. | `src/services/Backup.gs`; `tests/inc13.test.mjs` — evidence-preservation/newer-change test, consent/opt-out test, capture-time test |

The corrections do not touch ledger arithmetic, fee or allocation logic, the notification decision oracle, the manifest, dependencies, Script Properties or protected fixtures.

## 5. Independent review

Three read-only reviews were run on the working tree. All blocking and major findings were fixed and re-tested; residual observations are recorded in §11.

### 5.1 Financial integrity — ISSUES FOUND, all blocking/major fixed

- **BLOCKER (fixed):** the Tenants operation digest excluded the pause fields, so a pause-only change compared equal to the stored row. An interrupted pause write could be classified `COMPLETE_AUDIT_PENDING`, and recovery could append a pause audit the tenant row never received. `operationRowDigest_` now includes all three pause fields. Test: `a failed pause write is classified NOT_APPLIED and never gets a pause audit`.
- **MAJOR (fixed):** the public `pauseTenantReminders` / `resumeTenantReminders` wrappers were missing from `src/Code.gs`; the UI was unreachable and the gate test only caught a `TypeError`. The wrappers are added; the test asserts the public functions exist, delegate, and deny a non-owner.
- **MINOR (fixed):** automatic resumption wrote an audit whose after-state did not match the persisted row and deduplicated on a substring. It now persists the resume through the tracked-operation path; tests cover the persisted state and a re-paused window with the same resume date.
- **MINOR (fixed):** evidence reconciliation could close `COMPLETE_AUDIT_PENDING` without the missing business audit. It now refuses and directs the owner to the safe reconcile, which completes the audit first. Test added.
- Confirmed unchanged: ledger math, fee/allocation logic, the 300/300 decision oracle and 194/194 balance oracle; no read path writes.

### 5.2 Security and privacy — no authorization/XSS/privacy/prohibited-mechanism blocker; two acceptance-blocking findings fixed

- The missing public wrappers (above).
- Acknowledged-but-still-blocking operations disappeared from the Ledger recovery panel. `getOperationRecoveryReport_` now returns `blocking_operations`/`blocking_count` including acknowledged operations; the Ledger renders a **Record evidence** action; and unresolved-operation dashboard attention now routes to the Ledger.
- Also fixed: pause-reason contact values are redacted in audit evidence; a malformed delivery mode is reported `INVALID` and requires missed-run review instead of being treated as intentionally disabled; the SMS pre-send guard now has its own pause/operation test.
- Confirmed: every new RPC is owner-gated; identifiers are escaped in data attributes and never concatenated into handlers; no `doPost`, webhook, `UrlFetchApp`, scope, dependency or provider call was added.

### 5.3 Notification and storage — one blocking migration-atomicity defect, fixed

- **BLOCKING (fixed):** the additive schema migrations wrote the new header and then the rows in separate operations. A failure between them could leave a 22-column header over the old row order; a retry would see a canonical header and never repair it. All three migrations (Properties, Leases, Tenants) now use `rebuildTabFromRowsUnderLock_`, which writes the header and every row in one `Range.setValues` call. Test: `migration writes header and rows atomically; a failed write leaves the legacy tab intact`.
- **Restore header/shadowing (fixed):** restore now refuses a target tab with an unknown, duplicate or surplus header column instead of writing canonical values under a non-canonical header; the header and rows are written atomically and surplus rows are cleared afterwards. Test: `restore refuses a non-canonical target header`.
- **Restore capture time (fixed):** `createBackup` records an immutable `INC13_BACKUP_AT` timestamp in the backup file description; `backupCaptureMs_` prefers it, then Drive's last-updated time, then the newest row timestamp. Renaming or moving a backup no longer changes which changes are considered newer.
- **Restore audit evidence (fixed):** a failed restore audit append is reported as `audit_recorded:false` with a warning, matching `createBackup`. Test added.
- **Untimestamped configuration tabs (documented):** `Templates`, `FeePolicies` and `Landlords` have no business timestamp, so an explicitly confirmed restore takes the snapshot value. The merge docstring and §11 now state this instead of overclaiming newer-change preservation.
- **Missed-run review (fixed):** the review is bounded to the 31-day window, returns `ALREADY_RECORDED` when run evidence exists, derives `review_required` from the channel modes (including `INVALID` config), and counts prior submission evidence directly from `SendLog` so preview-time pause or operation suppression cannot hide an earlier attempt. Tests cover the window, already-recorded and disabled cases.
- **Test gaps (closed):** generic save now submits conflicting pause fields and proves they are ignored; a plain preview of an expired pause is proven side-effect free; pause-vs-SMS-opt-out precedence is tested; migration and restore failure injection are tested. The protected `T-007`/`T-016` baseline rows remain unpaused by design (D4).

## 6. Protected fixture impact

**None.** No file under `test-data/` and no pinned integrity metadata changed. The scan reports protected fixtures 24/24 unchanged. The intended `T-007`/`T-016` synthetic pause scenarios are represented by synthetic INC-13 tests and the documented operational pause; changing the protected rows remains subject to separate D4 owner authorization.

## 7. Outstanding PRE gates and external prerequisites

Full detail is in `docs/READINESS-CHECKLIST.md` and `docs/OPERATIONS.md` §6. Responsible party is the owner/landlord unless stated.

| Gate | Status after the INC-13 merge | Remaining evidence / responsible party |
|---|---|---|
| PRE-01 | **Pending** | Redacted real source workbook/columns; owner supplies. Production mapping remains blocked |
| PRE-02 | **Pending** | Real roster/contacts/permissions; owner supplies |
| PRE-03 | **Pending** | Signed lease terms and rent; owner supplies |
| PRE-04 | **Partial** | Fixed amount/due day/grace confirmed; per-lease verification remains owner work |
| PRE-05 | **Implementation complete, sign-off pending** | Code gate plus INC-13 operation suppression; owner signs off the reconciliation procedure and the verifiable-state evidence rule |
| PRE-06 | **Pending** | LIVE email account/capacity and production sender/reply-to; owner + Google |
| PRE-07 | **Pending** | Twilio credentials, Messaging Service, 10DLC/A2P registration, funding/balance, consent attestations; owner + Twilio |
| PRE-08 | **Pending** | Approved production timezone and send window; owner |
| PRE-09 | **Pending** | Production copy/templates, LIVE destinations, retry/escalation policy; owner |
| PRE-10 | **Implementation complete, configuration pending** | Restricted backup folder ID; owner |

No external prerequisite is claimed as satisfied. No provider or Google-hosted verification was performed.

## 8. Owner-operated DEV deployment runbook (not executed here)

Steps 1–6 are read-only preparation. Steps 7–10 change the DEV project and require separate deployment authorization.

1. Confirm PR #32 is merged and `main` contains `d68353d` (or a later documentation commit). Record the exact commit.
2. `git switch main && git pull --ff-only origin main && git status --short`.
3. `npm ci --ignore-scripts && npm run prepare && npm run check && npm audit --audit-level=high`.
4. Verify the DEV target: `npx clasp --project .clasp.dev.json show-authorized-user`, `npx clasp --project .clasp.dev.json list-deployments`, `npx clasp --project .clasp.dev.json list-versions`. Confirm the project is DEV and owner-executed/owner-only; stop otherwise.
5. Record the version currently serving the DEV deployment and its deployment ID as the rollback target. Do not invent a version number.
6. Make a private copy of the DEV workbook and record its name/time. Do not export it into the repository.
7. `npx clasp --project .clasp.dev.json push` and `npx clasp --project .clasp.dev.json show-file-status`.
8. `npx clasp --project .clasp.dev.json create-version "INC-13 production hardening d68353d"`.
9. `npx clasp --project .clasp.dev.json update-deployment <DEPLOYMENT_ID> -V <NEW_VERSION> -d "INC-13 d68353d"`.
10. Open the DEV web app as the owner and confirm: email/SMS `DISABLED`, kill switches safe, `FEE_AUTO_POST_ENABLED` false, no trigger; the `Tenants` header was additively migrated on first tenant save (three pause columns before `updated_at`, existing consent/opt-out values preserved); the pause UI works; Settings → Data readiness runs; Ledger and Notifications load.

**Rollback.** `npx clasp --project .clasp.dev.json update-deployment <DEPLOYMENT_ID> -V <ROLLBACK_VERSION>`. `<ROLLBACK_VERSION>` is the version that was actually serving DEV before this deployment (read it from `list-deployments` in step 5; do not hardcode it). Because the 1.3 `Tenants` columns precede `updated_at`, a plain code rollback against a migrated workbook is **not** workbook-compatible for tenant writes. See §3: prefer a forward-fix; otherwise restore the pre-migration workbook backup or remove the three `reminders_paused*` columns from the header and all rows before redeploying. Keep delivery `DISABLED` and suspend mutations until a save round-trip and `verifyTabs()` are clean. Do not use `initializeTabs()`.

## 9. Manual acceptance checklist (owner, not executed here)

### Reminder pauses
1. Open a tenant → Pause reminders. An empty reason is rejected.
2. Pause indefinitely; the tenant shows a paused badge and the preview suppresses both channels for all three workflows.
3. Pause with a future resume date; before the date it is paused; on/after the date it is eligible again and no missed notice is sent.
4. Resume manually; consent, opt-out and holds are unchanged.
5. A Ledger entry exists for pause and resume; a repeated identical pause creates no duplicate entry.
6. A generic tenant edit does not clear a pause.

### Scheduler and missed runs
1. Reminders shows scheduler installation and run health; partial/unknown/running runs are visible.
2. Missed dates while delivery is disabled are marked as intentionally disabled; with a live channel they require review.
3. With no recorded scheduled run, or only preview rows, no date is reported as a missed scheduled run; dates before the first recorded scheduled run are not reported.
4. A recorded preview does not make its date look like a completed scheduled run.
5. Review latest missed run shows current counts and prior submission matches; nothing is sent.
6. No automatic replay occurs.

### Operations and readiness
1. Settings → Data readiness reports rent/fee/relationship/operation issues without writing.
2. An unresolved operation appears in Dashboard Needs attention and the Ledger recovery view.
3. Acknowledgement leaves the tenant suppressed. Evidence reconciliation restores eligibility only for a verified partial/review state; a conflicting or unreadable operation is refused with a repair instruction, and a missing-audit operation requires the safe reconcile.
4. An unreadable/unscoped operation holds the whole run in the preview.

### Backup
1. Create a backup; a `BACKUP_CREATED` row exists with the owner actor.
2. Verify it; `BACKUP_VERIFIED` exists.
3. Restore a backup into a disposable DEV workbook; `AuditLog`/`SendLog`/`RunLog` are unchanged and a newer tenant edit survives.
4. Do not perform destructive restore tests on the live DEV workbook.

### Safety
1. Email and SMS remain `DISABLED`; no trigger; `FEE_AUTO_POST_ENABLED` false.
2. No real email/SMS, provider call, Script Property change or production workbook access is performed for acceptance.

## 10. Verdicts

**Engineering readiness: PASS** — local implementation, security, data, financial and notification gates pass, with independent review and unchanged oracles.

**Production GO/NO-GO: NO-GO** — unchanged. Delivery is disabled; PRE-01 through PRE-10 external evidence, explicit activation authorization, provider registrations, funding, consent and scope review remain outstanding. Engineering PASS does not establish production GO.

## 11. Remaining limitations and blockers

1. **No Google-hosted verification or deployment.** All evidence is synthetic/local. Real workbook I/O, the rendered UI, Apps Script quotas and the actual scheduler runtime require separately authorized DEV acceptance.
2. **Operation suppression can hold a whole run.** If a tracked operation's affected records cannot be identified, notifications fail closed until the owner reconciles with evidence. This is intentional, bounded to unresolved operations, and visible in readiness/dashboard/Ledger.
3. **Acknowledgement is not reconciliation.** An acknowledged partial/conflicting operation keeps notifications suppressed until evidence is recorded; this is deliberate.
4. **Restore is not transactional.** It writes business tabs one at a time; a failure is reported per tab and evidence tabs are preserved. It does not roll back a partially restored tab; the owner reviews and retries or restores again.
5. **Backup capture time** prefers the immutable `INC13_BACKUP_AT` description recorded at creation, then Drive's last-updated time, then the newest row timestamp. A restore cannot preserve a newer change for a tab with no timestamp; `Templates`, `FeePolicies` and `Landlords` therefore take the explicitly confirmed snapshot value.
6. **Restore performs one bounded Drive metadata read while holding the script lock.** It is a metadata lookup, not a provider message call, and it remains inside the owner-confirmed restore action.
7. **Restore does not invalidate a stored reconciliation READY marker.** Under Simplified MVP 1.2 overdue eligibility no longer gates on READY, so this is not a live send path; it remains a dashboard/readiness consideration if the rules are later widened.
8. **Operation suppression is tenant-scoped where the intent identifies the record.** Operations that only replace `Templates`, `Settings`, `FeePolicies` or `Landlords` are outside the notification-scope list; template selection and configuration conflict checks still fail closed at preview/dispatch. This is a deliberate boundary.
9. **Reconciliation evidence is owner-attested, but only for a verifiable state.** The application now refuses to clear `CONFLICT`, `UNREADABLE` or missing-audit operations with a note, and records the verified per-write states; it still cannot independently verify the truth of a free-text reference for an allowed `PARTIAL`/`FAILED_REVIEW` state. The owner is the trust anchor.
10. **Scheduling activation is evidence-based.** No trigger-install timestamp is persisted (and INC-13 adds no Script Property), so the missed-run boundary is the earliest recorded non-preview scheduled run. A scheduler installed but never executed produces no activation evidence and therefore no missed-run entries; scheduler installation and run health are surfaced separately on the Reminders page.
11. **Synthetic fixtures are unchanged.** `T-007`/`T-016` are not pre-paused in the protected baseline; a fixture change would require the D4 independent review and separate owner authorization.
12. **No automatic missed-run replay and no automatic retry of ambiguous provider outcomes.** Recovery is an explicit owner action.
13. **The full scheduler installation/removal and production activation remain separately authorized.** INC-13 implements the safety, evidence and review interfaces; it does not activate delivery.

## 12. Pull request record

| Item | Value |
|---|---|
| Pull request | **#32** — https://github.com/gkamga/rent-lease-reminders/pull/32 → `main` (MERGED) |
| Base | `main` @ `7f293c8` |
| Implementation commit | `b5102bf` |
| Final-verification corrections | `e383b61` |
| Report/docs commits | `fdaf0d4`, `6d0a438`, `20a312b`, `0baf53f`, and this post-merge documentation commit |
| PR CI | **Runs 47183633615 / 47183645352 — success** on `e383b61` |
| Merge | **`d68353d`** — normal merge commit, 2026-12-03 |
| Post-merge CI | **Run 47183900807 — success** on `d68353d` |
| Deployment | **Not performed** (not authorized by INC-13) |

## 13. Owner acceptance (2026-12-03)

The owner accepted INC-13 as an engineering baseline on 2026-12-03. The DEV project serves version 29 with schema 1.3, and the accepted commit is `8c2e94a` (949 Node + 15 Python = 964 tests). The annotated tag `inc-13-accepted` marks that commit. Acceptance is engineering acceptance only; it does not approve production, deployment, provider activation, delivery or migration.

Production commissioning Stage 1 verified the two remaining safety requirements and found both insufficient as specified: the scheduler activation boundary is inferred from recorded runs rather than persisted explicitly, and evidence-based reconciliation can clear a mixed multi-record `PARTIAL` without proving cross-record consistency. Both findings, the smallest proposed corrections and the required tests are recorded in `docs/PRODUCTION-COMMISSIONING.md` §5. No correction was implemented. Production remains **NO-GO**.
