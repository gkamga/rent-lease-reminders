# PRE-01 Data-Mapping Requirements

**Status:** BLOCKED — awaiting the owner's redacted source sample · **Recorded:** 2026-12-03
**Scope:** production migration planning only. This document authorizes no migration, import into a production workbook, deployment or data change.

PRE-01 requires a redacted copy of the landlord's current spreadsheet with its columns and example rows. The original source remains unavailable, so production mapping is not claimed. This document defines exactly what the owner must supply, where each value must land, how it is validated and which decisions the owner must make. Canonical fields come from schema 1.3 (`src/services/Schema.gs`); semantics come from `test-data/DATA-DICTIONARY.md` and `docs/01-PRD.md`.

---

## 1. Intake rules

- Provide a **redacted** sample only. Replace names, street addresses, emails and phone numbers; keep structure, types, formats and row counts representative.
- Do not copy real records, workbook IDs, exports or backups into this repository. Keep them in an owner-controlled location outside the checkout.
- Examples in this document use synthetic values (`.test`/`.invalid`/`.example` domains, `555-01xx` numbers).
- A redacted sample is evidence for mapping, not authority to contact anyone and not consent.
- The sample must include the header row, one or more example rows per tab, the tabs a human currently edits, any formula/computed tabs and any manual status flags.

## 2. Required source information

### 2.1 Workbook level

| Item | Required detail |
|---|---|
| Source identity | Workbook name/location category, owner, who can edit, retention expectation. Do **not** include the real ID in the repository. |
| Tab inventory | Every tab name, purpose, row/column count, whether it is edited by hand, computed, hidden, protected or archived. |
| Header layout | Header row number per tab, merged cells, multi-row headers, blank spacer columns, named ranges. |
| Formulas | Which columns are formulas rather than entered values; what they compute; whether the owner treats the displayed value or a stored value as authoritative. |
| History | Which tabs hold current data, which hold history, which are obsolete; any tab that must never be migrated. |
| Cadence | How and when the owner updates unpaid rent, payments and lease terms. |

### 2.2 Tab and column level

For each tab the owner wants migrated, supply a row in the mapping worksheet (§5) with:

- Source tab and exact header text.
- Example values (redacted) and their observed format.
- Inferred type: text, integer cents, decimal, ISO date, date-only, timestamp, boolean, period `YYYY-MM`.
- Blank/zero/negative policy: what blank means, what `0` means, whether negatives are credits.
- Null rate and known duplicates.
- Target canonical tab and field, or an explicit `not migrated` decision.
- Transformation, if any, and its validation.

### 2.3 Identity and relationships

| Item | Required detail |
|---|---|
| Tenant identity | How a tenant is identified today; whether the identifier is stable across months; duplicates and renames. |
| Lease identity | How a lease is distinguished from a tenant and from a renewal/successor. |
| Property/unit | How property and unit are identified; whether a unit is part of the address or a separate column. |
| Referential keys | Source keys for tenant→property, lease→tenant, charge→lease/tenant, payment→tenant, allocation→payment/charge, hold→tenant. |
| ID policy | Whether existing identifiers are reused or new opaque IDs are assigned. Row position is never identity. |

### 2.4 Money and periods

| Item | Required detail |
|---|---|
| Rent meaning | Which column is **Total Rent**, which is the **Tenant Rent** (tenant share), and which, if any, is a subsidy or housing-authority portion. |
| Rent units | Dollars or cents; decimal precision; whether strings contain symbols or separators. |
| Due day | The contractual due day and how it is represented. |
| Grace and fees | Grace period, late-fee amount, when a fee becomes eligible, and whether any source column is a fee. |
| Period key | How a month is identified; whether it is a date, text or formula. |
| Outstanding rent | Whether the source stores current-month unpaid rent, a running balance, both, or a different period; the as-of date; whether late fees are included. |
| Historical ledger | Whether the source has charges, payments, allocations, reversals or opening balances, and whether the owner wants them migrated (§7 decision 4). |

### 2.5 Contact and consent

| Item | Required detail |
|---|---|
| Email | Where the address is stored, whether it is the tenant's own, and whether email contact is allowed. |
| Phone | Format and country; whether the number is the tenant's own. |
| Consent | Where SMS consent and opt-out are recorded, when, by whom, and what evidence exists. A phone number alone is never consent. |
| Permissions | Any tenant-specific restriction (do not contact, agent-only, language preference). |
| Leases | Which signed document or source establishes rent, dates and due day. |

### 2.6 Data quality and access

- Duplicate tenants, units or leases; conflicting active leases; orphan references.
- Rows that are test data, former tenants, future leases, sublets or vacant units.
- Manual status flags that duplicate a computed value.
- Who can provide the sample, in what format (CSV export or redacted workbook), and by when.
- Whether any tab contains data the owner does not want migrated at all.

## 3. Canonical destination model

The destination is schema 1.3. Required fields and primary keys are enforced by `TAB_SCHEMAS_`; date-only, timestamp, text and rent-period columns have fixed write formats. Every migrated tab must match the canonical header exactly before data is written.

### 3.1 Tier A — required to operate reminders and the dashboard

| Tab | Canonical fields | Key invariants |
|---|---|---|
| `Properties` | `property_id`, `property_label`, `address_1`, `city`, `state`, `zip`, `time_zone`, `owner_id`, `location_is_fictional`, `unit`, `active`, `updated_at` | `property_id` unique; `property_label` and `owner_id` required; `active` boolean |
| `Tenants` | `tenant_id`, `name`, `first_name`, `last_name`, `property`, `property_id`, `unit`, `email`, `phone_e164`, `city`, `state`, `zip`, `active`, `email_allowed`, `sms_consent`, `sms_opt_out`, `preferred_channel`, `occupancy`, `reminders_paused`, `reminders_paused_reason`, `reminders_paused_until`, `updated_at` | `tenant_id` unique; `property_id` references `Properties`; `active` boolean; consent flags are per channel; `occupancy` is `OCCUPIED`/`VACANT`; pause reason required when paused |
| `Leases` | `lease_id`, `tenant_id`, `start_date`, `end_date`, `rent_cents`, `tenant_rent_cents`, `due_day`, `status`, `renewal_status`, `superseded_by_lease_id`, `late_fee_policy_id`, `late_fee_cents`, `updated_at` | `lease_id` unique; `tenant_id` references `Tenants`; `rent_cents` positive integer cents; `0 <= tenant_rent_cents <= rent_cents`; `0` tenant rent means fully subsidized; blank means unrecorded; `late_fee_cents` non-negative; dates ISO date-only; `status` is `ACTIVE`/`EXPIRED`/`FUTURE` |
| `OutstandingRent` | `outstanding_id`, `tenant_id`, `lease_id`, `rent_period`, `amount_cents`, `as_of_date`, `entered_by`, `updated_at` | `outstanding_id` unique; `tenant_id` references `Tenants`; `rent_period` is literal `YYYY-MM`; `amount_cents` non-negative integer cents excluding late fees; `0` means paid in full; latest `updated_at` per tenant+period wins |
| `Settings` | `key`, `value`, `updated_at`, `updated_by` | Safe delivery flags and non-secret configuration; Script Properties remain authoritative for runtime config and must agree |
| `Templates` | `template_id`, `notice_type`, `channel`, `subject`, `body`, `version`, `approved_by`, `active` | Production copy requires PRE-09 approval; synthetic templates are not migrated |

`Landlords` is a single owner/business-identity row (`landlord_id`, `display_name`, `business_name`, `contact_name`, `email`, `phone_e164`, `login_email`, `city`, `state`, `zip`, `time_zone`, `account_status`, `is_synthetic`). It is owner-supplied identity data, not legacy-sheet data to infer.

### 3.2 Tier B — optional historical ledger

Migrate only if the owner explicitly chooses to preserve historical balances and payment history (decision 4). The Simplified MVP does not require this tier for ordinary reminders.

| Tab | Canonical fields | Key invariants |
|---|---|---|
| `Charges` | `charge_id`, `lease_id`, `tenant_id`, `rent_period`, `category`, `amount_cents`, `due_date`, `policy_id`, `status`, `created_at`, `created_by`, `unique_key`, `note` | `charge_id` unique; `unique_key` unique (`lease_id|YYYY-MM|RENT` or `lease_id|YYYY-MM|policy_id|LATE_FEE`); only `POSTED` charges count; `ADJUSTMENT` credits cannot receive payment |
| `Payments` | `payment_id`, `tenant_id`, `received_date`, `amount_cents`, `reference`, `status`, `reconciled_at`, `reconciled_by`, `reverses_payment_id`, `created_at`, `note` | `payment_id` unique; only `RECONCILED` reduces balances; reversals are new rows, never edits |
| `Allocations` | `allocation_id`, `payment_id`, `charge_id`, `amount_cents`, `status`, `created_at` | `allocation_id` unique; sum per payment does not exceed the payment; charge and payment tenant must agree; no allocation to an `ADJUSTMENT` credit |
| `FeePolicies` | `policy_id`, `lease_id_or_scope`, `type`, `amount_or_rate`, `base`, `effective_from`, `grace_rule`, `approved_by`, `active`, `notes` | `policy_id` unique; `FIXED` amount in integer cents, `PERCENT` as a decimal fraction; `approved_by` present for an active policy |
| `Holds` | `hold_id`, `tenant_id`, `rent_period_or_lease_id`, `reason`, `active`, `created_at`, `cleared_at` | `hold_id` unique; scope is `YYYY-MM` or a lease id; `active` boolean; reason is text |
| `Reconciliation` | `rent_period`, `status`, `ledger_revision`, `marked_ready_by`, `marked_ready_at`, `invalidated_at`, `note` | `rent_period` unique; `status` is `OPEN`/`READY`; a mutation invalidates `READY` |

### 3.3 Tier C — never imported

`SendLog`, `RunLog` and `AuditLog` are runtime evidence and idempotency history. A migration must not fabricate or copy them. `Unpaid Rent` is retained legacy data and is never replaced by an import.

## 4. Validation plan

Validation is staged; each stage must pass before the next. The same canonical helpers are reused; no parallel validator is introduced.

| Stage | Checks |
|---|---|
| Intake | Header text and column count match the declared mapping; required fields present; no unknown column silently dropped; tab names and types as declared |
| Normalization | Booleans parsed as `True`/`False` (a non-empty string `"False"` is not truthy); dates as ISO date-only; timestamps with offset; periods as literal `YYYY-MM`; text columns written with text formats |
| Money | Integer cents only via `parsePositiveCents_` / `parseNonNegativeCents_`; ledger ceiling respected; percent fees round half-up; no floating-point dollars |
| Identity | Primary keys unique via `findDuplicateIds_`; `Charges.unique_key` unique via `findDuplicateUniqueKeys_`; ID patterns or a documented ID-assignment map; never row position |
| Referential | `validateLeaseTenantRefs_`, `validateChargeLeaseRefs_`, `validatePaymentTenantRefs_`, `validateAllocationTotals_`, `validateAllocationChargeRefs_`, `findOrphanedReferences_` |
| Semantic | `tenant_rent_cents <= rent_cents`; `0` versus blank distinctions preserved; only `RECONCILED` payments affect balances; `ADJUSTMENT` credits receive no allocations |
| Consistency | Every tenant has one active lease context; no conflicting active leases; no lease references a missing tenant; no tenant references a missing property; cross-record agreement before any notification eligibility |
| Post-load | `verifyTabs()` clean; declared row counts and totals reconcile; per-tab digests recorded; computed balances reproduce the imported totals; the disposable workbook is backed up and restored once |

The synthetic oracles (300/300 notifications, 3/3 aggregate runs, 194/194 balances) are regression evidence for the repository, not production migration expectations.

## 5. Mapping worksheet template

One row per source column. Store the completed worksheet outside the repository and commit only a redacted summary.

| Column | Meaning |
|---|---|
| `source_tab` | Exact source tab name |
| `source_column` | Exact source header text |
| `source_example` | Redacted representative value(s) |
| `observed_type` | Text, integer cents, decimal, date, timestamp, boolean, period |
| `blank_policy` | What blank means |
| `target_tab` | Canonical tab, or `not migrated` |
| `target_field` | Canonical field |
| `transform` | None or the exact rule |
| `validation` | The check that proves the transform |
| `owner_decision` | Decision reference from §7 |
| `status` | Mapped, needs decision, rejected, not migrated |

## 6. Expected owner decisions

| Ref | Decision | Why it matters |
|---|---|---|
| PRE1-D1 | Approve the redacted source sample as representative | Mapping cannot be claimed from an unrepresentative extract |
| PRE1-D2 | Confirm the tenant, lease and property identity scheme (reuse or reassign) | Stable keys prevent duplicate charges and notices |
| PRE1-D3 | Define Total Rent, Tenant Rent and any subsidy portion | Upcoming-rent demands and dashboard metrics depend on the split |
| PRE1-D4 | Define what blank, `0` and negative amounts mean in each money column | A zero is not the same as unrecorded; credits are not charges |
| PRE1-D5 | Define the outstanding-rent period and as-of semantics, and whether fees are included | Overdue eligibility must use the owner's actual meaning |
| PRE1-D6 | Decide whether Tier B historical ledger data is migrated or started fresh | Changes migration scope, reconciliation and rollback |
| PRE1-D7 | Adjudicate duplicates, conflicting active leases and orphan references | The migration cannot guess which record is authoritative |
| PRE1-D8 | Approve consent/opt-out source of truth and contact permissions | A phone number is not consent; a migration must not create consent |
| PRE1-D9 | Approve due day, grace, fee amount and wording (PRE-04) | Fee eligibility and copy are owner/jurisdiction decisions |
| PRE1-D10 | Approve the property time zone and sending window (PRE-08) | Scheduling and quiet hours depend on it |
| PRE1-D11 | Approve the cutover window, freeze period, backup and rollback plan | No production write without a tested restore |
| PRE1-D12 | Confirm which source tabs must not be migrated | Protects legacy, private or obsolete data |

## 7. Exit criteria for PRE-01

PRE-01 is complete only when all of the following are recorded:

1. A representative redacted sample and a completed mapping worksheet exist outside the repository.
2. Every source column is mapped or explicitly excluded; every decision in §6 is recorded.
3. Every Tier A tab passes the §4 validations in a disposable workbook.
4. The owner signs off on the Tier B scope, identity scheme, money semantics and cutover/rollback plan.
5. No production workbook, deployment, trigger, provider or delivery state was changed to reach this point.

## 8. Out of scope

- Importing any real data into a production workbook.
- Inventing a source layout, column meaning or identifier.
- Changing the canonical schema, protected fixtures, manifest, dependencies or Script Properties.
- Activating delivery, installing a trigger or deploying.
