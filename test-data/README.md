# Rent & Lease Reminder Manager — Complete Synthetic Seed Data

**Fixture version:** 1.0  
**Generator seed:** `20261120` (deterministic)  
**Geography:** Georgia, USA (36 Warner Robins, 8 Atlanta, 6 Lithonia)  
**Scope:** 1 fictional landlord, 12 fictional properties, 50 fictional tenants (47 active, 3 inactive)  
**Test snapshot:** **December 6, 2026, at 8:30 AM America/New_York** (future-dated SIMULATION; not today's real-world ledger)  
**Target implementation:** Google Apps Script + Google Sheets + `MailApp` + Twilio; aligned to `01-PRD.md`, `02-ARCHITECTURE.md`, and `03-IMPLEMENTATION-PLAN.md`.

## Download and use

- `Rent_Lease_Synthetic_Data.xlsx` — convenient **all-tabs workbook** for viewing and importing into a dedicated, nonproduction Google Sheet. Starts with a `START_HERE` summary sheet.
- `csv/*.csv` — canonical, independently importable tables with exact tab names (`Unpaid_Rent.csv` corresponds to `Unpaid Rent`). CSV files are UTF-8 with BOM for spreadsheet compatibility.
- `TestScenarios.json` — scenario mutations and expected outcomes for 20 acceptance/edge cases. Scenario mutations are instructions for the test harness: **apply to a copy of the seed**, never the baseline or production data.
- `ExpectedBalances.csv` — cent-accurate expected balances from posted charges and reconciled payment allocations.
- `ExpectedNotifications.csv` — 300 channel-level decisions (50 tenants × 3 workflow examples × 2 channels), including eligible/ineligible reasons and idempotency keys.
- `ExpectedRuns.csv` — expected message volumes by workflow and test date.
- `manifest.json` — repeatable seed metadata and file row counts.
- `generate_synthetic_data.py` — reproducible generator. Requires Python standard library only.
- `validate_synthetic_data.py` — independent consistency and safety validator. Requires Python standard library only.
- `VALIDATION-RESULTS.json` — latest validator output.
- `DATA-DICTIONARY.md` — tab/field mapping and important invariants.

### Google Sheets import sequence

1. **Create a new, private TEST Google workbook. Do not modify the real landlord's existing Sheet.** Import the `.xlsx` or CSV files into the test workbook. Name the tabs exactly as described in `DATA-DICTIONARY.md`.
2. Treat `Landlords`, `Properties`, `Tenants`, `Leases`, `Charges`, `Payments`, `Allocations`, `FeePolicies`, `Reconciliation`, `Holds`, `OutstandingRent`, `Templates`, `SendLog`, `RunLog`, `AuditLog`, and `Settings` as canonical schema inputs.
3. Treat `Unpaid Rent` as a **derived, read-only projection**, recalculated by the application. `ExpectedBalances`, `ExpectedNotifications`, and `ExpectedRuns` are **test-oracle tabs**, not tables the production scheduler should mutate.
4. Ingest amounts as **integer cents**, e.g. `150000` = $1,500.00, never floating point dollar values. Parse dates as ISO `YYYY-MM-DD` and timestamps with explicit UTC offsets. `True`/`False` values in CSV are booleans, not the strings `"True"`/`"False"` in application logic.
5. Map `tenant_id`, `lease_id`, `charge_id`, and `payment_id` as **stable keys**; never use row number as identity.
6. From the repository root, run `python3 test-data/validate_synthetic_data.py` before importing; use the three `ExpectedRuns.csv` dates with an **injected/fake clock**, not the machine's wall clock.
7. Connect **mock** email and SMS adapters only. Leave `LIVE_SEND_ENABLED=false`, `EMAIL_ENABLED=false`, `SMS_ENABLED=false`, and `DRY_RUN_DEFAULT=true`. Verify logs/previews, **not network delivery**.
8. Verify imported workbook row counts, derived balances, month readiness, eligibility reasons and duplicate-event suppression against oracle files.

**Do not enable live sends after importing.** All addresses and identities are fabricated. The `.test` email domain is reserved and the numbers use the reserved US `555-01xx` fictitious-number block. There are **no Twilio credentials, actual Google accounts, real tenants, or real payment details** in the fixture.

## Baseline test dates and expected decisions

| Simulated run date | Workflow | Tenant recipients with ≥1 eligible channel | Eligible email sends | Eligible SMS sends | Total unique sends |
|---|---|---:|---:|---:|---:|
| **2026-11-20** | Lease renewal (lease ends January 20, 2027) | 3 | 3 | 2 | 5 |
| **2026-11-25** | Upcoming rent for December 2026 | 47 | 43 | 42 | 85 |
| **2026-12-06** | Confirmed outstanding-rent overdue (snapshot + authorized fee) | 32 | 28 | 29 | 57 |

These are **test oracle counts**, not promises of actual delivery. Duplicate/suppressed channels are intentionally excluded. Provider status samples in `SendLog.csv` are synthetic. This table describes the currently pinned two-month baseline; the INC-11 three-calendar-month regeneration is not applied until separately authorized (see `docs/INC-11-FIXTURE-IMPACT.md`).

## Important data cases

| Tenant | Scenario | What should happen |
|---|---|---|
| `T-001` | **$1,500 rent**, **$1,100 reconciled payment**, **$50 approved test fee** | December unpaid rent **$400**; fee **$50**; current balance **$450** |
| `T-003` | Two separate partial payments on one rent charge | Both payment entries persist; current rent outstanding is correctly calculated |
| `T-009` | December late fee waived through a separate negative adjustment | Fee balance becomes zero; the overdue notice adds no waived fee; waiver and original assessment remain auditable |
| `T-010` | Confirmed $0 outstanding rent for December | No December overdue rent notice |
| `T-016` | December rent prepaid in November; SMS opt-out | Can receive the default upcoming-rent **email**; no SMS; confirmed $0 overdue balance |
| `T-018` | Confirmed $0 December rent outstanding, legacy fee charge remains | Appears in balances; **no overdue notice** because the confirmed rent is paid in full |
| `T-026` | December rent prepaid, with prior October unpaid balance | December rent not falsely marked overdue; older balance remains separately visible |
| `T-007` | Same-day renewal SMS already accepted in historical `SendLog` | Do not resubmit SMS; eligible email may still be sent |
| `T-048`–`T-050` | Three historical/inactive tenants | Do not receive active-tenant messages |
| `T-015`, `T-019` | Missing/disabled email | Suppress email but consider eligible SMS independently |
| `T-016`, `T-044` | SMS opt-out / missing SMS phone | Suppress SMS; consider email independently |

The seed includes a **signed replacement lease** for `T-006` (`L-051`) to exercise renewal suppression, 3 illustrative late-fee policies, 2 sample holds, 6 approved-for-test-only message templates, and 6 historical mock send events (accepted, delivered, failed, and unknown).

## Accounting and timing rules

- **Tenant Rent vs Total Rent.** `Leases.rent_cents` is Total Rent; `Leases.tenant_rent_cents` is the tenant's own share. Every lease in this baseline is conventional and unsubsidized, so Tenant Rent equals Total Rent. The upcoming-rent reminder amount is Tenant Rent; a zero Tenant Rent produces no payment demand and a blank Tenant Rent suppresses the reminder for landlord verification. A synthetic scenario that models a subsidized tenant must set `tenant_rent_cents` below `rent_cents`; never infer it from Total Rent.
- **Late Fee Amount.** `Leases.late_fee_cents` is the single fixed per-lease amount used for new notifications (`0` = no new fee; no policy fallback). The baseline sets it to `0`. Any posted `LATE_FEE` charge already recorded for a lease/period remains authoritative as an incurred historical fee.
- Unpaid current-period rent = sum(current-period `RENT` charges) − valid allocations to those charges.
- Unpaid current-period late fees = posted `LATE_FEE` charges − valid fee allocations + posted signed `ADJUSTMENT` credits, floored at zero.
- Prior balance is calculated from earlier periods and shown **separately** from current rent in tenant statements. Do not use the aggregate `total_due_cents` as if it represented only current-month rent.
- The December overdue amount comes from each tenant's latest `OutstandingRent` row (`amount_cents`, excluding late fees) plus the lease's authorized fee, computed at preview time and never posted. A missing or out-of-period (stale) row produces no overdue notice, never a guessed balance.
- Reconciliation for `2026-12` is intentionally marked `READY` at 08:00 on **December 6, 2026**, after the test charges/payments/fees, to permit deterministic 09:00 overdue-preview testing. Readiness remains a ledger/audit state; under Simplified MVP 1.1 an ordinary overdue notice is driven by the confirmed snapshot rather than the reconciliation gate.
- The initial reminder runs on the **last day of the month minus 5 calendar days**. The overdue preview runs on the **6th**. Renewal runs **3 calendar months before lease end**, clamping end-of-month dates.
- Note: Lease-end dates can produce renewal notices in months with fewer days. Do not implement this as `end_date - 60 days` or `end_date - 90 days`.
- A `SendLog` row with `ACCEPTED`, `DELIVERED`, `UNKNOWN_REVIEW`, `SUBMITTING`, or `RESERVED` blocks unattended resubmission for its exact event key. `FAILED` requires operator-controlled retry; no automatic blind retry.
- All late-fee rules are **illustrative contractual placeholders and not statements of Georgia legal limits**. Production use requires landlord approval, lease verification, and legal compliance review.

## Reproducing / validating

```bash
# From repository root; validation does not rewrite baseline evidence.
python3 test-data/validate_synthetic_data.py
# Generate and validate an isolated copy:
python3 test-data/generate_synthetic_data.py --output-dir /tmp/rent-lease-fixture
python3 test-data/validate_synthetic_data.py --data-dir /tmp/rent-lease-fixture
# Optional report:
python3 test-data/validate_synthetic_data.py --report /tmp/rent-lease-validation.json
```

Without `--output-dir`, `generate_synthetic_data.py` rewrites the CSV/JSON baseline next to the script and creates `csv/` if needed. It **does not rebuild the Excel workbook**. The committed `Rent_Lease_Synthetic_Data.xlsx` predates Simplified MVP 1.1 and therefore lacks the `OutstandingRent` tab and `Tenants.occupancy` column; the CSVs are canonical and complete. Both tools work independently of the working directory; the validator reads colocated `csv/` by default and writes a report only with `--report`. The distributed manifest retains its original bare CSV names; resolve those under `csv/`. Newly generated manifests use explicit `csv/` paths. For reproducible builds, treat the CSVs as canonical. `npm run check` runs validation and compares isolated regeneration with the pinned original files; it never regenerates the baseline. All 20 scenario mutations remain later-increment work.

## Safety and isolation

- Never import these fixtures into the production landlord workbook.
- Never turn on live SMS/email while using these data.
- Never replace fictitious contacts with real contacts for initial test runs.
- Run every scenario on a copy with mocked providers and an injected date/time.
- The fixture depicts potential debt, not verified payments or enforceable obligations.
