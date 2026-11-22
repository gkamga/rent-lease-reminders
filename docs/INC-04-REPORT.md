# INC-04 Completion Report

**Date:** 2026-11-21/22 · **Version:** `0.0.0-inc04` · **Status:** **FAIL at live acceptance gate** (local PASS; blocking defect found before mutation) · **Branch:** `feature/` + `inc-04-late-fees-reconciliation` · **Implementation commit:** `3606fda` · **DEV deployment:** version **9**

## 1. Outcome summary

INC-04 implements the confirmed late-fee policy (PRE-04) and the reconciliation READY gate with dispute holds (PRE-05) on the existing Apps Script + Google Sheets architecture. Locally, the implementation is complete and all automated checks pass: lease-scoped fee policies with effective dates, eligibility evaluated at the grace deadline, a `PROPOSED → POSTED/WAIVED` review flow with audited approval, waiver and adjustment, duplicate prevention by `lease_id|YYYY-MM|policy_id|LATE_FEE`, tenant/period dispute holds, and a period-level `OPEN/READY` gate.

The live DEV acceptance gate is **FAIL**. A read-only dry run against the deployed DEV workbook exposed a blocking defect: late-fee eligibility and the fee base are computed at the **portfolio level**, not per lease. Every eligible lease receives the same aggregate unpaid-rent figure, so a fully paid lease can still be charged, and percentage policies produce grossly inflated fees. The planned live mutation tests were therefore **withheld**: no ledger row was written, and no cleanup was required.

The historical synthetic **$50** fee records, the 194-balance oracle, the read-only `Unpaid Rent` projection, and every accepted INC-00 through INC-03 test remain intact.

## 2. Version control

| Item | Value |
|---|---|
| Branch | `feature/` + `inc-04-late-fees-reconciliation` |
| Implementation commit | `3606fda` |
| Remote | Pushed to `origin` (same branch) |
| Merged to `main` | **No** (explicitly out of scope) |
| INC-05 started | **No** |

Pre-commit index scanning passed (89 files; protected fixtures unchanged). The staged diff contained only synthetic `.test` addresses and a 555-01xx number; no tokens, credentials, live URLs, or workbook IDs were committed.

## 3. DEV deployment and backup

| Item | Observed |
|---|---|
| DEV deployment | Version **9**, description `INC-04 late fees and reconciliation` |
| Source uploaded | 16 application files (`clasp push`) |
| Live `getHealth()` | `version=0.0.0-inc04`, `environment=DEV`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false` |
| Backup file | `Rent_Lease_Synthetic_Data — Backup 20261121T222917` |
| Backup sheets | **20** |
| Backup verification | `restorable: true`, **0 errors**, all 20 tabs readable |
| Backup timing | Created and verified **before** any planned mutation |
| Backup/deployment IDs | Kept outside Git |

## 4. Live verification results

| # | Requirement | Result |
|---|---|---|
| 1 | Fully paid rent by the 5th → no late fee | **NOT VERIFIED** — blocked by D1; dry run shows every lease receives a portfolio-level unpaid amount |
| 2 | Partially paid rent → proposed $150 fee on the 6th | **NOT VERIFIED** — blocked by D1; no $150 policy configured in DEV (D2) |
| 3 | Completely unpaid rent → proposed $150 fee | **NOT VERIFIED** — blocked by D1 |
| 4 | Fees remain PROPOSED until approved | **NOT VERIFIED** live (local tests pass; no mutation performed) |
| 5 | Approval → correct POSTED charge and outstanding balance | **NOT VERIFIED** live (local tests pass) |
| 6 | Duplicate posting prevented, repeated and concurrent | **NOT VERIFIED** live (local tests pass) |
| 7 | Waiver/adjustment updates balance and audits | **NOT VERIFIED** live (local tests pass) |
| 8 | Unreconciled payments block READY | **NOT VERIFIED** live (local tests pass) |
| 9 | Active dispute holds block readiness | **PARTIAL** — read-only `getReconciliationStatus('2026-11')` returned `ACTIVE_HOLD` (HLD-001), `ready=false`; `markPeriodReady` refusal not executed |
| 10 | Resolving blockers permits READY | **NOT VERIFIED** live |
| 11 | Financial change invalidates READY | **NOT VERIFIED** live |
| 12 | Date/timestamp survive Sheets read/write | **NOT VERIFIED** for new writes; existing date-only periods and timestamps read back correctly |
| 13 | All 194 historical expected balances unchanged | **VERIFIED** — 194/194 match against `ExpectedBalances.csv`; no mutation occurred |
| 14 | INC-02 tenant/lease functionality remains functional | **PARTIAL** — `listTenants`, `getTenant('T-001')`, `listLeases`, `getLease('L-001')` returned correct data; write paths not exercised |
| 15 | Unauthorized access denied; email/SMS disabled | **VERIFIED** — anonymous `302` to Google login, invalid bearer `401`, owner `200`; all delivery flags false; no `MailApp`/`GmailApp`/`UrlFetchApp`/`ScriptApp` in source. Second-account denial not re-tested (NOT VERIFIED) |

### Read-only live baseline

| Check | Result |
|---|---|
| Canonical counts | 50 tenants · 51 leases · 210 charges · 184 payments · 184 allocations · 197 audits · 4 reconciliation rows · 2 holds · 3 fee policies · 21 settings · 12 properties · 6 templates · 6 send-log · 3 run-log · 1 landlord (20 tabs) |
| Reconciliation report | `discrepancyFree=true`, `periodCount=194`, `balanceDiscrepancies=0` |
| `Unpaid Rent` projection | 47 rows, discrepancy-free, `writes="NONE"` |
| T-001 December 2026 | rent unpaid **$400.00**, approved fee **$50.00** |
| 2026-12 status | `READY`, no blockers |
| 2026-11 status | `READY`, `ready=false` because active hold `HLD-001` covers the period |

## 5. Blocking defect D1 — late-fee eligibility is portfolio-scoped

### Evidence (read-only dry runs, no writes)

`generateLateFeeCandidates(period, {dryRun: true})` against DEV returned:

| Period | Preview candidates | `unpaid_rent_at_deadline_cents` (identical for every candidate) |
|---|---|---|
| 2026-09 | 47 | 7,426,000 ($74,260.00) |
| 2026-10 | 47 | 7,313,500 ($73,135.00) |
| 2026-11 | 47 | 7,178,500 ($71,785.00) |
| 2026-12 (as of 2026-12-06) | 35 | 2,577,725 ($25,777.25) |

The 2026-09 portfolio total of $74,260.00 is the sum of all 50 leases' September rent. Every eligible lease — including leases whose own rent was paid — receives that same figure. A percentage policy then compounds the error: lease `L-002` (rent $1,850) previewed a `FP-PCT5` fee of **350,175 cents ($3,501.75)** for December.

### Root cause

- `computeRentChargedForPeriod_` and `computeReconciledRentPaidByDeadline_` (`src/services/LedgerMath.gs`) sum **all** `POSTED` rent charges and reconciled allocations for the period across all tenants.
- `computeUnpaidRentAtDeadline_` has no `lease_id`/`tenant_id` parameter and returns the portfolio difference.
- `generateLateFeeCandidates_` and `listLateFeeCandidates_` (`src/services/LateFee.gs`) call it once per lease but pass period-wide data, so eligibility (`unpaidAtDeadline > 0`) and percentage bases are portfolio-wide.
- The 271 local tests use single-lease fixtures; no multi-lease test exercises this path.

### Impact

Requirements 1–3 cannot pass: a lease fully paid by the 5th is still eligible because other tenants owe rent. Percentage policies are materially wrong. Executing candidate generation in DEV would create up to 47 incorrect fee rows per period, so live mutation was deliberately not performed.

### Required remediation

Scope the math to the lease (and tenant) being evaluated: filter rent charges and their allocations by `lease_id`, pass that identity through `computeUnpaidRentAtDeadline_`/`computeReconciledRentPaidByDeadline_`, add multi-lease regression tests (including a paid lease alongside an unpaid lease and a percentage policy), then redeploy and re-run the full live gate.

## 6. Planned test writes and cleanup scope (withheld)

The following plan was prepared for owner authorization and was **not executed** because D1 makes the results invalid. It is recorded so the next run can proceed without redesign.

| Object | Planned rows |
|---|---|
| Fee policy | `FP-INC04LIVE` — `FIXED`, 15,000 cents, `UNPAID_RENT`, effective 2026-01-01, active |
| Tenant | `T-051` — synthetic "Inc Four Live Test", `.test` email, 555-0199 number |
| Lease | `L-052` — 2026-01-01 → 2027-12-31, 150,000 cents, due day 1, linked to `FP-INC04LIVE` |
| Charges | 4 `RENT` charges (2026-09…2026-12) and 3 `LATE_FEE` candidates (2026-10/11/12) |
| Payments/allocs | Sep full payment, Oct partial payment, Oct unreconciled-then-reconciled payment |
| Holds | Two temporary 2026-10 holds for block/invalidate checks |
| Cleanup | Archive every created row, delete exact IDs, restore `Reconciliation` rows 2026-09…2026-12 with original status/revision/raw serial timestamps, verify 50/51/210/184/184/197 counts and 194/194 balances |

**No workbook mutation was performed.** Post-run read-only comparison confirmed all 15 tab counts are unchanged from the pre-run baseline, the audit tail remains `AUD-00197`, and no `INC04` reference exists in the workbook.

## 7. Backup and cleanup results

| Item | Result |
|---|---|
| Backup created before mutation | **PASS** — 20 sheets, `restorable: true`, 0 errors |
| Test writes performed | **NONE** |
| Cleanup required | **NONE** |
| Baseline after read-only checks | **UNCHANGED** — counts, audit tail, reconciliation rows, and 194/194 balances match the pre-run snapshot |

## 8. Baseline reconciliation

| Check | Result |
|---|---|
| Expected balances | **194/194** match `ExpectedBalances.csv` |
| `Unpaid Rent` projection | 47/47 rows, discrepancy-free, no writes |
| T-001 December 2026 | rent 150,000 charged; 110,000 reconciled; 40,000 unpaid; 5,000 fee; total due 45,000 |
| Audit log tail | `AUD-00197` unchanged |
| Reconciliation rows | 2026-09/10/11/12 unchanged (`READY`, revisions 103/92/91/108) |

## 9. Security findings

- Anonymous `/exec` → `302` to Google sign-in; invalid bearer → `401`; owner bearer → `200`.
- Every new RPC calls `requireOwner_()` first; helpers end in `_` and are not client-callable.
- No `MailApp`, `GmailApp`, `UrlFetchApp`, or `ScriptApp` usage was added. `dryRun`, `liveSendEnabled`, `emailEnabled`, and `smsEnabled` are all `false`.
- No secrets, credentials, real tenant records, backup IDs, or `/exec` URLs are in Git.
- Second-account denial and owner-only deployment settings were not re-tested this increment (NOT VERIFIED).

## 10. PRE-04 and PRE-05 status

| Gate | Status |
|---|---|
| PRE-04 — lease fee authorization | **Partial.** The $150 amount, due-day 1, grace through the 5th, and eligibility on the 6th are confirmed and encoded. **No $150 policy row exists in DEV**; the fixture contains only $50, $75, and 5% test policies. Per-lease authorization via `late_fee_policy_id` still requires landlord/legal confirmation before production posting. |
| PRE-05 — reconciliation procedure | **Implemented, not signed off.** The `OPEN/READY` gate and hold workflow are covered by local tests; the live gate was not exercised. Formal landlord approval remains pending. |

## 11. Remaining defects

| ID | Severity | Defect |
|---|---|---|
| D1 | **Critical / blocking** | Late-fee eligibility and base are portfolio-scoped, not lease-scoped (`computeUnpaidRentAtDeadline_`, `computeReconciledRentPaidByDeadline_`, `computeRentChargedForPeriod_`). |
| D2 | **High** | No $150 `FeePolicies` row is configured in DEV; the confirmed policy cannot be exercised live as specified. |
| D3 | Medium | `listLateFeeCandidates_` displays the same portfolio-level unpaid amount on every candidate, misstating per-tenant balances. Shares D1's root cause. |
| D4 | Low (pre-existing) | `createBackup` calls `recordBackupInAuditLog_` but does not persist a canonical `BACKUP_CREATED` audit row. |
| D5 | Low (pre-existing) | `getReconciliationReport` cannot validate `ExpectedBalances` live because that tab is outside `TAB_SCHEMAS_` (`matchedBalances` is 0); the live oracle check must be computed externally. |

## 12. Local automated verification

Executed on the committed tree, exit code 0:

| Check | Result |
|---|---|
| ESLint + Python syntax | **PASS** |
| Node tests | **PASS** — **271** tests, 0 failures, 0 skips |
| Python tests | **PASS** — **15** tests, 0 failures |
| `validate:data` | **PASS** — 50 tenants (47 active), 51 leases, 210 charges, 184 payments, 184 allocations, 194 balances |
| `security:scan` | **PASS** — 89 files; protected fixtures unchanged |

## 13. Acceptance recommendation

- **Local acceptance: PASS.** The implementation, tests, and documentation are complete and committed.
- **Live acceptance: FAIL.** A blocking per-lease scoping defect (D1) makes requirements 1–3 and every fee mutation test invalid. The DEV workbook was left untouched and the baseline is intact.
- **Do not merge to `main`.** Do not start INC-05.
- **Required before re-review:** fix D1, add multi-lease regression tests, add or explicitly authorize a $150 DEV policy (D2), redeploy as a new DEV version, re-run the full live gate including backup and cleanup, and update this report with the results.

**Remaining INC-04 live tests are marked NOT VERIFIED. No workbook mutation was performed.**
