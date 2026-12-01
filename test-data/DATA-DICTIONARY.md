# Synthetic Fixture — Data Dictionary and Contracts

This data structure follows the MVP architecture's canonical Google Sheet tab names. Each `.csv` corresponds to **one tab**; `_` in the filename substitutes for a space in the tab name. See `README.md` for timeline and import instructions.

## Canonical production-style tabs

| Tab / CSV filename | PK / key | Purpose | Cardinality |
|---|---|---|---:|
| `Landlords` | `landlord_id` | Fictional owner/admin contact and tenant-facing business identity | 1 |
| `Properties` | `property_id` | Fictional property labels, GA city/ZIP and unit grouping | 12 |
| `Tenants` | `tenant_id` | Tenant roster, city, contacts, active flag, unit occupancy, channel preferences and consent | 50 |
| `OutstandingRent` | `outstanding_id` | Accountant-confirmed latest unpaid rent per tenant + month, excluding late fees; `$0` means paid in full | 47 |
| `Leases` | `lease_id` | Current/historic/future terms, rent cents, due day, renewal state and successor link | 51 |
| `Charges` | `charge_id`, unique `unique_key` | Posted rent invoices, late fees, opening balances and signed credit adjustments | Variable (~210) |
| `Payments` | `payment_id` | Landlord-entered mock transactions, received date, reconciliation and reference | Variable (~184) |
| `Allocations` | `allocation_id` | Applied portions of payment to exact charge(s) | Variable (~184) |
| `FeePolicies` | `policy_id` | Three **testing-only** fixed/percentage fee examples | 3 |
| `Reconciliation` | `rent_period` | Period-level readiness and logical ledger revision | 4 |
| `Holds` | `hold_id` | Date/tenant-specific suppression events | 2 |
| `Templates` | `template_id` | Six approval-marked TEST notification templates (three types × two channels) | 6 |
| `SendLog` | `event_key` | Historical **mock** provider accept/fail/unknown scenarios | 6 |
| `RunLog` | `run_id` | Historical **mock** scheduled-run evidence | 3 |
| `AuditLog` | `audit_id` | Owner corrections, fee approvals, payment reconciliation events | Variable |
| `Settings` | `key` | Nonsecret configuration and **send-disabled safety flags** | 21 |
| `Unpaid Rent` | `tenant_id` + `rent_period` | Read-only, computed December 2026 snapshot intended to replace manual status flags | 47 |

## Nonproduction-only oracle tabs

| Tab | Key | Purpose |
|---|---|---|
| `ExpectedBalances` | (`tenant_id`, `rent_period`) | Deterministically computed expected ledger totals. Do not edit. |
| `ExpectedNotifications` | (`run_date`, `notice_type`, `tenant_id`, `channel`) | Expected eligible/suppressed channel decisions, reason codes, amount snapshots and event keys. |
| `ExpectedRuns` | (`run_date`, `notice_type`) | Aggregate expected eligible tenant counts and email/SMS sends. |

## Critical field definitions

| Table.field | Type / values | Meaning and invariant |
|---|---|---|
| `Tenants.tenant_id` | string `T-###` | Stable non-PII key; never derive from row index. |
| `Tenants.active` | boolean | Excludes expired historical tenants from automated notices. |
| `Tenants.email_allowed`, `sms_consent`, `sms_opt_out` | booleans | Evaluate **per channel**. Valid-looking phone alone is not sufficient for SMS. |
| `Tenants.phone_e164` | string | US reserved `+1 NPA 555 01xx` fictional number; may be intentionally blank. |
| `Tenants.occupancy` | `OCCUPIED`, `VACANT` | Unit-level occupancy. Vacant units are excluded from rent reminders and counted on the dashboard; blank defaults to `OCCUPIED`. |
| `OutstandingRent.amount_cents` | non-negative integer | Accountant-confirmed unpaid rent in integer US cents, **excluding late fees**. The latest `updated_at` row per tenant + `rent_period` wins; `0` means paid in full. |
| `Properties.address_1` | string | **Deliberately non-mailable placeholder**, not a real street location. |
| `Leases.rent_cents` | positive integer | **Total Rent** in integer US cents; e.g. `150000` = $1,500. |
| `Leases.tenant_rent_cents` | non-negative integer | **Tenant Rent** (the tenant's own share) in integer US cents, `0 <= tenant_rent <= rent_cents`. This synthetic baseline uses conventional, unsubsidized leases, so it equals `rent_cents`; `0` means fully subsidized and blank means unrecorded (never assumed equal to Total Rent). |
| `Leases.late_fee_cents` | non-negative integer | The single authoritative fixed **Late Fee Amount** in integer US cents; `0` means no new late fee applies. It is the only source for a new notification fee and has no legacy-policy fallback. |
| `Leases.late_fee_policy_id` | policy ID / blank | **Legacy** fee-policy link retained as historical evidence only. It does not authorize a new notification fee. |
| `Leases.start_date`, `end_date` | ISO date | Lease period endpoints inclusive. Dates are not exact timestamps. |
| `Leases.status` | `ACTIVE`, `EXPIRED`, `FUTURE` | Historical and signed future leases may coexist. |
| `Leases.renewal_status` | `PENDING`, `INTERESTED`, `RENEWED`, `DECLINED`, `SIGNED`, `NOT_APPLICABLE` | Keep distinct from lease lifecycle status. |
| `Leases.superseded_by_lease_id` | lease ID / blank | Signed successor suppresses a repeat renewal reminder. |
| `Charges.category` | `RENT`, `LATE_FEE`, `OPENING_BALANCE`, `ADJUSTMENT` | Signed `ADJUSTMENT` values are credits in this fixture. |
| `Charges.unique_key` | string | `lease_id|YYYY-MM|RENT` or `lease_id|YYYY-MM|policy_id|LATE_FEE` for unique recurring charges. |
| `Payments.status` | `RECONCILED` baseline | Only reconciled funds reduce authoritative balances. Overlay scenarios insert pending/unreconciled records. |
| `Payments.reverses_payment_id` | payment ID / blank | Reserved for audited reversal scenarios. No baseline reversal is fabricated. |
| `Allocations.amount_cents` | positive integer | `sum(allocations for payment) <= payment.amount_cents`; must match tenant of charge. |
| `FeePolicies.amount_or_rate` | decimal string | For `FIXED`, integer cents in a string (`5000`, `7500`); for `PERCENT`, fraction (`0.05`). Parse by type. |
| `FeePolicies.grace_rule` | string | **Illustrative**, requires owner approval/legal validation for real tenants. |
| `Reconciliation.status` | `READY` / `OPEN` | Period-wide gate; mutating that period invalidates readiness. |
| `Reconciliation.ledger_revision` | integer | Fixture's period mutation count. Implementation may use its own revision counter but must enforce consistency. |
| `Holds.rent_period_or_lease_id` | `YYYY-MM` or lease ID | Protects disputed cases. `active=true` suppresses that notice scope. |
| `Templates.body` | string with `{{placeholder}}` | Approved for **synthetic tests only**; no actual notices. |
| `SendLog.event_key` | string | Channel-level idempotency key; exactly one row per accepted/reserved key in baseline. |
| `SendLog.status` | `ACCEPTED`, `DELIVERED`, `FAILED`, `UNKNOWN_REVIEW`, ... | `ACCEPTED` is not proof of delivery; unknown outcomes must not auto-retry. |
| `ExpectedNotifications.reason_code` | enum-like string | Denial reason e.g. `PAID_CURRENT_RENT`, `INACTIVE`, `ALREADY_SUBMITTED`, or `SMS_NO_CONSENT_OPTOUT_OR_NUMBER`. |
| `Unpaid Rent.total_due_cents` | integer | Current unpaid rent + current unpaid fee + distinct prior balance. Do not conflate periods. |

## Key relationships

```text
Landlords 1 --- * Properties
Properties 1 --- * Tenants
Tenants   1 --- * Leases
Leases    1 --- * Charges
Tenants   1 --- * Payments
Payments  1 --- * Allocations * --- 1 Charges
FeePolicies 1 --- * Charges (for category LATE_FEE)
Tenants   1 --- * Holds
Leases    1 --- * SendLog (renewal) / Tenants 1 --- * SendLog (rent)
Reconciliation 1 --- * Charges/Payments for each rent_period, logically
```

## Date, type, and money handling

- Keep `YYYY-MM` period identifiers as literal **strings**, not dates.
- Prefer ISO `YYYY-MM-DD` for date-only fields; timestamps use UTC offset (`-05:00` or `-04:00`).
- Treat CSV booleans (`True`, `False`) as booleans at the application boundary. A literal nonempty string `"False"` is **not** truthy consent.
- Always store and compute money with **integer cents**. Calculate percent fees using decimal/integer rounding rather than JS binary floating point.
- `ExpectedBalances.older_balance_cents` is precomputed across prior periods; do not add prior balances a second time.
- In `Unpaid Rent`, `prior_balance_cents` includes past unpaid rent, past fees, and imported opening balances.
- Template values are inert strings; apply strict allowlisted interpolation and do not render HTML directly from user fields.
- IDs, unique keys, and mock provider IDs are fictional. They are not platform credentials or real messaging event IDs.

## Send-key patterns

```text
UPCOMING_RENT|T-001|2026-12|EMAIL
OVERDUE_RENT|T-001|2026-12|SMS
LEASE_RENEWAL|L-007|2027-01-20|SMS
```

## Source documents

- Existing `01-PRD.md`
- Existing `02-ARCHITECTURE.md`
- Existing `03-IMPLEMENTATION-PLAN.md`

This fixture adds a standalone `Landlords` and `Properties` catalog as a **test convenience**. The minimal MVP may still keep property labels inline in `Tenants`, as specified in the architecture. Do not require extra production tables merely because they appear in the synthetic data package.
