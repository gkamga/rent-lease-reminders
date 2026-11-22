# INC-05 Report — Dashboard and Operator Review Screens

**Date:** 2026-11-22 · **Version:** `0.0.0-inc05` · **Branch:** `feature/` + `inc-05-dashboard` + `operator-review` · **Baseline:** accepted `main` commit `111d1e3` · **Status:** **TECHNICALLY ACCEPTED — merged to `main` (merge commit `df5e9c8`)**

## 1. Outcome summary

| Gate | Result |
|---|---|
| Scope confirmed against PRD, architecture, implementation plan and INC-04 services | **PASS** |
| Owner-only, read-only `getDashboard(period)` composed from existing services | **IMPLEMENTED** |
| Dashboard landing page, KPIs, tenant review, readiness, holds, exceptions, payment history | **IMPLEMENTED** |
| Navigation into existing payment, fee and reconciliation workflows | **IMPLEMENTED** |
| Integer-cent calculations and period/lease scoping preserved | **PASS** |
| Google Sheets date/type coercion handled on every dashboard value | **PASS** |
| Local regression gate (`npm run check`, re-run on the final tree) | **PASS — 322 Node + 15 Python tests** |
| I5-06 — stored READY period with active blockers | **FIXED — displays REVIEW REQUIRED, explains the stale gate, and lists blockers plus affected tenants; stored row unchanged** |
| Live read-only DEV verification | **PASS — 56 of 56 full checks on `039f9e2`; 40 of 40 focused I5-06 checks on `b30215b`** |
| Temporary DEV deployment removed and DEV project source restored | **PASS — 16/16 files; deployments @HEAD, @9, @10 unchanged** |
| Workbook mutation | **NONE — no backup was required because no mutation was performed** |
| Diff review for unintended changes, security issues and fixture changes | **PASS — no unintended, security or fixture changes found** |
| Current-tree re-check before commit (`npm run check`) | **PASS (exit 0)** |
| INC-05 acceptance | **TECHNICALLY ACCEPTED — merged to `main` (merge commit `df5e9c8`)** |

No dashboard path writes to the workbook, posts a fee, sends a message, installs a trigger or implements INC-06 scheduling. INC-05 is merged to `main` and technically accepted. PRE-01, PRE-04, PRE-05 and D2 remain open.

## 2. What was built

### 2.1 Server composition layer

`src/services/Dashboard.gs` adds one read-only composition service. It reads the workbook snapshot **once** and derives every card, row and exception from:

- `computePeriodBalances_`, `computePriorBalances_`, `computeUnappliedCreditsByTenant_`;
- `buildOutstandingRows_`, `buildPaymentList_`;
- `buildLateFeeCandidates_`, `buildHolds_`;
- `computeReconciliationBlockers_`, `reconciliationStatusForPeriod_`;
- normalized `Leases` and `RunLog` rows.

Two small extractions were made so the dashboard does not re-read the workbook:

| File | Change |
|---|---|
| `src/services/LateFee.gs` | `listLateFeeCandidates_` now delegates to `buildLateFeeCandidates_(data, filters)` |
| `src/services/Reconciliation.gs` | `listHolds_` now delegates to `buildHolds_(data, filters)` |
| `src/Code.gs` | Owner-gated `getDashboard(period)` wrapper; version `0.0.0-inc05` |
| `src/services/Dashboard.gs` | KPI, tenant, payment, fee, hold, expiring-lease, run-log and exception builders |

No financial rule is reimplemented in the UI. The client formats and filters the server response only. `getDashboard_` performs one `readLedgerSnapshot_` and calls no append, update, lock, invalidation or provider API.

### 2.2 Dashboard screen

`src/ui/Index.html` now opens on **Dashboard** and provides:

- period selector with a Load action;
- 16 financial/operational cards;
- month-readiness badge, revision, blockers and excluded accounts;
- operator action queue with an action button per item;
- tenant balance table with search and status filters:
  - owing, paid in full, partial current rent, unpaid current rent,
  - approved fees due, prior debt, unreconciled money, credit, no charge;
- separate columns for rent charged, reconciled applied, current unpaid rent, approved fees, prior debt, unreconciled money, credit and total due;
- payment history with `RECONCILED`, `UNRECONCILED` and `REVERSED` badges;
- active-hold list with scope kind and reason;
- expiring-lease list for the next 90 days with a 60-day marker;
- latest scheduled-job outcome, clearly labelled as the latest recorded run only;
- navigation to Rent & Payments, Fees & Reconciliation and Leases, including prefilled period and tenant actions;
- mobile stacking, scroll-contained tables, visible focus styling, labelled controls and `aria-current` navigation.

All dynamic values pass through `escapeHtml`; the dashboard script invokes only `getDashboard` and read-only navigation helpers.

### 2.3 Fixed derived definitions

| Value | Definition |
|---|---|
| Rent charged | POSTED `RENT` charges for the selected period |
| Reconciled payments applied | ACTIVE allocations from `RECONCILED` payments to POSTED charges in the period |
| Current unpaid rent | POSTED current rent less reconciled allocations, floored at zero |
| Approved unpaid fees | POSTED late fees less reconciled allocations and approved credits, floored at zero |
| Prior debt | Unpaid rent, fees and opening balances in periods earlier than the selected period |
| Unreconciled | Payment amount not yet trusted; never reduces unpaid rent and never counts as credit |
| Proposed fees | Review records only; never counted as owed or as approved fees |
| Total due | Current unpaid rent + approved unpaid fees + prior debt |
| Net due after credit | `max(0, total due − unapplied reconciled credit)` |
| Expiring leases | ACTIVE leases ending within 60/90 property-local days |
| Latest job | Most recent `RunLog` by `scheduled_for`, then `started_at` |

## 3. Automated test results

Final-tree run on 2026-11-22:

| Command | Result |
|---|---|
| `npm run lint` | **PASS** — ESLint + Python syntax (6 files) |
| `node --test tests/*.test.mjs` | **PASS — 322 tests, 0 failed** |
| `python3 -m unittest discover -s tests/python` | **PASS — 15 tests** |
| `npm run validate:data` | **PASS** — 50 tenants; 194 expected balances unchanged |
| `npm run security:scan` | **PASS — 94 files; protected fixtures unchanged** |
| `npm run check` | **PASS (exit 0)** |

**New coverage:** 16 server tests (`tests/dashboard.test.mjs`) and 6 UI tests (`tests/ui.test.mjs`). The original INC-05 commit added 13 server and 4 UI tests; the I5-06 correction added 3 server and 2 UI tests, bringing the Node suite from 317 to 322.

The server suite covers:

1. KPI equality with `getOutstandingBalances_` and direct ledger sums.
2. Proposed/waived fees excluded from owed amounts; posted fees distinguished.
3. Reconciled, unreconciled and reversed payment states.
4. Current-period debt versus prior debt versus credits.
5. Period scoping and an empty future period.
6. Invalid-period rejection.
7. Period and lease holds, readiness blockers and excluded accounts.
8. Missing rent-charge exceptions.
9. A no-charge tenant is `NO_CHARGE`, not `PAID`.
10. A current-period opening balance follows the ledger total and raises a data-quality warning.
11. Expiring leases at 60/90 days and Date-typed lease/run cells.
12. One snapshot read and zero workbook writes.
13. 60-tenant response and the full 50-tenant synthetic fixture.
14. Owner-only denial for a non-owner identity.
15. JSON-safe round-trip of the whole response.
16. A stored READY period with no blockers remains READY and effective.
17. A stored READY period with active blockers displays REVIEW REQUIRED, lists affected tenants, and leaves the stored reconciliation row untouched.
18. The November 2026 synthetic HLD-001 scenario is REVIEW REQUIRED, with T-012 (Jamie Trial) named as the affected tenant.

The UI suite covers the landing page, KPI rendering, tenant filters/search, payment-state badges, exception routing, failure state, and source assertions for accessibility, mobile layout and the absence of mutation RPCs in the dashboard script. The I5-06 tests assert the three readiness presentations: green READY with no blockers, amber REVIEW REQUIRED with an active hold, and a distinguishable OPEN period.

## 4. Live DEV verification

A temporary versioned DEV deployment was created from the exact branch tree. After post-verification edge-case clarifications, the final tree was re-deployed and the full live run repeated; the results below are from that final tree. Verification used the owner bearer token against the versioned `/exec` endpoint and drove the real `google.script.run` panel in headless Chrome. The dashboard was read-only throughout.

### 4.1 Direct RPC values versus independent oracle

The oracle was computed independently from the canonical synthetic CSVs before the live run. December 2026 matched exactly:

| Value | Live / expected |
|---|---|
| Rent charged | **7,003,500 cents** |
| Reconciled payments applied | **4,425,775 cents** |
| Current unpaid rent | **2,577,725 cents** |
| Approved unpaid fees | **55,000 cents** |
| Prior-period debt | **3,301,775 cents** |
| Unapplied credit | **0 cents** |
| Total due | **5,934,500 cents** |
| Tenants with balances | **40 of 50** |
| Active tenants | **47** |
| Active holds | **0** |
| Expiring leases | **6 within 60 days · 9 within 90 days** |
| Readiness | **READY, revision 108** |
| Posted fees | **12 · 60,000 cents** |
| Proposed fees | **0** |
| Unreconciled payments | **0** |
| Payment history | **48 payments touching the period** |
| Latest run | **RUN-20261120-TEST, PARTIAL_TEST** |
| Exceptions | **5, all expiring-lease items** |
| T-001 December | **40,000 unpaid rent + 5,000 fee = 45,000 total** |

### 4.2 Rendered UI checks

- Readiness badge: `READY · revision 108`.
- All 16 cards rendered the expected values.
- Tenant table: 50 rows; label “Showing 50 of 50 tenants”.
- Prior-debt filter: 30 rows; tenant search: 1 row; filters restored to 50.
- Payment table: 48 rows with all three statuses present.
- Exception queue: 5 rows, each labelled as a lease-expiring item.
- Holds panel: “No active dispute holds cover 2026-12.”
- Latest-run panel rendered `RUN-20261120-TEST`.
- Expiring-lease table: 9 rows.
- Dashboard was the active `aria-current` page; the period control had a visible label; `:focus-visible` CSS was present.

### 4.3 Period switch

Switching to November 2026 rendered the independent values:

- rent charged **7,178,500 cents**;
- reconciled payments applied **5,902,600 cents**;
- current unpaid rent **1,275,900 cents**;
- prior-period debt **2,025,875 cents**;
- total due **3,301,775 cents**;
- readiness **READY, revision 91**;
- active hold **HLD-001** visible for T-012;
- **6** exception items (the hold plus five expiring leases).

The November READY badge is analysed in section 5.

### 4.4 Mobile

At a 375 × 812 viewport:

- page-level scroll width **375 px**, equal to the viewport — no horizontal page overflow;
- navigation remained visible;
- the tenant table used `overflow-x: auto` and stayed contained in its wrapper.

### 4.5 Evidence

Sanitized evidence is retained outside Git at:

`~/.rent-lease-reminders-evidence/inc05-20261122/`

- `evidence.json` — 56 checks and the captured values;
- `dashboard-desktop.jpg`;
- `dashboard-mobile.jpg`.

No deployment URL, script ID, token or workbook ID is recorded in Git.

### 4.6 Cleanup and DEV integrity

| Control | Result |
|---|---|
| Temporary INC-05 deployment(s) deleted through the Apps Script API | **HTTP 200** |
| DEV deployment list after cleanup | **@HEAD, @9, @10 only; @10 preserved** |
| DEV project content after cleanup | **16/16 main files; no `Dashboard` file** |
| DEV workbook | **Not modified** — only `getDashboard`, `listTenants`, `listProperties` and other reads ran; no mutation RPC |
| Workbook backup | **Not required** — no mutation was performed |
| Original DEV deployment @10 | **Unchanged** |

### 4.7 I5-06 correction — focused live smoke on the final code commit

A temporary versioned DEV deployment was created from `b30215b` (the I5-06 correction commit), driven with the owner bearer token in headless Chrome, and removed afterwards. This was a focused re-check of the corrected presentation, not a repeat of the full 56-check INC-05 gate.

| Check | Result |
|---|---|
| Versioned deployment page and health | **PASS** — HTTP 200; DEV, dry run, live send/email/SMS disabled |
| November stored gate | **READY**, revision 91, unchanged before and after the dashboard calls |
| November displayed status | **REVIEW REQUIRED** — stored status READY, `review_required: true`, `ready: false` |
| November blocker detail | **HLD-001** for **T-012 (Jamie Trial)**, period scope `2026-11` |
| November excluded accounts | **T-012 / HLD-001** with the stored dispute reason |
| November exception queue | **7 items** — the hold, `MONTH_REVIEW_REQUIRED`, and five expiring leases |
| November rendered badge | **REVIEW REQUIRED · revision 91** in the amber warning style, never green |
| December displayed status | **READY**, revision 108, no blockers, green badge |
| December financial totals | **Unchanged** — total due 5,934,500 cents; rent charged 7,003,500; T-001 owes 40,000 rent + 5,000 fee |
| Stored reconciliation record | **Unchanged** — identical status, blockers and excluded accounts before and after; no mutation RPC was called |
| Cleanup | **PASS** — deployment deleted (HTTP 200); DEV content restored to 16/16 `main` files with no `Dashboard` file; deployments @HEAD, @9 and @10 remain |

**Result: 40 of 40 focused checks passed.** Sanitized evidence (no deployment URL, script ID, token or workbook ID) is stored outside Git at `~/.rent-lease-reminders-evidence/inc05-i5-06-20261122/`.

Section 4.3 above records the original `039f9e2` live run, where November still showed the stored READY badge. Under the final tree the November presentation is the REVIEW REQUIRED state described here; all financial values in sections 4.1 and 4.3 are unchanged.

## 5. November READY status with HLD-001 — investigation

The reported state is confirmed. It is a synthetic-fixture seeding artifact, not an application path that "allowed" READY while a hold was active.

### 5.1 Hold state and scope

| Field | Value |
|---|---|
| Hold | **HLD-001**, tenant **T-012** (Jamie Trial) |
| Active | **Yes** — `active=True`, `cleared_at` empty |
| Scope | **`2026-11`** — an exact period scope, `scope_kind: PERIOD` |
| Covers November | **Yes** — `holdCoversPeriod_` matches the period directly; no lease resolution needed |
| Created | **2026-11-12T10:00:00-05:00** |
| Reason | Payment dispute, November only |

### 5.2 Why the stored Reconciliation row says READY

| Field | Value |
|---|---|
| Stored November row | `status: READY`, `ledger_revision: 91` |
| Marked ready | **2026-11-20T18:00:00-05:00** |
| Invalidated at | **empty** |

The synthetic generator (`test-data/generate_synthetic_data.py`) seeds HLD-001 at lines 331–332 and then seeds a READY Reconciliation row for every month, unconditionally, at lines 336–343. It does not run the application's hold or mark-ready workflow. The hold therefore predates the seeded READY timestamp, producing a state the application itself would reject:

- `markPeriodReady_` calls `computeReconciliationBlockers_`; an active hold covering the period is an `ACTIVE_HOLD` blocker, so READY is refused (`src/services/Reconciliation.gs:144–155`, blockers computed at lines 86–108).
- `placeHold_` invalidates every affected period when a hold is placed (`src/services/Reconciliation.gs:306–311`), so a READY row would have become OPEN.
- `clearHold_` similarly invalidates affected periods.

This state is therefore reachable only by direct sheet seeding or manual sheet editing, not through the UI or any RPC.

### 5.3 What the dashboard returns for November

A read-only local run against the canonical synthetic fixture (`getDashboard_('2026-11', {today: '2026-11-22'})`) produced:

```text
readiness.status          READY (stored gate row)
readiness.stored_status   READY
readiness.display_status  REVIEW REQUIRED
readiness.review_required true                         readiness.ready    false
readiness.effective_ready false                        readiness.revision 91
readiness.blockers        [ACTIVE_HOLD — HLD-001 blocks 2026-11;
                           affected_tenants: T-012 (Jamie Trial)]
readiness.excluded_accounts [{tenant_id: T-012, hold_id: HLD-001, scope: 2026-11,
                              reason: "Payment dispute, November only"}]
holds                     [HLD-001 active, PERIOD scope 2026-11]
exceptions                ACTIVE_HOLD (HIGH) + MONTH_REVIEW_REQUIRED (HIGH)
                          + 5 × LEASE_EXPIRING (INFO)
kpis.readiness_status     REVIEW REQUIRED
kpis.readiness_stored_status READY
kpis.active_hold_count    1                            writes             0
```

The live UI evidence agrees: `ACTIVE HOLDS 1`, an amber `REVIEW REQUIRED · rev 91` badge, a readiness panel that explains the stale READY gate and names T-012, the hold table row `HLD-001 … 2026-11 period`, and 7 exception rows.

**Conclusion:** the dashboard reports both facts accurately and separately — `status` is the stored reconciliation gate, while `display_status`, `review_required`, `ready`, `blockers`, `affected_tenants`, `excluded_accounts`, the active-hold list and the HIGH exceptions come from the current assessment. The dashboard presents the period as REVIEW REQUIRED rather than green READY. No financial total changes: a hold excludes an account from readiness, not from balances, and the November totals in section 4.3 stand.

### 5.4 Resolution (I5-06)

I5-06 is fixed on the final tree:

- `src/services/Dashboard.gs` derives `display_status`, `review_required` and `effective_ready` from the stored gate plus `computeReconciliationBlockers_`, and enriches each blocker with the `affected_tenants` mapped from its existing payment, charge or hold ids.
- The header badge, the "Month readiness" card and the readiness panel now use the operational display status. A blocked stored-READY period is amber `REVIEW REQUIRED`; a blocker-free READY period stays green; an OPEN period stays neutral.
- The readiness panel states that the stored reconciliation status is READY, that current blockers invalidate operational readiness, and that the stored record has not been changed. Each blocker lists its affected tenants.
- A HIGH `MONTH_REVIEW_REQUIRED` exception joins the operator queue for a blocked stored-READY period.
- No workbook write, fee posting, hold change, invalidation, notification or new financial calculation was added. The stored Reconciliation row remains READY and is reported as such.

The focused live smoke in section 4.7 passed 40 of 40 checks, including the November HLD-001 scenario.

### 5.5 Historical totals and period isolation

- December totals match the independent oracle exactly (section 4.1).
- November totals are independently consistent and isolated (section 4.3); December prior-period debt (3,301,775 cents) equals November's total due, as expected when November closes into December.
- The fixture integrity suite still matches all **194** expected tenant-period balances, and no fixture file changed in this branch.

## 6. Security, fixture integrity and production safety

| Control | Result |
|---|---|
| Complete diff reviewed for unintended changes | **PASS** — only the INC-05 files listed in section 8.1 changed |
| Fixture changes | **NONE** — `test-data/` is identical to baseline `111d1e3` |
| Protected fixture integrity | **PASS** — `npm run validate:data` and `npm run security:scan` (94 files) |
| Credentials, tokens, secrets, workbook/script IDs or real contact data in the diff | **NONE found** |
| Owner gate | **`requireOwner_()`** in the public wrapper and service entry; request parameters confer no authority |
| Read-only guarantee | **One snapshot read; zero writes** asserted by tests and confirmed live |
| Dashboard mutation RPCs (append/update/lock/invalidate/hold/ready/payment/fee) | **NONE referenced** in `Dashboard.gs` or the dashboard UI script |
| External delivery (`MailApp`, `GmailApp`, `UrlFetchApp`, triggers) | **NONE referenced**; INC-06 not started |
| UI output escaping | **All dynamic values pass through `escapeHtml`** |
| Production configuration or deployment | **Unchanged** — no PROD deployment, no fee posting, email or SMS enablement |
| DEV workbook | **Untouched**; temporary deployment removed and DEV source restored |

## 7. Defects and observations

| ID | Severity | Status / observation |
|---|---|---|
| I5-01 | — | **None found.** No blocking or material dashboard defect was found in local or live verification. |
| I5-02 | Low | The dashboard intentionally shows the latest recorded `RunLog` row only; no scheduler exists until INC-06. The panel states this explicitly. |
| I5-03 | Low | Existing money formatting omits thousands separators (`$70035.00`), consistent with the rest of the application. Cosmetic only; not changed in this increment. |
| I5-04 | Low | A billable `ACTIVE`/`FUTURE` lease covering the selected period with no rent charge raises a `MISSING_RENT_CHARGE` exception. This is an operational prompt, not a ledger mutation. |
| I5-05 | Low | A current-period `OPENING_BALANCE` is excluded from total due to match `getOutstandingBalances`; the dashboard raises a data-quality warning so it is visible rather than silently dropped. |
| I5-06 | Low → **Fixed** | When a stored READY row coexists with an active blocker (possible only in seeded or hand-edited data), the dashboard now displays **REVIEW REQUIRED** instead of green READY, explains that the stored READY status is no longer operationally valid, and lists the blockers with their affected tenants. The stored Reconciliation row is unchanged. Verified locally and by the focused live smoke in section 4.7. |

INC-04 defects D2, D4 and D5 remain as recorded in `docs/INC-04-REPORT.md`; INC-05 did not alter them.

## 8. Version control and pull request

### 8.1 Change set

The branch contains only the INC-05 implementation, the I5-06 correction, tests and documentation:

- added by the initial INC-05 commit: `src/services/Dashboard.gs`, `tests/dashboard.test.mjs`, `docs/INC-05-PLAN.md`, `docs/INC-05-REPORT.md`;
- modified by the initial INC-05 commit: `README.md`, `docs/READINESS-CHECKLIST.md`, `eslint.config.mjs`, `package.json`, `src/Code.gs`, `src/services/LateFee.gs`, `src/services/Reconciliation.gs`, `src/ui/Index.html`, `tests/helpers/apps-script.mjs`, `tests/tooling.test.mjs`, `tests/ui.test.mjs`;
- modified by the I5-06 correction: `src/services/Dashboard.gs`, `src/ui/Index.html`, `tests/dashboard.test.mjs`, `tests/ui.test.mjs`.

No fixture, configuration-secret, deployment or unrelated file is included.

### 8.2 Commit and PR references

| Item | Value |
|---|---|
| Branch | `feature/` + `inc-05-dashboard` + `operator-review` |
| Baseline | accepted `main` commit `111d1e3` |
| Implementation commit | `039f9e2` — *Implement INC-05 dashboard and operator review* |
| I5-06 correction commit | `b30215b` — *Fix I5-06: show REVIEW REQUIRED for stale READY periods* |
| Pull request | **[#2](https://github.com/gkamga/rent-lease-reminders/pull/2)** — *INC-05: Owner dashboard and operator review screens* |
| PR target | `main` |
| Remote branch matches local | **Yes** — `8cfff30` verified before merge |
| Documentation finalization | The I5-06 documentation commit `8cfff30` was merged with the branch; this closure record is updated on `main` |
| Merge performed | **Yes** — merge commit `df5e9c8` (2026-11-22), merge-commit method matching PR #1 |
| Post-merge check on `main` | **PASS — exit 0, 322 Node + 15 Python tests, data validation and security scan** |

## 9. Outstanding prerequisites and gates

| Gate | Status |
|---|---|
| Owner approval to merge INC-05 | **Granted — PR #2 merged to `main` (merge commit `df5e9c8`)** |
| PRE-01 — actual source workbook sample | **Open.** Only synthetic data was used. |
| PRE-04 — production fee authorization | **Open.** Production fee posting remains disabled. |
| PRE-05 — formal reconciliation sign-off | **Open.** The workflow is implemented and verified in isolation. |
| D2 — no `$150` policy in DEV | **Open** from INC-04. |
| INC-06 scheduling and notifications | **Not started**, by restriction. |
| Production deployment, email, SMS, automatic fee posting | **Not enabled.** |

## 10. Merge-readiness recommendation

- **Local implementation gate: PASS.**
- **Live read-only DEV gate: PASS — 56 of 56 full checks on `039f9e2`, plus 40 of 40 focused I5-06 checks on `b30215b`.**
- **Current-tree re-check: PASS — 322 Node + 15 Python tests; 94-file security scan.**
- **Diff, security and fixture-integrity review: PASS.**
- **November READY/HLD-001 finding: explained and resolved — the synthetic seed inconsistency is still surfaced, and the dashboard now presents the period as REVIEW REQUIRED while preserving the stored READY row.**
- **I5-06: FIXED** — no green READY indicator while active blockers exist; blockers and affected tenants are shown; no workbook write or new financial logic.
- **INC-05 is technically accepted and merged to `main`** (merge commit `df5e9c8`, 2026-11-22). PRE-01, PRE-04, PRE-05 and D2 remain open owner decisions and are unchanged by this increment. INC-06 has not been started.
- **Post-merge verification: PASS** — `npm run check` on merged `main` exited 0 with all tests, data validation and security checks passing.

Stop here. Do not start INC-06, deploy to PROD, or enable fee posting, email, SMS or automatic messaging without explicit owner approval. PRE-01, PRE-04, PRE-05 and D2 remain open.
