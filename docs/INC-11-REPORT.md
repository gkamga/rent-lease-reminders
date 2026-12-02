# INC-11 Report — Three-Calendar-Month Lease Expiration and Dashboard Refinements (FR-06)

**Status: ACCEPTED (owner acceptance 2026-12-01).** Merged to `main` as PR #29 (merge `b3419dc`). The owner authorized the protected-fixture baseline on 2026-12-01; it is applied in commit `adee813`, the three previously red fixture-oracle tests pass, and the full local gate (`npm run check`) is green. The focused View leases correction is included. On 2026-12-01 the owner additionally authorized retaining the three generated metadata artifacts (`manifest.json`, `VALIDATION-RESULTS.json`, `TestScenarios.json`) and their corresponding `fixture-integrity.json` re-pins; see §8.1. All eight manual acceptance checks passed (see §16). No deployment, trigger, provider call, Script Property change, email or SMS occurred.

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
| Branch | INC-11 feature branch, based on `main` @ `fc59151` |
| INC-10 acceptance docs commit | `e8c1f84` |
| INC-11 implementation commit | `8f4ff3f` |
| Report and reviewer-verdict commit | `67b0135` |
| Protected fixtures + View leases correction | `adee813` |
| Pull request | #29, INC-11 feature branch → `main` |
| Pre-merge final HEAD | `06d2644` (this documentation-only authorization record adds one further docs commit) |

## 3. Dashboard metric / Needs attention equality

- `buildPrimaryMetrics_` computes `expiring_leases` from `buildDashboardExpiringLeases_(leases, tenants, today).within_window_count`.
- `getDashboard_` builds the Needs attention list from the same `expiring` object; every returned lease has `renewal_action_needed: true`, so one `LEASE_EXPIRING` exception exists per lease and the grouped count equals the metric.
- Direct regression assertions: `tests/dashboard.test.mjs` asserts `leaseExceptions.length === primaryMetrics.expiring_leases`; `tests/ui.test.mjs` asserts the card shows 3 and Needs attention shows "3 leases expiring within 3 months."
- The window uses `today`, not the selected rent period: a dedicated test changes the period from 2026-12 to 2026-11 and asserts the count is unchanged.
- The **View leases** action now opens the population the metric counted: it sets the existing `ACTIVE` status filter, clears the tenant filter, and narrows the lease list to the lease ids returned by the shared server predicate in `state.dashboard.expiring_leases.leases`. A manual status or tenant change, or the Leases tab itself, clears the narrowing. No new endpoint, predicate or management page was added. Three focused UI tests assert that only the in-window lease is listed among active leases outside the window, that clearing or changing a filter restores the full active list, and that saving a lease drops the stale narrowing.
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

Independent recomputation from `test-data/csv/Leases.csv` (end date minus three calendar months, month-end clamped) confirms exactly `L-001, L-002, L-003, L-004, L-007` now have a reminder date of `2026-10-20` (the same set that previously fell on `2026-11-20`); the open, unexpired leases whose new reminder date has already passed are exactly `L-001, L-002, L-005, L-007, L-008, L-011, L-012, L-013`, and all eight also fall inside the dashboard's three-calendar-month window. No new reminder date collides with the upcoming-rent (`2026-11-25`) or overdue-rent (`2026-12-06`) run dates, and renewed/declined/superseded leases remain excluded.

## 7. Duplicate prevention and identity

Event keys remain `LEASE_RENEWAL|<lease_id>|<end_date>|<channel>`; the reference is the lease end date, not the reminder date. The fixture `SendLog` history and the L-007 `ALREADY_SUBMITTED` outcome are preserved. Preview and dispatch use the same accepted decision engine.

## 8. Protected fixtures — applied

Applied under the owner's 2026-12-01 D4 authorization in commit `adee813`. `docs/INC-11-FIXTURE-IMPACT.md` §6 records the full applied evidence.

- `ExpectedNotifications.csv`: exactly 100 `LEASE_RENEWAL` rows move from `run_date 2026-11-20` to `2026-10-20`; the only changed column is `run_date`. Reason-code distribution (84 `NOT_RENEWAL_DATE`, 6 `INACTIVE`, 5 `ELIGIBLE`, 4 `RENEWAL_CLOSED`, 1 `ALREADY_SUBMITTED`), send decisions (3 EMAIL, 2 SMS), amounts, event keys and tenant/lease ids are unchanged. Final SHA-256 `dae9a15a…6c6762f4` matches the approved value.
- `ExpectedRuns.csv`: exactly one aggregate row moves to `2026-10-20`; counts unchanged. Final SHA-256 `747c255a…ff6fd3f3` matches the approved value.
- `manifest.json`, `VALIDATION-RESULTS.json`, `TestScenarios.json` and the generator/validator were updated to the three-calendar-month rule; `fixture-integrity.json` re-pins only those five generated artifacts. The legacy `Rent_Lease_Synthetic_Data.xlsx` is intentionally unchanged.
- The other 200 notification rows and all 194 financial balances are unchanged. The protected fixture baseline is preserved in Git history at `67b0135`.

### 8.1 Additional protected-metadata authorization and earlier scope discrepancy (2026-12-01)

**Earlier authorization scope.** The first protected-fixture authorization enumerated three files: `test-data/csv/ExpectedNotifications.csv`, `test-data/csv/ExpectedRuns.csv` and `test-data/fixture-integrity.json`. That enumeration was narrower than the set of pinned artifacts the approved three-calendar-month rule necessarily changes. The generator derives `test-data/manifest.json`, `test-data/VALIDATION-RESULTS.json` and `test-data/TestScenarios.json` from the same run-date and renewal rule, and `fixture-integrity.json` pins all three. Applying the approved rule therefore changed those three generated metadata files and re-pinned their hashes in the same commit (`adee813`), even though they were not named in the first authorization. This was an authorization-scope gap in the approval, not an unrelated change: each diff carries only the approved run-date or AT-09/AT-10 scenario update.

**Additional authorization.** On 2026-12-01 the owner authorized retaining those three artifacts and their corresponding `fixture-integrity.json` hash updates, strictly to reflect the approved `2026-11-20` → `2026-10-20` renewal run date, the three-calendar-month renewal rule, the AT-09/AT-10 scenario updates and directly resulting generated validation metadata. Verified diffs:

| Artifact | Exact change |
|---|---|
| `test-data/manifest.json` | `workflow_run_examples[0].run_date`: `2026-11-20` → `2026-10-20`; counts unchanged. |
| `test-data/VALIDATION-RESULTS.json` | `run_expectations[0].run_date`: `2026-11-20` → `2026-10-20`; totals unchanged. |
| `test-data/TestScenarios.json` | AT-09 and AT-10 `base_run_date` → `2026-10-20`; AT-09 assertion dates → `Oct 20, Oct 31, May 31, Mar 30`. |
| `test-data/fixture-integrity.json` | Re-pins exactly five generated artifacts: the two CSVs, `manifest.json`, `VALIDATION-RESULTS.json` and `TestScenarios.json`; all other pins unchanged. |

No unrelated business-rule, financial, eligibility, consent, fixture-input or validation change is present in these diffs. Future protected-file changes must be identified and approved before modification.

## 9. Automated test results

| Gate | Result |
|---|---|
| `npm run lint` | PASS (ESLint + Python syntax) |
| Node tests (`node --test tests/*.test.mjs`) | **835 tests, 835 pass, 0 fail** (832 baseline + 3 focused View leases tests) |
| Python tests | 15/15 PASS |
| Calendar tests (`notification-calendar.test.mjs`) | 37/37 PASS |
| Notification oracle | 300/300 PASS (all three runs on `2026-10-20`, `2026-11-25`, `2026-12-06`) |
| Aggregate run oracle | 3/3 PASS |
| Financial balance oracle | 194/194 PASS |
| `npm run validate:data` | PASS |
| `npm run security:scan` | PASS (157 files; protected fixtures consistent) |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| `npm run check` | **PASS** |

The three previously red oracle tests now pass on the approved `2026-10-20` schedule with no assertion changed beyond the schedule date. Focused View leases regressions in `tests/ui.test.mjs`: "View leases identifies the leases inside the expiration window", "a manual lease filter change drops the expiration narrowing", and "saving a lease drops the stale expiration narrowing".

## 10. Independent review

**Financial-integrity review (`financial-integrity-reviewer`): PASS.** No blocker or major finding. For commit `adee813` it confirmed no `src/services`/`src/notifications` change, `ExpectedBalances.csv` still holds 194 balances and `tests/inc10.test.mjs` is untouched, the `ExpectedNotifications` diff is `run_date`-only on 100 `LEASE_RENEWAL` rows (reason codes, send decisions, amounts and event keys unchanged), the `ExpectedRuns` diff is one `run_date`, the metadata re-pin is consistent, and the View leases narrowing cannot alter rent, fee, balance or audit data. Two minor, non-financial observations, both now addressed:

- The expiration narrowing could survive an in-place lease edit because `loadLeases` retained the stale id set. Fixed: a successful lease save now clears `state.leaseExpiringFilter` before reloading, and a focused UI test covers the edit-then-reload case.
- The fixture-impact document retained "proposed"/"currently failing" wording after application. Fixed: §3/§5 now describe the applied state.

**Focused fixture / UI / transition review (independent read-only reviewer): PASS.** It mechanically confirmed the exact 100-row and one-row diffs, the approved hashes, all 24 integrity pins, the three oracle tests (81/81 in the affected files), the transition sets `{L-001,L-002,L-003,L-004,L-007}` (reminder `2026-10-20`) and `{L-001,L-002,L-005,L-007,L-008,L-011,L-012,L-013}` (new reminder already passed), no collision with the upcoming/overdue run dates, the View leases narrowing via the shared server payload with no new endpoint, and no schema or Script Property change.

The earlier comprehensive calendar and financial reviews (recorded at `67b0135`) already passed; these focused passes verify the applied fixture baseline and the View leases correction rather than repeating that cycle.

## 11. Security and delivery boundaries

- No deployment, `clasp push`/`deploy`/`run`, trigger installation, Script Property change, production workbook access, provider call, email or SMS.
- Email and SMS modes remain `DISABLED`; no OAuth scope change; `FEE_AUTO_POST_ENABLED` remains false.
- No real tenant data, credential or non-synthetic contact value was added.

## 12. Remaining risks / limitations

1. **Manual DEV verification is not performed.** Dashboard layout, labels, zero-state, the expiration-aware View leases narrowing and reminder dates still need owner confirmation in DEV after a separately authorized deployment.
2. **Historical reports** (`INC-05`, `INC-06`, `INC-09`, `INC-10`) still describe the behavior accepted at their time (two months / 60–90 days). They are evidence of prior increments and were intentionally not rewritten.
3. **Legacy workbook export.** `test-data/Rent_Lease_Synthetic_Data.xlsx` remains a non-canonical, outdated export (it predates Simplified MVP 1.1); the CSVs are canonical and the generator does not rebuild the workbook.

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

- **Deploy:** only after separate owner authorization for a DEV deployment. Push the approved merge commit, create a deployment owned by the owner, execute as owner, access only myself; re-run `getHealth()` and confirm email/SMS `DISABLED` and no trigger.
- **Rollback:** redeploy the version currently accepted as INC-10 in DEV (read it from `clasp list-versions`; do not hardcode it). INC-11 introduces **no schema migration and no Script Property change** — it is code-only — so the INC-10 workbook and stored data are rollback-compatible. Confirm this against the actual deployed INC-10 version before rolling back; the fixture regeneration affects local tests only.

## 15. Merge record and final validation (2026-12-02)

| Item | Value |
|---|---|
| Pull request | #29, INC-11 feature branch → `main` |
| Merge method | Normal merge commit (not squashed, rebased or force-pushed) |
| Base before merge | `fc59151` |
| Pre-merge branch HEAD | `31553b6` (documentation-only protected-metadata authorization record) |
| **Merge SHA** | **`b3419dc`** (2026-12-02 UTC) |
| Local `main` | Fast-forwarded to `b3419dc`; working tree clean; identical to `origin/main` |

**Post-merge gates (actual results):**

| Gate | Result |
|---|---|
| `npm run check` | PASS |
| Node tests | 835 pass, 0 fail |
| Python tests | 15/15 pass |
| Combined | 850 passing |
| Notification oracle | 300/300 |
| Aggregate run oracle | 3/3 |
| Financial balance oracle | 194/194 |
| `npm run validate:data` | PASS |
| `npm run security:scan` | PASS (157 files; protected fixtures unchanged) |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| Remote CI on merge commit (`validate`) | success |
| Protected fixture integrity | 24/24 pinned artifacts match |

Approved hashes preserved: `ExpectedNotifications.csv` `dae9a15a…6c6762f4`; `ExpectedRuns.csv` `747c255a…ff6fd3f3`. Only the five authorized generated artifacts were re-pinned (§8.1).

**Status (at merge):** INC-11 was MERGED and awaiting DEV manual acceptance. It was not deployed, and no live delivery or provider call occurred.

## 16. Owner acceptance (2026-12-01)

| Item | Value |
|---|---|
| INC-11 status | **ACCEPTED** |
| Owner acceptance date | 2026-12-01 |
| Manual acceptance checks | **8 of 8 passed** (dashboard appearance/terminology/layout; expiration count consistency and period independence; View leases navigation and exact population; three-calendar-month calculations, preview eligibility and month-end handling; outstanding-rent presentation including missing/incomplete balances; INC-10 financial preservation; responsive rendering; delivery and data safety) |
| Pull request | #29 |
| Merge commit | `b3419dc` |
| Previous final `main` | `050f94a` |
| Accepted engineering baseline | **835 Node + 15 Python = 850 passing tests** |
| Protected fixtures | The owner-approved D4 baseline (§8 and §8.1) is applied and preserved |
| Approved deferred limitations | Historical reports describe their increment-era behavior (§12.2); the legacy `.xlsx` export remains non-canonical (§12.3); no Google-hosted deployment was made for INC-11 in this repository state |
| INC-12 status | **AUTHORIZED** |

**Deployed INC-11 version:** not recorded. No independent, repository-traceable evidence establishes a DEV or PROD deployment of INC-11, so no deployment version is asserted here. INC-12 did not deploy anything.

INC-12 implementation and evidence are in `docs/INC-12-REPORT.md`. INC-13 remains unauthorized. The frozen INC-12/INC-13 requirements are preserved in `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md`.
