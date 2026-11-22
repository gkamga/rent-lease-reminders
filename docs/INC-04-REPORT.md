# INC-04 Acceptance Report — Late Fees, Holds and Reconciliation

**Date:** 2026-11-22 · **Version:** `0.0.0-inc04` · **Branch:** `feature/` + `inc-04-late-fees-reconciliation` · **D6 fix commit:** `5e1bffb` · **Original DEV deployment:** version **10** (unchanged) · **Isolated sandbox deployment:** version **6** (owner-only; URL retained outside Git)

## 1. Outcome summary

| Gate | Result |
|---|---|
| D6 reproduced before the fix (simulated Sheets date coercion) | **REPRODUCED — 12 of 14 focused tests failed** |
| D6 remediation (schema, storage boundary, readiness, transport, UI) | **APPLIED** |
| Local regression (lint, **300** Node + **15** Python tests, data validation, security scan) | **PASS** |
| Isolated live mutation gate (fresh disposable workbook + separate owner-only project, version 6) | **PASS — 14 of 14 requirements** |
| Original DEV workbook and DEV version 10 | **Unchanged** |
| INC-04 acceptance | **TECHNICALLY ACCEPTED — merged to `main` (merge commit `c687a4f`)** |

The `$150` late-fee workflow, approval/waiver/adjustment, duplicate prevention, per-lease unpaid-rent math, historical `$50`/`$75`/percentage policies, the READY/OPEN transitions and — for the first time — **period-scoped dispute holds** all behaved correctly in isolation.

**D6 is fixed.** A period-scoped hold (`YYYY-MM`) is now stored as text, read back canonically, listed and exported, excludes the hold tenant, raises an `ACTIVE_HOLD` blocker and prevents READY for the affected period. It does not affect other periods or other tenants. Releasing it restores eligibility, and lease-scoped holds continue to work.

INC-04 is merged to `main` and technically accepted. Do not start INC-05.

## 2. D6 root cause and correction

### 2.1 Root cause

`TAB_SCHEMAS_.Holds` declared `timestampColumns` but **no `textColumns`**. `appendRows_` / `setRows_` force a plain-text cell format only for columns in `getTextColumns_(tabName)`, so a newly appended `rent_period_or_lease_id` such as `"2027-01"` was parsed by Google Sheets into a `Date` (the first of the month) and `getValues()` returned that Date on the next read. `holdCoversPeriod_` compared the Date (or its string form) with `"2027-01"` and never matched, so:

- the hold was invisible to `computeReconciliationBlockers_` and never raised `ACTIVE_HOLD`;
- the tenant was never listed in `excludedAccounts`;
- READY could be marked while the hold was active;
- the Date leaked into `listHolds_` and `exportAllData`, breaking `google.script.run` serialization (the RPC returned `null`).

Baseline HLD-001/HLD-002 were unaffected only because their scope cells were already text-formatted in the workbook. The defect appeared whenever the app appended a new period-scoped hold.

### 2.2 Correction

1. **Schema** (`src/services/Schema.gs`): `Holds.textColumns` now declares `hold_id`, `tenant_id`, `rent_period_or_lease_id` and `reason`. New writes set the cell format to `@` **before** `setValues`, so those columns are preserved as strings.
2. **Storage boundary** (`src/services/DateTime.gs`): `normalizeHoldScopeValue_` converts a Date/number scope back to canonical text. Only the unambiguous first-of-month form (the way Sheets parses `YYYY-MM`) becomes `YYYY-MM`; any other date is preserved as date-only text. `normalizeTextValue_` routes this column through that rule, and `normalizeRowForWrite_` applies it to writes.
3. **Legacy values** are normalized on read and on write; the stored cell is never destructively rewritten. A Date-typed scope at the first of the month is recovered as `YYYY-MM`; an ambiguous Date (for example a legacy `2027-01-15`) is **not guessed** into a period — it is returned as `2027-01-15`, listed with `scope_kind: "INVALID"` and reported in `listHolds().warnings`.
4. **Readiness** (`src/services/Reconciliation.gs`): `holdCoversPeriod_` reads through `normalizeHoldScopeValue_` (so raw/legacy data still matches) and rejects an invalid period. `placeHold_` refuses a non-string scope explicitly instead of silently accepting a coerced Date/number.
5. **Listing and serialization**: `listHolds_` returns canonical scope text, `scope_kind` (`PERIOD`/`LEASE`/`INVALID`), `scope_warning`, a top-level `warnings` array, and supports a `period` filter that matches period-scoped holds plus lease-scoped holds whose lease covers that period. `exportAllTabRows_` now passes every returned row through `jsonSafeValue_`/`jsonSafeRow_`: any residual Date in an untyped column becomes a faithful ISO-8601 string instead of failing the whole RPC.
6. **UI** (`src/ui/Index.html`): the Fees page asks for holds **by period**, renders period-scoped and lease-scoped holds with a scope-kind label, marks an unrecognized stored scope, and still shows the clear action and excluded accounts.

### 2.3 Explicit ambiguity handling

The remediation never silently reinterprets an invalid or ambiguous stored date. `listHolds` reports each unusable scope by hold id and value; `placeHold` rejects a Date/number scope with an explanatory error. This is covered by tests and was exercised in isolation.

### 2.4 Regression tests

New `tests/holds.test.mjs` uses a **coercion-simulating Sheets mock** (only a range formatted `@` keeps text; otherwise date-like strings become `Date` objects, matching `getValues()`), plus native JavaScript `Date` values for legacy rows. `tests/ui.test.mjs` gained two UI tests.

## 3. Modified files

| File | Change |
|---|---|
| `src/services/Schema.gs` | `Holds.textColumns`; `isHoldScopeColumn_` |
| `src/services/DateTime.gs` | `normalizeHoldScopeValue_`; scope-aware text normalization |
| `src/services/Storage.gs` | `jsonSafeValue_`/`jsonSafeRow_`; JSON-safe `exportAllTabRows_` |
| `src/services/Reconciliation.gs` | Canonical `holdCoversPeriod_`; explicit `placeHold_` scope validation; canonical, filtered, warning-reporting `listHolds_` |
| `src/ui/Index.html` | Period-scoped hold query; scope-kind/warning rendering |
| `eslint.config.mjs` | Globals for the new shared functions |
| `tests/holds.test.mjs` | New D6 hold regression suite (14 tests) |
| `tests/ui.test.mjs` | 2 new holds-table/Fees-page tests |
| `docs/INC-04-REPORT.md` | This report |

No fixture, policy amount, expected balance or historical financial record was changed.

## 4. Schema coercion review (preventing similar defects)

| Area | Fields | Finding | Action |
|---|---|---|---|
| Holds scope | `rent_period_or_lease_id` | Coerced to Date; scope matching and RPC serialization broken (D6) | **Fixed** — text column + canonical normalization |
| Holds identifiers/text | `hold_id`, `tenant_id`, `reason` | Not previously forced to text | **Fixed** — added to `textColumns` |
| Accounting-period columns | `Charges.rent_period`, `Reconciliation.rent_period`, `SendLog.rent_period`, `AuditLog.entity_id` | Already text + `isRentPeriodColumn_`/period heuristic | Verified, unchanged |
| Date-only columns | `Leases.start_date/end_date`, `Charges.due_date`, `Payments.received_date`, `FeePolicies.effective_from`, `RunLog.scheduled_for` | Already `dateColumns` + `@` format + normalization | Verified, unchanged |
| Timestamp columns | all `timestampColumns` (audit, created/reconciled/cleared/invalidated) | Normalized to strings on read and write | Verified, unchanged |
| Letter/hyphen identifiers | tenant/lease/charge/payment/allocation/landlord/property/policy/template/audit ids, event keys | Sheets cannot parse these as dates; identifiers are compared as strings from typed columns | Verified, unchanged |
| Numeric-looking non-domain values | `zip`, `unit`, `due_day`, `version`, `amount_or_rate` | Sheets may return numbers; no string equality or period logic depends on them, and amount parsing accepts numbers | Verified, unchanged |
| Other free text | `Templates.body`, `Settings.value` | Not written by domain logic in this increment; any residual Date is now made transport-safe by the export net | Verified, unchanged |

Only the `Holds` defects required code changes; the remaining columns were checked rather than refactored.

## 5. Automated test results

### 5.1 Before the fix

`node --test tests/holds.test.mjs` against the pre-fix tree reproduced the live defect: **12 of 14 tests failed**.

- The appended scope cell was an `object` (Date), not a string.
- `listHolds` returned a Date and failed the JSON round-trip.
- The period hold was absent from `excludedAccounts`, raised no `ACTIVE_HOLD` blocker, and did not prevent READY.
- Legacy Date scopes leaked through; `exportAllData` contained Date instances.
- The `Holds` schema had no text columns.

The two tests that passed (unrelated period, inactive hold) passed vacuously because an invisible hold never blocks anything.

### 5.2 After the fix

| Command | Result |
|---|---|
| `npm run lint` | **PASS** (ESLint + Python syntax) |
| Node tests (`node --test tests/*.test.mjs`) | **300 passed, 0 failed** (was 284; +14 holds, +2 UI) |
| Python tests (`unittest discover -s tests/python`) | **15 passed** |
| `npm run validate:data` | **PASS** — fixture integrity unchanged |
| `npm run security:scan` | **PASS** — 90 files; protected fixtures unchanged |
| `npm run check` (all of the above) | **PASS (exit 0)** |

The new tests cover: active/inactive period holds, release, different periods, different tenants, lease + period holds together, READY blocked by a hold, READY after all blockers resolved, Date-typed Sheets values, ambiguous scopes, `listHolds` serialization, `exportAllData` serialization, UI rendering, and the historical fee/reconciliation regressions (existing suites, unchanged).

## 6. Isolated live verification environment

| Control | Result |
|---|---|
| Separate Apps Script project | Standalone, title `INC-04 D6 Mutation Sandbox 20261122`, owner-only |
| Deployed source | **16/16 files byte-identical** to the committed branch (Apps Script API, version 6) |
| Deployment | Version 6, `MYSELF` / `USER_DEPLOYING` |
| Workbook | Fresh 20-sheet disposable copy of the validated synthetic workbook, created through the DEV app's `createBackup()` (read-only on the source) |
| Script Properties | `APP_ENV=DEV`, sandbox `SHEET_ID`, owner `ADMIN_EMAIL`, `APP_TIME_ZONE=America/New_York`, `DRY_RUN_DEFAULT=true`, all live-send/email/SMS/auto-post flags `false` |
| Sandbox baseline | 50 tenants · 51 leases · 210 charges · 184 payments · 184 allocations · 197 audits · 4 reconciliation rows · 2 baseline holds · 3 fee policies |
| Original DEV workbook | Not modified; `modifiedTime` unchanged; version 10 preserved |
| DEV project | No helper function pushed; no `SHEET_ID` switch; no deployment change |

The gate used a controlled period, **2027-01**, so existing periods and payments could not influence the result. Five leases (L-001–L-005) were linked to the test-only policy `FP-INC04LIVE` (`FIXED`, 15,000 cents, `UNPAID_RENT`, active); L-009, L-010 and L-011 remained on the historical `$50`, `$75` and `5%` policies; all other leases were unlinked so generation was limited to the deliberate cases. Three earlier harness attempts were interrupted by infrastructure/token issues and produced no reported result; their disposable workbooks are identified for owner retirement in §13.

## 7. Live mutation test matrix

| # | Requirement | Result | Evidence |
|---|---|---|---|
| 1 | Full payment by the 5th prevents a late fee | **PASS** | L-001/T-001: 150,000 cents received 2027-01-03 and reconciled. Dry run reported `PAID_BY_DEADLINE`; no fee row was created; January unpaid rent remained 0. |
| 2 | Partial payment by the 5th produces a $150 candidate | **PASS** | L-002/T-002: 50,000 cents received 2027-01-04 and reconciled. Candidate unpaid **135,000** cents, fee **15,000** cents. |
| 3 | No payment produces a $150 candidate | **PASS** | L-003, L-004 and L-005 had no January payment; each produced a 15,000-cent candidate. |
| 4 | Proposed fees do not affect posted balances | **PASS** | Seven `PROPOSED` fees existed; T-002 `fee_charged_cents=0` and `unpaid_fee_cents=0`; `PENDING_FEE_REVIEW` blocked READY, and `markPeriodReady` was refused. |
| 5 | Landlord approval posts exactly one $150 fee | **PASS** | C-00257 became `POSTED` at 15,000 cents; exactly one `LATE_FEE` row existed for L-002/2027-01; T-002 fee balance became 15,000. |
| 6 | Repeated approval cannot create duplicates | **PASS** | A second approval returned `alreadyApproved=true`; row count stayed 1; re-generation created 0 and reported `FEE_ALREADY_EXISTS` for all seven existing keys. |
| 7 | Waiver and adjustment affect balance and audit history | **PASS** | C-00258 `WAIVED` (fee balance 0, `LATE_FEE_WAIVED` audit); C-00259 adjusted 15,000 → 12,500 (`LATE_FEE_ADJUSTED`), then approved at 12,500 (`LATE_FEE_APPROVED`, fee balance 12,500). |
| 8 | Disputed or held accounts are excluded appropriately | **PASS** | Period-scoped HLD-003 (`2027-01`) and lease-scoped HLD-004 (`L-005`) both listed, both blocked READY, and both excluded T-005; see §8. |
| 9 | Unreconciled payments block monthly READY | **PASS** | PMT-00187 was `UNRECONCILED`; `markPeriodReady` failed with `UNRECONCILED_PAYMENT`. |
| 10 | Resolving all blockers permits READY | **PASS** | After PMT-00187 was reconciled, `getReconciliationStatus` reported `ready=true` with no blockers, and `markPeriodReady` set 2027-01 `READY`. |
| 11 | A relevant financial change invalidates READY | **PASS** | Recording PMT-00188 after READY produced `OPEN`, `ledger_revision` 20 → 21, a populated `invalidated_at` and a `RECONCILIATION_INVALIDATED` audit entry. Reconciling it and marking READY again produced revision **22**. |
| 12 | Historical $50/$75/percentage policies still work | **PASS** | L-009 fee **5,000**; L-010 fee **7,500**; L-011 fee **6,975** (5% of 139,500). |
| 13 | Different leases never share unpaid-rent calculations | **PASS** | The dry run produced five distinct unpaid values — **99,500, 120,000, 135,000, 139,500 and 160,000** — each matching its own lease. No portfolio total was used; L-001 was excluded as fully paid. |
| 14 | Changes persist after reloading the actual web app | **PASS** | After a full fresh page load: 2027-01 remained `READY` at revision 22; C-00257 `POSTED` 15,000, C-00258 `WAIVED`, C-00259 `POSTED` 12,500, C-00260–C-00263 `WAIVED`; both released holds persisted as cleared with canonical scopes; the Fees UI showed READY and both cleared holds. |

> Harness note: the uninterrupted run's first requirement-14 assertion expected an empty holds table after release. The approved behavior is to keep cleared holds visible, so that assertion was corrected; the corrected post-reload verification on the same final state passed **5/5** (READY and revision, fee states and unique keys, cleared holds with canonical scopes, UI rendering, and unchanged 2026-12 financial balances).

### Expected failures exercised

All of the following were rejected with explicit errors:

- Waiving a `POSTED` fee.
- Waiving without a reason.
- Adjusting a `WAIVED` fee.
- Adjusting to 0 cents.
- Approving a non-existent charge.
- Approving a `RENT` charge as a late fee.
- Placing a hold with an invalid scope.
- Marking READY while pending fees, an active lease hold, an active period hold, or an unreconciled payment existed.

## 8. Requirement 8 evidence — period-scoped holds

- **Canonical storage/list/export.** HLD-003 was placed for T-005 with scope `2027-01`. The stored scope cell remained a string under Sheets coercion; `listHolds({period:'2027-01'})` returned `rent_period_or_lease_id: "2027-01"`, `scope_kind: "PERIOD"`, `scope_warning: ""` and no warnings; `exportAllData()` returned the hold (`active` true) as JSON-serializable data — no `null` and no Date.
- **Readiness.** `getReconciliationStatus('2027-01')` reported `ready=false`, an `ACTIVE_HOLD` blocker whose `holdIds` contained HLD-003, and `excludedAccounts` containing T-005. `markPeriodReady('2027-01')` was refused.
- **Scope isolation.** 2027-02 reported `ready=true` with no blockers and no holds; the excluded-account list for 2027-01 contained only T-005. A period-scoped hold invalidated only 2027-01.
- **UI.** The Fees page rendered one hold row: `2027-01 <small>period</small>`, reason, Active badge and Clear action; the reconciliation panel showed the `ACTIVE_HOLD` blocker and `Excluded accounts: T-005 (...)`.
- **Lease + period together.** HLD-004 (`L-005`) was then placed: `listHolds({period:'2027-01'})` returned 2 rows with kinds `PERIOD` and `LEASE`, and the `ACTIVE_HOLD` blocker referenced both hold ids.
- **Release.** Clearing HLD-004 left the active period hold HLD-003 still blocking READY (the original D6 failure, now the regression test). Clearing HLD-003 restored `ready=true` with no blockers, and the period was later marked READY.
- **Audit.** Two `HOLD_PLACED` and two `HOLD_CLEARED` entries were recorded with before/after snapshots and mandatory reasons.
- **Lease scope rule.** The lease-scoped control hold invalidated every accounting period covered by L-005's lease (including 2026 periods), which is the approved lease-scope rule; the period-scoped hold invalidated only its own month.
- **After reload.** Both released holds persisted as cleared with canonical scopes and did not block READY.

## 9. Security results

- Anonymous request to the sandbox `/exec` → **302** to Google sign-in.
- Owner bearer request during verification → **200**; the app ran as the owner.
- Deployment access `MYSELF`, execute as `USER_DEPLOYING`.
- Live health: `version=0.0.0-inc04`, `environment=DEV`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`.
- The `$150` policy exists only in the disposable sandbox workbook; DEV still has no `$150` policy (D2).
- No `MailApp`, `GmailApp`, `UrlFetchApp` or `ScriptApp` use was added or found in `src/`.
- The verified deployment matches the committed tree **16/16 files** (Apps Script API `projects.getContent`, version 6).
- The temporary property-bootstrap `doGet` existed only during sandbox setup, was overwritten before version 6 was deployed, and is not part of the verified source.
- No token, workbook id, script id or `/exec` URL was written to Git.

## 10. Original DEV workbook integrity

| Check | Before the gate | After the gate |
|---|---|---|
| Tenants / leases / charges / payments / allocations / audits / reconciliation | 50 / 51 / 210 / 184 / 184 / 197 / 4 | **Same** |
| Holds | HLD-001 `2026-11` active, HLD-002 `2026-10` inactive | **Same** |
| 2026-12 | READY, 0 blockers | **Same** |
| T-001 December 2026 | 150,000 charged, 110,000 allocated, 40,000 unpaid rent, 5,000 fee, 45,000 total due | **Same** |
| Fee policies | FP-FIX50, FP-FIX75, FP-PCT5 | **Same** (no `$150` policy in DEV — D2) |
| Workbook `modifiedTime` | 2026-11-22T01:40:48.716Z | **Unchanged** |
| DEV deployment | version 10 | **Unchanged; not redeployed** |

The disposable workbook was created through the DEV app's existing, read-only-on-source `createBackup()` path. No DEV write RPC was called, no helper function was pushed to the DEV project and no `SHEET_ID` switch was made.

## 11. Remaining defects

| ID | Severity | Status / defect |
|---|---|---|
| D1 | High | **Fixed.** Late-fee eligibility/base is per lease. |
| D2 | High | **Open.** No `$150` fee-policy row exists in DEV. The confirmed policy was exercised only as a sandbox row; lease-specific landlord/legal authorization is still required. |
| D3 | Medium | **Fixed.** `listLateFeeCandidates` does not show a portfolio-wide unpaid figure. |
| D4 | Low | **Open (pre-existing).** `createBackup` does not persist a canonical `BACKUP_CREATED` audit row. |
| D5 | Low | **Open (pre-existing).** `getReconciliationReport` cannot validate `ExpectedBalances` live (tab outside `TAB_SCHEMAS_`). |
| D6 | High — was blocking | **Fixed and live-verified.** Period-scoped holds are canonical text, visible to readiness, listable, exportable and rendered in the UI. |

## 12. PRE-04 / PRE-05 status

| Gate | Status |
|---|---|
| PRE-04 — lease fee authorization | **Partial.** The `$150` fixed amount, due day 1, grace through the 5th, assessment on the 6th and per-lease eligibility are implemented and live-verified in isolation. No `$150` policy exists in DEV, and production posting still needs landlord/legal authorization. |
| PRE-05 — reconciliation procedure | **Implemented and live-verified in isolation.** Lease-scoped holds, period-scoped holds, unreconciled-payment blocking, READY marking, invalidation and re-marking passed. Still requires the owner's procedural sign-off. |

## 13. Cleanup and evidence retention

- Sanitized evidence is retained **outside Git** in an owner-only directory. A separate owner-only identifiers record outside Git holds the real workbook, project and deployment ids.
- The tested versioned sandbox deployments were deleted through the Apps Script API; their `/exec` endpoints return **404**. The default HEAD deployment is read-only through the API and remains owner-only.
- The clasp OAuth client cannot trash the sandbox project file or the disposable workbooks. **Owner-UI cleanup remains** for the two sandbox projects (the previous INC-04 gate and this D6 gate) and the disposable workbooks created during this verification (including three workbooks from interrupted harness attempts that produced no reported result). Their identifiers are in the outside-Git record.
- The original DEV workbook and DEV version 10 deployment were not deleted or modified.
- No other Apps Script project or Google workbook was deleted.

## 14. Final acceptance recommendation

- **Local acceptance: PASS.**
- **D6 reproduction: PASS (defect reproduced before the fix).**
- **Isolated live mutation gate: PASS — 14 of 14 requirements.**
- **Requirement 8 (period-scoped holds): PASS.**
- **Original DEV environment: unchanged.**
- **INC-04 is technically accepted and merged to `main`** (merge commit `c687a4f`, 2026-11-22). Do **not** begin INC-05. PRE-04 (production fee authorization), PRE-05 (reconciliation sign-off) and D2 (no `$150` policy in DEV) remain outstanding owner decisions.
