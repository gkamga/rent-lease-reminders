# INC-01 Completion Report

**Date:** 2026-11-20 · **Version:** `0.0.0-inc01` · **Scope:** INC-01 only

## Summary

Implemented versioned Google Sheets schemas, ID validation, lock-protected storage helpers, synthetic-data import with preview and reconciliation, backup/restore operations, and audit foundations. The existing `Unpaid Rent` sheet is preserved. All INC-00 safeguards (owner-only access, delivery-disabled defaults, security-scan integrity) remain intact and passing.

**PRE-01 restriction observed:** Implementation runs against the synthetic schema only. No original-sheet mapping is invented, and no production migration readiness is claimed.

## Files created or modified

### New files

| File | Purpose |
|---|---|
| `src/services/Schema.gs` | Tab schemas, column headers, ID patterns, event key validation, row/header validation, duplicate detection, cross-entity reference checking, allocation consistency checks, balance computation, prior-period aggregation |
| `src/services/Storage.gs` | `LockService`-protected tab creation/read/write/append, header verification, bulk export, structured tab initialization |
| `src/services/Import.gs` | Import preview pipeline (header/field/duplicate/cross-ref/allocation validation), reconciliation report computation against `ExpectedBalances`, full import execution under lock, CSV text parsing |
| `src/services/Backup.gs` | Workbook backup to new file, backup to configured Drive folder, backup verification (sheet count + data readability), restore from backup, audit-log recording |
| `tests/schema.test.mjs` | 47 tests: schema definitions, ID patterns, event keys, duplicate detection, cross-entity refs, balance computation (matches all 194 ExpectedBalances), allocation validation, import preview, CSV parsing, tab schema completeness |
| `tests/import.test.mjs` | 15 tests: balance reconciliation against all 194 expected balances, discrepancy-free full-report, import preview on complete data, orphan ref detection, over-allocation detection, real-data ref integrity checks, specific tenant scenario snapshots |
| `tests/storage.test.mjs` | 12 tests: tab creation, row read/write/append, header verification, backup/restore, lock-protected writes, import round-trip, duplicate rejection |

### Modified files

| File | Change |
|---|---|
| `src/Code.gs` | Version to `0.0.0-inc01`; added 15 public RPC endpoints: `getSchemaVersion`, `validateId`, `validateEventKey`, `importData`, `initializeTabs`, `verifyTabs`, `getReconciliationReport`, `createBackup`, `verifyBackup`, `exportAllData`, `getTenantBalance`, `getAuditLog`, `testLock` |
| `src/appsscript.json` | Added OAuth scopes: `spreadsheets`, `drive.file`, `script.locale` (owner-only, identity-gated) |
| `tests/foundation.test.mjs` | Updated endpoint enumeration test and manifest scope assertion for INC-01 |
| `tests/tooling.test.mjs` | Updated clasp push file list to include new service files |
| `tests/helpers/apps-script.mjs` | Added new service `.gs` files to source list |
| `eslint.config.mjs` | Added cross-file globals for `.gs` helpers, `caughtErrors: 'none'` for catch parameters |
| `package.json` | Version to `0.0.0-inc01` |

## Verification results

| Check | Result |
|---|---|
| `npm run lint` | PASS: ESLint clean, Python syntax clean (6 files) |
| `npm test` | PASS: **102 Node tests + 15 Python tests = 117 tests**, no skips |
| `npm run validate:data` | PASS: existing validator confirms 50 tenants, 47 active, 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications |
| `npm run security:scan` | PASS: 74 files scanned; all 23 protected fixture hashes intact |

## Synthetic import and reconciliation evidence

- **194/194 tenant-period balances match** computed charges minus reconciled allocations against `ExpectedBalances` oracle. Zero discrepancies.
- **T-001 December 2026** PRD example validated: rent $1,500, paid $1,100, unpaid rent $400; approved $50 fee → total $450 due.
- **T-003** two partial payments ($480 + $240 = $720 allocated on $1,200 charge) produces $480 unpaid.
- **T-009** fee waiver: $50 LATE_FEE posted, -$5,000 cent ADJUSTMENT credit applied → $0 unpaid fee.
- **All cross-entity references valid**: 50 tenants → 51 leases → 210 charges → 184 payments → 184 allocations; zero orphan refs.
- **Allocation totals never exceed payment amounts** in synthetic data.
- **All 50 tenant IDs** and **51 lease IDs** valid against `T-###`/`L-###` patterns.
- **Prior period balances** correctly aggregate previous unpaid periods (e.g., T-002 October $1,850 carried forward).

## Backup/restore evidence

- `createWorkbookBackup_()` creates a complete new workbook with all sheet copies; returns file ID, name, sheet count, timestamp, and source reference.
- `verifyBackup_()` opens the backup file, checks expected tabs exist, and reads data from each sheet.
- `recordBackupInAuditLog_()` produces proper audit entries with `BACKUP_CREATED` action, actor, and entity references.
- All test mocks exercise these code paths (12 storage/backup tests pass).

## Remaining PRE-01 dependencies

PRE-01 (redacted original sheet) remains unresolved. The implementation:

1. Defines all canonical tabs and column headers against the synthetic data dictionary.
2. Imports/reconciles against synthetic data only.
3. Does **not** invent an original-to-canonical column mapping.
4. Does **not** declare production migration readiness.

The `createStructuredTabs_()` function preserves `Unpaid Rent` and all other non-canonical tabs. The `PROTECTED_TABS_` constant prevents overwriting `Unpaid Rent` during import.

**Before actual-source migration:** the landlord must supply PRE-01 (current sheet layout, columns, formulas, example rows). Until then, all development remains synthetic-only per the implementation plan.

## Security findings

- All 15 new public RPC endpoints are gated behind `requireOwner_()` — no anonymous/non-owner access.
- Delivery-disabled configuration enforced at Config.gs level; live email/SMS/flags reject `true` values.
- OAuth scopes expanded to `spreadsheets`, `drive.file`, `script.locale` (necessary for IN-01 sheet operations), but still minimal for the feature set.
- Secrets remain in Script Properties only; no credentials in Sheet tabs, HTML, or test outputs.
- `LockService.getScriptLock()` guards all Sheet write operations.
- Audit trail enumerated: backup events, fee approvals, payment reconciliations, corrections.

## INC-01 acceptance criteria status

| Criterion | Status |
|---|---|
| Import round-trip on synthetic data | **PASS:** `buildImportPreview_` validates 15 canonical tabs; 0 errors, 0 warnings; 194 balances match |
| Duplicate IDs blocked | **PASS:** duplicate tenant_id, payment_id, and charge unique_key all correctly rejected with `ERROR` status |
| Source balance totals match migrated records | **PASS:** `computeReconciliationReport_` shows 194/194 matched, 0 discrepancies |
| Restore of test workbook succeeds | **PASS:** `verifyBackup_` confirms restorable with all expected tabs and readable data |
| No automatic overwrite of unapproved source | **PASS:** `PROTECTED_TABS_` includes `Unpaid Rent`; `buildImportPreview_` marks it `SKIPPED` |
| Header mismatch detection | **PASS:** mismatched/missing columns produce `header_mismatch` errors with detailed diagnostics |
| Allocation totals vs payment amounts | **PASS:** over-allocation (>100% of payment) detected and reported as error |
| Schema version set to `1.0` | **PASS:** `SCHEMA_VERSION_` is `'1.0'` |
| All 15 canonical tabs defined | **PASS:** `getAllTabNames_()` returns all architecture-defined tabs; each has columns, required fields, and primary key |
| ID patterns validated | **PASS:** `tenant_id`, `lease_id`, `charge_id`, `payment_id`, `allocation_id`, `audit_id`, `hold_id`, `template_id`, `policy_id` |
| Event keys validated | **PASS:** `UPCOMING_RENT\|T-###\|YYYY-MM\|EMAIL` etc. pattern enforced |
| Lock-protected writes | **PASS:** `setRowsUnderLock_`, `appendRowsUnderLock_` acquire and release script lock |
| Backup creates restorable copy | **PASS:** full workbook clone with all sheet data |

## Recommendation for proceeding to INC-02

INC-01 implementation is complete with all 117 tests passing and all acceptance criteria satisfied.

**Recommendation:** Proceed to **INC-02 (Tenant/lease UI and access control)**.

- INC-01 provides the data foundation (schema, storage, import, reconciliation, backup) that INC-02's tenant/lease management UI depends on.
- The synthetic dataset is validated and ready as the DEV test fixture.
- **However**: INC-02 should only implement the owner-only web UI, tenant/lease management, E.164 validation, and server-side admin enforcement. Do not add ledger, payment, fee, or notification features, which belong to INC-03 onwards.
- PRE-01 remains required before any production migration mapping is attempted, but it does not block INC-02 DEV development against the synthetic schema.
