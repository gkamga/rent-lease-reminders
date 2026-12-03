# INC-12 Report — Dedicated Ledger, Notifications Reporting, Audit Integrity and Late-Fee Explanation

**Status: ACCEPTED (owner acceptance 2026-12-02).** MERGED TO `main` AS `542dbd9` (PR #30; final `main` `7f293c8`). Owner authorization: INC-11 formally accepted 2026-12-01; INC-12 authorized the same day; the focused final acceptance corrections were authorized 2026-12-02; PR #30 was merged with a normal merge commit on 2026-12-02. The owner confirmed all eleven INC-12 acceptance checks passed, including reliance on automated evidence for controlled failures and unavailable provider outcomes, and formally recorded INC-12 as **ACCEPTED**. This report is synthetic/local evidence plus the recorded remote CI result; no DEV or PROD deployment, Script Property change, trigger installation, provider call, email, SMS or automatic fee posting occurred. All local and remote gates pass: **896 Node + 15 Python = 911 tests, 0 failures**, with protected fixtures unchanged. Final PR HEAD `ba9d4f6`; post-merge CI run 46997440369 succeeded. See §20.

---

## 1. Scope implemented

| Authorization area | Result |
|---|---|
| FR-05 dedicated Ledger tab | Read-only, owner-gated, plain-language, filtered, sorted, paginated, CSV-exportable. |
| FR-07 dedicated Notifications tab | Read-only, owner-gated, evidence-based statuses, historical amounts, LIVE/TEST/preview/unknown separation, summaries, filters, CSV export. |
| Audit integrity (Part B) | Durable `OPERATION_*` markers around multi-write and audit-bearing mutations; bounded owner-authorized reconciliation; failure-injection tests. |
| Late-fee explanation (Part D) | Candidate listing distinguishes total contractual unpaid rent from the provable tenant contribution; no eligibility or amount change. |
| Preservation (Part F) | INC-09/10/11 behavior and all protected oracles unchanged. |

## 2. Branch and commits

| Item | Value |
|---|---|
| Base | `main` @ `050f94a` (identical to `origin/main`; clean working tree) |
| Feature branch | `inc-12-ledger-notifications` |
| INC-11 acceptance docs | Commit `8d34b0f` |
| INC-12 implementation | Commit `a7e6130` |
| Report/docs | Commit `134cf3b` |
| Focused acceptance corrections | Commit `ba9d4f6` (final PR HEAD) |
| Pull request | **#30** — https://github.com/gkamga/rent-lease-reminders/pull/30 → `main` |
| Merge | Normal merge commit `542dbd9` on 2026-12-02 |

## 2.1 Focused final acceptance corrections (owner authorization 2026-12-02)

This section records the narrow corrections applied after the completion report. It does not re-open the accepted INC-12 scope.

| Acceptance item | Correction | Evidence |
|---|---|---|
| Import operation integrity | `executeImport_` now validates completely, builds every target row set before writing, records a durable `OPERATION_STARTED` with per-tab replacement digests and counts, writes one tab at a time, and commits `IMPORT_APPLIED` + `OPERATION_COMMITTED` together. A failure records `IMPORT_PARTIAL`/`IMPORT_FAILED` (never `IMPORT_APPLIED`) and keeps the STARTED marker. `AuditLog` is an append-only protected journal and is never replaced by import, so the recovery evidence cannot be erased and a baseline reset cannot destroy audit history. | `src/services/Import.gs`, `src/services/Operations.gs`, `src/services/Schema.gs`, `tests/inc12.test.mjs`, `tests/import.test.mjs`, `tests/schema.test.mjs` |
| Destructive clear-then-write persistence | `setRows_` writes the replacement matrix before removing surplus rows; a failed trailing clear cannot erase the new content. Ordinary record updates (`Properties`, `Tenants`, `Leases`, `OutstandingRent`, `FeePolicies`) now use targeted `updateRowByKey_`/`appendRows_` through `applyRowWritesUnderLock_` instead of whole-tab replacement. Whole-tab replacement remains only for import, explicit backup restore and one-time additive schema migration. | `src/services/Storage.gs`, `src/services/TenantLease.gs`, `src/services/OutstandingRent.gs`, `src/services/LateFee.gs`, `tests/inc12.test.mjs` |
| Notification submission counting | A confirmed submission and the latest delivery outcome are separate facts. `ACCEPTED`/`DELIVERED`/`UNDELIVERED` count as confirmed submissions; `UNDELIVERED` requires recorded provider evidence (a provider reference) before it is counted; `FAILED`/`UNKNOWN_REVIEW` do not. Summary adds delivered/undelivered/awaiting counts, unique tenants include confirmed-but-undelivered submissions, and duplicate rows collapse by evidence strength. | `src/services/Reporting.gs`, `src/ui/Index.html`, `tests/inc12.test.mjs` |
| Recovery integrity | Added abrupt-interruption tests with no failure marker, acknowledgement-vs-reconciliation assertions, duplicate-recovery checks, and import retry/convergence checks. Recovery treats a business audit as already recorded when only `updated_at` differs, so a retry that completes an interrupted cross-tab write never causes a duplicate/fabricated audit. The STARTED row alone remains sufficient; an acknowledgement records review and never claims a financial correction. | `src/services/Operations.gs`, `tests/inc12.test.mjs` |
| Historical reporting identity | Ledger labels a property snapshot as `RECORDED` and a current lookup as `CURRENT`; lease events never invent a property. Notifications label current tenant/property lookups and keep the masked recipient recorded at submission; missing values are unavailable. | `src/services/Reporting.gs`, `src/ui/Index.html`, `tests/inc12.test.mjs` |
| Representative performance | Added a 10,000-record synthetic audit + notification history test covering filters, sorting, bounded pagination, whole-scope summaries, CSV export and constant bulk-read counts. | `tests/inc12.test.mjs` |

No schema column, tab, Script Property, OAuth scope, dependency, trigger, delivery mode or protected fixture changed.

## 3. Changed-file inventory

| File | Purpose |
|---|---|
| `src/services/Operations.gs` (new) | Durable operation journal (reuses `AuditLog`), state classification, bounded recovery, per-tab row digests. |
| `src/services/Reporting.gs` (new) | Pure Ledger and Notifications builders, filters/sorting/pagination, CSV escaping and formula-injection guard; evidence-based submission/delivery counting; historical-basis labels. |
| `src/services/Storage.gs` | `setRows_` writes before clearing surplus rows; `applyRowWritesUnderLock_` targeted create/update helper. |
| `src/services/Schema.gs` | `AuditLog` added to `PROTECTED_TABS_`; the append-only journal cannot be replaced by import. |
| `src/Code.gs` | Six owner-gated read/export RPCs; Settings `getAuditLog` now excludes operation-control rows; `importData` surfaces `operation_id`/`partial`/`recovery_required`. |
| `src/services/TenantLease.gs` | Tracked mutations converted to targeted row writes (Tenants/Leases/Properties); `saveTenant_` (cross-tab), `saveLease_`, `saveProperty_`, `deactivateProperty_`, `deactivateTenant_`, and the single/bulk SMS authorization, disable and opt-out mutations. |
| `src/services/OutstandingRent.gs` | `saveOutstandingRent_` tracked and written to the single record. |
| `src/services/LateFee.gs` | Tracked `approve`/`waive`/`adjust`; corrected candidate explanation (`feeChargeUnpaidExplanation_`, `recordedLateFeeBasis_`); fee-policy save uses targeted writes. |
| `src/services/Import.gs` | Import batch operation: full validation before writes, durable per-tab replacement intent, truthful `IMPORT_APPLIED`/`IMPORT_PARTIAL`/`IMPORT_FAILED`, `operation_id`/recovery fields. |
| `src/ui/Index.html` | Top-level Ledger and Notifications tabs, tables, filters, pagination, details modals, recovery banner, CSV download; current-basis labels; submission/delivery details; mobile card layout. |
| `eslint.config.mjs` | Global inventory for the new modules, helpers and public RPCs. |
| `tests/inc12.test.mjs` (new) | 61 focused reporting, import, failure-injection, recovery, historical-identity, counting, protected-journal and 10,000-record scale tests. |
| `tests/helpers/apps-script.mjs`, `tests/{dashboard,late-fee,holds,rent-ledger,tenants}.test.mjs` | Load the two new modules. |
| `tests/{ui,tenants}.test.mjs`, `tests/tooling.test.mjs` | Updated for the two new tabs, the upload file list, and the intentional `OPERATION_*` control rows. |
| `tests/{import,schema}.test.mjs` | Updated to expect `AuditLog` as a protected/skipped import tab. |
| `README.md`, `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md`, `docs/INC-11-REPORT.md` | Status/acceptance/traceability. |

No schema column, Script Property, OAuth scope, dependency, trigger or delivery-mode change.

## 4. Ledger (FR-05)

- **Navigation:** a dedicated top-level **Ledger** tab, separate from Settings → Recent activity.
- **Source of truth:** the existing `AuditLog`; no competing history store. `OPERATION_*` control rows are excluded from the business view.
- **Columns:** Date & Time, Operation (plain language), Property, Tenant, Details, Performed By.
- **Details modal:** previous and new values as labelled pairs, affected entity type/id, tenant and snapshot property, reason, operation id, and recovery text when applicable. Raw JSON is never the primary description.
- **Plain-language mapping:** e.g. `LEASE_UPDATED` with a `tenant_rent_cents` change renders "Lease updated — Tenant Rent changed from $450.00 to $500.00." Internal field names are not shown.
- **Historical identity:** tenant names resolve by id even when the tenant is inactive; a tenant event uses the property id stored in the snapshot, and a lease event shows no property (it was never recorded). A property event uses the label recorded in its snapshot (`property_basis: RECORDED`); a current tenant/property name is labeled `CURRENT` in the details rather than presented as historical.
- **Missing evidence:** unparseable legacy snapshots fall back to the recorded reason; the raw value is never shown and nothing is fabricated.
- **Filters:** date range, category, property, tenant, performed-by, free-text search; newest-first default and oldest-first option; clear filters; matching-result count; bounded page size (50 default, 200 max) with Previous/Next; empty/loading/error states.
- **CSV export:** exports every matching row (not just the visible page), with RFC-style quoting and a leading apostrophe on any cell beginning `=`, `+`, `-`, `@`, tab or CR. Export is capped at 20,000 rows and reports `truncated` rather than silently truncating.
- **Read-only:** no edit, delete or clear actions; every read/export RPC calls `requireOwner_()`.

## 5. Audit coverage matrix

| Operation | Action | Captured | Ledger rendering |
|---|---|---|---|
| Property create / modify / deactivate | `PROPERTY_CREATED/UPDATED/DEACTIVATED` | Yes (INC-09, now tracked) | Property added/updated/deactivated + field diff |
| Tenant create / modify / deactivate | `TENANT_CREATED/UPDATED/DEACTIVATED` | Yes (tracked) | Tenant added/updated/deactivated + field diff (contact masked) |
| SMS authorization / disable / opt-out | `TENANT_SMS_*` | Yes (existing, now tracked) | Plain-language authorization labels |
| Lease create / modify / renew / status / supersession / dates / due day | `LEASE_CREATED/UPDATED` | Yes (tracked) | Lease added/updated + money and date diff |
| Tenant Rent / Total Rent / Late Fee Amount | `LEASE_UPDATED` | Yes | Money diff sentences |
| Outstanding rent create / modify / settle | `OUTSTANDING_RENT_SAVED` | Yes (tracked) | Amount and as-of diff |
| Late-fee approve / waive / adjust | `LATE_FEE_*` | Yes (tracked) | Amount/status diff |
| Payments / reconciliation / holds | existing actions | Yes | Plain-language labels + values |
| Import | `IMPORT_APPLIED/PARTIAL/FAILED` | Yes (now a tracked batch operation) | Applied tabs, counts, per-tab digests, operation id; partial never reported as full success |
| Reminder pauses | — | **Not implemented (INC-13)** | Reserved; not represented as enforced |

No missing coverage beyond INC-13's explicitly deferred reminder pauses.

## 6. Audit write-consistency design (Part B)

Business rows and their `AuditLog` rows are separate spreadsheet writes. INC-12 makes the gap detectable and recoverable without a transaction engine, second store or new schema:

1. **Validate fully** (owner gate, inputs, amounts, ids, relationships, headers) with no writes.
2. **Append `OPERATION_STARTED`** to the existing `AuditLog` under the script lock, carrying a redacted intent: action, entity, actor, time, the exact writes (tab, key, kind, before/after digests) and the exact business-audit payloads. If this append fails, the mutation aborts and nothing is written.
3. **Perform the business write(s)** (Tenants, Leases, Properties, OutstandingRent, Charges).
4. **Append the business audit row(s) and `OPERATION_COMMITTED` in one append**, so success evidence and its completion marker land together.
5. **On any exception**, re-read persisted state, classify the operation and append a best-effort `OPERATION_FAILED`; return a truthful `partial`/`recovery_required` result with an owner-facing message (never a stack trace).

Row digests are non-reversible hashes of the canonical business signature (no contact values stored). The intent stores the same redacted payloads the normal business audit would store, so recovery can append a faithful audit row with the original actor and timestamp.

**Recovery** (`getOperationRecoveryReport_`, `reconcileOperation_`):
- `COMPLETE_AUDIT_PENDING` (business present, audit missing) → append missing business audits **unless an equivalent row already exists**, plus `OPERATION_RECOVERED`. Never duplicates.
- `NOT_APPLIED` → append `OPERATION_RECOVERED` only; no fabricated business event.
- `PARTIAL` / `CONFLICT` / `UNREADABLE` → refuse automatic action; require an explicit acknowledge with a reason after manual review. Business data is never overwritten.
- Recovery preserves the original operation time and actor; it never falsifies them.

**Imports (whole-tab replacement).** `executeImport_` records a STARTED intent whose writes are `kind: 'replace'`, one entry per tab, with the tab name, row count and a full-row before/after digest. It writes one tab at a time and stops at the first failure. The success audit (`IMPORT_APPLIED`) and `OPERATION_COMMITTED` are appended together; a failure records `IMPORT_PARTIAL`/`IMPORT_FAILED` and the failure marker. Recovery classifies each tab as present, not applied or conflicting by comparing the whole-tab digest, so an interrupted import is never reported as fully applied. An import is a replacement, not an append, so a retry is idempotent and cannot duplicate rows. `AuditLog` is protected from import replacement: it is the append-only journal and audit history, and replacing it would erase the evidence used to detect and reconcile an interrupted import. A baseline reset must exclude `AuditLog`; existing audit history is preserved.

**Storage safety.** `setRows_` now writes the new matrix before removing surplus rows. A failure while removing surplus rows leaves the new content intact; an incomplete replacement is classified `CONFLICT`, not a clean success. Ordinary record updates no longer use `setRows_` at all: they use targeted `updateRowByKey_`/`appendRows_` through `applyRowWritesUnderLock_`, so an unrelated row is never cleared.

**Guarantees and limits:** locking serializes mutations and `withLock_` flushes writes under the lock, but it is **not rollback**. Google Sheets provides no cross-tab or cross-range transaction. Whole-tab replacement remains necessary for imports (which express a replacement, including row removal), explicit backup restore, and one-time additive schema migration. A failure inside the replacement write itself is outside the journal's reach; the operation is classified `CONFLICT` by digest rather than silently "no change", and the owner can reconcile or restore from the pre-import backup. This is documented, not claimed away.

## 7. Failure-injection matrix (actual results)

All cases run in `tests/inc12.test.mjs` against a fake runtime that injects a write failure at a chosen ordinal.

| Injected failure | Result |
|---|---|
| Validation failure | No business change, no operation row (`validation failure writes nothing`). |
| Durable-tracking append failure (AuditLog write #1) | Mutation aborts before any business write; message states nothing changed. |
| First business write failure (Tenants) | No business change; `OPERATION_STARTED` remains; `partial:false`; recoverable. |
| Second business write failure (Leases) | Tenants persisted, Leases not; `partial:true`; recovery classifies `PARTIAL`; auto-reconcile refused; acknowledge with reason closes it. |
| Audit commit failure (AuditLog write #2) | Both business writes persisted, no business audit; recovery classifies `COMPLETE_AUDIT_PENDING`; reconcile appends both audits + recovery marker; second reconcile is a no-op. |
| Retry after interrupted operation | Retry is a no-op (`unchanged:true`); recovery adds exactly one audit per changed record; no duplicate rows. |
| Failed write then a *successful* retry that converges | The failed operation is `FAILED_NOT_APPLIED`; reconcile closes it with **no** business audit; only the retry's own audit exists (no fabricated duplicate). |
| Retry after successful operation | Second save returns `unchanged:true`; no duplicate audit entry. |
| Recovery after a later conflicting change | Classified `CONFLICT`; no audit fabricated; later value preserved; acknowledge-with-reason closes it. |
| Concurrent/nested lock | Nested acquisition is rejected, not deadlocked (`Could not acquire script lock`). |
| Successful recovery | Accurate recovery evidence, no duplicate financial effect. |
| Late-fee double approval | Second `approveLateFee_` returns `alreadyApproved`; one audit row only. |
| Import: second tab write fails | First tab persisted, second unchanged; `IMPORT_PARTIAL` (never `IMPORT_APPLIED`); recovery `PARTIAL`; acknowledge required. |
| Import: first write fails | No tab persisted; `IMPORT_FAILED`; recovery `FAILED_NOT_APPLIED`; auto-close adds no business audit. |
| Import: audit commit fails after all tabs | All tabs persisted; no `IMPORT_APPLIED`; recovery `COMPLETE_AUDIT_PENDING`; one reconcile appends `IMPORT_APPLIED`; second reconcile is a no-op. |
| Import: failure marker cannot be appended | STARTED survives; recovery `PARTIAL` from persisted rows; no dependency on a catch block. |
| Import: trailing surplus-row clear fails | New rows are present, old surplus rows remain; recovery `CONFLICT`; nothing is erased. |
| Acknowledge a partial operation | Outcome `ACKNOWLEDGED_PARTIAL`; business rows and audit are unchanged; no financial correction is implied. |

Independent timestamps are verified across a partial cross-tab failure: the tenant write bumps only the tenant timestamp, the failed lease write leaves the lease timestamp unchanged, and the retry rewrites only the lease.

## 8. Cross-tab tenant/lease consistency

`saveTenant_` is the only tracked multi-record path. It validates Tenant and Lease together before any write, records both intended writes, writes Tenants then Leases, and commits both audits plus the completion marker. A failure after the Tenant write leaves a `PARTIAL` operation; the normal retry completes the lease without rewriting the unchanged tenant, and recovery never duplicates either audit. Tenant-only and lease-only saves are single-write tracked operations. Unchanged saves write nothing and create no operation.

## 9. Notifications (FR-07)

- **Separate from Reminders:** the existing Reminders page remains preview/configuration; the new **Notifications** tab is reporting-only, with no send, resend, retry, mark-delivered, delete or provider activation.
- **Types:** Upcoming rent, Late payment, Lease expiration (mapped from `UPCOMING_RENT`, `OVERDUE_RENT`, `LEASE_RENEWAL`).
- **Columns:** Date & Time, Tenant, Property, Notification, Channel, Amount, Status, Mode; details expose rent period/expiration, masked recipient, run id, event id, failure reason and execution mode.
- **Historical amounts:** read only from `amount_snapshot_cents`; missing evidence shows "Unavailable"; lease expiration shows "Not applicable"; a later rent change never alters history.
- **Runs:** `RunLog` is shown separately; a run is never counted as a sent message.

### Historical evidence inspected

- `EmailDispatcher` reserves an event (`RESERVED`), moves it to `SUBMITTING`, calls `MailApp`, and finalizes `ACCEPTED` when the call returns; a definite rejection is `FAILED` and an ambiguous throw is `UNKNOWN_REVIEW`. MailApp returns no delivery receipt, so email `ACCEPTED` establishes submission only.
- `SmsDispatcher` records `ACCEPTED` with the provider SID only after the provider accepts the message. `SmsStatus.applySmsProviderStatusUnderLock_` considers only rows that are `ACCEPTED` and carry a valid SID, and the pure state machine allows `ACCEPTED → DELIVERED|UNDELIVERED` only. `FAILED` is reachable from `RESERVED`/`SUBMITTING`/owner-resolved `UNKNOWN_REVIEW`, never from `ACCEPTED`.
- `SendLog` stores the latest status; the prior `ACCEPTED` transition is also in `AuditLog` (`NOTIFICATION_EVENT_FINALIZED`, `SMS_DELIVERY_STATUS_UPDATED`). The report uses the state-machine invariant plus the recorded provider reference rather than inventing a receipt or inferring from a missing row. An `UNDELIVERED` row without a provider reference is shown as "submission not established" and is not counted.
- Mode is derived only from the run id the dispatcher already wrote; TEST/preview/unknown rows are excluded from the default LIVE scope.

### Status mapping (evidence-based)

| Channel | Stored status | Displayed | Counts as submitted? |
|---|---|---|---|
| Email | `ACCEPTED` | Submitted to email service | Yes (submission only) |
| Email/SMS | `DELIVERED` | Delivered | Yes (genuine delivery evidence) |
| SMS | `ACCEPTED` | Submitted to provider | Yes (submission only) |
| SMS | `UNDELIVERED` with a provider reference | Accepted, then undelivered | Yes (the earlier provider acceptance is not erased) |
| SMS | `UNDELIVERED` without a provider reference | Undelivered — submission not established | No (legacy evidence is insufficient) |
| Any | `FAILED` | Failed | No (no confirmed acceptance) |
| Any | `UNKNOWN_REVIEW` | Outcome unknown — needs review | No |
| Any | `RESERVED`/`SUBMITTING` | Submission in progress | No |
| Any | `SUPPRESSED`/`HELD` | Not sent | No |
| Any | `BLOCKED` | Blocked | No |

Email `ACCEPTED` is never shown as Delivered; SMS provider acceptance is never shown as Delivered; an ambiguous outcome is neither Failed nor Delivered. A confirmed submission is counted once; the latest delivery outcome (delivered, undelivered, awaiting) is reported separately and never reduces the submission count. `UNDELIVERED` is only reachable from `ACCEPTED` through the send state machine, and the report additionally requires a recorded provider reference so a legacy terminal row without acceptance evidence is not counted.

### Mode separation

Execution mode is derived from the dispatcher's existing run id (`-LIVE`/`-SMSLIVE`, `-TEST`/`-SMSTEST`, `-DRY`); anything else is **Unknown**. The default scope is **LIVE**, so the default summary counts only confirmed live submissions and an empty live history shows zero. Test, preview and unknown history are reviewable by selecting the mode. `ACCEPTED` alone never implies LIVE.

### Counting

Summary metrics span the whole filtered scope, not the visible page. They deduplicate by stable event key, count a confirmed submission for `ACCEPTED`/`DELIVERED`/evidenced `UNDELIVERED`, count email + SMS to one tenant as two submissions and one unique tenant, and exclude failed/unknown outcomes and runs. Delivered, undelivered and awaiting-delivery counts are reported separately. Test/live separation is explicit; the LIVE default excludes TEST, preview and unknown modes from the confirmed live count.

## 10. Late-fee candidate explanation (Part D)

`feeChargeUnpaidExplanation_` now reports, for a partially or fully subsidized lease:
- the **provable tenant contribution** (a recorded basis from the generated fee's note when present, else `max(0, Tenant Rent − reconciled payments by the grace deadline)`), as `unpaid_rent_at_deadline_cents`;
- the **total contractual unpaid rent** separately as `total_contractual_unpaid_cents`;
- an explicit `unpaid_basis` (`TENANT_SHARE`/`TOTAL_RENT`/`UNKNOWN`) and `basis_source` (`RECORDED`/`DERIVED`/`UNAVAILABLE`).

An unrecorded Tenant Rent yields `null` (Unavailable), never a fabricated zero, and never the government-inclusive total. Conventional leases keep the total unpaid basis unchanged. Fee eligibility, fee amount, the single fixed Late Fee Amount, subsidy safeguards, historical posted fees and `FEE_AUTO_POST_ENABLED=false` are unchanged.

## 11. Schema, migration and rollback

- **No schema change.** No new column, tab or Script Property. Operation tracking reuses `AuditLog`; notification mode reuses the existing run id; amounts already exist in `SendLog`.
- Migration: none required. Existing workbooks remain readable; historical rows with missing mode/amount remain "Unknown"/"Unavailable".
- Rollback: revert the code; the added `OPERATION_*` and `IMPORT_*` audit rows are append-only historical evidence and harmlessly remain. No workbook shape changes.

## 12. Security and privacy

- All six new RPCs are owner-gated; the public-endpoint denial suite covers them.
- Ledger and notification text is inserted with `escapeHtml`; row actions use data attributes, never executable ids.
- Contact values remain masked (existing redaction); no raw email/phone, provider payload, credential, Script Property or stack trace is exposed.
- CSV formula injection is neutralized; exports are privacy-safe and exclude message bodies, tokens and raw provider payloads.
- No new scope, `doPost`, webhook, dependency or external service. Delivery guards, mode matrices, kill switches and `FEE_AUTO_POST_ENABLED=false` are unchanged.

## 13. Performance

- Ledger reads `AuditLog` plus `Tenants`/`Properties` once; timezone is resolved once per request; results are bounded and paginated server-side.
- Notifications read `SendLog`/`RunLog`/`Tenants`/`Properties` once; summaries are computed in-memory over the filtered set; payloads are paginated.
- No per-row spreadsheet or network calls. The focused 10,000-record synthetic test (`10,000-record history stays bounded...`) builds audit and notification histories across 50 tenants, 10 properties, 12 periods, all three notification types, LIVE/TEST/PREVIEW/unknown modes and all supported statuses, with missing amounts and unparseable legacy snapshots.
- Measured locally (Node 24, synthetic in-process fake runtime, 2026-12-02): ledger page build **~830–870 ms**, notification page build **~820–850 ms** (run-to-run variance); total suite duration ~8.5 s including CSV exports, the 10,000-row fixtures and all other tests. The first page returns 200 rows while `total_matches` is 10,000; bulk spreadsheet reads are constant (one per referenced tab), not per row; the unfiltered ledger and notification exports are under the 20,000-row cap and report `truncated:false`.
- This is a **local synthetic measurement, not Google-hosted execution time**. Real workbook I/O and Apps Script quotas remain a DEV acceptance item.

## 14. Automated results

| Gate | Result |
|---|---|
| `npm run lint` | PASS |
| Node tests | **896 pass, 0 fail** (835 baseline + 61 INC-12) |
| Python tests | **15/15 pass** |
| Combined | **911 passing** |
| Notification oracle | 300/300 (unchanged) |
| Aggregate run oracle | 3/3 (unchanged) |
| Financial balance oracle | 194/194 (unchanged) |
| `npm run validate:data` | PASS |
| `npm run security:scan` | PASS (161 files; protected fixtures unchanged) |
| Protected fixture pins | 24/24 unchanged |
| `npm run check` | **PASS** |
| Dependency audit (`npm audit`) | 0 vulnerabilities (334 dev dependencies, 1 prod metadata row) |

Intentional test edits: the Settings `getAuditLog` convenience view now excludes operation-control rows (one assertion updated), and one raw `AuditLog` count assertion now filters control rows and additionally asserts the `OPERATION_STARTED`/`OPERATION_COMMITTED` markers. The nav test now expects the two new tabs. The pre-correction undelivered test asserted that an accepted-then-undelivered message was never a submission; it was replaced by the evidence-based table required by the owner (submission and delivery counted separately, with an explicit no-evidence case). The two import-preview tests now expect `AuditLog` to be `SKIPPED` and one fewer ready tab, because the journal is append-only and protected from replacement. No test was skipped, weakened or removed, and the 300/3/194 oracles are unchanged.

## 15. Independent review

Two independent read-only reviews were run on the working tree.

### 15.1 Financial-integrity reviewer — no blocking defect; two non-blocking findings fixed

Verdict: **ISSUES FOUND — no blocking money/authorization defect.** It confirmed no amount, eligibility or INC-10 formula was changed, no fee can be double-posted, and the derived tenant-share computation is integer-safe. It raised:

- **F1 (display, fixed):** a recorded basis from a legacy fee note could exceed the current tenant share and be shown as the tenant's verified obligation. Fix: a recorded basis is used only when `recorded <= tenant`; otherwise `basis_source = UNSUPPORTED`, `unpaid_rent_at_deadline_cents = null`, and the recorded value is exposed separately as `recorded_unpaid_rent_cents`. An unparseable Total Rent no longer implies a conventional lease; it uses the tenant-share basis. The recorded parse is now bounded by `LEDGER_MAX_AMOUNT_CENTS_`. Tests: recorded-above-share, fully subsidized with a positive note, unparseable Total Rent.
- **F2 (audit truthfulness, fixed):** an operation that failed before its business write could later converge through a separate retry and be misclassified as "audit pending", so recovery could fabricate/duplicate a business audit. Fix: a recorded `OPERATION_FAILED` marker is authoritative. Recovery completes an audit only when the failure marker already recorded `COMPLETE_AUDIT_PENDING` and the state still matches; a `NOT_APPLIED` failure becomes `FAILED_NOT_APPLIED` (auto-closed with no business audit); any other failure stays review-only. The `Charges` digest now includes `note` so retries are distinguishable. Tests: failed write + successful retry + reconcile produces no extra modification row.
- **F3 (observation, fixed):** `saveOutstandingRent_` re-audited identical values. Fix: an identical re-save now returns `unchanged:true` and writes nothing, matching the other record types.
- **F4 (observation, documented):** imports are tab-level audited (`IMPORT_APPLIED/PARTIAL/FAILED`) but not wrapped in the operation journal. This is recorded as a limitation; imports are an owner-gated administrative path, not a per-record financial mutation.

### 15.2 Security, privacy, reporting and UI reviewer — no blocking defect; two non-blocking findings fixed

Verdict: **No blocking defects.** It independently confirmed: all six RPCs reach `requireOwner_()` first and no non-underscore helpers become RPCs; CSV formula-injection neutralization and quoting; `escapeHtml`/`textContent` for all dynamic output with data-attribute row actions; masked recipients and no payload/secret/stack exposure; evidence-based statuses (no ACCEPTED-as-Delivered, no run counted as a send, mode only from run-id evidence); summaries over the whole filtered scope with LIVE default; and a Notifications page with no send/resend/retry/delete action. Fixed findings:

- **Summary subtitle (fixed):** the "Notifications submitted" tile now says "Confirmed submissions in scope" when the selected mode is not LIVE.
- **Silent read failure (fixed):** `reportSafeRows_` no longer converts a genuine read error into an empty history; a missing optional tab is still a legitimate empty result.

Documented observations (accepted, non-blocking): legacy live sends with no recognizable run-id mode appear only under "All modes" as Unknown; runs are date-filtered only and the UI shows at most 12; date filters ignore rows with blank timestamps (required columns, so low impact); `recipient_masked` is displayed as stored (the dispatcher masks it); a channel that is neither EMAIL nor SMS is labeled Unknown and excluded from the email/SMS counters.

## 15.3 Engineering self-review

- Audit/tooling: example file lists, `eslint` inventory, and tooling upload list updated; all suites load the new modules.
- Security: `security:scan` PASS; formula-injection and escape tests present.
- UI: dedicated tabs, filters, pagination, empty/loading/error states, details modals, mobile card layout, no send controls.

### 15.4 Focused acceptance review (2026-12-02)

**Financial-integrity reviewer — no blocking money/authorization defect; two major audit-truthfulness findings fixed.**

- **F1 (fixed): duplicate/fabricated recovery audit after a silent interruption.** A process killed between the Tenants and Leases writes leaves no `OPERATION_FAILED`; a later retry completes the lease and writes its own `LEASE_UPDATED` audit with a new `updated_at`. Recovery classified the old operation `COMPLETE_AUDIT_PENDING` and appended a second lease audit. Fix: `operationAuditPayloadsEquivalent_` treats a recorded audit as equivalent when every business field and identifier matches and only `updated_at` differs; recovery then reports `AUDIT_ALREADY_PRESENT`/`audit_added: 1` instead of duplicating. Test: `a silent interruption followed by a retry never fabricates a duplicate audit`.
- **F2 (fixed): `AuditLog`-including import outside the journal.** An import could replace the audit history, and an interruption after that replacement could be misclassified as "no business change", with no digest for the replaced journal. Fix: `AuditLog` is now in `PROTECTED_TABS_`; the import preview reports it `SKIPPED`, execution never replaces it, and the append-only history is preserved. Tests: `an import cannot replace the append-only audit history`; the canonical preview tests now assert exactly one fewer ready tab.
- **Latent late-fee write check (fixed):** `approveLateFee_`/`waiveLateFee_`/`adjustLateFee_` now throw if `updateRowByKey_` returns false, so a missing charge cannot produce a success audit. Test: `a late-fee write refuses to commit when the charge row cannot be updated`.
- **Residual risk noted and addressed:** the batch after-digest now projects rows onto the tab's schema columns, matching exactly what `setRows_` persists; extra object keys cannot create a false conflict. Real-Sheets type coercion can still produce a conservative `CONFLICT` (manual review), never a fabricated success.

**Security/privacy/historical reviewer — no blocking defect; one pre-existing reachable digest gap fixed.**

- Confirmed: all six new RPCs reach `requireOwner_`; no accidental public endpoint, new scope, `doPost`, dependency or provider call; import intent/error evidence is redacted and privacy-safe; Ledger/Notifications CSV and HTML escaping/formula neutralization are intact; current-vs-recorded basis labels are accurate; the Notifications page has no resend/retry/mark-delivered control; `importData`/`fullImport_` return the operation id and recovery flag.
- **Material observation (fixed): tenant consent was outside the record-scoped digest.** `tenantBusinessSignature_` deliberately excludes `sms_consent`/`sms_opt_out` for FR-04 change detection, but `operationRowDigest_('Tenants', row)` used it directly. An interrupted SMS authorization that never persisted could therefore match its intended after-state and be recovered as `COMPLETE_AUDIT_PENDING`, appending a false `TENANT_SMS_AUTHORIZED` audit. Fix: the operation digest now includes consent/opt-out (the FR-04 signature is unchanged). Test: `an interrupted SMS consent write is never recovered as a saved authorization` (status `FAILED_NOT_APPLIED`, no consent audit).
- Verified at the final tree: 896 Node tests pass, 15 Python pass, lint/security/data validation pass, protected fixtures unchanged.

## 16. Limitations and residual risks

1. **No Google-hosted verification.** No DEV/PROD deployment was made; all evidence is synthetic/local. Runtime performance, real workbook sizes and the actual rendered UI require separately authorized DEV acceptance.
2. **No historical mode for pre-INC-12 sends** where the run id does not encode a mode; shown as Unknown, never inferred.
3. **No backfill of missing historical amounts or provenance.** They remain Unavailable.
4. **Google Sheets is not transactional.** Whole-tab replacement remains necessary for imports, explicit backup restore and one-time additive schema migration. A failure inside the replacement write itself cannot be rolled back; the operation is classified `CONFLICT` by digest, the new content is written before surplus rows are removed, and the owner can reconcile or restore from the pre-import backup. Ordinary record updates no longer use whole-tab replacement. Locking is serialization, not rollback.
5. **Reminder pauses remain INC-13** and are not represented as enforced.
6. **Import audit is batch-level**, not one row per imported record. The journal records the operation id, each affected tab, row counts and full-row digests; it does not create thousands of per-record audit rows. This is sufficient to detect and reconcile an incomplete import, but it is not a per-record history of an import reset.
7. **The audit journal is not importable.** `AuditLog` is protected from import replacement because it is the append-only journal and audit history. A baseline reset must exclude `AuditLog`; existing audit history is preserved. This is a deliberate integrity constraint, not a failure to implement audit-history replacement.
8. **`saveFeePolicy_` is a configuration write**, not a financial mutation. It now uses targeted writes, but its audit row is still appended separately rather than through the operation journal; a crash between the policy/link write and the audit append is not journal-tracked. Existing fee calculation, eligibility and approval rules are unchanged.

### Residual whole-tab replacement limitation (exact evidence)

1. **Affected operation.** `executeImport_` replaces whole tabs (the only way to express the supported import, including row removal), explicit `restoreFromBackup_` (a workbook restore, not normal recovery), and one-time additive `migratePropertiesTabUnderLock_`/`migrateLeasesTabUnderLock_` schema rewrites.
2. **Failure boundary.** Between the replacement `setValues` and the removal of surplus old rows, or inside the replacement write itself. Google Sheets provides no cross-range transaction.
3. **Information at risk.** A failed write could leave stale surplus rows or a partially replaced range. The new rows are written first, so a trailing-clear failure does not erase them.
4. **Why a simpler safe pattern is unavailable.** A per-row loop cannot express a replacement that removes rows, and would be an unbounded number of Sheets calls. The existing architecture has no staging store or database transaction. `setRows_` is the smallest safe replacement primitive available.
5. **Durable evidence retained.** `OPERATION_STARTED` with the operation id, tab, row count and full-row before/after digests; the business `IMPORT_*` audit; `OPERATION_FAILED` where it can be appended; `OPERATION_COMMITTED` on success. When the import replaces `AuditLog`, the STARTED row is written inside the new history before any business tab.
6. **Owner reconciliation.** The Ledger recovery banner lists the operation, status and affected tabs. `COMPLETE_AUDIT_PENDING` can be completed safely; `NOT_APPLIED`/`FAILED_NOT_APPLIED` close without a business audit; `PARTIAL`/`CONFLICT`/`UNREADABLE` require an explicit acknowledge-with-reason. A retry is a whole-tab replacement and is idempotent.
7. **Safeguards.** Full preview validation before any write; stop at the first failed tab; never `IMPORT_APPLIED` for an incomplete import; unresolved operations remain visible until reviewed; ordinary record updates no longer use whole-tab replacement; a later legitimate change turns recovery into `CONFLICT` rather than being overwritten.

## 17. Manual DEV acceptance checklist (owner-operated, not executed here)

### Ledger

1. Ledger appears as a dedicated top-level tab, separate from Settings → Recent activity.
2. Existing historical activity is visible; control rows (`OPERATION_*`) do not clutter the business list.
3. A property create/modify/deactivate, a tenant contact/property change, a Tenant Rent / Total Rent / Late Fee Amount change and an outstanding-rent update each appear with the correct actor and timestamp.
4. A rejected or unchanged save produces no successful audit entry.
5. Date, category, property, tenant and performed-by filters and free-text search behave; Clear filters resets; sorting and Previous/Next work.
6. Filtered CSV export opens safely; a value beginning with `=` is text; historical inactive records remain accessible.
7. Details shows previous/new values, identifiers and operator id; a current tenant/property name is labeled current; no raw JSON or raw contact value is shown.

### Notifications

1. Notifications appears as a dedicated top-level tab, separate from Reminders; default scope is LIVE.
2. With no live history the summary shows zero and an appropriate empty state; TEST/PREVIEW/unknown history is available only by changing the mode.
3. All three notification types are represented; historical amounts are unchanged after a rent edit; missing amounts read Unavailable; lease expiration reads Not applicable.
4. `ACCEPTED` reads "Submitted to email service"/"Submitted to provider"; only a genuine `DELIVERED` reads Delivered; an accepted-then-undelivered SMS reads "Accepted, then undelivered" and is still counted once as a submission.
5. `UNKNOWN_REVIEW` and `FAILED` do not count as submissions; the delivered/undelivered/awaiting tiles reconcile with the table.
6. Filters, sorting and CSV export span the whole matching scope; runs are listed separately and never counted as sends.
7. No resend, retry, mark-delivered or delivery-status control exists.

### Recovery

1. An unresolved operation is visible in the Ledger recovery banner and is actionable.
2. Safe reconcile completes a missing audit only when the persisted business state matches; a second request is a no-op.
3. A partial or conflicting operation requires an explicit reason; acknowledgement is shown as reviewed, not as a successful financial correction.
4. Use local failure-injection tests for destructive/interrupted cases; do not deliberately corrupt the DEV workbook.

### Financial explanation

1. A conventional tenant explanation shows the total unpaid rent as the tenant obligation.
2. A partially subsidized tenant shows the provable tenant share, not the government-inclusive total.
3. A fully subsidized tenant is not assigned personal debt; missing historical basis is Unavailable, not zero.
4. Fee amount, eligibility and authorization rules are unchanged; automatic fee posting remains disabled.

### Safety

1. DEV remains preview-only; email and SMS are DISABLED; no trigger exists; `FEE_AUTO_POST_ENABLED` is false.
2. No actual email/SMS submission, provider call, Script Property change or workbook reset is performed for acceptance.
3. Existing financial records and audit history are preserved.

## 18. Owner-operated DEV deployment runbook (not executed here)

Steps 1–6 are read-only preparation. Steps 7–10 change the DEV project and require the owner's separate deployment authorization; this runbook is a handoff, not an executed action. Use the installed `@google/clasp` 3.4.1 and the repository scripts. Never print or commit the script ID or credentials.

1. **Pin the final main SHA.** After the authorized merge, record `git rev-parse main` (the report's §20 records it). Do not deploy from a feature branch.
2. **Synchronize the repository.**
   ```bash
   git switch main
   git pull --ff-only origin main
   git status --short
   ```
3. **Local validation.**
   ```bash
   npm ci --ignore-scripts
   npm run prepare
   npm run check
   npm audit --audit-level=high
   ```
4. **Verify the DEV project target.**
   ```bash
   npx clasp --project .clasp.dev.json show-authorized-user
   npx clasp --project .clasp.dev.json list-deployments
   npx clasp --project .clasp.dev.json list-versions
   ```
   Confirm the script ID belongs to the private DEV project and the deployment is owner-executed/owner-only. If the identity or project is not DEV, stop.
5. **Verify the current accepted INC-11 version.** Read the version currently serving the DEV deployment from the `list-deployments` output (or `list-versions` and the deployment's version). Record that exact version number as `<INC11_VERSION>`. Do not invent or hardcode it; it is the rollback target.
6. **Back up the private DEV workbook.** In Google Sheets, make a private copy (`File → Make a copy`) and record its name and time. Do not export it into the repository.
7. **Upload the source.**
   ```bash
   npx clasp --project .clasp.dev.json push
   npx clasp --project .clasp.dev.json show-file-status
   ```
8. **Create an immutable version.**
   ```bash
   npx clasp --project .clasp.dev.json create-version "INC-12 dedicated Ledger/Notifications + audit integrity"
   ```
9. **Update the existing deployment** (do not create a second web app):
   ```bash
   npx clasp --project .clasp.dev.json update-deployment <DEPLOYMENT_ID> \
     -V <NEW_VERSION> -d "INC-12"
   ```
10. **Verify disabled delivery, no trigger, owner-only access and preserved data.** Open the deployed web app as the owner and confirm:
    - `getHealth()`/the health panel shows email `DISABLED`, SMS `DISABLED`, dry run on, kill switches safe, `FEE_AUTO_POST_ENABLED` false, no installed trigger.
    - The deployment executes as the owner and is accessible only to the owner.
    - The Tenants/Leases/Charges/Payments counts and the 194 balances match the pre-deploy state; no schema migration is required (INC-12 has no schema change).
    - The Ledger and Notifications tabs load; the recovery banner is empty on a clean workbook.
    If `clasp run getHealth` is available in the owner's GCP setup, it may be used; otherwise use the web app health panel. Do not enable email/SMS to test.
    - Do not include `AuditLog` in any baseline import. It is an append-only protected journal; existing audit history must be preserved. The import preview reports it as `SKIPPED`.

### Rollback

```bash
npx clasp --project .clasp.dev.json update-deployment <DEPLOYMENT_ID> -V <INC11_VERSION>
```

Then reopen the web app and confirm the INC-11 UI and disabled delivery. INC-12 is code-only (no schema, tab or Script Property change), so the workbook is rollback-compatible. Added `OPERATION_*`/`IMPORT_*` audit rows remain harmless history; no data restore is required. Do not use `initializeTabs()`.

## 19. Authorization confirmation

No deployment, `clasp` push/deploy/run, trigger installation, Script Property change, production workbook access, provider call, email, SMS, scope change, or automatic fee posting occurred during implementation or the authorized merge. The PR #30 merge is recorded in §20. Delivery is disabled end-to-end. INC-13 was not started.

## 20. Merge and post-merge record

| Item | Value |
|---|---|
| PR | #30 → `main` (repository `gkamga/rent-lease-reminders`) |
| Merge method | Normal merge commit (no squash, rebase or force-push) |
| PR CI on final HEAD | Both `validate` jobs passed on `ba9d4f6` |
| Final PR HEAD | `ba9d4f6` |
| Merge SHA | `542dbd9` (2026-12-02T23:45:10Z) |
| Post-merge `npm run check` | **PASS** — 896 Node + 15 Python = 911 tests, 0 failures; lint, data validation and security scan pass; 161 files scanned; protected fixtures unchanged |
| Post-merge oracles | Notification 300/300; aggregate runs 3/3; financial balances 194/194 |
| Post-merge dependency audit | 0 vulnerabilities (`npm audit --audit-level=high`) |
| Post-merge remote CI | Run 46997440369 — **success** |
| INC-12 status | **ACCEPTED** (owner acceptance 2026-12-02; all eleven acceptance checks passed) |
| INC-13 status | **AUTHORIZED** (owner authorization 2026-12-02; implementation on `inc-13-production-hardening`) |

The merge did not deploy, install a trigger, change Script Properties, enable delivery or access a production workbook. The DEV deployment and manual acceptance remain for the owner using §17–§18.
