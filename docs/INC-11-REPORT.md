# INC-11 Report — Three-Calendar-Month Lease Expiration and Dashboard Refinements (FR-06)

**Status:** IMPLEMENTED on the INC-11 feature branch; local validation complete except the **protected-fixture baseline**, which is **not applied**. The three fixture-oracle tests remain red only because `ExpectedNotifications.csv` / `ExpectedRuns.csv` are still pinned to the old two-month run date. Applying that baseline requires the separate owner authorization described in `docs/INC-11-FIXTURE-IMPACT.md`. No deployment, trigger, provider call, Script Property change, email or SMS occurred.

**Prerequisite:** INC-10 was formally ACCEPTED on 2026-12-01 (all nine manual checks; PR #28, merge `2dda6f4`; 810 Node + 15 Python = 825 tests). Recorded in `docs/INC-10-REPORT.md` §23 and committed before this increment.

---

## 1. Implemented requirements

| FR-06 requirement | Implementation |
|---|---|
| Three calendar months before lease expiration | `RENEWAL_LEAD_MONTHS_ = 3`; `renewalReminderDate_` uses `addMonthsToDateOnly_` (calendar arithmetic with month-end clamp). No 60/90-day substitute. |
| Consistent across surfaces | Eligibility, dry-run previews, email/SMS generation, dispatch-time revalidation, dashboard metric, Needs attention, Reminders card copy, PRD/architecture/README/skill docs, tests. |
| One shared dashboard population | `isLeaseInDashboardExpirationWindow_` + `dashboardExpiringWindowUpper_`; both the metric and Needs attention call the same predicate with the same `today` reference date. |
| Closed-status consistency | Excludes `RENEWED`, `SIGNED`, `DECLINED`, `TERMINATED`, superseded, non-`ACTIVE`, and expired-on-reference-date leases, matching renewal-notification closure semantics. |
| Dashboard terminology | `Expected monthly rent`, `Expected tenant rent`, `Recorded outstanding rent`; `Leases expiring within 3 months`. |
| Outstanding-rent zero-state | No records → dash; explicit zero → neutral `$0.00`; invalid-only → dash with correction warning; mixed valid/invalid → known subtotal plus "known recorded subtotal is not confirmed"; stale positive retained with warning. No green success state for zero. |
| Balanced layout | Explicit 4-column desktop grid, 2-column medium, 1-column narrow; the `auto-fit` 5/3 split is removed. |
| Grammar | "1 lease is missing a Tenant Rent amount." / "15 leases are missing Tenant Rent amounts."; equivalent singular/plural for unreadable Total Rent and ambiguous leases. |
| No new infrastructure | No new dependency, framework, schedule engine, catch-up process or notification store. Event identities and `SendLog`/`RunLog` history are unchanged. |

**Not changed:** upcoming-rent timing, overdue-rent timing, INC-10 financial formulas, late-fee rules, consent/opt-out, delivery modes, triggers, scopes, fee posting.

## 2. Branch and commits

| Item | Value |
|---|---|
| Branch | INC-11 feature branch (`inc-11`), based on `main` @ `fc59151` |
| INC-10 acceptance docs commit | `e8c1f84` |
| INC-11 implementation commit | recorded in the repository history for this branch |
| Protected-fixture commit | **not created** (awaiting D4 authorization) |
| PR | **not opened** (mandatory fixture gate not satisfied) |

## 3. Dashboard metric / Needs attention equality

- `buildPrimaryMetrics_` computes `expiring_leases` from `buildDashboardExpiringLeases_(leases, tenants, today).within_window_count`.
- `getDashboard_` builds the Needs attention list from the same `expiring` object; every returned lease has `renewal_action_needed: true`, so one `LEASE_EXPIRING` exception exists per lease and the grouped count equals the metric.
- Direct regression assertions: `tests/dashboard.test.mjs` asserts `leaseExceptions.length === primaryMetrics.expiring_leases`; `tests/ui.test.mjs` asserts the card shows 3 and Needs attention shows "3 leases expiring within 3 months."
- The window uses `today`, not the selected rent period: a dedicated test changes the period from 2026-12 to 2026-11 and asserts the count is unchanged.
- The **View leases** action now applies the existing `ACTIVE` status filter (and clears the tenant filter) before opening the lease list; a UI test asserts the `listLeases` call receives `{ status: 'ACTIVE', tenantId: '' }`.
- No zero-count attention item is created when no eligible lease is in the window (UI test).

## 4. Three-calendar-month evidence

`addMonthsToDateOnly_` computes integer year/month targets and clamps the day to `lastDayOfPeriod_`. All approved examples pass:

| Lease expiration | Expected reminder | Result |
|---|---|---|
| 2027-03-01 | 2026-12-01 | pass |
| 2027-03-15 | 2026-12-15 | pass |
| 2027-03-31 | 2026-12-31 | pass |
| 2027-04-30 | 2027-01-30 | pass |
| 2027-05-31 | 2027-02-28 | pass |
| 2028-05-31 | 2028-02-29 | pass |
| 2027-08-31 | 2027-05-31 | pass |
| 2027-01-31 | 2026-10-31 | pass |

Also covered: ordinary dates, 30-day target months, year boundaries, leap February, and DST-transition dates. A test proves `2027-05-31 − 3 months = 2027-02-28` differs from `− 90 days = 2027-03-02`. An asymmetry test proves adding three months to today is not always the inverse of subtracting three months from an expiration date, including month-end clamping.

## 5. Lease eligibility and exclusions

`tests/notifications.test.mjs` (renewal section) verifies:

- Eligible on the exact new reminder date; not eligible the day before or the day after (no retroactive notification).
- `DECLINED`, `TERMINATED`, superseded and already-ended leases are excluded (`RENEWAL_CLOSED` / `INVALID_LEASE_END_DATE`); non-`ACTIVE` leases are not candidates.
- `INACTIVE` tenants are excluded.
- A prior `ACCEPTED` renewal send for the same event key is `ALREADY_SUBMITTED`; the other channel stays independent.
- Email/SMS consent and opt-out logic is unchanged.
- Email and SMS scheduled-dispatch integration tests now run the renewal case on the correct new date (`2026-10-20`) and still reserve, submit and accept.

## 6. Transition impact (synthetic fixture, reference 2026-12-06)

- **Scenario A — new date still in the future:** leases with end dates from 2027-03-20 onward follow the new schedule (for example L-014, L-018, L-027, L-036, L-045).
- **Scenario B — new date already passed:** 8 open, unexpired leases: `L-001, L-002, L-005, L-007, L-008, L-011, L-012, L-013`. No retroactive send is made; the scheduler requires the exact reminder date. All 8 fall inside the dashboard's three-calendar-month window, so the owner sees them in Needs attention for a manual decision.
- **Scenario C — reminder already sent under the two-month rule:** `L-007` has an `ACCEPTED` SMS for `LEASE_RENEWAL|L-007|2027-01-20|SMS`; its event key is unchanged, so no duplicate is sent. Its EMAIL channel was not previously sent.
- **Scenario D — renewed/superseded:** `L-003` (RENEWED), `L-004` (DECLINED), `L-006` (RENEWED) are excluded.

No catch-up subsystem, automatic backfill or new notification store was added.

## 7. Duplicate prevention and identity

Event keys remain `LEASE_RENEWAL|<lease_id>|<end_date>|<channel>`; the reference is the lease end date, not the reminder date. The fixture `SendLog` history and the L-007 `ALREADY_SUBMITTED` outcome are preserved. Preview and dispatch use the same accepted decision engine.

## 8. Protected fixtures — impact assessment (not applied)

See `docs/INC-11-FIXTURE-IMPACT.md` for the full independent derivation. Summary:

- `ExpectedNotifications.csv`: 100 `LEASE_RENEWAL` rows move from `run_date 2026-11-20` to `2026-10-20`; all other columns identical; reason-code distribution unchanged (84 `NOT_RENEWAL_DATE`, 6 `INACTIVE`, 5 `ELIGIBLE`, 4 `RENEWAL_CLOSED`, 1 `ALREADY_SUBMITTED`); event keys unchanged.
- `ExpectedRuns.csv`: one row moves from `2026-11-20` to `2026-10-20`; counts unchanged (3 eligible tenants, 3 email, 2 SMS, 5 total, 95 suppressed).
- `manifest.json`, `VALIDATION-RESULTS.json`, `TestScenarios.json` (AT-09/AT-10) and `fixture-integrity.json` carry the same date shift. The legacy `Rent_Lease_Synthetic_Data.xlsx` is intentionally **not** regenerated: it is a non-canonical export that the generator does not rebuild and no test reads.
- The 200 upcoming/overdue decisions and the 194 financial balances are unaffected.

No protected file was modified. The three currently failing tests are exactly the protected-oracle tests named in the impact document.

## 9. Automated test results

| Gate | Result |
|---|---|
| `npm run lint` | PASS (ESLint + Python syntax) |
| Node tests (`node --test tests/*.test.mjs`) | **832 tests, 829 pass, 3 fail** — the 3 failures are the protected-fixture oracle tests |
| Python tests | 15/15 PASS |
| `npm run validate:data` | PASS |
| `npm run security:scan` | PASS (156 files; protected fixtures unchanged) |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| `npm run check` | **Non-zero**: stops at the 3 protected-oracle Node failures |

The 3 failures:

1. `tests/notifications.test.mjs` — fixture oracle LEASE_RENEWAL on 2026-11-20.
2. `tests/email-overdue.test.mjs` — 300-decision oracle.
3. `tests/sms-planner.test.mjs` — fixture decision oracle / 300-300.

Each fails at `due_types` for the pinned `2026-11-20` renewal run, which is no longer a reminder date under the approved three-month rule. They require the protected baseline replacement in §8; no assertion was weakened.

## 10. Independent review

**Financial-integrity review (`financial-integrity-reviewer`): PASS.** No blocker or major finding. It confirmed `sumApplicableLeaseRent_` and the outstanding-rent aggregation are unchanged in substance, the accepted INC-10 preservation suite (`tests/inc10.test.mjs`) is untouched, no zero-state path presents an incomplete total as confirmed or green, the expiration metric and Needs attention share one predicate/reference date, and the fixture-impact arithmetic is correct. Minor, non-blocking observations:

- A mixed valid+invalid period whose readable subtotal is zero shows a neutral `$0.00` with the "known recorded subtotal is not confirmed" warning rather than a dash. This is an accepted accurate-subtotal presentation; a regression test was added (`tests/ui.test.mjs` mixed-zero case).
- The dashboard expiration predicate is lease-driven and does not additionally test `tenant.active`; a lease on an inactive tenant (none in the fixture) would be reported in the dashboard population while remaining notification-ineligible. The approved shared predicate is applied exactly; no fixture count is affected.
- The legacy workbook export is not rebuilt and is intentionally left unchanged (see §8).

**Calendar / eligibility / dashboard consistency review: PASS.** It recomputed all eight acceptance examples and the extra month-end/leap/DST matrix, verified exact-date eligibility with no retroactive send, closed/expired/superseded exclusions, consent and duplicate prevention, the shared dashboard predicate and reference date, unchanged upcoming/overdue timing (no lease's new reminder date collides with 2026-11-25 or 2026-12-06), and the transition document. It independently reproduced the proposed fixture hashes exactly.

## 11. Security and delivery boundaries

- No deployment, `clasp push`/`deploy`/`run`, trigger installation, Script Property change, production workbook access, provider call, email or SMS.
- Email and SMS modes remain `DISABLED`; no OAuth scope change; `FEE_AUTO_POST_ENABLED` remains false.
- No real tenant data, credential or non-synthetic contact value was added.

## 12. Remaining risks / blockers

1. **Protected fixture baseline (blocker for a green `npm run check` and for PR creation).** Requires separate owner authorization per D4.
2. **Manual DEV verification is not performed.** Dashboard layout, labels, zero-state and reminder dates still need owner confirmation in DEV after the fixture gate and a separately authorized deployment.
3. **Historical reports** (`INC-05`, `INC-06`, `INC-09`, `INC-10`) still describe the behavior accepted at their time (two months / 60–90 days). They are evidence of prior increments and were intentionally not rewritten.

## 13. Manual DEV acceptance checklist (proposed, not executed)

1. Dashboard shows exactly eight cards in 4×2 (desktop), 2 columns (medium), 1 column (narrow).
2. Labels are Expected monthly rent, Expected tenant rent, Recorded outstanding rent, Leases expiring within 3 months.
3. The expiration card count equals the "N leases expiring within 3 months." Needs attention count.
4. Changing the reporting month does not change the expiration count.
5. A month with no recorded balances shows a dash; an explicit zero shows a neutral `$0.00`; all-invalid records show a dash plus a correction warning.
6. Tenant Rent missing shows the correct singular/plural warning.
7. Reminders → Lease Renewal shows "3 calendar months before expiration"; a lease ending 2027-05-31 previews on 2027-02-28.
8. A lease ending 2027-03-31 previews on 2026-12-31, and no preview is available on 2027-01-01.
9. Closed/renewed/superseded leases do not appear in the expiration card, Needs attention, or renewal preview.
10. Email and SMS remain DISABLED; no trigger exists.

## 14. Proposed deployment and rollback (not executed)

- **Deploy:** only after the fixture baseline is authorized, patched and green, and after separate owner authorization for a DEV deployment. Push the approved commit, create a deployment owned by the owner, execute as owner, access only myself; re-run `getHealth()` and confirm email/SMS `DISABLED` and no trigger.
- **Rollback:** redeploy the previous accepted DEV version; the change is code-only (no schema or Script Property change) except the pending fixture regeneration, which affects local tests only. No workbook migration is required.
