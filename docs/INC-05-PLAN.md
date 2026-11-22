# INC-05 Implementation Plan — Dashboard and Operator Review Screens

**Baseline:** accepted `main` commit `111d1e3` · **Branch:** `feature/` + `inc-05-dashboard` + `operator-review` · **Status:** implemented and live-verified read-only; see `docs/INC-05-REPORT.md`

## 1. Confirmed scope

INC-05 adds an owner-only, read-only landing dashboard. It answers: what was charged, what cleared, what is still owed, what needs a decision, and where the operator must go to act.

**In scope**

1. `getDashboard(period)` — a single owner-gated RPC that reads the workbook snapshot once and composes existing services.
2. Financial summary cards for the selected rent period:
   - rent charged;
   - reconciled payments applied;
   - current unpaid rent;
   - approved (posted) unpaid late fees;
   - prior-period debt;
   - unapplied credit and net due after credit;
   - tenants with balances / paid in full / active tenants;
   - unreconciled payment count and amount;
   - proposed and posted fee counts and amounts;
   - month readiness and revision;
   - active holds;
   - expiring leases at 60 and 90 days;
   - latest scheduled-job outcome.
3. Period selector (defaults to the property-local current month).
4. Tenant balance listing with search (tenant, ID, property, unit) and filters for owing, paid, partial, unpaid, fee balance, prior debt, unreconciled money, credit and no-charge rows. Current-period rent, prior debt, credits and unreconciled money are separate columns.
5. Operator action queue covering unreconciled payments, proposed fees, active dispute holds, a non-READY month, billable `ACTIVE`/`FUTURE` leases missing a rent charge for the period, and leases expiring within 60 days.
6. Payment history for the period, with `RECONCILED`, `UNRECONCILED` and `REVERSED` states distinct.
7. Active-hold list, readiness badge/blockers/excluded accounts, expiring-lease list and latest-job panel.
8. Navigation from cards, queue items and tenant rows into the existing Rent & Payments, Fees & Reconciliation and Leases screens.
9. Mobile-sized layout, labelled controls, focus-visible styling and scroll-contained tables.
10. Automated server and UI tests plus documentation of verification, defects and outstanding prerequisites.

**Out of scope (explicitly not implemented)**

- Any dashboard write. No payment, fee, hold, reconciliation, import or workbook mutation is triggered from INC-05.
- INC-06 scheduling, eligibility, templates, dry-run dispatcher or notification center.
- Live email/SMS, provider adapters, triggers, automatic fee posting.
- Reimplementation of ledger, fee, hold or reconciliation calculations in the UI. The server response is authoritative and the client only formats and filters it.
- Changes to historical fixtures, fee policies, expected balances or `Unpaid Rent`.

## 2. Authoritative data sources

| Dashboard value | Source |
|---|---|
| Rent charged, rent applied/reconciled, unpaid rent/fees, opening balances | `computePeriodBalances_` over `Charges` (POSTED only), reconciled `Payments` and ACTIVE `Allocations` |
| Prior debt | `computePriorBalances_` |
| Unapplied credit | `computeUnappliedCreditsByTenant_` (reconciled payments only) |
| Unreconciled transactions | `buildPaymentList_` filtered to `UNRECONCILED` payments whose allocations touch the period |
| Tenant rows | `buildOutstandingRows_` plus period-scoped unreconciled payments |
| Proposed / posted / waived fees | `buildLateFeeCandidates_` (extracted from `listLateFeeCandidates_`) |
| Active holds | `buildHolds_` (extracted from `listHolds_`) filtered by period and active-only |
| Readiness | `computeReconciliationBlockers_`, `reconciliationStatusForPeriod_`, `Reconciliation.ledger_revision` |
| Expiring leases | `Leases` with `normalizeDateOnlyValue_` and property-local today |
| Latest job | `RunLog`, normalized through `normalizeDateOnlyValue_` / `normalizeTimestampValue_` |
| Owner gate | `requireOwner_()` in the public wrapper and service entry point |

The two small extractions (`buildLateFeeCandidates_`, `buildHolds_`) keep the dashboard to **one** workbook snapshot read and preserve the existing public RPC behavior.

## 3. Derived definitions (fixed before coding)

- **Rent charged** = sum of POSTED `RENT` charge amounts for the period. Proposed/waived fees and credits never inflate it.
- **Reconciled payments applied** = ACTIVE allocations from `RECONCILED` payments to POSTED charges in the period (rent + approved fees + opening balance). It is money the ledger trusts, not a raw bank total.
- **Current unpaid rent** = current-period POSTED rent less reconciled allocations, floored at zero.
- **Approved unpaid fees** = POSTED late fees less reconciled allocations and approved fee credits, floored at zero. `PROPOSED` fees are shown separately and never count as owed.
- **Prior debt** = unpaid rent, fees and opening balances for all periods earlier than the selected period.
- **Total due** = current unpaid rent + approved unpaid fees + prior debt. Unapplied credit is shown separately; net due after credit is `max(0, total due − credit)`.
- **Tenant payment status** = `NO_CHARGE`, `PAID`, `PARTIAL` or `UNPAID`, based only on current-period rent charged and reconciled allocations.
- **Expiring leases** = `ACTIVE` leases whose normalized end date is between the property-local today and today + 60/90 days.
- **Latest job outcome** = the `RunLog` row with the latest `scheduled_for`, then latest `started_at`. The scheduler itself is not installed in INC-05; the panel says so.

## 4. API contract (read-only)

```text
getDashboard(period) -> {
  success, period, generated_at, today, property_time_zone,
  readiness: { status, ready, revision, marked_ready_at_display, blockers, excluded_accounts },
  kpis: { ...integer cents and counts... },
  tenants: [{ tenant_id, name, property, unit, active,
              current_rent_charged_cents, rent_reconciled_cents,
              current_rent_unpaid_cents, approved_fee_cents,
              prior_balance_cents, unapplied_credit_cents,
              unreconciled_payment_cents, total_due_cents,
              net_due_after_credit_cents, payment_status, balance_status }],
  payments: [...period payment history, capped for transport...],
  holds: [...active holds covering the period...],
  fees: { proposed: [...], posted: [...], proposed_count, proposed_total_cents,
          posted_count, posted_total_cents },
  expiring_leases: { within_60_count, within_90_count, leases: [...] },
  latest_run: {...} | null,
  exceptions: [{ type, severity, title, detail, entity_id, action_page, ... }],
  summary: { tenant_count, active_tenant_count, ... },
  errors: []
}
```

Invalid periods return `{ success: false, errors: [...] }`. No Date object or non-JSON value is returned; all stored dates pass through the existing normalizers.

## 5. Acceptance criteria

| # | Criterion | How verified |
|---|---|---|
| AC-01 | Dashboard is owner-only; anonymous/non-owner access is denied | Service test with non-owner runtime; every public entry point calls `requireOwner_` |
| AC-02 | KPI totals equal the ledger for the same period | Test compares dashboard KPIs with `getOutstandingBalances_` and direct charge/allocation sums |
| AC-03 | Period selection scopes every KPI/list; a future or empty period shows zeros, not an error | Tests on a populated period, an empty future period and an invalid period |
| AC-04 | Reconciled, unreconciled and reversed payments are distinct; unreconciled money never reduces unpaid rent | Test with one of each status |
| AC-05 | Posted and proposed fees are distinct; proposed fees never count as approved/owed | Test with POSTED, PROPOSED and WAIVED fee rows |
| AC-06 | Prior debt and current-period debt are separate for a tenant with older debt and current rent paid | Tenant-row test |
| AC-07 | Active period/lease holds, readiness blockers and READY/OPEN state appear correctly | Test with period and lease holds |
| AC-08 | Zero, credit and adjustment scenarios render correctly without negative dues | Test with a credit and signed adjustment |
| AC-09 | Expiring leases use the property-local date and 60/90-day windows, including Sheets Date coercion | Test with string and native `Date` end dates |
| AC-10 | Latest `RunLog` outcome is selected and serialized safely | Test with multiple runs and Date-typed values |
| AC-11 | The dashboard is read-only and performs one snapshot read | Test asserts no sheet writes; code review confirms one `readLedgerSnapshot_` |
| AC-12 | 50+ synthetic tenants load into the response | Test with 60 tenants and counts |
| AC-13 | Mobile and keyboard access are preserved | UI test asserts labelled controls, focus-visible CSS, scrollable tables and real buttons/links |
| AC-14 | Existing INC-00–INC-04 tests remain green and fixtures unchanged | `npm run check` |

## 6. Test matrix

### Server (`tests/dashboard.test.mjs`)

1. KPI equality against `getOutstandingBalances_` and direct ledger sums.
2. Period scoping and a zero future period.
3. Invalid period rejection.
4. Reconciled vs unreconciled vs reversed statuses.
5. Posted vs proposed vs waived fees.
6. Prior debt versus current-period debt.
7. Period and lease holds, readiness blockers and excluded accounts.
8. Credit / adjustment / zero-balance behavior.
9. Expiring leases at 60 and 90 days with Date-typed cells.
10. Latest run outcome and Date-typed run fields.
11. Missing-charge and expiring-lease exception entries.
12. 60-tenant response and one-snapshot/no-write behavior.
13. Owner-only denial.
14. JSON round-trip of the whole response.

### UI (`tests/ui.test.mjs`)

1. Dashboard is the default page and loads on init.
2. KPI cards render cents as money and show readiness.
3. Tenant rows separate current, prior, credit and unreconciled amounts.
4. Search and status filters narrow the tenant rows.
5. Exception queue renders and routes to the correct existing screen/period.
6. Payment history distinguishes statuses.
7. Error/failure state is shown instead of a blank screen.
8. Source assertions for mobile/keyboard markers and no mutation RPCs.

## 7. Live DEV verification approach

The dashboard is read-only, so no workbook mutation is planned. Verification will:

1. Confirm the owner-only `/exec` behavior (anonymous redirect; owner bearer request).
2. Deploy the exact committed tree to an isolated versioned sandbox project (not the original DEV deployment), using the method recorded for INC-04.
3. Point the sandbox at a read-only copy of the synthetic workbook created through `createBackup()` if a separate workbook is required.
4. Load the dashboard, switch periods, exercise filters, and compare card values with the existing Rent & Payments/Fees screens.
5. Capture sanitized screenshots outside Git.

Any workbook mutation, if one becomes necessary, will be preceded by a fresh backup and explicit owner authorization. None is planned.

## 8. Documentation and stop point

- `docs/INC-05-REPORT.md`: implementation summary, test results, live evidence, defects and outstanding prerequisites.
- Update `README.md`, `docs/READINESS-CHECKLIST.md` and `package.json`/`APP_VERSION_` to INC-05.
- Stop at the acceptance gate: no merge, no production deployment, no INC-06 start.
