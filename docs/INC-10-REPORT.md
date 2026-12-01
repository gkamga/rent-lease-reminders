# INC-10 Report — Simplified Late Fee Amount and Tenant/Total Rent (FR-02, FR-03)

**Status:** Implemented and locally validated, **blocked at the protected-fixture gate** (separate owner authorization required before the synthetic oracle can be regenerated). INC-09 is ACCEPTED; INC-10 is AUTHORIZED (owner authorization 2026-11-30).

**Branch:** `inc-10-financial-calculations` (base `main` @ `9813d81`).

---

## 1. INC-09 acceptance documentation

Recorded and committed (`5b58db0`): INC-09 status **ACCEPTED** (2026-11-30, all seven manual-acceptance checks passed, PR #26 + PR #27 merged, baseline 762 Node + 15 Python = 777 passing). `docs/INC-09-REPORT.md`, `docs/PRE-PRODUCTION-ENHANCEMENTS-PLAN.md`, `docs/READINESS-CHECKLIST.md` and `README.md` updated; the pre-existing INC-10 clarifications in the plan document were preserved.

## 2. Branch and commit

| Item | Value |
|---|---|
| Branch | `inc-10-financial-calculations` |
| Base | `main` @ `9813d81` |
| Docs commit | `5b58db0` — INC-09 acceptance + INC-10 authorization |
| Implementation commit | see the commit containing this report |

## 3. Changed-file inventory

| File | Change |
|---|---|
| `src/services/Schema.gs` | `SCHEMA_VERSION_` → `1.2`; `Leases` gains `tenant_rent_cents`, `late_fee_cents`. |
| `src/services/LedgerMath.gs` | `leaseLateFeeAmountCents_` (missing/empty/malformed → 0). |
| `src/services/Validation.gs` | `validateLeaseData_` requires `tenant_rent_cents`/`late_fee_cents`; `rent_cents > 0`; `0 ≤ tenant_rent_cents ≤ rent_cents`; `late_fee_cents ≥ 0`; all within `LEDGER_MAX_AMOUNT_CENTS_`. |
| `src/services/OutstandingRent.gs` | `overdueFeeForLease_(lease, charges, period)` — ledger fee first, then configured `late_fee_cents`; no policy fallback. |
| `src/services/LateFee.gs` | `generateLateFeeCandidates_`/`approveLateFee_` use `leaseLateFeeAmountCents_`; `existingFeeByLeasePeriod` duplicate guard; skip zero/unrecorded `tenant_rent_cents`. |
| `src/notifications/Eligibility.gs` | Upcoming reads `tenant_rent_cents` (`NO_TENANT_RENT`, `TENANT_RENT_UNKNOWN`); overdue uses new `overdueFeeForLease_`. |
| `src/services/TenantLease.gs` | `migrateLeasesTabUnderLock_`/`leaseColumnDefault_`; `saveLease_` preserves `late_fee_policy_id`; `leaseBusinessSignature_`; `listLeases_`/`getLease_` return new fields; `leaseMoneyChangeSummary_` audit. |
| `src/services/Dashboard.gs` | `active_properties` (deactivated excluded); `total_monthly_rent_cents`/`monthly_tenant_rent_cents` via `sumApplicableLeaseRent_`; `countVacantUnits_` excludes deactivated properties. |
| `src/services/Import.gs` | `backfillLeaseImportColumns_`. |
| `src/ui/Index.html` | Lease form: Total Rent + Tenant Rent (cents) + Late Fee Amount ($); lease table/detail show both rents + late fee; Settings late-fee policy panel removed; dashboard labels/metrics. |
| `eslint.config.mjs` | New global inventory entries. |
| `tests/inc10.test.mjs` | 16 focused INC-10 tests (synthetic, no protected fixtures). |
| `tests/{late-fee,tenants,outstanding-rent,dashboard,rent-ledger,schema}.test.mjs` | Updated inline-data tests to the new model. |

## 4. Implemented functional requirements

- **FR-02:** single fixed `late_fee_cents` per lease, default `0`; `0` = no new fee; no legacy-policy fallback for new notifications; per-lease independence; historical ledger fees preserved.
- **FR-03:** `rent_cents` = Total Rent, `tenant_rent_cents` = Tenant Rent; validation (`total > 0`, `0 ≤ tenant ≤ total`); upcoming = Tenant Rent with zero/unrecorded suppression; overdue = snapshot + configured fee.
- **Dashboard:** Active properties, vacant units and rent totals exclude deactivated records; Total/Tenant monthly rent metrics.
- **Audit:** rent/tenant-rent/late-fee changes recorded with previous/new values; unchanged saves write nothing; failed saves write nothing.

## 5. Synthetic UI evidence

`tests/ui.test.mjs` and `tests/dashboard.test.mjs` were updated; the lease form/table render the two rent columns and the Late Fee Amount field; the Settings late-fee policy panel is removed. (No DEV deployment occurred, so no cloud screenshot is claimed.)

## 6. Schema changes and migration results

Additive only. `migrateLeasesTabUnderLock_` backfills `late_fee_cents='0'` and `tenant_rent_cents=''` (never assumed equal to Total Rent); idempotent, fail-closed on unknown columns; canonical column order preserved. `backfillLeaseImportColumns_` applies the same defaults on import.

## 7. Financial calculation evidence

- Upcoming amount = Tenant Rent; zero → `NO_TENANT_RENT`; unrecorded → `TENANT_RENT_UNKNOWN`.
- Overdue amount = landlord snapshot + configured `late_fee_cents`; a recorded posted/waived ledger fee stays authoritative over the configured amount.
- All money is integer cents via `parsePositiveCents_`/`parseNonNegativeCents_` (ceiling `LEDGER_MAX_AMOUNT_CENTS_`).

## 8. Notification acceptance example results

The seven §7 acceptance rows are asserted exactly in `tests/inc10.test.mjs` (upcoming = Tenant Rent; late = `max(0, Total − Payments) + fee`; paid-in-full → no late notice; fully subsidized → no payment demand and no late notice). All pass.

## 9. Dashboard metric verification

`active_properties` excludes deactivated records; `countVacantUnits_` excludes deactivated properties; `total_monthly_rent_cents`/`monthly_tenant_rent_cents` use the applicable-lease set; `tenant_rent_missing_count` prevents presenting an incomplete Tenant Rent total as confirmed.

## 10. Audit coverage matrix

| Operation | `action` | Status |
|---|---|---|
| Lease created/updated (incl. Total Rent, Tenant Rent, Late Fee changes) | `LEASE_CREATED`/`LEASE_UPDATED` with plain-language prev/new in `reason` | Updated |
| Late-fee candidate generation/approval/waiver/adjustment | `LATE_FEE_*` | Preserved |
| Outstanding rent saved | `OUTSTANDING_RENT_SAVED` | Preserved |
| Unchanged save / failed save | none | Preserved (no misleading entries) |

## 11. Automated test results

- **Node:** 778 tests — **739 pass, 39 fail**. The 39 failures are **strictly fixture-gated** (they load the protected `Leases.csv`/`ExpectedNotifications.csv`), in: `notifications.test.mjs` (19), `sms-dispatcher.test.mjs` (10), `ui.test.mjs` (5), `sms-planner.test.mjs` (3), `email-overdue.test.mjs` (1), `email-dispatcher.test.mjs` (1).
- **Python:** 15 tests pass.
- **Regression oracles:** 194/194 balances and the non-fixture Node suites pass; `validate:data` PASS (unchanged fixtures); security scan PASS (154 files, protected fixtures unchanged). The 300/300 channel-decision and 3/3 aggregate-run oracles are part of the 39 fixture-gated failures and require the fixture regeneration below.

## 12. Protected fixture impact assessment

**Affected fixtures:** `test-data/csv/Leases.csv`, `test-data/csv/ExpectedNotifications.csv`, `test-data/csv/ExpectedRuns.csv`, `test-data/fixture-integrity.json`, `test-data/Rent_Lease_Synthetic_Data.xlsx`, `test-data/generate_synthetic_data.py`, `test-data/manifest.json`, `test-data/DATA-DICTIONARY.md`.

**Why they change:** (a) upcoming reminders now read `tenant_rent_cents`, which the fixture does not carry, so every `UPCOMING_RENT` decision resolves `TENANT_RENT_UNKNOWN` instead of `ELIGIBLE`; (b) overdue fees now read `late_fee_cents` (default 0), so the legacy policy fee is dropped.

**Two decision points (owner authorization required):**

1. **`tenant_rent_cents`.** Recommended: set `= rent_cents` for the 51 synthetic leases (all conventional), which preserves the 300/300 UPCOMING_RENT amounts (85 sendable) exactly. Alternative (leave unrecorded) suppresses all upcoming reminders and rewrites the UPCOMING oracle.
2. **`late_fee_cents`.** Option A (faithful "existing leases initialize to zero"): set `0` for all, dropping the fee component from every OVERDUE amount. Option B (equivalent fixed): `FP-FIX50`→`5000` (18 leases), `FP-FIX75`→`7500` (16 leases), `FP-PCT5`→`0` (17 leases, percentage has no fixed equivalent), preserving 34 leases and changing only the 17 percentage leases.

The expected results must be derived independently (not from the implementation under test) and reviewed before the baseline is repinned. **No fixture file has been modified in this branch.**

## 13. Independent reviewer verdict

The read-only `financial-integrity-reviewer` returned **BLOCK** with three major and three minor findings. Disposition:

| # | Finding | Disposition |
|---|---|---|
| 1 | Fixture oracle broken (300/300) | **Fixture gate** (§12) — not a code defect; requires the separate authorization above. |
| 2 | `late_fee_cents` not ceiling-checked; over-cap silently coerced to "no fee" | **Fixed** — `validateLeaseData_` now enforces `LEDGER_MAX_AMOUNT_CENTS_` via `parsePositiveCents_`/`parseNonNegativeCents_`; test added. |
| 3 | Fee proposed for a fully-subsidized (government-only) lease | **Fixed** — `generateLateFeeCandidates_` skips leases with `tenant_rent_cents` zero or unrecorded (`NO_TENANT_RENT`); test added. |
| 4 | Legacy policy RPCs (`listFeePolicies`/`saveFeePolicy`) still exposed | Accepted as legacy infrastructure (not destructively removed per D3); inert for notification eligibility — no path reads `late_fee_policy_id`. |
| 5 | `lateFeeLedgerNet_` could sum a legacy + new fee if both POSTED | Pre-existing historical edge case; the new `existingFeeByLeasePeriod` guard prevents it going forward. |
| 6 | Rent totals may include leases on deactivated properties | Accepted as an unstated, minor interaction; not addressed to avoid inventing a new rule without approval. |

## 14. Security scan

`python3 scripts/security_scan.py` PASS (154 files; protected fixtures unchanged). No OAuth scope, live path, provider call, deployment, trigger, or secret was touched.

## 15. Remaining risks / blockers

- **Blocker:** protected-fixture regeneration (12.1–12.2) requires separate owner authorization.
- **Residual:** legacy fee-policy RPCs remain reachable (owner-gated, inert); `lateFeeLedgerNet_` historical coexistence edge case; rent totals and deactivated-property interaction (minor).

## 16. Manual DEV acceptance checklist

1. Lease form: enter Total Rent + Tenant Rent + Late Fee Amount ($) for a conventional, a partially subsidized, and a fully subsidized tenant; confirm validation (tenant ≤ total; total > 0; non-negative late fee; over-ceiling rejected).
2. Leases table shows Tenant Rent / Total Rent / Late Fee columns; unrecorded Tenant Rent shows `—`.
3. Settings → Late fees no longer offers policy management; only a pointer to the per-lease field.
4. Reminders preview: upcoming amount = Tenant Rent; zero Tenant Rent → no demand; overdue = outstanding + configured fee.
5. Dashboard: Active properties (deactivated excluded), vacant units exclude deactivated, Total/Tenant monthly rent.
6. Audit: a rent or late-fee change records previous→new; an unchanged save writes nothing.
7. Email/SMS remain disabled.

## 17. Proposed deployment and rollback (not executed)

Deploy only with separate authorization: `npm run check` (after fixture regeneration), `createBackup`, `clasp push` + new version as the owner (execute-as owner, access only myself). Rollback: redeploy the prior version; the additive `Leases` columns are harmless if unused; `AuditLog` is append-only.

## 18. Recommended merge decision

**Do not merge until the fixture regeneration (§12) is authorized and applied**, after which `npm run check` must be green. No live delivery, deployment, trigger installation, scope addition, or fee auto-posting was performed or is authorized by this work.

## 19. Confirmation — no unauthorized operations

No email/SMS send, provider call, deployment, `clasp push`/`deploy`/`run`, production RPC, workbook/Script Property modification, trigger installation, OAuth scope change, or protected-fixture modification occurred. Delivery remains `DISABLED` end-to-end. Local fake-runtime tests are not Google-hosted verification.
