# INC-09 Report — Core usability (FR-01, FR-04, FR-08)

**Status:** Implemented on branch `inc-09-core-usability`, not merged. No live delivery, deployment, trigger installation, scope addition or fee auto-posting occurred.

**Authorization:** Conditional owner authorization recorded in `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md` §12 (owner review, 2026-11-28). All decisions D1–D5 are now resolved; none of the future-increment decisions (D3/INC-10, D5/INC-13) affect INC-09 scope, schema, security, data integrity or acceptance criteria. Final remediation (six review findings) authorized 2026-11-29.

---

## 1. Branch and commits

| Item | Value |
|---|---|
| Branch | `inc-09-core-usability` |
| Base | `main` @ `d2be8f6` |
| Feature commit | `525543c` — INC-09 property management, Last Updated, dashboard simplification |
| Decisions commit | `cf40e69` — record INC-09 owner decisions and repo-status correction |
| Services/migration remediation | `08d9942` — ID range, activation, migration, unchanged saves |
| UI remediation | `f7ccc34` — deactivated-property selector and safe action binding |
| Docs (this revision) | the commit containing this report (branch HEAD) |

## 2. Pull request

Opened against `main` after the local gate passed. Merge is not authorized in this task.

## 3. Final changed-file inventory (branch vs `main`)

| File | Change |
|---|---|
| `src/services/Schema.gs` | `SCHEMA_VERSION_` → `1.1`; `Properties` gains `unit`, `active`, `updated_at` (+ `timestampColumns`). |
| `src/services/Validation.gs` | `derivePropertyCode_`, `generateNextPropertyId_` (two-digit range guard), `normalizeActiveFlag_`, `normalizePropertyAddressKey_`, `findDuplicateProperties_`, `validatePropertyData_`. |
| `src/services/TenantLease.gs` | Property CRUD (`listProperties_`, `getProperty_`, `saveProperty_`, `deactivateProperty_`), `propertyIsActive_`, audit redaction, FR-04 change detection in `saveTenant_`/`saveLease_`, unchanged-name component preservation, inactive-property assignment guard, canonical-idempotent `migratePropertiesTabUnderLock_`, Last Updated display. |
| `src/Code.gs` | RPC wrappers `getProperty`, `saveProperty`, `deactivateProperty` (owner-gated). |
| `src/ui/Index.html` | Property segment and management view; Last Updated columns and sort; FR-08 dashboard message removal; property selector excludes deactivated properties (keeps current assignment); property-row actions via data attributes + delegated listener. |
| `eslint.config.mjs` | Global inventory for new helpers/RPCs (`normalizeActiveFlag_` included). |
| `tests/schema.test.mjs` | `SCHEMA_VERSION_` assertions → `1.1`. |
| `tests/tenants.test.mjs` | Property CRUD, migration (ordering/unknown-column/idempotency), ID-range, activation-normalization, inactive-property assignment, and FR-04 tests. |
| `tests/ui.test.mjs` | Property view, Last Updated, FR-08, deactivated-property selector, and data-attribute action tests. |
| `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md` | Decision register; D3 revised; D5 approved; INC-09 authorization and repo-status correction. |
| `docs/INC-09-REPORT.md` | This report. |

## 4. Functional implementation summary

- **FR-01 — Property management.** Create, edit and deactivate properties from a "Properties" segment. IDs are system-generated (`PROP-XX-##`). A normalized address+unit duplicate is a warning, not a block. Deactivation is refused while an active tenant references the property. Deactivated properties are excluded from new-tenant assignment and reassignment in both UI and backend, while a tenant's existing historical assignment to a now-inactive property remains visible and editable. All mutations are owner-gated, lock-protected and audited.
- **FR-04 — Independent Last Updated.** `saveTenant_`/`saveLease_`/`saveProperty_` compare a canonical signature of landlord-editable fields; an unchanged edit returns `unchanged: true`, preserves `updated_at`, and writes neither the sheet nor an audit row. When the tenant's full name is unchanged, the stored `first_name`/`last_name` are preserved verbatim so a re-derived split cannot register as a change. Both tables display a sortable "Last Updated" column (server pre-formats `updated_at_display`).
- **FR-08 — Dashboard simplification.** The "no balances recorded" diagnostic and the `NOTIFICATION_MISSED`/`NOTIFICATION_PREVIEW_DUE` attention items are removed from the primary dashboard. A period with no recorded balances shows "No balances recorded for this period" rather than a confirmed zero. The `NEEDS_UPDATE` warning and `LEASE_EXPIRING` action remain.

## 5. Disposition of the six review findings

| # | Finding | Disposition | Evidence |
|---|---|---|---|
| 1 | Property ID overflow | **Fixed minimally.** `generateNextPropertyId_` rejects creation with a clear message when the `PROP-XX-##` two-digit range (01–99) is exhausted; `saveProperty_` returns `success:false` before any write. Identifier schema and locking unchanged. | `tests/tenants.test.mjs` — range-exhaustion and no-invalid-ID/no-audit tests. |
| 2 | Boolean normalization | **Fixed.** `normalizeActiveFlag_` uses the notification engine's exact truth set (`true`/`'True'`/`'true'`); empty cells take a caller default (properties active, tenants inactive). Used by `propertyIsActive_`, the `deactivateProperty_` tenant guard, and tenant activation in the list/detail paths. Consent/opt-out/email flags keep their fail-closed comparison so `'TRUE'`/`' true '` never grant eligibility. | `propertyIsActive_`, lowercase-`true` guard, and list/detail parity tests. |
| 3 | False Last Updated changes | **Fixed.** Unchanged full name preserves stored name components; unchanged saves preserve `updated_at` and write no audit. A genuinely changed name still updates components. | `FR-04: unchanged name preserves…` and `…changing the full name updates…` tests. |
| 4 | Deactivated properties still selectable | **Fixed.** UI excludes inactive properties for new/reassignment but keeps the edited tenant's current (possibly inactive) property selectable; backend blocks new/unrelated assignment to an inactive property and allows edits to a tenant already on it. Historical references preserved. | `populatePropertySelectors`, `saveTenant_` guard; selector and guard tests. |
| 5 | Duplicate-address normalization | **Deferred per owner instruction — no fuzzy matching or external validation added.** The existing normalized duplicate warning is preserved. | `findDuplicateProperties_` unchanged. |
| 6 | Unsafe onclick escaping | **Fixed for INC-09 paths.** `renderPropertyTable` no longer interpolates record values into executable inline handlers; actions route through `data-property-action`/`data-property-id` and a delegated listener, with values still HTML-escaped for attribute context. | `property rows bind actions via data attributes…` test. |

## 6. Schema, migration and the corrected migration routine

- `Properties` columns extended append-only: `unit` (optional), `active` (default `True`), `updated_at` (timestamp).
- `migratePropertiesTabUnderLock_()` is **fail-closed and idempotent**:
  - It rejects any unknown Properties column **before any write**, so an unexpected column cannot be silently dropped or misaligned.
  - It rebuilds the header in **canonical order**, then rewrites rows in that order, preserving every existing record (including a reordered legacy header or an all-present-but-out-of-order header).
  - A canonical header returns `migrated:false`; a rerun changes no record.
  - It runs under the caller's lock before every property write.
- The synthetic `Properties.csv` fixture (9 columns) and its integrity hash are **unchanged**; the new columns come from the schema/migration, not the fixture.

## 7. Property management and Last Updated UI evidence (synthetic)

Automated UI tests against synthetic records through the real `src/ui/Index.html` script and a DOM shim:

- The Properties segment renders a `PROP-WR-01` row with label, address and unit.
- `openPropertyForm()` (add) shows "Add Property"; `savePropertyForm()` submits `saveProperty` with the entered fields and `active:true`.
- The tenant property selector excludes a deactivated property; opening a tenant whose assigned property is now inactive keeps it selectable and selected; reopening the add form removes it again.
- Property rows carry no inline executable handler; actions use data attributes.
- Tenants and Leases each render a sortable "Last Updated" column and an `updated_at_display` value.

## 8. Before-and-after dashboard evidence (synthetic)

- **Before:** "No outstanding balances have been recorded for `<period>` yet." and "`N` scheduled reminder date(s) without a recorded preview."
- **After:** both are absent; a `NO_BALANCES` period shows "No balances recorded for this period" instead of "Confirmed unpaid rent, excluding late fees". The `NEEDS_UPDATE` note and "Leases expiring" item remain.

## 9. Audit coverage

Uses the existing `AuditLog`; no second store.

- `PROPERTY_CREATED` / `PROPERTY_UPDATED` / `PROPERTY_DEACTIVATED` — actor, timestamp, entity, and redacted previous/new snapshots.
- Existing `TENANT_CREATED/UPDATED/DEACTIVATED` and `LEASE_CREATED/UPDATED` capture is preserved.
- Actual changes record previous→new; failed operations (validation failure, exhausted ID range) write no success row and no audit row; unchanged saves write nothing; historical audit rows are left intact.
- Verified by tests: a rejected exhausted-range creation leaves `AuditLog` empty; an unchanged property/tenant save writes no audit; a real edit records before/after.

## 10. Automated test results (final)

`npm run check` — **all green**.

- **Node:** 758 tests, 758 pass, 0 fail.
- **Python:** 15 tests, OK.
- **Total:** 773 passing.
- Regression oracles preserved: `validate:data` PASS — 300 expected notifications, 3/3 aggregate run rows; 194/194 expected tenant-period balances (Node ledger test).

## 11. Data validation and security scan

- `npm run validate:data`: **PASS** (50 tenants, 51 leases, expected_notifications 300, three run rows matching).
- `python3 scripts/security_scan.py`: **PASS** (153 files; protected fixtures unchanged). No OAuth scope added; no live path, provider call or secret touched; tests use synthetic `.test` / `555-01xx` data.

## 12. Independent reviewer verdict

The read-only `financial-integrity-reviewer` reviewed the corrected working tree and returned **APPROVE** — all six findings correctly and minimally fixed; the migration correction sound; no financial or notification-eligibility invariant touched. It raised two minor, non-blocking items, both addressed in this revision:

- **Cross-path activation divergence:** `decorateTenant_` now uses `normalizeActiveFlag_`, matching `listTenants_` and the `deactivateProperty_` guard.
- **Consent semantics:** the helper uses the engine's exact truth set so consent/opt-out stay fail-closed and `getTenant_`/`listTenants_` cannot disagree with `notificationBool_`.

The reviewer's delta re-check also flagged that the tenant change signature still used a case-insensitive consent normalizer for `active`/`email_allowed`, so a non-canonical stored `'TRUE'` could bump `updated_at` on a semantically unchanged save. This is fixed: the signature now compares those flags with `normalizeActiveFlag_`, and a regression test confirms no false update.

Deferred (documented as a limitation, not a defect): `propertyRowsUnchanged_` does not include `time_zone`/`owner_id`/`location_is_fictional` in change detection; no current UI path edits those fields, so it is latent.

Final delta re-verification verdict: **APPROVE** (no new defect introduced).

## 13. Deferred limitations and unresolved findings

- **Duplicate-address normalization (owner #5):** deferred; only the existing normalized key guard remains — no fuzzy matching, external address validation, or complex normalization.
- **Property change detection** omits `time_zone`/`owner_id`/`location_is_fictional` (no editing path today). Latent; revisit if time-zone editing is added.
- **Consent display of a lowercase `'true'`:** the restored fail-closed exact comparison treats `'true'` as unauthorized in the tenant view, while `notificationBool_` would accept it. This is pre-existing display behavior, fail-closed, and consent is written canonically by the dedicated authorization actions; the send engine is unchanged and authoritative. `active`/`email_allowed` are compared semantically in change detection, so a non-canonical stored `'TRUE'` no longer causes a false update.
- **`deactivateTenant_` does not bump `updated_at`** (pre-existing; outside FR-04's stated scope). Property deactivation does.
- **Tenant/lease detail links** (`showTenantDetail('…')`, `showLeaseDetail('…')`) still interpolate IDs into inline handlers; those IDs are pattern-validated (`T-\d{3}`, `L-\d{3}`) and predate INC-09. Reported separately; not rewritten here.
- D3 (single mandatory Late Fee Amount) and D5 (tenant-level pause) are approved but intentionally **not implemented** in INC-09 (INC-10 / INC-13).

## 14. Manual DEV acceptance checklist

Run against a DEV deployment after explicit owner authorization (not part of this task):

1. **Properties:** add a property; confirm a generated `PROP-XX-##` ID; edit the label/address; confirm "Last Updated" changes; reopen and save unchanged — confirm "no changes", timestamp unchanged, and no new audit row.
2. **Duplicate warning:** add a property at the same address/unit as an existing one — confirm a warning (not a block).
3. **Deactivation guard:** assign an active tenant; try to deactivate the property — confirm refusal naming the tenant; reassign the tenant; deactivate successfully.
4. **Selector restriction:** add a tenant — confirm deactivated properties are absent; open a tenant on a now-inactive property — confirm its property still shows and can be saved; try to move another tenant onto the inactive property — confirm refusal.
5. **Migration:** with a legacy 9-column Properties tab, open the Properties view — confirm the three new columns appear in canonical order, existing labels/addresses are intact, and a second open does nothing.
6. **Dashboard:** confirm the removed diagnostics are absent and a no-balances period reads "No balances recorded for this period".
7. **Audit:** open the audit view — confirm property create/update/deactivate rows show actor, timestamp and before→after; unchanged saves produce none.

## 15. Proposed DEV deployment and rollback

Deployment is **not** performed in this task; this is the proposed procedure for a separately authorized step.

- **Pre-deploy:** `npm run check`; back up the DEV workbook (`createBackup`); record the current DEV version and commit.
- **Deploy:** from `main` (after merge) as the configured owner, execute-as owner, access only myself; `clasp push` then deploy a new version — only with explicit owner authorization. Do not change web-app access or scopes.
- **Smoke:** run the §14 checklist against DEV.
- **Rollback:** redeploy the prior known-good version (the additive `Properties` columns are harmless if unused); no financial history is deleted; `AuditLog` is append-only. Reverting the code commits restores prior behavior.

## 16. Confirmation — no live operation

No email/SMS send, provider call, deployment, trigger installation, `clasp push`/`deploy`/`run`, production RPC, or production workbook/Script Property modification occurred. Delivery remains `DISABLED` end-to-end. Local fake-runtime tests are not Google-hosted verification.

## 17. Recommended merge decision

Independent review and the full local gate passed. Recommend owner review, then merge via pull request. INC-10/11/12/13 remain unauthorized until separately approved. Do not merge, deploy, or install triggers without explicit owner approval.
