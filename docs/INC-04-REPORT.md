# INC-04 Remediation Report — D1 (per-lease scoping)

**Date:** 2026-11-21/22 · **Version:** `0.0.0-inc04` · **Status:** **D1 FIXED — read-only live gate PASS; mutation gate PENDING** · **Branch:** `feature/` + `inc-04-late-fees-reconciliation` · **Remediation commit:** `5734dcd` · **DEV deployment:** version **10**

## 1. Outcome summary

INC-04's blocking defect **D1** (late-fee eligibility and fee base computed at the portfolio level) is **fixed and deployed**. The previous live gate (version 9) failed because every eligible lease received the same aggregate unpaid-rent figure, so a fully paid lease could still be charged and percentage policies were grossly inflated.

After the remediation (version 10):

- The late-fee math is now scoped **per lease** via an explicit `(leaseId, rentPeriod, cutoff)` contract.
- Read-only dry runs against the deployed DEV workbook confirm the fix: candidates now carry their **own lease-specific** unpaid amounts, and fully paid leases are correctly excluded (`PAID_BY_DEADLINE`).
- The original DEV workbook is **unchanged** (50 tenants, 194/194 balances, T-001 still $400 rent + $50 fee, `Unpaid Rent` 47 rows).
- The disposable-workbook **mutation** gate (approve/waive/holds/reconciliation) is **not yet executed**; see §8.

Local acceptance and the read-only live gate now pass. **INC-04 is not accepted** until the mutation gate completes against an isolated disposable workbook.

## 2. Root cause and permanent correction

### Root cause

`computeUnpaidRentAtDeadline_`, `computeReconciledRentPaidByDeadline_`, and `computeRentChargedForPeriod_` (`src/services/LedgerMath.gs`) summed **all** `POSTED` rent charges and reconciled allocations for a period across the whole portfolio. `computeUnpaidRentAtDeadline_` had no `lease_id` identity, so `generateLateFeeCandidates_` and `listLateFeeCandidates_` (`src/services/LateFee.gs`) each computed a single portfolio-wide figure and reused it for every lease.

### Permanent correction

- All three helpers now accept a `leaseId` and filter rent charges (and, for the paid figure, their reconciled allocations) by `charge.lease_id === leaseId`.
- `computeUnpaidRentAtDeadline_(charges, payments, allocations, leaseId, period, deadlineDate)` is the explicit per-lease contract; `computeRentChargedForPeriod_(charges, leaseId, period)` and `computeReconciledRentPaidByDeadline_(charges, payments, allocations, leaseId, period, deadlineDate)` are its lease-scoped components.
- Both callers pass the evaluating lease through: `generateLateFeeCandidates_` uses `lease.lease_id`, and `listLateFeeCandidates_` uses `charge.lease_id`.

### Affected callers (all reviewed and corrected)

| Function | File | Change |
|---|---|---|
| `computeUnpaidRentAtDeadline_` | `LedgerMath.gs` | Added `leaseId`; delegates to lease-scoped helpers |
| `computeReconciledRentPaidByDeadline_` | `LedgerMath.gs` | Filter charges by `lease_id` before matching allocations |
| `computeRentChargedForPeriod_` | `LedgerMath.gs` | Filter charges by `lease_id` (percentage base) |
| `generateLateFeeCandidates_` | `LateFee.gs` | Pass `lease.lease_id` to unpaid + percentage base |
| `listLateFeeCandidates_` | `LateFee.gs` | Pass `charge.lease_id` to the displayed unpaid figure |

No other caller of these helpers exists (verified by grep across `src/` and `tests/`). The confirmed `$150` fixed rule, one-time fee keys (`lease_id|YYYY-MM|policy_id|LATE_FEE`), audit integrity, and integer-cent calculations are unchanged.

## 3. Version control

| Item | Value |
|---|---|
| Branch | `feature/` + `inc-04-late-fees-reconciliation` |
| Remediation commit | `5734dcd` — "Fix INC-04 D1: scope late-fee math per lease" |
| Remote | Not yet pushed in this session |
| Merged to `main` | **No** |
| INC-05 started | **No** |

Pre-commit index scanning passed (89 files; protected fixtures unchanged). No tokens, credentials, live URLs, or workbook IDs were committed.

## 4. Multi-lease regression evidence

Thirteen new tests were added to `tests/late-fee.test.mjs`:

- 12 multi-lease candidate-generation scenarios covering: fully paid vs unpaid leases; full vs partial payment; multiple tenants with different rent; multiple leases of one tenant; payments split across charges; payments in a different rent period; received on the 5th vs the 6th; reconciled after the deadline but received before it; percentage policy base; fixed `$150` policy eligibility; duplicate prevention; and reversal re-opening.
- 1 math-level unit test asserting `computeUnpaidRentAtDeadline_` is scoped to a single lease.

**Red → green:** with the unfixed source, **10** of the 12 candidate-generation scenarios failed (e.g. `a fully paid lease is not eligible …` failed `2 !== 1`), reproducing D1 exactly. After the source fix, **all** tests pass.

Full suite after remediation: **284** Node tests, 0 failures; **15** Python tests, 0 failures; `validate:data` PASS (50/51/210/184/184/194); `security:scan` PASS. Historical `$50`/`$75`/percentage-policy fixtures and the 194-balance oracle remain intact.

## 5. DEV deployment

| Item | Observed |
|---|---|
| Deployment | Version **10**, description `INC-04 D1 per-lease scoping remediation` |
| Source uploaded | 16 application files (`clasp push`) |
| Source verification | `clasp pull` → **16/16 files byte-identical** to committed `src/` |
| Live `getHealth()` | `version=0.0.0-inc04`, `environment=DEV`, `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false` |

## 6. Read-only live verification (before → after)

`generateLateFeeCandidates(period, {dryRun: true})` against the deployed DEV workbook:

| Period | Before (v9): candidates / unpaid | After (v10): candidates / distinct unpaid / range / excluded |
|---|---|---|
| 2026-09 | 47 / all `7,426,000` ($74,260.00) | 47 / 15 distinct / $995.00–$2,100.00 / none |
| 2026-10 | 47 / all `7,313,500` ($73,135.00) | 47 / 15 distinct / $995.00–$2,100.00 / none |
| 2026-11 | 47 / all `7,178,500` ($71,785.00) | 47 / 15 distinct / $995.00–$2,100.00 / none |
| 2026-12 | 35 / all `2,577,725` ($25,777.25) | **21** / 15 distinct / $100.00–$2,100.00 / **12 `FEE_ALREADY_EXISTS`, 14 `PAID_BY_DEADLINE`** |

Key results:

- **No portfolio total is used as an individual lease balance.** Before, every candidate shared one identical figure; after, each candidate carries its own lease's amount (15 distinct rent values).
- **Fully paid leases are never eligible.** December now excludes 14 leases as `PAID_BY_DEADLINE` (candidate count fell 35 → 21); September–November have no payments in the fixture, so all 47 eligible leases are genuinely unpaid there.
- `listLateFeeCandidates({period:'2026-12'})` shows the 12 historical `$50` fees with **12 distinct** per-lease unpaid values (including `0` for already-paid leases), instead of one shared portfolio figure.

## 7. Original DEV workbook integrity

Read-only baseline re-verified after deployment — **unchanged** from the accepted synthetic baseline:

| Check | Result |
|---|---|
| Tenants | **50** |
| Reconciliation | `discrepancyFree=true`, `periodCount=194`, `balanceDiscrepancies=0` |
| `Unpaid Rent` projection (2026-12) | **47** rows |
| T-001 December 2026 | rent charged 150,000 · unpaid 40,000 ($400) · approved fee 5,000 ($50) · total due 45,000 ($450) |
| 2026-12 status | `READY`, `ready=true`, 0 blockers |
| 2026-11 status | `READY` (hold `HLD-001` active → `ready=false`, 1 blocker) |

No mutation was performed against the original workbook.

## 8. Remaining: disposable-workbook mutation gate

Authorized but **not yet executed**. Requires a script-property (`SHEET_ID`) switch mechanism and a runtime fee-policy write, both of which need temporary owner-only DEV helpers (no permanent RPC exists for either). Planned scope, reusing the previously prepared plan:

| Object | Planned writes (isolated workbook only) |
|---|---|
| Fee policy | `FP-INC04LIVE` — `FIXED`, 15,000 cents, `UNPAID_RENT`, active |
| Tenant / lease | Synthetic `.test` tenant + lease linked to `FP-INC04LIVE` |
| RENT charges / fees | Fully paid, partially paid, and unpaid leases → PROPOSED `$150` fees |
| Mutations | Generate → approve / waive / adjust; dispute holds; reconciliation readiness; audit persistence |
| Cleanup | Restore original `SHEET_ID`, delete disposable rows/files, re-verify 50/51/210/184/184/197 counts and 194/194 balances |

Steps: record original `SHEET_ID` → create + verify backup → create disposable copy → switch `SHEET_ID` → run mutations → restore `SHEET_ID` → verify original unchanged → revert any temporary helpers.

## 9. Security results

- Anonymous `/exec` → `302` to Google login; owner bearer → `200` with `0.0.0-inc04`.
- `getHealth()` live: `dryRun=true`, `liveSendEnabled=false`, `emailEnabled=false`, `smsEnabled=false`.
- No `MailApp`/`GmailApp`/`UrlFetchApp`/`ScriptApp` added by the fix; no secrets in Git.
- Deployment access stays `MYSELF` / `USER_DEPLOYING` (manifest unchanged).

## 10. PRE-04 / PRE-05 status

| Gate | Status |
|---|---|
| PRE-04 — lease fee authorization | **Partial.** $150 amount, due-day 1, grace through the 5th, eligibility on the 6th confirmed and encoded. **No `$150` policy row exists in DEV** (D2); the fixture contains only `$50`, `$75`, and 5% test policies. Per-lease authorization still requires landlord/legal confirmation before production posting. |
| PRE-05 — reconciliation procedure | **Implemented, not signed off.** Local tests pass; live mutation of the gate remains pending. |

## 11. Remaining defects

| ID | Severity | Defect |
|---|---|---|
| D1 | **Fixed** | Late-fee eligibility/base was portfolio-scoped; now per-lease and live-verified read-only. |
| D2 | High | No `$150` `FeePolicies` row in DEV; the confirmed policy cannot be exercised live as specified. |
| D3 | **Fixed** | `listLateFeeCandidates_` no longer shows a portfolio figure (shared D1 root cause). |
| D4 | Low (pre-existing) | `createBackup` does not persist a canonical `BACKUP_CREATED` audit row. |
| D5 | Low (pre-existing) | `getReconciliationReport` cannot validate `ExpectedBalances` live (tab outside `TAB_SCHEMAS_`). |

## 12. Acceptance recommendation

- **Local acceptance: PASS.** 284 Node + 15 Python tests, data validation, and security scan all pass on the committed tree.
- **Read-only live gate: PASS.** D1 is fixed in the deployed DEV version 10; eligibility and fee bases are per-lease, and the original workbook is unchanged.
- **Mutation gate: PENDING.** Approve/waive/holds/reconciliation posting must still be exercised against an isolated disposable workbook.
- **Do not merge to `main`.** Do not start INC-05. **INC-04 is not accepted** until the mutation gate completes and this report is updated.
