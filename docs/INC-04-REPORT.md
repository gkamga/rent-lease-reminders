# INC-04 Completion Report

**Date:** 2026-11-21 · **Version:** `0.0.0-inc04` · **Status:** **PASS (local)** · **Live DEV verification:** pending owner authorization

## 1. Outcome summary

INC-04 implements the confirmed late-fee policy (PRE-04) and the reconciliation READY gate with dispute holds (PRE-05) on the existing Apps Script + Google Sheets architecture. It adds lease-scoped late-fee policies with effective dates, eligibility evaluated as of the confirmed grace deadline, a `PROPOSED → POSTED/WAIVED` candidate-review flow with audited approval, waiver and adjustment, duplicate-prevention by `lease_id|YYYY-MM|policy_id|LATE_FEE` unique key, tenant/period dispute holds, and a period-level `OPEN/READY` gate that refuses to go READY while unresolved payments, active holds, or pending fee reviews make balances unreliable.

The confirmed policy is encoded and verified: rent due the 1st, grace through the 5th at 11:59:59 PM `America/New_York` (inclusive), eligibility begins the 6th, fixed **$150** (15,000 cents). Fee candidates are only produced for leases that explicitly authorize an active policy via `late_fee_policy_id`; posting stays disabled for unverified leases.

Historical synthetic **$50** fee records, the 194-balance oracle, the read-only `Unpaid Rent` projection, and every accepted INC-00 through INC-03 test are preserved. No live email/SMS path, automatic fee posting, or INC-05+ feature was added.

## 2. Files changed

### New application files

| File | Purpose |
|---|---|
| `src/services/LateFee.gs` | Fee-policy listing/verification, candidate generation, approval, waiver, adjustment |
| `src/services/Reconciliation.gs` | READY blockers, `markPeriodReady`, holds (place/clear/list), reconciliation status |

### Modified application files

| File | Change |
|---|---|
| `src/Code.gs` | Version `0.0.0-inc04`; 11 new owner-only RPC endpoints |
| `src/services/LedgerMath.gs` | Grace-deadline/eligibility math, fee unique key, fixed/percent amount resolution, deadline-paid/unpaid rent, rent-charged base |
| `src/services/Schema.gs` | `computePeriodBalances_` counts only `POSTED` charges (proposed/waived fees are never owed) |
| `src/ui/Index.html` | "Fees & Recon" page: candidates, approve/waive/adjust, reconciliation status + blockers, holds |
| `eslint.config.mjs` | INC-04 globals and RPC names |
| `package.json` | Version `0.0.0-inc04` |

### Tests added or updated

| File | Change |
|---|---|
| `tests/late-fee.test.mjs` | 31 tests: deadline math, eligibility at cutoff, duplicate prevention, approval/waiver/adjustment, holds, READY blockers/invalidation, historical $50 compatibility, timezone/date boundaries |
| `tests/ui.test.mjs` | 3 INC-04 UI tests |
| `tests/helpers/apps-script.mjs` | Source manifest includes `LateFee.gs` and `Reconciliation.gs` |
| `tests/tooling.test.mjs` | Clasp file list includes the new service files |

No synthetic fixture CSV, expected-balance oracle, or pinned fixture hash was changed.

## 3. Implemented functionality

### Confirmed late-fee policy (PRE-04)

- Grace deadline = the 5th (inclusive); eligibility begins the 6th; timezone `America/New_York`.
- A fee applies when rent is not paid **in full by the deadline**; the fee is fixed **$150** regardless of the shortfall.
- Only **reconciled** payments with a received date on or before the 5th reduce the deadline-unpaid rent. A payment reconciled after the cutoff but cleared before it still counts as on time; a payment received after the cutoff never cancels an otherwise valid fee.
- Prior-month balances, existing fees, and unrelated charges are never part of the fee base.

Worked examples verified by test ($1,500 rent):

| Case | Deadline unpaid | Fee |
|---|---|---|
| $1,500 paid by the 5th | $0 | $0 |
| $1,100 paid by the 5th | $400 | $150 |
| Nothing paid | $1,500 | $150 |
| $1,400 paid by the 5th | $100 | $150 |
| $1,500 paid on the 6th | $1,500 | $150 |

### Fee candidates, approval, waiver, adjustment

- Candidates are `Charges` rows in `PROPOSED` status with `unique_key = lease_id|YYYY-MM|policy_id|LATE_FEE`.
- Generation is idempotent and never duplicates a fee for the same lease/period/policy.
- `approveLateFee` posts (`PROPOSED → POSTED`); `waiveLateFee` waives (`PROPOSED → WAIVED`); `adjustLateFee` changes the amount before approval. Each writes an audit entry and invalidates the period.
- Approval is refused for a lease that authorizes no active policy (`lease_fee_policy_id` empty or inactive) — fee posting stays disabled for unverified leases.
- Only `POSTED` fees reduce authoritative balances; proposed and waived fees are never owed.

### Reconciliation and holds (PRE-05)

- `markPeriodReady(period)` refuses while any of these blockers exist and returns the exact reasons:
  - `UNRECONCILED_PAYMENT` — an unreconciled payment allocated into the period.
  - `ACTIVE_HOLD` — an active dispute hold covering the period (period scope or a lease covering it).
  - `PENDING_FEE_REVIEW` — a proposed late fee awaiting landlord decision.
- `getReconciliationStatus(period)` reports current state, blockers, and accounts excluded by dispute holds with reasons.
- `placeHold` / `clearHold` manage tenant/period holds (`HLD-###`) with mandatory reasons and audit entries; placing or clearing a hold invalidates the affected periods.
- Every existing financial mutation (charges, payments, allocations, fees, holds) invalidates the period; READY is re-established only by an explicit, unblocked `markPeriodReady`.

## 4. Verification

### Local tests

- **271 Node tests pass** (foundation, storage, tenants, rent-ledger, UI, late-fee, tooling, import).
- **15 Python tests pass** (fixture integrity, generator reproducibility, validator, security).
- **ESLint** and Python syntax checks pass.
- `python3 test-data/validate_synthetic_data.py` → `PASS` (unchanged baseline: 50 tenants, 51 leases, 210 charges, 184 payments, 184 allocations, 194 balances).
- `python3 scripts/security_scan.py` → `PASS` (88 files; protected fixtures unchanged).

### Financial verification

- The 194 expected-balance oracle still matches exactly after the `POSTED`-only balance filter; the historical `$50` fee on T-001 (December 2026) is unchanged.
- The read-only `Unpaid Rent` projection still matches the tab (47 rows) and writes nothing.
- All monetary calculations use integer cents; percentage fees round half-up to integer cents.

### Security

- Every new RPC calls `requireOwner_()` first; helpers end in `_` and are not callable from the client.
- All mutations run under `LockService` and append immutable audit entries; unrelated rows are never rewritten (verified by the existing row-preservation test and the lock instrumentation in `late-fee.test.mjs`).
- No secrets, credentials, or live-send flags were introduced.

## 5. Outstanding prerequisites

- **Live DEV verification (spec section 6) is not yet performed.** It requires owner Google authorization, a DEV deployment, and the headless-Chrome/bearer-token workflow described in the project memory. The synthetic baseline (50/51/210/184/184/197 audits/4 recon rows; December 2026 READY revision 108; T-001 owes $400 rent + $50 fee) must be backed up, the INC-04 code deployed, the fee/hold/READY flows exercised through the web app, and the baseline restored afterward.
- **Lease fee authorization remains subject to verification (PRE-04).** The $150 amount and timing are confirmed; actual per-lease authorization is represented by `lease.late_fee_policy_id` and still requires landlord/legal confirmation before any production posting.
- **PRE-05 procedure is implemented but not yet formally signed off.** The proposed workflow is implemented; formal approval of the reconciliation procedure is still pending landlord confirmation.

## 6. Acceptance recommendation

- **Local acceptance: PASS.** All INC-04 functional, financial, security, and regression requirements are implemented and covered by tests; no accepted INC-00–INC-03 functionality regressed.
- **Production fee posting: NOT enabled.** Confirmed policy is applied only to leases that authorize it, and no production posting path is enabled pending verified lease authorization and live DEV verification.
- **Next increment:** INC-05 (dashboard) may proceed only after INC-04 live DEV verification is signed off; INC-05 was not started.
