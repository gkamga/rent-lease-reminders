# INC-04 Acceptance Report — Late Fees, Holds and Reconciliation

**Date:** 2026-11-21/22 · **Version:** `0.0.0-inc04` · **Status:** **NOT ACCEPTED — blocking defect D6** · **Branch:** `feature/` + `inc-04-late-fees-reconciliation` · **Verified source:** `bc5c6dd` · **DEV deployment:** version **10** (unchanged)

## 1. Outcome summary

| Gate | Result |
|---|---|
| Local regression (lint, 284 Node + 15 Python tests, data validation, security scan) | **PASS** |
| Read-only live gate against DEV version 10 (D1 fix) | **PASS** |
| Isolated live mutation gate (disposable workbook + separate Apps Script project) | **EXECUTED — 13 of 14 requirements pass; requirement 8 fails for period-scoped holds** |
| Original DEV workbook and DEV project | **Unchanged** |
| INC-04 acceptance | **NOT ACCEPTED until D6 is remediated and the gate is re-run** |

The confirmed `$150` late-fee workflow, approval/waiver/adjustment, duplicate prevention, per-lease unpaid-rent math, historical `$50`/`$75`/percentage policies and the READY/OPEN transitions all behaved correctly in isolation.

One new **blocking defect (D6)** was found: a dispute hold placed with a **period scope** (`YYYY-MM`) is written with `active=True` in the audit trail but is **invisible to the application**. It does not appear in `excludedAccounts`, does not raise an `ACTIVE_HOLD` blocker, and does not prevent READY. It also makes `listHolds` and `exportAllData` return `null`, and leaves the Fees UI dispute-holds table empty. A lease-scoped hold (`L-###`) works correctly. This is a Sheets date-coercion defect in the `Holds` tab.

Do not merge INC-04. Do not start INC-05.

## 2. Isolated verification environment

The mutation gate was run without changing the accepted DEV workbook or its project:

| Control | Result |
|---|---|
| Separate Apps Script project | Standalone project, title `INC-04 Mutation Sandbox` |
| Deployed source | **16/16 files byte-identical** to committed `src/` at `bc5c6dd` |
| Deployment | Version 2, `MYSELF` / `USER_DEPLOYING` (owner-only) |
| Workbook | Fresh 20-sheet disposable copy of the validated synthetic workbook, made through the app's backup path |
| Script Properties | Set through the sandbox **Project Settings** interface: `APP_ENV=DEV`, sandbox `SHEET_ID`, owner `ADMIN_EMAIL`, `APP_TIME_ZONE=America/New_York`, `DRY_RUN_DEFAULT=true`, all email/SMS/live-send/auto-post flags `false` |
| Sandbox baseline | 50 tenants · 51 leases · 210 charges · 184 payments · 184 allocations · 197 audits · 4 reconciliation rows · **194/194** balances · T-001 $400 rent + $50 fee · 2026-12 READY · 2026-11 hold active |
| Original DEV workbook | Not modified; `modifiedTime` unchanged before and after; version 10 preserved |
| DEV `clasp` project | No helper functions pushed; no `SHEET_ID` switch; no version change |

The sandbox used a controlled period, **2027-01**, so existing DEV periods and payments could not influence the result. Five synthetic leases were linked to the test-only policy `FP-INC04LIVE` (`FIXED`, 15,000 cents, `UNPAID_RENT`, active); three leases remained on the historical `$50`, `$75` and `5%` policies; all other leases were unlinked from fee policies so generation was limited to the deliberate cases.

## 3. Live mutation test matrix

| # | Requirement | Result | Evidence |
|---|---|---|---|
| 1 | Full payment by the 5th prevents a late fee | **PASS** | L-001/T-001: 150,000 cents received 2027-01-03 and reconciled. Dry run reported `PAID_BY_DEADLINE`; no fee row was created; January unpaid rent remained 0. |
| 2 | Partial payment by the 5th produces a $150 candidate | **PASS** | L-002/T-002: 50,000 cents received 2027-01-04 and reconciled. Candidate unpaid **135,000** cents, fee **15,000** cents. |
| 3 | No payment produces a $150 candidate | **PASS** | L-003, L-004 and L-005 had no January payment; each produced a 15,000-cent candidate. |
| 4 | Proposed fees do not affect posted balances | **PASS** | Seven `PROPOSED` fees existed; T-002 `fee_charged_cents=0` and `unpaid_fee_cents=0`; `PENDING_FEE_REVIEW` blocked READY. |
| 5 | Landlord approval posts exactly one $150 fee | **PASS** | C-00257 became `POSTED` at 15,000 cents; exactly one `LATE_FEE` row existed for L-002/2027-01; T-002 fee balance became 15,000. |
| 6 | Repeated approval cannot create duplicates | **PASS** | A second approval returned `alreadyApproved=true`; row count stayed 1; re-generation created 0 and reported `FEE_ALREADY_EXISTS` for all seven existing keys. |
| 7 | Waiver and adjustment affect balance and audit history | **PASS** | C-00258 `WAIVED` (fee balance 0, `LATE_FEE_WAIVED` audit); C-00259 adjusted 15,000 → 12,500 (`LATE_FEE_ADJUSTED`), then approved at 12,500 (fee balance 12,500, `LATE_FEE_APPROVED`). |
| 8 | Disputed or held accounts are excluded appropriately | **FAIL — period scope** | Lease-scoped HLD-004 (`L-005`) passed: T-005 appeared in `excludedAccounts`, an `ACTIVE_HOLD` blocker was raised, and READY was refused. Period-scoped HLD-003 (`2027-01`) **failed**: audit shows `active=True`, but the hold was absent from `excludedAccounts` and no `ACTIVE_HOLD` referenced it. With HLD-004 cleared, 2027-01 reached READY while HLD-003 was still active. `listHolds` and `exportAllData` returned `null` after HLD-003 was written. See §5. |
| 9 | Unreconciled payments block monthly READY | **PASS** | PMT-00187 was `UNRECONCILED`; `markPeriodReady` failed with `UNRECONCILED_PAYMENT`. |
| 10 | Resolving all blockers permits READY | **PASS — D6 caveat** | After PMT-00187 was reconciled, the Fees UI marked 2027-01 `READY`. Caveat: the invisible active HLD-003 was not treated as a blocker, so READY is not a reliable gate while a period-scoped hold exists. |
| 11 | A relevant financial change invalidates READY | **PASS** | Recording PMT-00188 after READY produced `OPEN`, `ledger_revision=20`, a populated `invalidated_at`, and a `RECONCILIATION_INVALIDATED` audit entry. Reconciling it and marking READY again produced revision 21. |
| 12 | Historical $50/$75/percentage policies still work | **PASS** | L-009 fee **5,000**; L-010 fee **7,500**; L-011 fee **6,975** (5% of 139,500). |
| 13 | Different leases never share unpaid-rent calculations | **PASS** | The dry run produced five distinct unpaid values — **99,500, 120,000, 135,000, 139,500 and 160,000** — each matching its own lease. No portfolio total was used; L-001 was excluded as fully paid. |
| 14 | Changes persist after reloading the actual web app | **PASS — D6 caveat** | After a real page reload, 2027-01 remained `READY`; C-00257 `POSTED` 15,000; C-00258 `WAIVED`; C-00259 `POSTED` 12,500; C-00260–C-00263 `WAIVED`; balances and unique keys persisted. Caveat: `listHolds` remained `null` because of D6. |

### Expected failures exercised

All of the following were rejected with explicit errors:

- Waiving a `POSTED` fee.
- Waiving without a reason.
- Adjusting a `WAIVED` fee.
- Adjusting to 0 cents.
- Approving a non-existent charge.
- Approving a `RENT` charge as a late fee.
- Placing a hold with an invalid scope.
- Marking READY while pending fees, an active lease hold, or an unreconciled payment existed.

## 4. Fee-calculation and balance evidence

`generateRentCharges('2027-01')` created **46** rent charges and was idempotent on repeat (0 created, 46 skipped). The dry run on 2027-01-05 correctly reported `eligibilityNotYetBegun`; the run on 2027-01-06 produced:

| Lease | Tenant | Policy | Unpaid at deadline | Candidate fee | Final state |
|---|---|---|---|---|---|
| L-001 | T-001 | FP-INC04LIVE | 0 | — | Excluded `PAID_BY_DEADLINE` |
| L-002 | T-002 | FP-INC04LIVE | 135,000 | 15,000 | C-00257 `POSTED` |
| L-003 | T-003 | FP-INC04LIVE | 120,000 | 15,000 | C-00258 `WAIVED` |
| L-004 | T-004 | FP-INC04LIVE | 160,000 | 15,000 → 12,500 | C-00259 `POSTED` at 12,500 |
| L-005 | T-005 | FP-INC04LIVE | 99,500 | 15,000 | C-00260 `WAIVED` |
| L-009 | T-009 | FP-FIX50 | 160,000 | 5,000 | C-00261 `WAIVED` |
| L-010 | T-010 | FP-FIX75 | 99,500 | 7,500 | C-00262 `WAIVED` |
| L-011 | T-011 | FP-PCT5 | 139,500 | 6,975 | C-00263 `WAIVED` |

The remaining 38 eligible leases were reported as `LEASE_HAS_NO_FEE_POLICY`, as intended for this isolated run.

Balances confirmed the proposed-versus-posted distinction:

- While all seven fees were `PROPOSED`: T-002 fee charged **0**.
- After approval: T-002 fee charged **15,000**, unpaid fee **15,000**.
- After waiver: T-003 fee charged **0**.
- After adjustment and approval: T-004 fee charged **12,500**, unpaid fee **12,500**.
- L-001 remained fully paid for January (`rent 150,000`, allocated `150,000`, unpaid `0`).
- A later reconciled 10,000-cent payment reduced T-002's current unpaid rent to 125,000; this did not alter the already-posted fee.

## 5. Blocking defect D6 — period-scoped holds are invisible

**Severity: High — blocks INC-04 acceptance.**

Observed in the isolated workbook:

- HLD-003 was placed for T-005 with scope `2027-01`; the audit row records `active="True"` and scope `2027-01`.
- `getReconciliationStatus('2027-01')` did **not** list T-005 in `excludedAccounts`, and the `ACTIVE_HOLD` blocker referenced only the lease-scoped HLD-004.
- After HLD-004 was cleared, `getReconciliationStatus` reported `ready=true`, `blockers=[]` while HLD-003 was still active; `markPeriodReady` succeeded.
- `listHolds({})` and `exportAllData()` returned `null`; the Fees UI dispute-holds table could not render.
- Control: HLD-004, scope `L-005`, was correctly excluded and blocked READY.

### Root cause

`TAB_SCHEMAS_.Holds` (`src/services/Schema.gs`) declares `timestampColumns` but **no `textColumns`** for `rent_period_or_lease_id`. `appendRows_` (`src/services/Storage.gs`) calls `applyTextColumnFormats_`, which only formats `getTextColumns_(tabName)`; for `Holds` that list is empty. Sheets therefore parses a newly appended `2027-01` scope as a date. `getRows_` does not normalize that column, so:

1. `holdCoversPeriod_` compares a Date with `'2027-01'` and returns false; the hold is invisible to readiness.
2. `listHolds_` returns the Date, which breaks `google.script.run` serialization (`null`) and consequently `exportAllData`.

Baseline HLD-001/HLD-002 were unaffected because their scope cells were already text-formatted in the workbook; the defect appears when the app appends a new period-scoped hold.

### Proposed remediation

1. Add `textColumns: ['hold_id', 'tenant_id', 'rent_period_or_lease_id']` to the `Holds` schema.
2. Repair any already-coerced `rent_period_or_lease_id` cells in a controlled migration.
3. Add a regression test that appends a period-scoped hold and asserts that `listHolds` returns it, `excludedAccounts` contains the tenant, and `ACTIVE_HOLD` blocks READY.
4. Re-run this isolated mutation gate from a fresh disposable workbook, at minimum requirements 8, 10 and 14 plus the full local suite.

## 6. Audit, uniqueness and persistence

- Audit actions recorded in the sandbox included: `LATE_FEE_CANDIDATES_GENERATED`, `LATE_FEE_APPROVED`, `LATE_FEE_WAIVED`, `LATE_FEE_ADJUSTED`, `HOLD_PLACED`, `HOLD_CLEARED`, `PAYMENT_RECORDED`, `PAYMENT_RECONCILED`, `RECONCILIATION_MARKED_READY`, `RECONCILIATION_INVALIDATED` and `RENT_CHARGES_GENERATED`. Before/after snapshots and mandatory reasons were present.
- All seven late-fee rows had the one-time key form `lease_id|2027-01|policy_id|LATE_FEE`; each key appeared exactly once. No duplicate keys were found.
- A repeat generation produced **0** new fees and reported **7** `FEE_ALREADY_EXISTS`; the total fee-row count stayed at 7.
- A real page reload of the deployed web app retained the `READY` status, the posted/waived/adjusted fee states, balances, unique keys and audit trail.
- The Holds read failure is D6, not a persistence failure; the hold row is stored in the workbook (visible in the audit snapshot), but the app cannot read it.

## 7. Security results

- Anonymous request to the sandbox `/exec` → **302** to Google sign-in.
- Owner bearer request during verification → **200**; the web app ran as the owner.
- Deployment access `MYSELF`, execute as `USER_DEPLOYING`.
- Live health: `version=0.0.0-inc04`, `environment=DEV`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`.
- No `MailApp`, `GmailApp`, `UrlFetchApp` or `ScriptApp` use was added or found in `src/`.
- Deployed source matched the committed tree **16/16**; local security scan passed.
- No tokens, workbook/script/deployment identifiers, or live URLs were written to Git.
- After verification the tested deployment was deleted; its `/exec` endpoint now returns **404**.

## 8. Original DEV workbook integrity

Re-read only through the existing DEV version 10 deployment after the isolated run:

| Check | Before | After |
|---|---|---|
| Tenants / leases / charges / payments / allocations / audits / reconciliation rows | 50 / 51 / 210 / 184 / 184 / 197 / 4 | **Same** |
| Reconciliation | 194 periods, 0 balance discrepancies | **Same** |
| T-001 December 2026 | 150,000 charged, 110,000 allocated, 40,000 unpaid rent, 5,000 fee, 45,000 total due | **Same** |
| 2026-12 | READY, 0 blockers | **Same** |
| 2026-11 | READY flag false; HLD-001 active; T-012 excluded | **Same** |
| Fee policies | FP-FIX50, FP-FIX75, FP-PCT5 | **Same** (no `$150` policy in DEV; D2) |
| Workbook `modifiedTime` | 2026-11-22T01:40:48.716Z | **Unchanged** |

The disposable sandbox workbook's `modifiedTime` changed; the DEV workbook's did not.

## 9. Remaining defects

| ID | Severity | Status / defect |
|---|---|---|
| D1 | High | **Fixed.** Late-fee eligibility/base is per lease; confirmed read-only in DEV version 10 and in this isolated run. |
| D2 | High | **Open.** No `$150` fee-policy row exists in DEV. The confirmed policy was exercised only as a test-only sandbox row. Lease-specific landlord/legal authorization is still required. |
| D3 | Medium | **Fixed.** `listLateFeeCandidates` no longer shows a portfolio-wide unpaid figure. |
| D4 | Low | **Open (pre-existing).** `createBackup` does not persist a canonical `BACKUP_CREATED` audit row. |
| D5 | Low | **Open (pre-existing).** `getReconciliationReport` cannot validate `ExpectedBalances` live (tab outside `TAB_SCHEMAS_`). |
| D6 | **High — blocking** | **Open.** Period-scoped holds are coerced to dates, invisible to readiness, and break `listHolds`/`exportAllData`. See §5. |

## 10. PRE-04 / PRE-05 status

| Gate | Status |
|---|---|
| PRE-04 — lease fee authorization | **Partial.** The `$150` fixed amount, due day 1, grace through the 5th, assessment on the 6th, and per-lease eligibility are implemented and live-verified in isolation. No `$150` policy exists in DEV, and landlord/legal authorization for production posting remains outstanding. |
| PRE-05 — reconciliation procedure | **Implemented, not signed off.** Lease-scoped holds, unreconciled-payment blocking, READY marking and invalidation passed. Period-scoped holds fail under D6, so the reconciliation gate cannot be signed off until D6 is fixed and re-verified. |

## 11. Sandbox cleanup and evidence retention

- Sanitized evidence and a requirement-by-requirement matrix were retained **outside Git** in an owner-only directory. A separate owner-only identifiers record outside Git holds the real workbook, project and deployment IDs. No identifiers or tokens were committed.
- The tested version-2 deployment was deleted; its `/exec` endpoint returns 404.
- The Apps Script API rejects deletion of the default HEAD deployment as read-only, and the current OAuth client lacks Drive write access to the sandbox project file and disposable workbook. **Two owner-UI deletions remain**: delete the `INC-04 Mutation Sandbox` Apps Script project and trash the disposable workbook. Their identifiers are in the outside-Git record. They are not public: the HEAD deployment is owner-only.
- The original DEV workbook and DEV version 10 deployment were not deleted or modified.

## 12. Acceptance recommendation

- **Local acceptance: PASS.**
- **Read-only live gate: PASS.**
- **Isolated mutation gate: FAIL on requirement 8 (period-scoped holds); 13 of 14 requirements pass.**
- **INC-04 is NOT ACCEPTED.** Do not merge to `main`; do not begin INC-05.
- **Required before re-evaluation:** implement the D6 schema/text-format fix, repair existing coerced scope cells, add the regression test, and re-run the isolated mutation gate from a fresh disposable workbook (plus the full local suite). Requirements 1–7 and 9–14 do not need to be re-litigated unless the fix touches shared fee or reconciliation code.
