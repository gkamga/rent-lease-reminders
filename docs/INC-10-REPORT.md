# INC-10 Report — Simplified Late Fee Amount and Tenant/Total Rent (FR-02, FR-03)

**Status:** Implemented, locally validated, protected fixtures updated under the owner's 2026-12-01 authorization, and independently reviewed (**PASS**, no blocker/major findings). Pending owner merge. **Not merged and not deployed.** INC-09 is ACCEPTED; INC-10 is AUTHORIZED (owner authorization 2026-11-30; protected-fixture decisions approved 2026-12-01).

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
| Completion commit | the commit that adds this report (fixtures, tests, dashboard relocation, docs) |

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
- Monthly rent totals use the applicable active-lease set and may include a lease belonging to an inactive tenant or a deactivated property in inconsistent imported data. Per the owner instruction not to invent a new rule, the INC-10 metric-consistency fix was scoped to Total Properties and Vacant Units (both fixed); this remains a documented minor limitation.
- A partially subsidized lease's fee-candidate note shows the contractual unpaid amount (Total Rent); this is informational and does not alter the fixed fee, the tenant-facing snapshot notice or auto-posting.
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

## 16. Proposed deployment and rollback (not executed)

Deploy only with separate authorization: `npm run check`, `createBackup`, `clasp push` and a new version as the owner (execute as owner, access only myself). Rollback: redeploy the prior version; the additive Leases columns are harmless if unused; `AuditLog` is append-only; the notification amount reverts to the prior source.

## 17. Recommended merge decision

Ready for owner review: the local gate is green and the independent reviewer returned PASS with no blocker or major findings. Do not merge, deploy, or start INC-11 without explicit owner approval.
