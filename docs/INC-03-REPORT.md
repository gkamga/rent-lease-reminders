# INC-03 Completion Report

**Date:** 2026-11-21/22 · **Version:** `0.0.0-inc03` · **DEV deployment:** version **8** · **Status:** **PASS**

## 1. Outcome summary

INC-03 delivers a tested rent ledger and payment-management interface on the existing Google Apps Script + Google Sheets architecture. It adds idempotent monthly rent charges, unreconciled payment entry with explicit allocations, reconciliation, audited reversal/replacement, unapplied credits, integer-cent balances, a read-only `Unpaid Rent` projection with discrepancy detection, and monthly readiness invalidation.

The existing `Unpaid Rent` tab is still read-only. No live email or SMS path was added or enabled. No INC-04 work was started.

**Implementation commits**

| Commit | Purpose |
|---|---|
| `5000d4d` | Charges, payments, allocations, corrections, projection and Rent & Payments UI |
| `942670e` | Row-scoped financial writes; unrelated rows are never rewritten |
| `3551f4c` | Text-column protection against Google Sheets date coercion |

The final code state was deployed as DEV version **8** and is byte-for-byte identical to the source reviewed locally (14/14 files).

## 2. Files changed

### New application files

| File | Purpose |
|---|---|
| `src/services/LedgerMath.gs` | Pure integer-cent ledger math: period arithmetic, due-date clamping, charge capacity, allocation validation, credits, unreconciled totals |
| `src/services/RentLedger.gs` | Charge generation, payment entry, reconciliation, reversal, replacement, balances, tenant account, `Unpaid Rent` projection and discrepancy detection |

### Modified application files

| File | Change |
|---|---|
| `src/Code.gs` | Version `0.0.0-inc03`; 14 new owner-only RPC endpoints |
| `src/security/Auth.gs` | `currentActor_()` for audit attribution |
| `src/services/Schema.gs` | Opening-balance bucket in balance math; prior balances include imported opening balances; declarative `textColumns` metadata and helpers |
| `src/services/Storage.gs` | Row-scoped `findRowNumberByKey_`/`updateRowByKey_`; text-column write formats; Date-coerced text normalization on read |
| `src/services/DateTime.gs` | `normalizeTextValue_` for period/text columns |
| `src/services/TenantLease.gs` | Audit entries append without nesting `LockService`; no nested lock in tenant/lease writes |
| `src/ui/Index.html` | Rent & Payments page, payment/replacement form, balance/payment tables, tenant account modal, discrepancy banner |
| `eslint.config.mjs` | INC-03 globals and RPC names |
| `package.json` | Version `0.0.0-inc03` |

### Tests added or updated

| File | Change |
|---|---|
| `tests/rent-ledger.test.mjs` | 29 tests covering charges, partials, allocations, reconciliation, reversals, replacement, credits, historical debt, readiness, concurrency, dates, fixture compatibility, projection and row preservation |
| `tests/storage.test.mjs` | 2 tests for text-column formatting and Date-coercion recovery |
| `tests/ui.test.mjs` | 4 tests for the Rent & Payments UI, integer-cent conversion and read-only `Unpaid Rent` |
| `tests/helpers/apps-script.mjs` | Source manifest includes the new service files |
| `tests/tooling.test.mjs` | Clasp file list includes the new service files |

No synthetic fixture was changed to make a test pass.

## 3. Implemented functionality

### Charges

- Generates one base-rent charge per eligible lease and `YYYY-MM` period, keyed by `lease_id|YYYY-MM|RENT`.
- Eligible leases are `ACTIVE`/`FUTURE` leases covering the period; a superseded lease is skipped when its signed successor already covers the period.
- Re-running generation never duplicates or rewrites an existing charge, so later rent changes cannot mutate historical amounts.
- Due dates clamp to the last day of short months (for example day 31 in February 2027 → `2027-02-28`).
- `generateNextMonthCharges(asOfDate)` derives the next period from the property-local date.
- A dry-run option previews generation without writing.

### Payments and allocations

- Payment entry requires tenant, positive integer cents, valid received date, reference, and one or more explicit charge allocations.
- New payments are always `UNRECONCILED`.
- Allocations must reference an existing `POSTED` charge for the same tenant, cannot target a credit adjustment, cannot duplicate a charge, and cannot exceed either the payment or the charge’s remaining balance.
- Only `RECONCILED` payments’ active allocations reduce authoritative balances; unreconciled payments remain visible but do not affect notice-eligible unpaid rent.
- Reconcile is idempotent and refuses reversed payments.
- Unapplied value is reported as credit only after reconciliation; unreconciled unapplied value is reported separately.

### Corrections

- Reversal requires a reason, marks the payment and its active allocations `REVERSED`, keeps the original row, and recalculates balances.
- Replacement atomically reverses the old payment and records a new `UNRECONCILED` payment linked by `reverses_payment_id`. Validation excludes the old payment’s allocations so a corrected amount can re-use the same charge.
- Both paths write append-only audit entries; financial history is never deleted or silently overwritten.

### Balances, projection and readiness

- All arithmetic uses integer cents.
- Current rent, approved fees, older balances, unapplied credits and unreconciled payments are separate fields.
- Imported `OPENING_BALANCE` charges are included in prior/older balances.
- `getUnpaidRentProjection(period)` returns the derived `Unpaid Rent` shape and reports `writes: "NONE"`.
- `detectUnpaidRentDiscrepancies(period)` compares the projection with the read-only tab and reports field mismatches and missing rows.
- Any charge/payment/allocation change increments the affected period’s ledger revision, sets `Reconciliation` to `OPEN`, records `invalidated_at`, and writes `RECONCILIATION_INVALIDATED`.

### UI

- New **Rent & Payments** page with period selector, summary tiles, outstanding balance table, payment history, and discrepancy status.
- Payment form supports tenant, amount in dollars (converted to integer cents), date, reference, note, and multiple explicit allocations.
- UI actions for reconcile, reverse and replace; replacement requires a correction reason.
- Tenant account modal separates current rent, fees, older balance, credit, unreconciled amount and total due.
- `Unpaid Rent` is never sent to a write path.

## 4. Automated test results

Executed on the final working tree, exit code 0:

| Check | Result |
|---|---|
| `npm run lint` | **PASS** — ESLint clean; Python syntax PASS (6 files) |
| Node tests | **PASS** — **237** tests, 0 failures, 0 skips |
| Python tests | **PASS** — **15** tests, 0 failures |
| Total | **252 tests** |
| `npm run validate:data` | **PASS** — 50 tenants (47 active), 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications |
| `npm run security:scan` | **PASS** — 84 files; protected fixtures unchanged |
| `npm audit --audit-level=high` | **PASS** — 0 vulnerabilities |
| `git diff --check` | **PASS** — no whitespace errors |

INC-03 added 35 tests (29 ledger, 2 storage, 4 UI).

### Required scenario coverage

| Requirement | Automated evidence |
|---|---|
| Full payment | Full payment leaves $0 unpaid |
| Multiple partial payments | $600 + $500 reconciled against $1,500 leaves $400 |
| Allocations across multiple charges | One payment allocated to two charges updates both periods |
| Unreconciled vs reconciled | Unreconciled money leaves unpaid rent unchanged; reconcile reduces it |
| Over-allocation rejection | Rejected at payment total and per-charge remaining level |
| Duplicate monthly charge prevention | Re-run creates 0 charges; historical amounts preserved |
| Reversals and corrections | Original retained as `REVERSED`; replacement linked and audited |
| Unapplied credits | Credit reported only after reconciliation; pending credit separate |
| Historical vs current debt | Current rent paid while older balance remains separate |
| Concurrent entry and locking | Second concurrent allocation rejected; no writes outside lock; no nested lock acquisition |
| Date serialization/timezone safety | Date inputs stored as `yyyy-MM-dd`; due-date clamping; Date-coerced periods recovered |
| $1,500 / $1,100 / $400 | `unpaid_rent_cents=40000`; with $50 fee `total_due_cents=45000` |
| Fixture compatibility | 194/194 expected tenant-period balances still match |

## 5. Financial reconciliation evidence

| Check | Result |
|---|---|
| Expected balances | **194/194** match `ExpectedBalances` for rent and fee amounts |
| `Unpaid Rent` projection | **47/47** December 2026 rows match the read-only tab across rent, fee, prior balance and total |
| Discrepancy detector | `discrepancyFree: true`, `rowsCompared: 47`, `writes: "NONE"` |
| T-001 December 2026 | rent charged 150000; reconciled allocation 110000; unpaid rent 40000; approved fee 5000; total due 45000 |
| Allocation totals | No fixture or test allocation exceeded its payment |
| Duplicate/corrupt records | None observed; final canonical counts restored exactly |

The projection was also verified against the live workbook, not only the local fixture. The tab itself was byte-for-byte unchanged.

## 6. Live DEV verification

### 6.1 Deployment and source match

| Item | Observed |
|---|---|
| Version | **8** |
| Description | `INC-03 text column protection` |
| Web-app access | `access=MYSELF`, `executeAs=USER_DEPLOYING` |
| Source match | Pulled version 8: **14/14** application files byte-for-byte identical to the accepted source |
| Temporary helpers | Absent from version 8; a temporary row-scoped cleanup helper existed only on the `@HEAD` test deployment and was removed before final verification |
| Project files | No fixtures, tests, examples, credentials or helper functions in version 8 |

### 6.2 Read-only live checks

| Check | Result |
|---|---|
| `getHealth()` | `version=0.0.0-inc03`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false` |
| `verifyTabs()` | 15/15 canonical tabs; no header problems |
| Counts before tests | 50 tenants, 51 leases, 210 charges, 184 payments, 184 allocations, 197 audits, 4 reconciliation rows |
| T-001 December | rent unpaid **$400.00**; approved fee **$50.00**; total due **$450.00** |
| Projection | 47 rows; T-001 $400/$50/$450; `writes: "NONE"` |
| Discrepancy detector | `discrepancyFree: true`; 47 rows compared |
| Duplicate charge generation | `created: 0`, `skipped: 47`; counts unchanged |
| Next-month dry run (2027-01) | 46 charges previewed; no workbook writes |
| Over-allocation | Rejected: `charge C-00004 has only 40000 cents remaining` |
| Cross-tenant allocation | Rejected: `charge C-00008 belongs to another tenant` |

### 6.3 Live UI payment flow

Performed through the deployed Rent & Payments page in a headless Chrome session using the owner’s authenticated web-app session:

| Step | Observed |
|---|---|
| Baseline row | `Jordan Example · T-001 · $400.00 rent · $50.00 fee · $450.00 total` |
| Record $400 payment | Payment `PMT-00185`, `UNRECONCILED`, allocation to `C-00004` |
| Before reconciliation | Rent still **$400.00**; unreconciled **$400.00** (not counted as paid) |
| Reload page | Payment persisted and was found again |
| Reconcile via UI | Status `RECONCILED`; rent **$0.00**; fee **$50.00**; total **$50.00** |
| Reverse via UI | Status `REVERSED`; allocation `REVERSED`; rent **$400.00**; total **$450.00** |

A later targeted UI run reproduced the same sequence with exact status-badge waits:

- `balanceAfterUnreconciled`: rent 40000, fee 5000, total 45000, unreconciled 40000
- `balanceAfterReconcile`: rent 0, fee 5000, total 5000, status `RECONCILED`
- `balanceAfterReverse`: rent 40000, fee 5000, total 45000, status `REVERSED`, allocation `REVERSED`

### 6.4 Live RPC correction, credit and concurrency checks

| Check | Observed |
|---|---|
| Replacement | `PMT-00186` → `PMT-00187`; old `REVERSED`; new `UNRECONCILED` with `reverses_payment_id=PMT-00186`; new allocation active |
| Multi-charge allocation | One payment allocated $50.00 rent + $25.00 fee; reconcile produced rent 35000 and fee 2500; reversal restored the charge capacity |
| Unapplied credit | $100.00 payment allocated $60.00; reconcile reported credit **4000** cents; an unrelated pending replacement remained reported as unreconciled 6000 cents |
| Concurrent entry | Two simultaneous $300.00 allocations against a $400.00 charge: one succeeded (`PMT-00190`), the other was rejected; the lock serialized the entries |
| Readiness invalidation | December `READY` revision 108 became `OPEN`; ledger revision advanced through the test writes; audit rows recorded each invalidation |
| Audit history | All record/reconcile/reverse/replace actions produced audit entries during the run |

### 6.5 Live finding and fix

The first live version-7 run exposed a Sheets type-coercion defect: `entity_id: "2026-12"` was parsed into a Date, which made the audit return value unserializable and also threatened generated charge `rent_period` values. The fix in `3551f4c`:

- declares text columns in the schema,
- forces plain-text format before writing them,
- normalizes Date-coerced text/period values on read, and
- normalizes text keys when locating rows.

Version 8 contains this fix. The final live run completed without serialization errors, and the cleanup restored the exact baseline raw reconciliation cell types.

## 7. Backup and cleanup results

### Backup

| Item | Observed |
|---|---|
| Backup file | `Rent_Lease_Synthetic_Data — Backup 20261121T192422` |
| Sheet count | **20** |
| Verification | `restorable: true`, **0 errors**; all 20 sheet names present and readable |
| Timing | Created before any financial mutation |

### Cleanup

| Item | Observed |
|---|---|
| Archive | `INC-03 Audit Archive 20261121T204035` |
| Archived rows | **7** payments, **8** allocations, **34** audit entries |
| Deleted rows | Exactly the archived payment/allocation/audit rows; every target re-checked by ID before deletion |
| Reconciliation restore | December 2026 restored to `READY`, revision **108**, `invalidated_at` blank, original note, and the original Sheets serial timestamp |
| Counts after cleanup | 50 tenants · 51 leases · 210 charges · **184 payments** · **184 allocations** · **197 audits** · 4 reconciliation rows |
| Test reference search | **0** remaining `INC03-LIVE` payment references |
| Canonical audit tail | Last row `AUD-00197`, matching the accepted baseline |
| `Unpaid Rent` | 47 rows, unchanged throughout |

Archive and backup file IDs/URLs are intentionally kept outside Git in `/tmp/inc03-owner-notes/`.

### Post-cleanup verification

| Check | Result |
|---|---|
| `getHealth()` | `0.0.0-inc03`; all delivery flags false |
| `verifyTabs()` | No problems |
| T-001 December | $400.00 rent, $50.00 fee, $450.00 total |
| Projection | 47 rows; discrepancy-free; `writes: "NONE"` |
| Payment count | 184 |
| Audit count | 197 |
| Reconciliation | All four periods `READY`; December revision 108 |
| Test markers | None |

## 8. Security findings

- Every new public RPC calls `requireOwner_()` before validation or data access.
- Signed-out `/exec` → **302** to Google sign-in; invalid bearer token → **401**; owner bearer token → **200** with the INC-03 page and no temporary helper content.
- Deployment remains `access=MYSELF`, `executeAs=USER_DEPLOYING`.
- No `MailApp`, `GmailApp`, `UrlFetchApp` or `ScriptApp` usage was added; delivery flags remain false and no message was sent.
- Financial mutations run under `LockService.getScriptLock()`; tests confirm no financial write occurs outside the lock and no nested lock acquisition occurs.
- Financial history is append/reverse oriented; corrections retain the original payment and allocation rows.
- Text-column protection prevents identifiers and rent periods from being coerced into Dates.
- Security scan: 84 files, protected fixtures unchanged; no secrets or non-synthetic contacts in the repository.
- Second-account denial was not re-tested in this increment; the INC-02 second-account denial and owner-only deployment settings remain unchanged.

## 9. Outstanding dependencies and limitations

1. **PRE-01 remains unresolved.** No original-sheet column mapping was invented. The `Unpaid Rent` tab remains read-only; production write-back still requires an approved migration map.
2. **PRE-04/PRE-05** (late-fee policy and reconciliation procedure approvals) remain prerequisites for INC-04. Only existing posted fees were displayed; no fee posting, waiver or approval workflow was added.
3. **Backup audit gap (pre-existing).** `createBackup` calls `recordBackupInAuditLog_` but does not persist its returned entry, so no canonical `BACKUP_CREATED` audit row is written. This did not affect INC-03 data integrity and was left unchanged to avoid scope creep; it should be addressed before relying on backup audit trail completeness.
4. **Cold-start latency.** First UI RPCs after a cold start took roughly 9–12 seconds per call in DEV. The UI uses loading states and remains usable, but this is an operational note, not a performance SLA.
5. **No browser second-account test in this increment.** Signed-out and invalid-token denial were re-verified; the second-account denial evidence is inherited from INC-02.
6. Temporary live-test helpers were pushed only to `@HEAD`, never to version 8, and were removed before the final source comparison.

## 10. Acceptance criteria

| INC-03 exit-gate criterion | Status | Evidence |
|---|---|---|
| Unique monthly rent charges for active leases; historical amounts preserved | **PASS** | Automated generation/idempotency/history tests; live duplicate run created 0, skipped 47 |
| Next-month charges can be generated before reminders | **PASS** | Automated next-period tests; live 2027-01 dry run previewed 46 charges with no writes |
| Payment entry with tenant, amount, date, reference and allocations | **PASS** | Automated tests and live UI payment `PMT-00185` |
| New payments initialize `UNRECONCILED` | **PASS** | Automated and live UI |
| Landlord can mark payments reconciled | **PASS** | Automated and live UI reconcile to $0 rent |
| Only reconciled allocations reduce notice-eligible unpaid amounts | **PASS** | Live $400 unreconciled remained due; reconcile reduced it to $0 |
| Over-allocation and invalid charges rejected | **PASS** | Automated and live rejection cases |
| Audited reversal and replacement | **PASS** | Automated and live replacement; original rows retained |
| Unapplied credits displayed separately | **PASS** | Automated and live credit 4000 cents |
| Integer-cent outstanding balances | **PASS** | Automated cents assertions; live projection and totals |
| Current rent, older balances, fees and credits distinguished | **PASS** | Automated and live balance summaries |
| Derived `Unpaid Rent` projection and discrepancy detection | **PASS** | Live 47/47 rows, discrepancy-free, no writes |
| Monthly readiness invalidated after financial changes | **PASS** | Automated and live `READY → OPEN` with revision/audit |
| Preserve `Unpaid Rent`; no unapproved writes | **PASS** | Protection tests, live behavior, unchanged tab |
| No live email/SMS; owner-only access | **PASS** | Flags false; signed-out 302, invalid token 401, owner 200 |
| No INC-04 functionality | **PASS** | No fee posting/waiver/hold workflow added |

**Overall: PASS**

## 11. Recommendation regarding INC-04

INC-03 is complete and verified against the synthetic DEV workbook. The ledger is a sound foundation for **INC-04 (late-fee policy, holds and reconciliation)**, but INC-04 must not start without explicit approval and the required landlord inputs:

- **PRE-04:** approved late-fee rules, grace period and legal wording.
- **PRE-05:** landlord-defined payment-confirmation/reconciliation procedure.

Recommended next step: obtain explicit approval to start INC-04, confirm PRE-04/PRE-05, and keep the accepted baseline (version 8, 184 payments/allocations, 197 audits) untouched until then.

**Stop after INC-03.**
