# INC-09 Report — Core usability (FR-01, FR-04, FR-08)

**Status:** Implemented on branch `inc-09-core-usability`, not merged. No live delivery, deployment, trigger installation, scope addition or fee auto-posting occurred.

**Authorization:** Conditional owner authorization recorded in `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md` §12 (owner review, 2026-11-28). The gate was met: unresolved decisions D3 (FR-02/INC-10) and D5 (§5.1/INC-13) do not affect INC-09 scope, schema, security, data integrity or acceptance criteria.

---

## 1. Branch and commits

| Item | Value |
|---|---|
| Branch | `inc-09-core-usability` |
| HEAD | `525543c` |
| Commits | `cf40e69` (docs: owner decisions), `525543c` (feat: INC-09) |
| Base | `main` @ `d2be8f6` |

## 2. Pull request

Not opened. Push and pull-request creation are not authorized in this task; they await explicit owner approval (per CLAUDE.md and Section 6 of the review).

## 3. Changed-file inventory

| File | Change |
|---|---|
| `src/services/Schema.gs` | `SCHEMA_VERSION_` → `1.1`; `Properties` gains `unit`, `active`, `updated_at` (+ `timestampColumns`). |
| `src/services/Validation.gs` | `derivePropertyCode_`, `generateNextPropertyId_`, `normalizePropertyAddressKey_`, `findDuplicateProperties_`, `validatePropertyData_`. |
| `src/services/TenantLease.gs` | `listProperties_`/`getProperty_` full fields + `updated_at_display`; `saveProperty_`, `deactivateProperty_`, `migratePropertiesTabUnderLock_`/`migratePropertiesTab_`, `propertyIsActive_`, `redactPropertyAuditSnapshot_`, `buildPropertyRowFromColumns_`; FR-04 change detection in `saveTenant_`/`saveLease_` + `tenantBusinessSignature_`/`leaseBusinessSignature_`; `listTenants_`/`listLeases_` return `updated_at_display`. |
| `src/Code.gs` | RPC wrappers `getProperty`, `saveProperty`, `deactivateProperty`. |
| `src/ui/Index.html` | Property segment + management view + form modal; Last Updated columns + sort on Tenants/Leases; FR-08 dashboard message removal. |
| `eslint.config.mjs` | New globals + RPC names in the global inventory. |
| `tests/schema.test.mjs` | `SCHEMA_VERSION_` assertions → `1.1`. |
| `tests/tenants.test.mjs` | 17 INC-09 tests (property CRUD, migration, FR-04). |
| `tests/ui.test.mjs` | 4 INC-09 UI tests; updated `NOTIFICATION_MISSED` attention assertion. |
| `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md` | Owner decision record (D1–D5), INC-09 authorization, repo-status correction. |

## 4. Functional implementation summary

- **FR-01 — Property management.** Landlord can create, edit and deactivate properties from a new "Properties" segment on the Tenants & Properties page. Fields: label, street address, optional unit/apartment, city, state, ZIP, active. IDs are system-generated (`PROP-XX-##`, city-derived code). A normalized address+unit duplicate is surfaced as a warning, not a hard block. Deactivation is refused while an active tenant references the property. All mutations are owner-gated, lock-protected and audited.
- **FR-04 — Independent Last Updated.** `saveTenant_`/`saveLease_` now compare a canonical signature of the landlord-editable fields; an unchanged edit returns `unchanged: true`, preserves the stored `updated_at`, and writes neither the sheet nor an audit row. Both tables display a sortable "Last Updated" column (server pre-formats `updated_at_display` in the configured timezone).
- **FR-08 — Dashboard simplification.** The "no balances recorded" diagnostic and the `NOTIFICATION_MISSED`/`NOTIFICATION_PREVIEW_DUE` attention items are removed from the primary dashboard. A period with no recorded balances is shown as "No balances recorded for this period" rather than a confirmed zero. The `NEEDS_UPDATE` (stale/invalid balances) warning and the `LEASE_EXPIRING` action item are preserved. No INC-10-dependent financial fields were introduced.

## 5. Schema and migration changes

- `Properties` columns extended (append-only): `unit` (optional), `active` (default `True`), `updated_at` (timestamp).
- `migratePropertiesTabUnderLock_()` is idempotent and additive: it appends the missing columns to an existing legacy `Properties` header and backfills existing rows with safe defaults (`unit=''`, `active='True'`, `updated_at=''`). It runs under the caller's lock before every property write.
- The synthetic `Properties.csv` fixture (9 columns) and its integrity hash are **unchanged**; the three new columns are supplied by the schema/migration, not the fixture. The fixture/oracle baseline is preserved exactly.

## 6. Property management UI evidence (synthetic)

Verified via automated UI tests (`tests/ui.test.mjs`) against synthetic records, exercising the real `src/ui/Index.html` script through a DOM shim:

- `showPropertiesView('properties')` reveals the Properties table; a synthetic `PROP-WR-01` row renders its label, address and unit `Apt 1`.
- `openPropertyForm()` (add) shows "Add Property"; `savePropertyForm()` submits `saveProperty` with the entered label/city/state/ZIP and `active: true`.
- The "Properties" segment is present alongside Tenants and Leases.

## 7. Tenant and lease Last Updated UI evidence (synthetic)

- The Tenants and Leases tables each render a sortable "Last Updated" column (static header assertions).
- A synthetic tenant with `updated_at_display` `11/20/2026, 12:00 PM` renders that value in the table row.
- FR-04 backend tests confirm unchanged saves preserve `updated_at` and write no audit row, while real changes bump it.

## 8. Before-and-after dashboard evidence (synthetic)

- **Before:** the dashboard rendered "No outstanding balances have been recorded for `<period>` yet." and "`N` scheduled reminder date(s) without a recorded preview."
- **After:** both messages are absent from the dashboard; a `NO_BALANCES` period shows the tile subtext "No balances recorded for this period" instead of "Confirmed unpaid rent, excluding late fees". The `NEEDS_UPDATE` action note and "Leases expiring" item remain.

## 9. Ledger audit coverage and examples

Uses the existing `AuditLog` (no second store). New audit actions:

- `PROPERTY_CREATED` / `PROPERTY_UPDATED` / `PROPERTY_DEACTIVATED` — actor, timestamp, entity, and redacted previous/new snapshots (property id/label/address/unit/city/state/zip/active).
- Unchanged tenant/lease/property saves append **no** audit row (verified by tests). Failed/unchanged operations are not recorded as modifications.
- Existing `TENANT_CREATED/UPDATED/DEACTIVATED` and `LEASE_CREATED/UPDATED` capture is preserved.

Example (test-verified): a property edit records `PROPERTY_UPDATED` with `before_redacted` containing `DEMO WR Property 01` and `after_redacted` containing `Renamed WR`.

## 10. Automated test counts and results

`npm run check` (lint + tests + validate:data + security:scan) — **all green**.

- **Node:** 741 tests, 741 pass, 0 fail.
- **Python:** 15 tests, OK.
- **Total:** 756 passing (was 735 baseline; +21 INC-09 tests).
- Regression oracles preserved: 300/300 fixture channel decisions, 3/3 aggregate run rows, 194/194 financial balances (`validate:data` PASS).

## 11. Security scan results

`python3 scripts/security_scan.py` and `--staged`: **PASS** (152 files; protected fixtures unchanged). No OAuth scopes added; no live path, provider call, or secret touched. All tests use synthetic `.test` / `555-01xx` data.

## 12. Independent reviewer verdicts

Not performed in this task. INC-09 has no ledger-arithmetic changes, so the `financial-integrity-reviewer` agent is not required (per the plan). Independent code review and owner review are outstanding and are a precondition to merge.

## 13. Regressions, limitations, risks, unresolved findings

- The tenant-form property selector still lists deactivated properties (a new tenant could be assigned to one); deactivation itself refuses to orphan existing active tenants. Out of INC-09 scope.
- `deactivateTenant_` does not bump `updated_at` (pre-existing; not in FR-04's stated scope). Property deactivation does bump it.
- The schema migration is additive for the documented 9→12 column change; a `Properties` tab with unrelated/reordered headers is not explicitly re-mapped (normal `setRows_` writes in schema order). No such workbook exists in the synthetic baseline.
- D3 (zero late-fee semantics) and D5 (pause model) remain open and are recorded in the plan §12; neither affects INC-09.

## 14. Rollback strategy

- `Properties` columns are additive; the fixture is untouched. Reverting the two commits restores the prior schema, UI and behavior without data loss.
- No financial history is deleted; `AuditLog` is append-only.

## 15. Confirmation — no live operation

No email/SMS send, provider call, deployment, trigger installation, `clasp push`/`deploy`/`run`, production RPC, or production workbook/Script Property modification occurred. Delivery remains `DISABLED` end-to-end. Local fake-runtime tests are not Google-hosted verification.

## 16. Recommended merge decision

Recommend owner review and independent code review, then merge via pull request. INC-10/11/12/13 remain unauthorized until separately approved.
