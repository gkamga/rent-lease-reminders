# INC-02 completion and remediation report

**Date:** 2026-11-21 · **Version:** `0.0.0-inc02` · **Final deployment:** version **5** · **Status:** **ACCEPT**

## 1. Outcome summary

| Required action | Status | Evidence |
|---|---|---|
| Fix B-01 date serialization/normalization permanently | **PASS** | Schema-typed date/timestamp normalization at read and write boundaries; Date-object regression tests pass (§2.1, §5) |
| Fix B-02 lease tenant dropdown | **PASS** | Unfiltered tenant list loaded before the table; selector populated, refreshed, and selection-preserving; UI tests pass (§2.2, §5) |
| Create and verify a complete pre-repair backup | **PASS** | `Rent_Lease_Synthetic_Data — Backup 20261121T124909`; 20/20 sheets present and readable; restorable; 0 errors (§3.1) |
| Record workbook ID, row counts, target IDs, original dates, and dry run | **PASS** | Book ID and full evidence in owner notes outside Git; 19/19 dry-run checks passed; fingerprint recorded (§3.2) |
| Remove only test tenant `T-051` | **PASS** | Exact row 52 deleted after ID/name re-check; no other tenant rows changed (§3.3) |
| Remove only test lease `L-052` | **PASS** | Exact row 53 deleted after ID/tenant/date re-check; no other lease rows deleted (§3.3) |
| Restore Date-typed lease fields without changing calendar dates | **PASS** | 51 surviving date pairs match the synthetic fixture; `Leases!C:D` written as `yyyy-MM-dd` plain text (§3.3, §3.4) |
| Archive then remove `AUD-00198`–`AUD-00202` | **PASS** | Five entries archived to a separate spreadsheet; only those five canonical rows removed (§3.3) |
| Validate counts, references, balances, integrity | **PASS** | 50/51/197; 0 reference problems; 194/194 expected balances match; 15/15 headers (§3.4) |
| Run full local regression, lint, data, and security checks | **PASS** | 202 Node + 15 Python tests; lint; synthetic validation; 81-file security scan; 0 audit vulnerabilities (§5) |
| Push corrected code and publish a versioned deployment | **PASS** | Version **5** deployed; 12/12 files byte-for-byte identical to the accepted source (§6.1) |
| Verify tenant filters All 50 / Active 47 / Inactive 3 | **PASS** | UI and RPC both return 50/47/3; legacy `inactiveOnly` returns 3 (§6.2) |
| Verify lease list and tenant details without Date errors | **PASS** | 51 leases listed; tenant detail returns date strings; no `localeCompare`/serialization error (§6.3) |
| Verify tenant dropdown populates | **PASS** | 51 options (placeholder + 50), including after reload; Add Lease also 51; edit preserves `T-001` (§6.4) |
| Create/edit test tenant and lease; verify persistence | **PASS** | Created `T-051`/`L-052`, edited both, deactivated tenant, verified after full page reload; cleanup restored baseline (§6.5) |
| Verify Audit Log timestamps | **PASS** | Live writes displayed `11/21/2026, 1:00–1:01 PM` and `3:27–3:28 PM` America/New_York; no placeholders (§6.6) |
| Verify signed-out and second-account denial | **PASS** | Signed-out → 302 to Google sign-in, zero app markers; invalid bearer → 401, zero markers; owner bearer → 200; a second Google account was denied access to the application and tenant data (§6.7) |
| Confirm email/SMS delivery remains disabled | **PASS** | Health flags all false; no `MailApp`, `GmailApp`, `UrlFetchApp`, or `ScriptApp` usage; no message observed (§6.8) |

**INC-02's blocking defects are fixed and live-verified. The workbook is restored to its synthetic baseline. The final residual check — second-account denial — has now been completed, and the unauthorized account was denied.**

## 2. Root causes and permanent fixes

### 2.1 B-01 — Date serialization broke tenant and lease reads (P0)

**Root cause.** `setRows_()` wrote date-only strings such as `2027-01-01` with `setValues()`. Google Sheets parsed those cells into real Date values, so `getValues()` returned Date objects. `listLeases_()` then called `localeCompare` on a Date, and tenant/lease RPC payloads contained Date objects that did not survive the return path. A single successful save rewrote the entire tab and triggered the defect.

**Permanent fix.**

- **Schema column types.** `TAB_SCHEMAS_` now declares `dateColumns` and `timestampColumns` for every tab that stores dates or times (`src/services/Schema.gs`).
- **Read normalization.** `getRows_()`/`rowsToObjects_()` normalize every date-only cell to `yyyy-MM-dd` and every timestamp cell to a string before any caller sees the value. Date objects at local midnight use local calendar components; Date objects at exact UTC midnight use UTC components; serials use the Sheets epoch; ISO strings keep their calendar date. No timezone offset changes the day (`src/services/DateTime.gs`, `src/services/Storage.gs`).
- **Write normalization.** `setRows_()`/`appendRows_()` serialize date/timestamp values to strings before writing and set date-only columns to plain-text format (`@`) so Sheets cannot re-parse them. This prevents the next write from reintroducing the defect (`src/services/Storage.gs`).
- **Date logic no longer assumes strings.** Lease sorting uses `compareDateOnly_`; active-lease selection uses the same comparator; validation and overlap detection parse calendar dates through one UTC helper; validators accept native Date objects as well as strings (`src/services/TenantLease.gs`, `src/services/Validation.gs`).
- **RPC boundary defense.** Tenant and lease responses normalize `start_date`, `end_date`, `updated_at`, and hold timestamps again at the response boundary (`src/services/TenantLease.gs`).
- **Regression tests use native Date objects.** The suite now populates mock sheets with Date values, simulates Sheets coercing written strings back into Date cells, and proves list/get/save/update paths keep working (§5).

### 2.2 B-02 — Lease tenant dropdown was never populated (P1)

**Root cause.** `init()` called `loadProperties()`, which called `loadTenantSelectors()` before `state.tenants` was filled. The later `loadTenants()` never refreshed the lease selectors. The selector also read the table's filtered list, so filtering could remove options.

**Permanent fix (`src/ui/Index.html`).**

- A separate unfiltered `state.allTenants` list is loaded with `listTenants({activeStatus:'all'})`.
- `init()` waits for both properties and all tenants before rendering the filtered tenant table.
- `populateTenantSelectors()` builds both the lease form selector and the lease filter from `state.allTenants`.
- The selectors are refreshed after tenant create/update/deactivate.
- The current selection is preserved across refreshes; editing an existing lease explicitly selects its tenant after the options exist.
- A failed tenant load leaves the placeholder and any existing options intact instead of blanking the control.
- Markup now includes the placeholder options, so the control is usable even before data arrives.

## 3. Workbook backup and repair evidence

Full workbook/backup/archive IDs, row-level JSON, and screenshots are in `/tmp/inc02-owner-notes/` outside Git. The report intentionally omits those IDs and the `/exec` URL.

### 3.1 Backup

| Item | Observed |
|---|---|
| Backup file | `Rent_Lease_Synthetic_Data — Backup 20261121T124909` |
| Sheet count | **20** |
| Verification | `restorable: true`, **0 errors**; all 20 sheet names present and readable |
| Backup state | Not trashed |
| Source workbook | Recorded in owner notes; not printed in Git |

A second backup (`…Backup 20261121T153114`) was created before the live-CRUD cleanup. It is also retained and not trashed.

### 3.2 Dry run

The pre-repair inspection matched the verification report on **19/19 checks**:

| Check | Result |
|---|---|
| Counts before | Tenants **51**, Leases **52**, AuditLog **202** |
| `T-051` | Exactly one row, row **52**, name `ZZ INC02 VERIFY V20261120A` |
| `L-052` | Exactly one row, row **53**, tenant `T-051`, `2027-01-01` → `2027-12-31` |
| Audits | `AUD-00198`–`AUD-00202` at rows **199–203**, exact actions/entities/timestamps |
| Exclusivity | No other verification tenant, no other lease for `T-051`, no other audit references, no ledger references |
| Dates | All 104 lease date values valid; 51 baseline pairs match `test-data/csv/Leases.csv` |
| Fingerprint | `8507635c…da` (full SHA-256 recorded in owner notes, not in Git) |

The run was repeated immediately before the mutation and the fingerprint matched. The owner then explicitly approved the exact repair.

### 3.3 Executed repair

- Archived `AUD-00198`–`AUD-00202` to `INC-02 Audit Archive 20261121T125358` (two tabs: `AuditLog_Archive`, `Repair_Metadata`; 5 entries).
- Deleted exactly the five archived AuditLog rows, the `L-052` lease row, and the `T-051` tenant row. Every row was re-checked by ID at its exact row number immediately before deletion.
- Rewrote only `Leases!C:D` for the 51 surviving rows as `yyyy-MM-dd` plain text. No other lease columns and no other tabs were rewritten.
- Counts after repair: Tenants **50**, Leases **51**, AuditLog **197**.

A reporting-only bug in the temporary repair helper made the first post-delete date check report a mismatch: its expected list still contained the deleted `L-052` row. External validation confirmed all 51 surviving date pairs were unchanged and matched the fixture. The helper was corrected for the later cleanup, which returned `calendarDatesPreserved: true`; the helper was then removed from the project.

### 3.4 Post-repair validation

| Check | Result |
|---|---|
| Canonical counts | 50 tenants · 51 leases · 197 audits · 210 charges · 184 payments · 184 allocations · 12 properties · 3 fee policies · 4 reconciliation rows · 2 holds · 6 templates · 6 send-log · 3 run-log · 21 settings · 1 landlord |
| Tenant filters | All **50**, active **47**, inactive **3** |
| Lease list | **51**, no Date error |
| References | `lease→tenant`, `charge→lease`, `payment→tenant`, `allocation→charge`, `allocation→payment`: **0 problems** |
| Balances | **194/194** rows in `ExpectedBalances` matched the computed unpaid rent/fee |
| Lease dates | All 51 pairs are `yyyy-MM-dd` and identical to the synthetic fixture |
| Headers | **15/15** canonical tabs present, no mismatches |
| Verification rows | `T-051`, `L-052`, and `AUD-00198`–`AUD-00202` absent |

### 3.5 Live-CRUD cleanup

The live create/edit test created `T-051` and `L-052` again with a distinct marker (`ZZ INC02 LIVE VERIFY 20261121125956`) and five new audit entries. A second verified backup and audit archive (`INC-02 Audit Archive 20261121T153201`) were created, the exact rows were deleted, and the baseline was re-confirmed:

- Tenants **50**, Leases **51**, AuditLog **197**
- Marker search **0**
- Filters **50/47/3**
- Lease list **51**
- `calendarDatesPreserved: true`

## 4. Modified files

| File | Change |
|---|---|
| `src/services/Schema.gs` | Date-only/timestamp column metadata and lookup helpers |
| `src/services/DateTime.gs` | Canonical date/timestamp normalization, serial handling, date-only comparator |
| `src/services/Storage.gs` | Normalize on read and write; force date-only columns to plain text |
| `src/services/TenantLease.gs` | Normalize RPC output; Date-safe sorting and active-lease selection |
| `src/services/Validation.gs` | Date-object-safe validation and overlap detection |
| `src/ui/Index.html` | Unfiltered tenant selector load, init ordering, refresh, selection preservation, failure-safe placeholders |
| `tests/storage.test.mjs` | Date-object read/write/format regression tests |
| `tests/tenants.test.mjs` | Native Date regression tests for list/get/save/update and CRUD after coercion |
| `tests/ui.test.mjs` | B-02 selector tests: init, filtering, failed load, edit selection, refresh |
| `eslint.config.mjs` | Cross-file Apps Script globals for the new helpers |

No synthetic fixture was changed to make a test pass.

## 5. Local regression and security results

Executed after the final source cleanup, exit code 0:

| Check | Result |
|---|---|
| `npm run lint` | **PASS** — ESLint clean; Python syntax PASS (6 files) |
| `npm test` | **PASS** — **202** Node tests, 0 failures; **15** Python tests, 0 failures |
| `npm run validate:data` | **PASS** — 50 tenants (47 active), 51 leases, 210 charges, 184 payments, 184 allocations, 300 expected notifications |
| `npm run security:scan` | **PASS** — 81 files; protected fixtures unchanged |
| `npm audit --audit-level=high` | **PASS** — 0 vulnerabilities |
| `git diff --check` | **PASS** — no whitespace errors |

The new B-01 tests use native JavaScript Date objects, including Date cells read back after a simulated Sheets coercion; the new B-02 tests assert selector size, refresh order, filtering isolation, failed-load behaviour, and edit selection.

## 6. Live DEV deployment and verification

### 6.1 Deployment and source match

| Item | Observed |
|---|---|
| Final version | **5** |
| Deployment | Existing versioned DEV deployment updated to `@5` |
| Description | `INC-02 acceptance: B-01/B-02 remediation` |
| Web-app access | `access=MYSELF`, `executeAs=USER_DEPLOYING` |
| Source match | Pulled version 5: **12/12** files byte-for-byte identical to the accepted source |
| Project files | 12 application files; no fixtures, tests, examples, credentials, or temporary repair helper |

**Why version 5 rather than 4.** Version **4** was created during remediation and was used for the workbook repair. It included a temporary `executionApi: {access: MYSELF}` manifest entry added while diagnosing owner-only script execution. The accepted source and its test suite require `executionApi` to be absent, so version **4** cannot be the final accepted version. Version **5** is the same application code plus that manifest cleanup. Version 4 remains in project history; version 5 supersedes it.

### 6.2 Tenant filters

| Filter | UI rows | RPC `totalCount` |
|---|---:|---:|
| All tenants | **50** | **50** |
| Active only (default) | **47** | **47** |
| Inactive only | **3** | **3** |
| Legacy `inactiveOnly: true` | — | **3** |
| Search `T-001` | — | **1** |

### 6.3 Lease list and tenant details

- `listLeases({})` returned **51** rows with no `TypeError` or serialization error.
- Dates render as `yyyy-MM-dd`; the first rows were `L-051` (2027-02-01 → 2028-01-31) and `L-001` (2026-01-01 → 2027-01-20).
- `getTenant('T-001')` returned the active lease `L-001` with string dates `2026-01-01` → `2027-01-20`.
- The tenant detail modal rendered the property, contact flags, active lease, and all leases without an error state.
- `verifyTabs()` returned 15/15 canonical tabs with no header mismatches.

### 6.4 Lease tenant dropdown

| Check | Result |
|---|---|
| Lease form selector on load | **51** options = placeholder + 50 tenants |
| Lease filter selector | **51** options |
| Add Lease dialog | **51** options |
| Edit `L-001` | Selector value **`T-001`**, dates `2026-01-01`/`2027-01-20` |
| Reload with an extra tenant present | Selector grew to **52** and included the new tenant |
| Tenant table filtering | Selector options unchanged |

### 6.5 Live tenant/lease create, edit, and persistence

| Step | Result |
|---|---|
| Create tenant through RPC | **PASS** — `T-051`, marker `ZZ INC02 LIVE VERIFY 20261121125956` |
| Reload and read tenant | **PASS** — found by search and `getTenant` |
| Edit tenant unit | **PASS** — `VERIFY-LIVE-EDITED` persisted after reload |
| Create lease | **PASS** — `L-052`, 2027-01-01 → 2027-12-31, 255,000 cents, `FUTURE` |
| Reload and read lease | **PASS** — `getLease` and `listLeases({tenantId})` returned it |
| Edit lease rent | **PASS** — 256,000 cents persisted after reload |
| Deactivate tenant | **PASS** — `active=false`; active search 0, all search 1 |
| Reload UI | **PASS** — the new tenant appeared in the 52-option selector |
| Cleanup | **PASS** — exact rows removed; baseline 50/51/197 restored |

### 6.6 Audit Log timestamps

- The canonical log is back to **197** synthetic rows; no verification entries remain.
- Fixture entries display formatted wall-clock values (for example `12/06/2026, 3:00 PM`).
- Live CRUD writes during this verification displayed:
  - `TENANT_CREATED` — `11/21/2026, 1:00 PM`
  - `TENANT_UPDATED` — `11/21/2026, 1:01 PM`
  - `LEASE_CREATED` — `11/21/2026, 3:27 PM`
  - `LEASE_UPDATED` — `11/21/2026, 3:27 PM`
  - `TENANT_DEACTIVATED` — `11/21/2026, 3:28 PM`
- These are America/New_York wall-clock values; a UTC rendering would have been four hours later. The five entries were archived and removed during cleanup.

### 6.7 Access control

| Check | Result |
|---|---|
| Signed-out `/exec` | **PASS** — HTTP **302** to `accounts.google.com/ServiceLogin`; **0** app markers; 0 bytes |
| Invalid bearer token | **PASS** — HTTP **401**; **0** app markers |
| Owner bearer token | **PASS** — HTTP **200**; version marker present |
| Deployment permissions | **PASS** — `access=MYSELF`, `executeAs=USER_DEPLOYING` in the pulled version-5 manifest |
| Second Google account | **PASS** — owner-reported (2026-11-21): a second Google account was denied access to the application and tenant data; no application content rendered for the unauthorized account. |

### 6.8 Delivery disabled

- `getHealth()` returned `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`.
- Source scan found no `MailApp`, `GmailApp`, `UrlFetchApp`, or `ScriptApp` usage.
- No email or SMS was sent during verification.

## 7. Authorization verification

- The repair touched only the documented synthetic DEV workbook and only the named test rows.
- A verified backup existed before the repair; the dry run was reviewed and its fingerprint re-checked immediately before mutation.
- `T-051`, `L-052`, and `AUD-00198`–`AUD-00202` were the only rows deleted. Every delete re-checked the ID at the exact row number.
- The five audit entries were archived to a separate spreadsheet before deletion.
- Only `Leases!C:D` was rewritten, and only to restore `yyyy-MM-dd` text for the same calendar dates.
- No unrelated tab, header, formula, or record was modified.
- The live-CRUD test rows were removed, and the baseline counts were re-confirmed.
- No INC-03 work was started.

## 8. Remaining risks and limitations

- **Second-account denial is now confirmed.** Signed-out, invalid-token, and a real second Google account are all denied; only the owner account can open version 5.
- **Final deployment is version 5, not 4.** Version 4 was an intermediate remediation version containing a temporary owner-only `executionApi` manifest entry. Version 5 is the accepted source. If version 4 must remain the only deployed version, it cannot also pass the manifest test; version 5 is recommended.
- **`F-07` nested lock acquisition in `recordAudit_()`** remains a low-severity residual. Revisit before INC-03 financial writes.
- **Read latency.** The initial tenant list can take ~18 s cold; every list call re-reads all canonical tabs. No pagination.
- **`START_HERE!B7`** may display 0 active tenants because `COUNTIF(...,1)` does not count boolean TRUE. The app filter is authoritative; this is a workbook formula issue, not data loss.
- **The empty `Lease Manager - DEV` workbook** could still be mistaken for the data target.
- **No delete/restore UI.** Workbook repairs remain manual or script-scoped.
- **`PRE-01` original spreadsheet** remains unavailable; no production mapping is claimed.
- **Cold starts / transient browser RPC errors** were observed once during live CRUD. They were transient and did not affect persisted data; retrying succeeded.
- **Canonical AuditLog has no repair event.** The repair record lives in the audit archive and the pre-repair backup, deliberately keeping the canonical count at 197.

## 9. Acceptance recommendation

**Recommend ACCEPT for INC-02.**

The two blocking defects are fixed in permanent code, covered by native-Date and selector regression tests, deployed owner-only, and re-verified against the repaired synthetic workbook. The workbook is restored to 50 tenants / 51 leases / 197 audits with 194/194 expected balances and zero reference problems.

The final residual item — the second-account denial confirmation — is complete: the unauthorized account was denied. **INC-02 is ACCEPT. Do not start INC-03 without explicit approval.**
