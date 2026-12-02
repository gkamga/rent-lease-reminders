# INC-12 Report — Dedicated Ledger, Notifications Reporting, Audit Integrity and Late-Fee Explanation

**Status: IMPLEMENTED ON `inc-12-ledger-notifications` — NOT MERGED, NOT DEPLOYED.** Owner authorization: INC-11 formally accepted 2026-12-01; INC-12 authorized the same day. This report is synthetic/local evidence only. No DEV or PROD deployment, Script Property change, trigger installation, provider call, email, SMS or automatic fee posting occurred. All local gates pass: **878 Node + 15 Python = 893 tests, 0 failures**, with protected fixtures unchanged.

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
| INC-11 acceptance docs | Commit `docs: record INC-11 owner acceptance` |
| INC-12 implementation | Commit `feat: INC-12 ledger, notifications and audit integrity` |
| Report/docs | Commit `docs: record INC-12 implementation and validation` |
| Pull request | INC-12 → `main` (opened after the report commit; number recorded in the PR) |

## 3. Changed-file inventory

| File | Purpose |
|---|---|
| `src/services/Operations.gs` (new) | Durable operation journal (reuses `AuditLog`), state classification, bounded recovery, per-tab row digests. |
| `src/services/Reporting.gs` (new) | Pure Ledger and Notifications builders, filters/sorting/pagination, CSV escaping and formula-injection guard. |
| `src/Code.gs` | Six owner-gated read/export RPCs; Settings `getAuditLog` now excludes operation-control rows. |
| `src/services/TenantLease.gs` | `saveTenant_` (cross-tab), `saveLease_`, `saveProperty_`, `deactivateProperty_`, `deactivateTenant_`, and the single/bulk SMS authorization, disable and opt-out mutations wrapped in tracked operations. |
| `src/services/OutstandingRent.gs` | `saveOutstandingRent_` wrapped in a tracked operation. |
| `src/services/LateFee.gs` | Tracked `approve`/`waive`/`adjust`; corrected candidate explanation (`feeChargeUnpaidExplanation_`, `recordedLateFeeBasis_`). |
| `src/services/Import.gs` | Truthful `IMPORT_APPLIED`/`IMPORT_PARTIAL`/`IMPORT_FAILED` evidence with applied tabs and counts. |
| `src/ui/Index.html` | Top-level Ledger and Notifications tabs, tables, filters, pagination, details modals, recovery banner, CSV download; mobile card layout. |
| `eslint.config.mjs` | Global inventory for the new modules and public RPCs. |
| `tests/inc12.test.mjs` (new) | 34 focused reporting, failure-injection, recovery and explanation tests. |
| `tests/helpers/apps-script.mjs`, `tests/{dashboard,late-fee,holds,rent-ledger,tenants}.test.mjs` | Load the two new modules. |
| `tests/{ui,tenants}.test.mjs`, `tests/tooling.test.mjs` | Updated for the two new tabs, the upload file list, and the intentional `OPERATION_*` control rows. |
| `README.md`, `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md`, `docs/INC-11-REPORT.md` | Status/acceptance/traceability. |

No schema column, Script Property, OAuth scope, dependency, trigger or delivery-mode change.

## 4. Ledger (FR-05)

- **Navigation:** a dedicated top-level **Ledger** tab, separate from Settings → Recent activity.
- **Source of truth:** the existing `AuditLog`; no competing history store. `OPERATION_*` control rows are excluded from the business view.
- **Columns:** Date & Time, Operation (plain language), Property, Tenant, Details, Performed By.
- **Details modal:** previous and new values as labelled pairs, affected entity type/id, tenant and snapshot property, reason, operation id, and recovery text when applicable. Raw JSON is never the primary description.
- **Plain-language mapping:** e.g. `LEASE_UPDATED` with a `tenant_rent_cents` change renders "Lease updated — Tenant Rent changed from $450.00 to $500.00." Internal field names are not shown.
- **Historical identity:** tenant names resolve by id even when the tenant is inactive; a tenant event uses the property id stored in the snapshot, and a lease event shows no property (it was never recorded), rather than presenting the tenant's current property as history.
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
| Import | `IMPORT_APPLIED/PARTIAL/FAILED` | **Added** | Applied tabs and counts; partial never reported as full success |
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

**Guarantees and limits:** locking serializes mutations and `withLock_` flushes writes under the lock, but it is **not rollback**. Google Sheets provides no cross-tab transaction. A failure *inside* a single `setRows_` between clearing and rewriting a range is outside the journal's reach; the operation is then classified as `CONFLICT` (a row expected to be updated is absent) rather than silently "no change", and the owner can restore from backup. This is documented, not claimed away.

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

Independent timestamps are verified across a partial cross-tab failure: the tenant write bumps only the tenant timestamp, the failed lease write leaves the lease timestamp unchanged, and the retry rewrites only the lease.

## 8. Cross-tab tenant/lease consistency

`saveTenant_` is the only tracked multi-record path. It validates Tenant and Lease together before any write, records both intended writes, writes Tenants then Leases, and commits both audits plus the completion marker. A failure after the Tenant write leaves a `PARTIAL` operation; the normal retry completes the lease without rewriting the unchanged tenant, and recovery never duplicates either audit. Tenant-only and lease-only saves are single-write tracked operations. Unchanged saves write nothing and create no operation.

## 9. Notifications (FR-07)

- **Separate from Reminders:** the existing Reminders page remains preview/configuration; the new **Notifications** tab is reporting-only, with no send, resend, retry, mark-delivered, delete or provider activation.
- **Types:** Upcoming rent, Late payment, Lease expiration (mapped from `UPCOMING_RENT`, `OVERDUE_RENT`, `LEASE_RENEWAL`).
- **Columns:** Date & Time, Tenant, Property, Notification, Channel, Amount, Status, Mode; details expose rent period/expiration, masked recipient, run id, event id, failure reason and execution mode.
- **Historical amounts:** read only from `amount_snapshot_cents`; missing evidence shows "Unavailable"; lease expiration shows "Not applicable"; a later rent change never alters history.
- **Runs:** `RunLog` is shown separately; a run is never counted as a sent message.

### Status mapping (evidence-based)

| Channel | Stored status | Displayed | Counts as submitted? |
|---|---|---|---|
| Email | `ACCEPTED` | Submitted to email service | Yes (submission only) |
| Email/SMS | `DELIVERED` | Delivered | Yes (genuine delivery evidence) |
| SMS | `ACCEPTED` | Submitted to provider | Yes (submission only) |
| SMS | `UNDELIVERED` | Undelivered | Not a successful submission |
| Any | `FAILED` | Failed | No |
| Any | `UNKNOWN_REVIEW` | Outcome unknown — needs review | No |
| Any | `RESERVED`/`SUBMITTING` | Submission in progress | No |
| Any | `SUPPRESSED`/`HELD` | Not sent | No |
| Any | `BLOCKED` | Blocked | No |

Email `ACCEPTED` is never shown as Delivered; SMS provider acceptance is never shown as Delivered; an ambiguous outcome is neither Failed nor Delivered.

### Mode separation

Execution mode is derived from the dispatcher's existing run id (`-LIVE`/`-SMSLIVE`, `-TEST`/`-SMSTEST`, `-DRY`); anything else is **Unknown**. The default scope is **LIVE**, so the default summary counts only confirmed live submissions and an empty live history shows zero. Test, preview and unknown history are reviewable by selecting the mode. `ACCEPTED` alone never implies LIVE.

### Counting

Summary metrics span the whole filtered scope, not the visible page. They deduplicate by stable event key, count a confirmed submission only for `ACCEPTED`/`DELIVERED`, count email + SMS to one tenant as two submissions and one unique tenant, and exclude failed/unknown outcomes and runs. Test/live separation is explicit.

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

- Ledger reads `AuditLog` plus `Tenants`/`Properties`/`Leases` for enrichment once; timezone is resolved once per request; results are bounded and paginated server-side.
- Notifications read `SendLog`/`RunLog`/`Tenants`/`Properties` once; summaries are computed in-memory over the filtered set; payloads are paginated.
- No per-row spreadsheet or network calls. Synthetic scale: test data plus a 60-row export test; expected ~50 tenants is well within Apps Script limits. Google-hosted execution time is not measured and is a DEV acceptance item.

## 14. Automated results

| Gate | Result |
|---|---|
| `npm run lint` | PASS |
| Node tests | **878 pass, 0 fail** (835 baseline + 43 INC-12) |
| Python tests | **15/15 pass** |
| Combined | **885 passing** |
| Notification oracle | 300/300 (unchanged) |
| Aggregate run oracle | 3/3 (unchanged) |
| Financial balance oracle | 194/194 (unchanged) |
| `npm run validate:data` | PASS |
| `npm run security:scan` | PASS (160 files; protected fixtures unchanged) |
| Protected fixture pins | 24/24 unchanged |
| `npm run check` | **PASS** |

Intentional test edits: the Settings `getAuditLog` convenience view now excludes operation-control rows (one assertion updated), and one raw `AuditLog` count assertion now filters control rows and additionally asserts the `OPERATION_STARTED`/`OPERATION_COMMITTED` markers. The nav test now expects the two new tabs. No test was skipped, weakened or removed.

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

## 16. Limitations and residual risks

1. **No Google-hosted verification.** No DEV/PROD deployment was made; all evidence is synthetic/local. Runtime performance, real workbook sizes and the actual rendered UI require separately authorized DEV acceptance.
2. **No historical mode for pre-INC-12 sends** where the run id does not encode a mode; shown as Unknown, never inferred.
3. **No backfill of missing historical amounts or provenance.** They remain Unavailable.
4. **Google Sheets is not transactional.** A failure inside a single clear-then-write range is outside the journal; recovery surfaces it as a conflict and relies on backup restore. Locking is serialization, not rollback.
5. **Reminder pauses remain INC-13** and are not represented as enforced.
6. **Import audit is tab-level**, not per-record; it truthfully lists applied tabs and counts, and is not wrapped in the operation journal (an owner-gated administrative path, not a per-record financial mutation).

## 17. Manual DEV acceptance checklist (proposed, not executed)

1. Ledger appears as a top-level tab; a saved tenant/lease/property change appears with a readable description and correct actor/time.
2. Ledger filters (date, category, property, tenant, performed-by, search) and pagination behave; Clear filters resets.
3. Ledger CSV opens safely; a value starting with `=` is shown as text.
4. Details shows previous/new values, identifiers and operation id; no raw JSON.
5. Notifications appears as a top-level tab; default scope is Live; no live history shows zero and an empty state.
6. Email `ACCEPTED` reads "Submitted to email service"; SMS `ACCEPTED` reads "Submitted to provider"; only a real `DELIVERED` reads Delivered.
7. Historical amount remains unchanged after a rent edit; missing amount reads Unavailable; lease expiration reads Not applicable.
8. Summary counts match the filtered table and span pages; two channels to one tenant = two submissions, one tenant.
9. Mode selector separates Live/Test/Preview/Unknown; runs are listed separately and not counted as sends.
10. Reconcile banner appears only when an operation is unresolved; Safe reconcile completes a missing audit; a conflict requires a reason and does not overwrite.
11. Email and SMS remain DISABLED; no trigger exists; `FEE_AUTO_POST_ENABLED` is false.
12. Desktop and mobile layouts are readable.

## 18. Proposed deployment and rollback (not executed)

- **Deploy:** only after new owner authorization: push the approved merge commit, create an owner deployment, execute as owner, access only myself, confirm `getHealth()` shows email/SMS `DISABLED`, no trigger, and `FEE_AUTO_POST_ENABLED` false.
- **Rollback:** redeploy the last accepted version (read it from `clasp list-versions`; do not hardcode). INC-12 is code-only with no schema or Script Property change, so stored data is rollback-compatible. Added audit control rows remain harmless history.

## 19. Authorization confirmation

No deployment, `clasp` push/deploy/run, trigger installation, Script Property change, production workbook access, provider call, email, SMS, scope change, merge, or automatic fee posting occurred. Delivery is disabled end-to-end. INC-13 was not started.
