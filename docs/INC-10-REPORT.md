# INC-10 Report — Simplified Late Fee Amount and Tenant/Total Rent (FR-02, FR-03)

**Status:** **ACCEPTED by the owner on 2026-12-01.** Merged to `main` as merge commit `2dda6f4` (PR #28). Implemented, locally validated, protected fixtures updated under the owner's 2026-12-01 authorization, with the 2026-12-01 final-acceptance corrections applied (§18). Focused independent financial-integrity review and verification: **PASS**, no remaining blocker/major findings. **Owner acceptance is complete: all nine manual acceptance checks passed (§23). Accepted engineering baseline: 810 Node + 15 Python = 825 passing tests. INC-11 is AUTHORIZED.** Not deployed to DEV or PROD; no live delivery.

**Branch:** `inc-10-financial-calculations` (base `main` @ `9813d81`).

---

## 1. Owner decisions recorded

| # | Decision | Applied |
|---|---|---|
| D1 | For the 51 existing synthetic leases, `tenant_rent_cents = rent_cents`. The existing `rent_cents` values are unchanged. The leases were verified as conventional/unsubsidized before applying. | Yes |
| D2 | Late-fee fixture values use **Option A**: `late_fee_cents = 0` for all 51 leases. No legacy policy (`FP-FIX50`, `FP-FIX75`, `FP-PCT5`) is mapped into the new per-lease amount. | Yes |
| D3 (prior) | Single fixed per-lease amount; existing/new leases default to zero; zero = no new fee; empty/negative invalid; no tri-state; no legacy-policy fallback; no percentage fees; automatic posting disabled. | Preserved |
| D4 (prior) | Protected-fixture changes require independent derivation and separate review before re-pinning; do not weaken fixture-integrity checks. | Satisfied |

## 2. Branch and commit

| Item | Value |
|---|---|
| Branch | `inc-10-financial-calculations` |
| Base | `main` @ `9813d81` |
| INC-09 acceptance docs commit | `5b58db0` |
| INC-10 implementation commit | `95173dd` |
| Completion commit | `a6eefc5` (fixtures, import gate, dashboard relocation, docs) |
| Final-acceptance correction commit | `914596a` |
| Merge commit (PR #28) | `2dda6f4` |

## 3. Changed-file inventory (this completion change)

| File | Change |
|---|---|
| `test-data/generate_synthetic_data.py` | Leases header gains `tenant_rent_cents`/`late_fee_cents`; each lease sets Tenant Rent = Total Rent and Late Fee Amount = 0; the oracle computes the overdue fee from the ledger-or-configured rule (no policy fallback) and the upcoming amount from Tenant Rent. |
| `test-data/csv/Leases.csv` | Protected fixture updated (see §5). |
| `test-data/csv/ExpectedNotifications.csv` | Protected oracle updated (see §5). |
| `test-data/fixture-integrity.json` | Re-pinned hashes for the two changed protected files only. |
| `test-data/DATA-DICTIONARY.md`, `test-data/README.md` | Document Tenant Rent, Total Rent and the Late Fee Amount; legacy policy link is historical only. |
| `src/ui/Index.html` | Outstanding-rent balance confirmation warning moved into the existing **Needs attention** section (rendered once with **Update balances**); the eight metric tiles include Total Monthly Rent and Monthly Tenant Rent; removed the now-unused `dashboard-note` styling. |
| `src/services/Import.gs` | Preview now validates the new lease amount columns (positive Total Rent; non-negative Tenant Rent ≤ Total Rent; non-negative Late Fee Amount; all within the ledger ceiling) and fails closed before the import is written; legacy rows without the new columns still get the documented defaults. |
| `tests/inc10.test.mjs` | Added focused coverage (see §6), including service-level deadline math, `saveLease_` rejection, and import rejection. |
| `tests/notifications.test.mjs` | Inline synthetic lease rows carry the new columns; upcoming/overdue cases updated to the approved Tenant Rent and configured-fee rules. |
| `tests/ui.test.mjs` | Dashboard tests updated to eight metrics and the relocated warning; removed-policy tests replaced with the approved per-lease Late Fee Amount behavior (coverage preserved, not deleted). |
| `tests/import.test.mjs`, `tests/schema.test.mjs`, `tests/storage.test.mjs` | Minimal import contexts also load `LedgerMath.gs`, which `Import.gs` now reuses for integer-cent validation. |
| `README.md`, `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md` | Status updated to branch implementation, pending review/merge. |
| `docs/INC-10-REPORT.md` | This report. |

The financial-history fixtures (`Charges`, `Payments`, `Allocations`, `ExpectedBalances`, `OutstandingRent`, `FeePolicies`, `Reconciliation`, `Holds`, `Templates`, `SendLog`, `RunLog`, `AuditLog`, `Settings`, `Tenants`, `Properties`, `Landlords`) are unchanged.

## 4. Implementation summary

- **FR-02:** one fixed `late_fee_cents` per lease (default `0`). `overdueFeeForLease_` authority order: a fee recorded for the lease + period (posted net of posted adjustments, or a waiver) wins; otherwise the configured amount applies; zero means no new fee; there is no legacy-policy fallback. `generateLateFeeCandidates_` uses the configured amount, skips zero configured fees, zero/unrecorded Tenant Rent, paid-by-deadline and any existing lease|period fee; candidates are `PROPOSED` only. `approveLateFee_` refuses when the configured amount is zero. The Settings policy panel and the lease-form policy selector are removed.
- **FR-03:** `rent_cents` is Total Rent; `tenant_rent_cents` is Tenant Rent (`0 <= tenant <= total`, total > 0, both ceiling-checked). Upcoming reminders use Tenant Rent (zero → `NO_TENANT_RENT`; unrecorded → `TENANT_RENT_UNKNOWN`; Charges never consulted). Overdue reminders use the landlord-verified snapshot plus the configured fee.
- **Migration/import:** additive, idempotent `migrateLeasesTabUnderLock_` (backfills `late_fee_cents='0'`, `tenant_rent_cents=''`; canonical order; unknown columns fail closed) and `backfillLeaseImportColumns_`. The import preview enforces the same amount rules as a save (positive Total Rent; `0 <= Tenant Rent <= Total`; non-negative fee; ledger ceiling) and rejects the whole import before any write, so an imported row can never inflate the upcoming demand or hide an invalid fee.
- **Dashboard:** active properties and vacant units exclude deactivated records; Total Monthly Rent and Monthly Tenant Rent use the same applicable-lease set as charge generation (no double-counting); an incomplete Tenant Rent total is shown as `—`, never a confirmed zero; the balance-freshness rule is unchanged.
- **Audit:** every lease save records actor, timestamp, operation, entity and previous/new monetary values; unchanged saves write nothing; failed saves write nothing; schema migration writes no landlord-change audit (system defaults are distinguishable); `AuditLog` remains append-only.

## 5. Protected fixture before-and-after

### 5.1 `Leases.csv`

- Header gains `tenant_rent_cents` (after `rent_cents`) and `late_fee_cents` (after `late_fee_policy_id`), matching `Schema.gs` canonical order.
- All 51 rows: `tenant_rent_cents = rent_cents`; `late_fee_cents = 0`.
- Every existing `rent_cents`, identifier, date, status, renewal status, supersession link and `late_fee_policy_id` is unchanged.

### 5.2 `ExpectedNotifications.csv`

- **300 → 300 rows.** Only 42 `amount_snapshot_cents` values changed: 21 tenants × EMAIL and SMS, all `OVERDUE_RENT` on `2026-12-06`, rent period `2026-12`.
- **No** `should_send`, `reason_code`, `event_key`, `rent_period_or_lease_end` or `lease_id` changed. All `UPCOMING_RENT` and `LEASE_RENEWAL` rows are byte-identical in their decisions and amounts.
- Each changed row is a positive-snapshot, active tenant whose lease has `late_fee_cents = 0` and **no** posted/waived fee charge. The old amount included a legacy percentage/fixed policy fee that INC-10 explicitly removes for new notifications; the new amount is the verified snapshot plus the configured fee (`0`).

| Tenant | Lease | Rent period | Channels | Old amount | New amount | Delta |
|---|---|---|---|---:|---:|---:|
| T-002 | L-002 | 2026-12 | EMAIL + SMS | 194250 | 185000 | -9250 |
| T-005 | L-005 | 2026-12 | EMAIL + SMS | 29850 | 24875 | -4975 |
| T-007 | L-007 | 2026-12 | EMAIL + SMS | 17500 | 10000 | -7500 |
| T-008 | L-008 | 2026-12 | EMAIL + SMS | 80925 | 74700 | -6225 |
| T-011 | L-011 | 2026-12 | EMAIL + SMS | 62775 | 55800 | -6975 |
| T-013 | L-013 | 2026-12 | EMAIL + SMS | 57300 | 49800 | -7500 |
| T-017 | L-017 | 2026-12 | EMAIL + SMS | 19750 | 10000 | -9750 |
| T-019 | L-019 | 2026-12 | EMAIL + SMS | 167500 | 160000 | -7500 |
| T-022 | L-022 | 2026-12 | EMAIL + SMS | 202500 | 195000 | -7500 |
| T-023 | L-023 | 2026-12 | EMAIL + SMS | 56025 | 49800 | -6225 |
| T-025 | L-025 | 2026-12 | EMAIL + SMS | 34375 | 26875 | -7500 |
| T-028 | L-028 | 2026-12 | EMAIL + SMS | 85200 | 77700 | -7500 |
| T-029 | L-029 | 2026-12 | EMAIL + SMS | 173250 | 165000 | -8250 |
| T-031 | L-031 | 2026-12 | EMAIL + SMS | 64500 | 57000 | -7500 |
| T-032 | L-032 | 2026-12 | EMAIL + SMS | 220500 | 210000 | -10500 |
| T-035 | L-035 | 2026-12 | EMAIL + SMS | 32250 | 26875 | -5375 |
| T-037 | L-037 | 2026-12 | EMAIL + SMS | 17500 | 10000 | -7500 |
| T-038 | L-038 | 2026-12 | EMAIL + SMS | 84175 | 77700 | -6475 |
| T-041 | L-041 | 2026-12 | EMAIL + SMS | 67500 | 60000 | -7500 |
| T-043 | L-043 | 2026-12 | EMAIL + SMS | 59300 | 51800 | -7500 |
| T-047 | L-047 | 2026-12 | EMAIL + SMS | 20500 | 10000 | -10500 |

The 12 tenants with posted/waived ledger fees — `T-001`, `T-003`, `T-009`, `T-012`, `T-015`, `T-018`, `T-021`, `T-027`, `T-033`, `T-039`, `T-042`, `T-045` — are unchanged, confirming historical incurred fees are preserved (including the waived fee for `T-009`).

### 5.3 `ExpectedRuns.csv`

Unchanged: `LEASE_RENEWAL` 3/3/2/5/95; `UPCOMING_RENT` 47/43/42/85/15; `OVERDUE_RENT` 32/28/29/57/43. Eligibility and channel decisions are unaffected by the fee-source change.

### 5.4 `fixture-integrity.json` and workbook

Only the `ExpectedNotifications.csv` and `Leases.csv` hashes were re-pinned. The committed `Rent_Lease_Synthetic_Data.xlsx` is a pre-Simplified-MVP-1.1 viewing convenience that is not canonical and is not read by any test (the CSVs are canonical, per `test-data/README.md`); it was left byte-identical, so its pinned hash is unchanged. No fixture-integrity check was weakened.

## 6. Independent oracle derivation

The new expectation was derived with a standalone script (not the application under test and not by copying the implementation) that parses the raw fixture CSVs and applies the PRD formulas directly:

- Upcoming amount = Tenant Rent.
- Overdue amount = verified outstanding snapshot + applicable fee, where the applicable fee is the recorded ledger fee/waiver if present, otherwise the configured `late_fee_cents` (0), with no policy fallback.
- Eligible/send decisions per channel from tenant/lease/channel/SendLog/hold rules.

Results:

- **300/300** recomputed channel decisions match the new `ExpectedNotifications.csv` exactly (0 mismatches).
- **3/3** aggregate run rows recomputed from the new decisions match `ExpectedRuns.csv` exactly.
- Before/after: 42 amount changes, all `OVERDUE_RENT`; 0 changes to `should_send`, `reason_code`, `event_key`, reference or `lease_id`; every changed tenant has no posted ledger fee and a zero configured fee; each new amount equals the verified snapshot; the 12 posted/waived-fee tenants are unchanged.
- Historical balances (`ExpectedBalances`, 194/194) and all financial-history files are unchanged.

## 7. Resolution of the 39 previously failing tests

All 39 were investigated; none was suppressed, skipped or removed.

| Cause | Count | Resolution |
|---|---:|---|
| Protected fixture: upcoming amount source and overdue fee source changed | 15 (`sms-dispatcher` 10, `sms-planner` 3, `email-overdue` 1, `email-dispatcher` 1) | Resolved by the authorized fixture update (§5); the tests now pass against the independently derived oracle. |
| Protected-fixture oracle/anchors in `notifications.test.mjs` | 4 | Same fixture update; 300/300 and 3/3 oracles pass. |
| Inline synthetic rows lacked the new columns / used the old fee and reason rules | 15 (`notifications.test.mjs`: 12 UP, 3 OV/TPL) | Inline rows now supply Tenant Rent and Late Fee Amount; assertions updated to the approved `NO_TENANT_RENT` / `TENANT_RENT_UNKNOWN` / `LATE_FEE_NOT_CONFIGURED` behavior. No assertion was weakened. |
| Stale UI tests encoding superseded requirements | 5 (`ui.test.mjs`) | 2 dashboard tests updated to the approved eight metrics and relocated warning; 3 removed-policy tests replaced with the approved per-lease Late Fee Amount flow and removal assertions. Coverage preserved and expanded. |

## 8. Test and validation results

- **Node:** 789 tests, **789 pass, 0 fail**.
- **Python:** 15 tests, **OK**.
- **Regression oracles:** 300/300 fixture channel decisions; 3/3 aggregate run rows; 194/194 financial balances.
- **Lint:** ESLint + Python AST check pass.
- **Data validation:** `validate:data` PASS.
- **Security scan:** PASS (155 files; protected fixtures unchanged after re-pinning).
- **Generator reproducibility:** isolated regeneration is byte-identical to the committed CSVs.

## 9. Migration verification

Focused tests confirm: a legacy Leases header migrates to canonical order; identifiers, Total Rent, dates, status and the historical policy link are preserved; `late_fee_cents` backfills to `0`; `tenant_rent_cents` backfills to empty (never inferred from Total Rent); a second migration is a no-op that writes nothing; an unexpected column fails closed.

## 10. Dashboard and landlord-facing UI evidence

- Eight metric tiles: Active properties, Active tenants, Total monthly rent, Monthly tenant rent, Total outstanding rent, Tenants with outstanding rent, Vacant units, Leases expiring within 2 months.
- Active properties and vacant units exclude deactivated records; the applicable-lease rent set is the same one used for charge generation (no double-counting).
- The balance-confirmation warning appears **once**, under **Needs attention**, with the **Update balances** action; it is no longer rendered on the metric cards; unknown balances show `—`, never a confirmed zero.
- The lease form carries Total Rent (cents), Tenant Rent (cents) and a single Late Fee Amount ($, default 0); the lease table shows Tenant Rent, Total Rent and Late Fee; there is no Government Rent field and no late-fee policy management in Settings.
- These are locally rendered synthetic-evidence checks only; no DEV deployment or cloud screenshot is claimed.

## 11. Audit coverage matrix

| Operation | Audit action | Previous/new values |
|---|---|---|
| Lease created | `LEASE_CREATED` | after snapshot |
| Lease updated — Total Rent / Tenant Rent / Late Fee | `LEASE_UPDATED` | plain-language `previous → new` in `reason` plus full before/after |
| Late-fee candidate generation / approval / waiver / adjustment | `LATE_FEE_*` | preserved |
| Outstanding rent saved/corrected | `OUTSTANDING_RENT_SAVED` | before/after |
| Unchanged save / failed save | none | no misleading entry |
| Schema migration defaults | none (system default, not a landlord change) | distinguishable from an entered change |

The dedicated Ledger UI remains INC-12 work; no separate audit system was added.

## 12. Independent review

The read-only `financial-integrity-reviewer` reviewed the final diff and returned **PASS — confirmed, no blocker or major findings**. It confirmed both previously reported major corrections (over-ceiling rejection; fully/partially-subsidized safety) and that the three prior minor dispositions remain appropriate. Three minor observations were handled:

| # | Observation | Disposition |
|---|---|---|
| 1 | The import preview validated required fields only, so an imported `tenant_rent_cents > rent_cents` (within the ceiling) could persist and inflate the upcoming demand; an over-ceiling or negative fee would be silently dropped on read. | **Fixed.** `Import.gs` now validates the new amount columns in the preview and fails closed before writing. Tests assert rejection for tenant > total, fractional/over-ceiling Tenant Rent, negative/over-ceiling fee, and invalid Total Rent, that a rejected import writes no row, that `fullImport_` rejects the same rows, and that legacy empty columns are accepted with defaults. |
| 2 | The partial/full/overpayment acceptance assertions were inline arithmetic rather than service calls. | **Addressed.** Added a service-level `computeUnpaidRentAtDeadline_` test (no/partial/full/overpayment and a post-deadline payment) and a `saveLease_` rejection test. |
| 3 | A partially subsidized lease's candidate `unpaid_rent_at_deadline_cents` reflects Total Rent, not the tenant share. | **Accepted as a documented informational caveat.** It does not change the fixed fee amount, the snapshot-based tenant notice, or auto-posting (disabled); no government/tenant allocation system was introduced, per the owner's instruction. |

The reviewer also confirmed: no financial-history file changed; 194/194 balances are unaffected; no live delivery, deployment, provider call, trigger, OAuth scope change or automatic fee posting was introduced; and the legacy policy RPCs remain owner-gated and inert for notification eligibility.

## 13. Remaining minor limitations

- Legacy fee-policy RPCs (`listFeePolicies`/`saveFeePolicy`) remain owner-gated and inert for notification eligibility; no new path reads `late_fee_policy_id`. The landlord-facing policy UI is removed. `leaseFeeVerification_` and `resolveLateFeeAmount_` are now unused.
- ~~Monthly rent totals may include an inactive tenant's or a deactivated property's lease.~~ **Resolved in the final-acceptance correction (§18.1).** Monthly rent totals now use only active tenants on active properties, exclude superseded/expired leases, and report ambiguous tenants instead of double-counting.
- ~~A partially subsidized lease's fee-candidate note shows the contractual unpaid amount (Total Rent).~~ **Resolved in the final-acceptance correction (§18.3).** A partial subsidy's fee candidate and notice no longer infer tenant debt from the total-rent ledger; a partial-subsidy fee applies only when the tenant's own share is provably unpaid and the fee is explicitly approved.
- Production tenant contribution amounts must be verified by the landlord; the synthetic baseline sets Tenant Rent equal to Total Rent and must not be read as a production assumption.

## 14. Confirmation — no unauthorized operations

No email or SMS send, provider call, deployment, `clasp push`/`deploy`/`run`, production RPC, workbook or Script Property modification, trigger installation, OAuth scope change, protected-fixture change outside the approved artifacts, or automatic fee posting occurred. Delivery remains `DISABLED` end-to-end. Local fake-runtime tests are not Google-hosted verification; no DEV deployment or cloud screenshot is claimed.

## 15. Manual DEV acceptance checklist (not executed)

1. Lease form: enter Total Rent, Tenant Rent and Late Fee Amount for a conventional, a partially subsidized and a fully subsidized tenant; confirm tenant ≤ total, total > 0, non-negative fee, over-ceiling rejected.
2. Leases table shows Tenant Rent, Total Rent and Late Fee; unrecorded Tenant Rent shows `—`.
3. Settings exposes no late-fee policy management; the single Late Fee Amount is on the lease.
4. Reminder preview: upcoming amount = Tenant Rent; zero Tenant Rent → no demand; overdue = verified snapshot + configured fee.
5. Dashboard: eight metrics; active properties/vacant units exclude deactivated; Total/Tenant monthly rent; balance warning once under Needs attention with Update balances.
6. Audit: a rent/late-fee change records previous → new; an unchanged save writes nothing.
7. Email and SMS remain `DISABLED`.

## 16. Deployment and rollback

See the owner-operated runbook in §19 and the rollback procedure in §20. Nothing in this report was deployed or executed against a Google workbook.

## 17. Recommended merge decision

The local gate is green, the 300/300, 3/3 and 194/194 oracles are preserved, and the focused independent financial-integrity review returned **PASS with no remaining blocker or major finding**. The first review pass identified one material gap — fully subsidized and unrecorded Tenant Rent could still auto-add the configured fee to an overdue notice — which was corrected in §18.3 and confirmed fixed by a verification pass. Merge only under the owner's conditional authorization; do not deploy, send, or start INC-11 without explicit owner approval.

## 18. Final-acceptance corrections (owner directive, 2026-12-01)

Narrow corrections requested after the completion report. No new financial model, no new management page, and no protected-fixture changes were introduced. The 300/300 channel decisions, 3/3 aggregate run rows and 194/194 balances remain unchanged.

### 18.1 Dashboard portfolio rent metrics

- `sumApplicableLeaseRent_` (`src/services/Dashboard.gs`) still starts from the charge-generation set (`eligibleLeasesForPeriod_`), then excludes leases whose tenant is inactive and leases on a deactivated property, reusing `normalizeActiveFlag_`/`propertyIsActive_`. A property absent from the list is treated as active, matching the vacancy count.
- Applicable leases are grouped by tenant. A tenant with more than one applicable lease is **not** double-counted or silently resolved: it is excluded and counted in `ambiguous_lease_count`.
- `primaryMetrics.ambiguous_lease_count` is returned; the UI shows `—` (never a confirmed total) for Total monthly rent and Monthly tenant rent when it is non-zero, and adds one **Resolve leases** notice under **Needs attention**.
- A lease whose Total Rent cannot be parsed is never counted as `$0`: it is excluded from the sum and reported in `primaryMetrics.total_rent_missing_count`; the UI then shows `—` for Total monthly rent with a review notice. Monthly tenant rent remains shown when only Total Rent is unreadable.
- Historical outstanding rent, fee obligations and all financial records are untouched; an inactive tenant's recorded outstanding balance still counts in the outstanding metric.

### 18.2 Tenant Rent / Total Rent through the tenant workflow

- The Tenants table now has exactly two rent columns: **Total Rent** and **Tenant Rent**, both read from the tenant's unique applicable lease.
- The existing tenant form can enter and modify both amounts. The server (`saveTenant_`) writes them to the applicable lease via `resolveApplicableLeaseForTenant_` (the same `eligibleLeasesForPeriod_` definition). The Tenants tab gains **no** rent columns; the Lease remains the only authoritative record.
- Missing or ambiguous applicable leases are refused with a clear message and no write. Invalid values (non-positive Total Rent, negative/fractional Tenant Rent, Tenant Rent > Total Rent, over the ledger ceiling) are rejected before any record is written, so a multi-record save never partially persists.
- A rent-only change updates the applicable lease's `updated_at` and records one `LEASE_UPDATED` entry; the Tenant `updated_at` is untouched. A tenant-only change updates the Tenant and leaves the lease untouched. An unchanged save (including equal rent) writes nothing and records no audit.
- Total Rent and Tenant Rent remain integer cents; the form submits strings in cents and the server re-validates.

### 18.3 Partially subsidized tenant safeguards

Owner scenario: Tenant Rent $450, Total Rent $1,800, payments $450, verified outstanding $1,350, configured fee $150. The system no longer infers a tenant fee from the total-rent outstanding amount:

- `leaseIsPartiallySubsidized_` (`src/services/LedgerMath.gs`) identifies `0 < Tenant Rent < Total Rent`.
- `generateLateFeeCandidates_` proposes a fee for a partial subsidy **only** when reconciled payments for the lease/period by the grace deadline are below the recorded Tenant Rent. Otherwise it excludes the lease with reason `TENANT_SHARE_UNVERIFIED`. The candidate's `unpaid_rent_at_deadline_cents` reports the provable tenant share, never the total-rent remainder. No government/tenant payment split was invented.
- `overdueFeeForLease_` (`src/services/OutstandingRent.gs`) applies the configured amount automatically **only** to a conventional lease (a recorded, positive Tenant Rent equal to Total Rent). A partial subsidy, a fully subsidized lease (Tenant Rent `0`), or an unrecorded Tenant Rent returns `authorized: false, requiresAuthorization: true`, so the overdue reminder is rent-only and adds the `LATE_FEE_REQUIRES_AUTHORIZATION` warning at preview and dispatch, which share this function. A `POSTED`/`WAIVED` fee recorded for that lease + period still wins.
- Positive fixed fees remain supported: a conventional lease still applies the configured amount automatically, and an approved partial-subsidy fee (generated only when the tenant share is provably unpaid) is included. Historical recorded fees are preserved; automatic posting remains disabled (`PROPOSED` until explicit owner approval).
- Email/SMS copy was not changed (protected fixture). The templates present the landlord-verified outstanding snapshot and the approved fee amount; the full total-rent remainder is not labelled as verified personal tenant debt.

### 18.4 Dependency advisory remediation

GitHub CI's `npm audit --audit-level=high` failed on a newly published advisory (GHSA-ghv9-86vm-4v8m, published 2026-12-01) in the transitive dev dependency `cross-spawn@7.0.6`. A compatible patched `7.1.2` exists (CommonJS, satisfies the consumers' `^7` ranges). `package-lock.json` was updated to `7.1.2`; no dependency was added and `package.json` is unchanged. `npm audit --audit-level=high` now reports 0 vulnerabilities. This is a security-gate remediation, not an INC-10 application behavior change.

### 18.5 Validation results after correction

- **Node:** 810 tests, 810 pass, 0 fail (789 baseline + 21 focused tests).
- **Python:** 15 tests, OK.
- **Oracles:** 300/300 channel decisions, 3/3 aggregate run rows, 194/194 balances.
- **Lint, `validate:data`, security scan:** PASS; protected fixtures unchanged.
- **`npm audit --audit-level=high`:** 0 vulnerabilities.
- A clean `npm ci --ignore-scripts` followed by `npm run check` passed.

### 18.6 Residual limitations (non-blocking)

- **Cross-tab write atomicity.** `saveTenant_` validates every amount and the lease before writing, but the Tenants and Leases sheet writes are two physical writes. A storage failure between them could leave the tenant change persisted without the rent change; the RPC surfaces the error and no success is claimed. Broader business-write/audit-write consistency remains assigned to INC-12 (owner-accepted limitation).
- **Candidate listing field.** `generateLateFeeCandidates_` reports a partial lease's `unpaid_rent_at_deadline_cents` as the provable tenant share, while the later `buildLateFeeCandidates_` listing re-derives the total unpaid for a stored charge. This field is informational only; it never sets a fee amount or a notification total.
- **Fractional input.** Both the lease form and the tenant form now reject fractional cents before submission rather than truncating them.

## 19. DEV deployment runbook (owner-operated, not executed)

> Replace `<DEV_SCRIPT_ID>`, `<DEV_DEPLOYMENT_ID>`, and `<VERSION>` with the values you read in steps 1–2. Do not commit real script IDs, deployment IDs, workbook IDs or URLs to this repository. The repository is disabled by default; this runbook does not enable live delivery.

Clasp version: **3.4.1** (`node_modules/.bin/clasp`). Commands below use the repository scripts and the exact clasp 3.4.1 syntax.

1. **Exact main commit.** After merging, run `git rev-parse HEAD` and `git log -1 --oneline`. Record the merge SHA. This is the source you deploy.
2. **DEV project and deployment.** Read the local, git-ignored `.clasp.dev.json` for `scriptId` (DEV script ID) and rootDir `src`. List deployments and versions:
   ```bash
   npm run clasp:dev -- list-deployments
   npm run clasp:dev -- list-versions
   ```
   Record the existing web-app deployment ID (the `/exec` deployment) and its current version, plus the immediately prior version for rollback. At the time this runbook was prepared the existing DEV deployment was at version **25** (INC-09 final correction), with rollback version **24** (INC-09 core usability). Re-read the IDs and versions from the commands; do not rely on this snapshot.
3. **Synthetic DEV workbook verification.** In the Apps Script editor as the owner, run `verifyTabs()`. Before migration, expect a Leases header mismatch (missing `tenant_rent_cents`/`late_fee_cents`) and no other canonical mismatch. Confirm the workbook contains synthetic data only.
4. **Private workbook backup.** Run `createBackup()` as the owner. Record the returned backup file ID and name in owner-controlled notes outside Git; run `verifyBackup(<fileId>)`.
5. **Disabled delivery and absent triggers.** Run `getHealth()` and confirm `deliveryMode`/`smsDeliveryMode` `DISABLED`, `emailEnabled=false`, `smsEnabled=false`, `liveSendEnabled=false`, `smsKillSwitch=true`. Open **Triggers** in the editor and confirm none are installed. Do not install any.
6. **Upload.** `npm run clasp:dev -- show-file-status` may list only `appsscript.json`, `.gs` and `.html` from `src`; no fixtures, tests, examples or credentials. Then `npm run clasp:dev -- push`.
7. **New immutable version.** `npm run clasp:dev -- create-version "INC-10 <merge-sha>"`. Record the returned **version number** (`<VERSION>`).
8. **Update the existing deployment.** Use the actual returned version number:
   ```bash
   npm run clasp:dev -- update-deployment <DEV_DEPLOYMENT_ID> --versionNumber <VERSION> --description "INC-10 <merge-sha>"
   ```
9. **Verify the deployment.** `npm run clasp:dev -- list-deployments` must show the existing deployment at `@<VERSION>` with the INC-10 description. Open its `/exec` URL as the owner and confirm **Execute as: Me**, **Who has access: Only myself**, and `getHealth()` reports `environment=DEV` with disabled delivery. The application version string is not bumped per increment (it remains `0.0.0-inc08`); identify the deployed code by the version number and description you recorded in steps 7–9. Never broaden access.
10. **Migration (existing workbook only).** There is no public migration RPC; the additive migration runs under the existing owner save path. **Fixture initialization is different:** `initializeTabs()` creates missing tabs from the schema for a new/empty workbook and must not be used to "migrate" an existing tab's header. To migrate an existing workbook:
    - In the DEV web app, open **Tenants & Properties → Leases**, open any existing lease, change nothing, and click **Save**. This invokes `saveLease_` → `migrateLeasesTabUnderLock_()` **before** validation/write; the lease is unchanged but the header is brought to canonical order.
    - The migration is additive and idempotent. Canonical Leases header:
      `lease_id, tenant_id, start_date, end_date, rent_cents, tenant_rent_cents, due_day, status, renewal_status, superseded_by_lease_id, late_fee_policy_id, late_fee_cents, updated_at`
    - Backfill expectations: `late_fee_cents = '0'`; `tenant_rent_cents = ''` (empty, **unrecorded**). Tenant Rent is **never** copied from Total Rent. All existing `rent_cents`, identifiers, dates, statuses, renewal/supersession links and policy links are preserved.
    - An unexpected Leases column fails closed; resolve it in the workbook before retrying.
11. **Post-migration verification.** Run `verifyTabs()` again; Leases must report no mismatch. Confirm row counts and every financial/audit tab (`Charges`, `Payments`, `Allocations`, `OutstandingRent`, `Reconciliation`, `Holds`, `AuditLog`, `SendLog`, `RunLog`) are unchanged versus the backup; Leases rows keep their IDs and amounts. Save the same lease again and confirm `unchanged: true` with no new `AuditLog` entry.
12. **Do not enter production rent amounts from this runbook.** Production Tenant Rent verification is an owner readiness prerequisite, not a migration step.

## 20. Rollback (owner-operated)

Do **not** assume the previous application version can safely write to the migrated workbook.

1. **Code rollback.** List versions, then move the existing deployment back:
   ```bash
   npm run clasp:dev -- list-versions
   npm run clasp:dev -- update-deployment <DEV_DEPLOYMENT_ID> --versionNumber 24 --description "Rollback to INC-09"
   ```
   (`create-deployment --deploymentId <DEV_DEPLOYMENT_ID> --versionNumber 24` is the clasp 3.4.1 alias.) Verify owner-only access again.
2. **Workbook compatibility.** Version 24 predates `tenant_rent_cents`/`late_fee_cents`. Reads are header-mapped and tolerate extra columns, but its lease writer expects the old canonical order. **Suspend all lease and tenant mutations immediately after rollback** and keep delivery `DISABLED` until backward compatibility is verified or a compatible build is deployed. Do not run imports, rent saves, fee approvals or migration helpers on the rolled-back version.
3. **Historical notification calculation differences.** Version 24 computed overdue fees from legacy policies and upcoming rent from a different source. Any preview or notice on the rolled-back version can differ from INC-10; delivery stays disabled, so no message is sent.
4. **Preserve post-migration changes and audit history.** Do not automatically restore the pre-migration backup: that would discard business changes made after migration and is not a rollback. If a workbook restore is ever unavoidable, take a fresh backup first, record the changes that would be lost, and reconcile them after restore. `AuditLog` is append-only and must not be rewritten.
5. **Exit criteria.** Re-enable mutations only after `verifyTabs()` is clean for the running version, a lease/tenant save round-trip preserves IDs and amounts, and delivery remains `DISABLED`.

## 21. Manual DEV acceptance checklist (owner, synthetic records only, not executed)

1. **Tenant Rent / Total Rent columns.** Tenants page shows exactly Total Rent and Tenant Rent, read from the applicable lease; unrecorded Tenant Rent shows `—`.
2. **Rent entry through the tenant workflow.** Edit a tenant; enter/modify both amounts; save; the lease updates and the Tenants page reflects it without opening the Leases page.
3. **Conventional / partially subsidized / fully subsidized.** Conventional: Tenant Rent = Total. Partial: e.g., 45000/180000. Fully subsidized: Tenant Rent = 0.
4. **Rent validation.** Tenant Rent > Total, negative, fractional, zero Total, and over-ceiling values are rejected with no partial write.
5. **Fixed Late Fee Amount.** One per-lease dollar amount defaults to 0.
6. **Default zero.** A new lease has Late Fee Amount 0 and proposes no fee.
7. **Settings.** No late-fee policy management remains in Settings.
8. **Upcoming preview amounts.** Upcoming rent = Tenant Rent; zero → no demand; unrecorded → flagged.
9. **Late-payment preview amounts.** Overdue = verified outstanding snapshot + approved fee only.
10. **Authorized applicable late fees.** A conventional lease applies its configured fee; a partial-subsidy fee is included only after explicit approval, and only when the tenant share is provably unpaid.
11. **Unsupported tenant fee assessments.** Partial subsidy with paid tenant share shows a rent-only reminder and a `LATE_FEE_REQUIRES_AUTHORIZATION` warning.
12. **Eight dashboard metrics.** Active properties, active tenants, total monthly rent, monthly tenant rent, total outstanding rent, tenants with outstanding rent, vacant units, leases expiring within 2 months.
13. **Accurate active-portfolio rent totals.** Inactive tenants and deactivated properties are excluded; superseded/expired leases are not counted; an ambiguous tenant or an unreadable Total Rent makes the total `—`.
14. **Balance warning under Needs attention.** The outstanding-balance update prompt appears once, under Needs attention, with **Update balances**.
15. **AuditLog capture.** Rent change records `LEASE_UPDATED` with previous → new; tenant change records `TENANT_UPDATED`; an unchanged save records nothing.
16. **Independent Last Updated.** Rent-only change bumps the lease timestamp only; tenant-only change bumps the tenant timestamp only.
17. **No-op save.** Saving with no changes writes nothing and records no audit.
18. **Email and SMS disabled.** `getHealth()` shows `DISABLED`; no trigger exists; no message is sent.

## 22. Post-merge record (2026-12-01)

- **PR #28 merged** into `main` with a normal merge commit (no squash/rebase/force-push): `2dda6f4` (`Merge pull request #28`, branch `inc-10-financial-calculations`). Head at merge: `914596a`.
- **Local `main` synchronized** with `origin/main` at `2dda6f4`; working tree clean.
- **`npm ci --ignore-scripts` + `npm run check` on merged `main`:** 810 Node tests (810 pass, 0 fail) and 15 Python tests (OK); `validate:data` PASS; security scan PASS (155 files; protected fixtures unchanged); `npm audit --audit-level=high` reports 0 vulnerabilities.
- **Oracles on merged `main`:** 300/300 fixture channel decisions, 3/3 aggregate run rows, 194/194 financial balances.
- **Post-merge GitHub CI:** Foundation validation run `46591220351` passed on `main` at `2dda6f4`.
- **Scope:** the merge adds the INC-10 implementation (`95173dd`), the completion change (`a6eefc5`), the final-acceptance correction (`914596a`) and the INC-09 authorization docs (`5b58db0`). Protected fixtures changed only in the authorized INC-10 artifacts; the correction commit changed none.
- **DEV manual acceptance was PENDING at merge. Nothing was deployed, no trigger installed, no Script Property changed, and no email/SMS sent.**

## 23. Owner acceptance (2026-12-01)

**INC-10 is formally ACCEPTED by the owner on December 1, 2026.** All nine manual acceptance checks passed:

1. Schema migration and historical record preservation.
2. Tenant Rent and Total Rent entry through the existing tenant management workflow.
3. Financial input validation.
4. Simplified fixed Late Fee Amount and removal of landlord-facing fee-policy management.
5. Upcoming rent reminder calculations.
6. Late-payment notification calculations and subsidized tenant safeguards.
7. Dashboard metrics and outstanding balance warning placement.
8. AuditLog capture and independent Last Updated behavior.
9. Delivery safety, including disabled email/SMS, absent triggers and disabled automatic fee posting.

| Item | Value |
|---|---|
| INC-10 status | **ACCEPTED** |
| Owner acceptance date | 2026-12-01 |
| Manual acceptance checks passed | 9 of 9 |
| PR | #28 |
| Merge commit | `2dda6f4` |
| Accepted engineering baseline | 810 Node + 15 Python = 825 passing tests |
| INC-11 status | **AUTHORIZED** |

The outstanding dashboard refinements assigned to INC-11 (three-calendar-month lease-expiration reporting, metric terminology, outstanding-rent zero-state reporting and balanced layout) do not block INC-10 acceptance. The approved deferred limitations recorded in §13 and §18.6 remain non-blocking. INC-11 is authorized; INC-12 and INC-13 remain unauthorized.
