# Onboarding Data Mapping — Rental Information Template v4

**Status:** MAPPING DEFINED · **Recorded:** 2026-12-03 · **Authorizes:** nothing by itself
**Source:** landlord-facing `Rental_Information_Template_v4.xlsx` (template Version 4), supplied outside this repository
**Destination:** canonical workbook schema 1.3 (`src/services/Schema.gs`), imported through the existing preview/import path
**Production:** **NO-GO** — a mapping is not a migration, consent, fee authorization or cutover approval

This document replaces the earlier redacted-source-sample collection approach for PRE-01. The landlord now completes one ordinary spreadsheet instead of exposing a redacted copy of an existing workbook. The template is an onboarding input only: it is not a live payment register, not a notification authorization and not consent by itself.

The template was reviewed against `src/services/Schema.gs`, `src/services/Import.gs`, `src/services/Validation.gs`, `src/services/LedgerMath.gs` and `test-data/DATA-DICTIONARY.md`. No application schema, importer or fixture is changed by this document.

---

## 1. Template inventory (Version 4)

| Sheet | Purpose | Entered by landlord | Rows / columns |
|---|---|---|---|
| `Start Here` | Management identity, time zone, entry rules, fictional examples | Yes (blue-text fields) | Fixed guidance sheet |
| `Tenants & Rent` | One row per current rental agreement; tenant, address, lease, rent, permissions, pause, notes | Yes | 100 provided Rental # rows (R001–R100), 28 columns |
| `Vacant Rentals` | One row per vacant home/unit not listed as an occupied agreement | Yes | Address, notes and automatic checks |
| `Unpaid Rent` | One verified unpaid month per rental; unpaid rent excluding fees and any already-assessed unpaid fee | Yes | Rental #, month/year, amounts, as-of date, fee evidence, notes |

Automatic ("Quick check") and address columns are calculated by the template. They are review aids only; the application re-validates every value and never trusts a template formula.

## 2. Onboarding strategy

**Start fresh for ordinary accounting history.** Do not migrate historical `Charges`, `Payments`, `Allocations`, `FeePolicies` or `Reconciliation` rows merely to reproduce the previous spreadsheet. Preserve only verified obligations and evidence needed for safe operation:

| Preserve | Where it lands | Why |
|---|---|---|
| Verified unpaid rent per month | `OutstandingRent` | Overdue eligibility and the dashboard depend on it |
| Verified already-assessed unpaid late fee | `Charges` (`LATE_FEE`, `POSTED`) | A real obligation; never folded into rent |
| SMS permission/opt-out status and record reference | `Tenants` flags + owner evidence | A phone number is not consent; delivery stays disabled |
| Email permission status | `Tenants.email_allowed` | Per-channel eligibility |
| Pause/resume restriction | `Tenants` pause columns | Suppresses reminders safely |
| Prior submission history, if one exists | `SendLog` from the prior system, only if available | Prevents duplicate notices; the template does not recreate it |
| Dispute holds / other restrictions | `Holds` or a documented owner restriction | The template has no hold field; supply separately |

`SendLog`, `RunLog` and `AuditLog` are runtime evidence. They are never fabricated or copied from a synthetic source. `Unpaid Rent` is retained legacy data and is not replaced by an import.

## 3. Workbook-level mapping

### 3.1 `Start Here` → `Landlords`

| Template field | Canonical field | Transformation | Validation |
|---|---|---|---|
| Landlord / business name (A5) | `business_name`; `display_name` | `display_name` = business name when non-empty, otherwise contact name | Required for a usable identity; trimmed |
| Contact first & last name (D5) | `contact_name` | Trim and collapse internal whitespace | Non-empty |
| Management email (D6) | `email` | Trim, lowercase | `isValidEmail_` |
| Management phone (D6) | `phone_e164` | Strip spaces/punctuation; US 10 digits → `+1` + 10; 11 digits starting `1` → `+` + 11 | `isValidE164_`; otherwise hold for review |
| Google account for production (D7) | `login_email` | Trim, lowercase; if blank use the management email | `isValidEmail_` |
| Business city / state / ZIP (A8/D8/A9) | `city`, `state`, `zip` | Trim; state uppercased; ZIP kept as text with leading zeros | 5-digit or ZIP+4 review; state 2 letters |
| Business timezone (D9) | `time_zone` | Trim; must be an IANA zone | `isValidTimeZone_`; must equal PRE-08 approval and `APP_TIME_ZONE` |
| Completed by / date completed | Not stored | Intake evidence only | Retained with the onboarding record |

`landlord_id` is assigned once as `OWN-001`. Production values are `account_status = ACTIVE` and `is_synthetic = False`. The template's fictional examples are never imported.

### 3.2 `Tenants & Rent` and `Vacant Rentals` → `Properties`

Every distinct street address + unit becomes exactly one `Properties` row. An occupied agreement and a vacant unit must never duplicate the same property.

| Template field | Canonical field | Transformation | Validation |
|---|---|---|---|
| Street address | `address_1` | Trim; preserve the landlord's spelling | Non-empty for a property row |
| Unit / Apt | `unit` | Trim; blank for a single-family home | Normalized for duplicate detection |
| City / State / ZIP | `city`, `state`, `zip` | Trim; state uppercased; ZIP text | Same rules as the landlord row |
| Derived label | `property_label` | Street when unit is blank; otherwise `street + " " + unit` | Non-empty; unique label per property |
| Derived ID | `property_id` | Sort unique properties by normalized address key; within each city code assign `PROP-<derivePropertyCode_(city,state)>-<nn>` from 01 | `isValidId_('property_id')`; `findDuplicateProperties_`; `generateNextPropertyId_` exhaustion fails closed |
| `Start Here` timezone | `time_zone` | Business time zone | Must match `APP_TIME_ZONE` / PRE-08 |
| Landlord identity | `owner_id` | `OWN-001` | Must reference `Landlords` |
| Constant | `location_is_fictional` | `False` | Boolean |
| Constant | `active` | `True` for a current/rentable unit | Boolean |
| Cutover instant | `updated_at` | One onboarding timestamp with offset | Timestamp text |

Vacant Rentals produce a `Properties` row and **no** `Tenants` or `Leases` row. The dashboard counts a property with no tenant row as vacant.

### 3.3 `Tenants & Rent` → `Tenants`

| Template field | Canonical field | Transformation | Validation |
|---|---|---|---|
| Rental # (R###) | `tenant_id` | `R###` → `T-###` using the same three digits (R001 → T-001) | `isValidId_('tenant_id')`; unique; Rental # is never reused |
| First / middle / last name | `name`, `first_name`, `last_name` | `first_name`/`last_name` trimmed; `name` = non-empty first, middle and last joined by one space | `name` required; middle name is not stored separately |
| Street / unit / city / state / ZIP | `property`, `property_id`, `unit`, `city`, `state`, `zip` | `property` = derived `property_label`; `property_id` from §3.2; unit/city/state/ZIP copied | `property_id` must exist; `validateTenantData_` |
| Email address | `email` | Trim, lowercase | `isValidEmail_` when non-empty |
| Mobile phone | `phone_e164` | Same normalization as the landlord phone | `isValidE164_` when non-empty |
| Email reminders allowed? | `email_allowed` | `Yes` → `True`; `No`, `Unsure` or blank → `False` | Only an explicit Yes is permission |
| SMS permission status + record | `sms_consent`, `sms_opt_out` | `Confirmed` **with** a non-empty record/reference → `sms_consent=True`; `Opted out` → `sms_opt_out=True`, `sms_consent=False`; `Unsure`/blank → both `False` | A number alone is not consent; the record reference is retained as owner evidence, not stored in `Tenants` |
| — | `preferred_channel` | Blank; the template captures permissions, not a channel preference | `isValidChannel_` permits blank |
| — | `occupancy` | `OCCUPIED` for every `Tenants & Rent` row | `isValidOccupancy_` |
| — | `active` | `True` for a current agreement | Boolean |
| Pause reminders? / reason / resume date | `reminders_paused`, `reminders_paused_reason`, `reminders_paused_until` | `Yes` → `True`; reason required; blank resume date means indefinite; `No`/blank → `False`, blank reason/date | `tenantReminderPauseState_` semantics; reason max 500 characters; resume date is the first normally eligible day |
| — | `updated_at` | One onboarding cutover timestamp | Timestamp text |

Rows that fail a required value (for example a pause with no reason, a malformed email/phone, or a missing property) are held for owner review and are not imported.

### 3.4 `Tenants & Rent` → `Leases`

| Template field | Canonical field | Transformation | Validation |
|---|---|---|---|
| Rental # (R###) | `lease_id` | `R###` → `L-###` using the same three digits | `isValidId_('lease_id')`; unique |
| Rental # | `tenant_id` | Same mapping as §3.3 | Must reference `Tenants` |
| Lease starts | `start_date` | `MM/DD/YYYY` → `YYYY-MM-DD`, no timezone shift | `isValidDate_` |
| Lease ends | `end_date` | Same as start | Required by the schema; blank month-to-month rows are held (§7 gap 1) |
| Lease type | — | `Fixed term` or `Month-to-month`; not stored directly; drives the end-date rule | Reviewed, not imported |
| Total monthly rent | `rent_cents` | Decimal dollars → integer cents; positive | `parsePositiveCents_`; ledger ceiling |
| Tenant pays monthly | `tenant_rent_cents` | Decimal dollars → integer cents; `0` = fully subsidized; blank = unrecorded | `parseNonNegativeCents_`; `0 <= tenant_rent <= rent`; blank is held (§7 gap 2) |
| Rent due day | `due_day` | Integer | `isValidDueDay_` (1–31) |
| Fixed late fee | `late_fee_cents` | Decimal dollars → integer cents; `0` = no new fee | `parseNonNegativeCents_`; per-lease authorization still required (PRE-04) |
| Renewal already agreed? | `renewal_status` | `Yes` → `RENEWED`; `No`/blank → `PENDING` | `isValidRenewalStatus_`; ambiguous choice (§7 gap 4) |
| — | `status` | Derive against the cutover date `C`: `start_date > C` → `FUTURE`; `end_date < C` → `EXPIRED`; otherwise `ACTIVE`; blank end date → held | `isValidLeaseStatus_`; `validateLeaseData_` |
| — | `superseded_by_lease_id`, `late_fee_policy_id` | Blank | No successor or legacy policy is inferred |
| — | `updated_at` | One onboarding cutover timestamp | Timestamp text |

The template provides one current agreement per Rental #. A renewal, sublet, overlapping agreement or additional tenant on the same unit is recorded in Notes for owner review; it is not imported as a second lease until the identity and dates are decided.

### 3.5 `Unpaid Rent` → `OutstandingRent`

| Template field | Canonical field | Transformation | Validation |
|---|---|---|---|
| Rental # | `tenant_id`, `lease_id` | Same mapping as §3.3/§3.4; verify the automatic name/address match | Must reference the current tenant and lease |
| Rent month / Rent year | `rent_period` | `YYYY-MM` literal text; month zero-padded; year four digits | Literal period, never a date |
| Unpaid rent (no fees) | `amount_cents` | Decimal dollars → non-negative integer cents; blank is held; `0` is accepted only when explicitly confirmed | `parseNonNegativeCents_`; excludes late fees |
| Balance checked on | `as_of_date` | `MM/DD/YYYY` → `YYYY-MM-DD` | `isValidDate_`; not after the cutover date |
| Derived ID | `outstanding_id` | Sort by stable `(tenant_id, rent_period)`; assign `OST-#####` from 00001 | `isValidId_('outstanding_id')`; one row per tenant + period |
| Management email | `entered_by` | Lowercase | Non-empty |
| — | `updated_at` | One onboarding cutover timestamp | Timestamp text |
| Existing unpaid late fee | Not in `OutstandingRent` | See §3.6 | Fee is a separate obligation |
| Fee evidence / explanation | Not in `OutstandingRent` | Retained as fee-charge evidence (§3.6) | Required when the fee is positive |
| Notes | Not imported | Owner review note | Reviewed |

The latest `updated_at` per tenant + period wins. The template requires one row per rental and month, so a duplicate tenant-period row is a validation error, not a merge.

### 3.6 Verified pre-existing unpaid fee → `Charges`

A positive "Existing unpaid late fee" is a real obligation and must not be added to rent. Preserve it as an explicitly flagged opening fee charge:

| Canonical field | Value / transformation | Validation |
|---|---|---|
| `charge_id` | Sort by stable `(tenant_id, rent_period)`; assign `C-#####` | `isValidId_('charge_id')`; unique |
| `lease_id`, `tenant_id` | Current lease and tenant for the Rental # | References must exist and agree |
| `rent_period` | The Unpaid Rent month | Literal `YYYY-MM` |
| `category` | `LATE_FEE` | Allowed category |
| `amount_cents` | The positive fee amount in integer cents | `parsePositiveCents_`; ledger ceiling |
| `due_date` | `dueDateForPeriod_(rent_period, due_day)` | Valid date-only |
| `policy_id` | Blank; **do not invent a fee policy** | A policy is not authorization for a new fee |
| `status` | `POSTED` | The obligation already exists |
| `created_at` | Fee assessment date when supplied; otherwise the balance-checked date, flagged for review | Timestamp; §7 gap 3 |
| `created_by` | Management email | Non-empty |
| `unique_key` | `lease_id\|YYYY-MM\|ONBOARDING\|LATE_FEE` | Unique; `ONBOARDING` is a documented opening scope, not a `FeePolicies` row |
| `note` | `Onboarding opening unpaid fee; evidence: <reference>` | No private documents; reference only |

`FEE_AUTO_POST_ENABLED` remains `false`; this row preserves an assessed obligation and does not authorize automatic posting.

### 3.7 Tabs not produced from the template

| Tab | Decision |
|---|---|
| `Payments`, `Allocations` | Not migrated in a fresh start; no historical reconciliation is invented |
| `FeePolicies`, `Reconciliation` | Not migrated; production fee policy and period readiness are owner decisions (PRE-04/PRE-05) |
| `Holds` | Not in the template; supply disputes/restrictions separately |
| `Templates`, `Settings` | PRE-09 and Script Properties; never taken from the onboarding file |
| `SendLog`, `RunLog`, `AuditLog` | Never fabricated or copied from the template; preserve genuine prior evidence separately if it exists |
| `Unpaid Rent` (legacy) | Read-only legacy; not replaced by import |

## 4. Deterministic transformations

1. **Dollars → cents.** Treat the template value as a decimal string. Reject more than two non-zero decimal places. Combine whole dollars × 100 with the two-digit fraction; never use binary floating-point arithmetic. Then apply `parsePositiveCents_` / `parseNonNegativeCents_` and the ledger ceiling.
2. **Dates.** `MM/DD/YYYY` → `YYYY-MM-DD` by calendar components only. No timezone conversion, no `new Date()` parsing of ambiguous text. `isValidDate_` rejects overflow (for example 02/31).
3. **Periods.** `rent_period` = four-digit year + `-` + zero-padded month, stored as text.
4. **Identifiers.** `R###` → `T-###`/`L-###`; property IDs from the address code; `OST-#####` and opening `C-#####` from a deterministic sort of stable keys. Row position is never identity.
5. **Booleans.** Only an explicit affirmative choice is `True`; `No`, `Unsure` and blank are `False`. A non-empty string `"False"` is never truthy.
6. **Phones.** Digits only; US normalization as in §3.1; anything else is held for review.
7. **Timestamps.** One onboarding cutover timestamp with an explicit UTC offset is written to every `updated_at`; `AuditLog.at` values remain ISO instants.
8. **Text formats.** Date-only, timestamp, rent-period and identifier columns are written with text formats so Sheets cannot reinterpret them.

## 5. Validation gates

| Gate | Checks | Reused implementation |
|---|---|---|
| Template intake | Expected sheets and headers; unknown or renamed columns are reported, never silently dropped; automatic columns ignored | Onboarding checklist + `TAB_SCHEMAS_` |
| Required fields | Every canonical required field is present before import | `validateRows_`, `buildImportPreview_` |
| Identity | Primary keys unique; `Charges.unique_key` unique; property address/unit unique | `findDuplicateIds_`, `findDuplicateUniqueKeys_`, `findDuplicateProperties_` |
| Tenant | Name/property/active; email; E.164 phone; occupancy; channel | `validateTenantData_` |
| Lease | Dates, date range, positive Total Rent, Tenant Rent ≤ Total Rent, due day, status, fee amount | `validateLeaseData_`, `isValidDateRange_`, `isValidDueDay_` |
| Property | Label required; ID format; duplicate address warning | `validatePropertyData_` |
| Referential | Lease→tenant, charge→lease, payment→tenant, allocation→payment/charge, tenant→property, hold→tenant, outstanding→tenant/lease | `validateLeaseTenantRefs_`, `validateChargeLeaseRefs_`, `validatePaymentTenantRefs_`, `validateAllocationTotals_`, `validateAllocationChargeRefs_`, `findOrphanedReferences_` |
| Financial invariants | Allocation totals do not exceed payment; charge capacity is not exceeded; payment/charge tenant agrees; no allocation to an `ADJUSTMENT` credit; only `POSTED` charges receive allocations | `computeChargeAllocatedCents_`, `validateAllocationPlan_` rules |
| Import preview | Every error blocks; warnings are reviewed before continuing | `buildImportPreview_` |
| Post-load | Headers clean, declared counts match, totals reconcile, per-tab digests recorded | `verifyTabs()`, `verifyTabHeaders_`, reconciliation report |

Cross-tab orphans are warnings in the existing import preview. During onboarding they are treated as **blocking review items**, not accepted warnings.

## 6. Required owner information

The owner must supply the completed template and confirm:

1. Management identity, production Google account, reply-to address and business time zone.
2. Every current rental agreement with signed lease dates, Total Rent, Tenant Rent (including `0` for a fully subsidized tenant), due day and authorized late-fee amount.
3. The property/unit identity for every address, including multi-unit buildings and vacant units.
4. Every verified unpaid month with the unpaid rent amount, as-of date and fee evidence where a fee is owed.
5. Email permission status and SMS permission status/record reference; opt-outs. A phone number is never treated as consent.
6. Pause/resume restrictions and any dispute holds or other restrictions not represented in the template.
7. Whether any prior reminder submission history exists and can be supplied as evidence.
8. The Tier B decision: start fresh (recommended) or migrate specific historical ledger records.
9. Approval of the cutover window, freeze period, backup and rollback plan.

## 7. Remaining gaps and owner decisions

| Ref | Gap | Consequence | Decision needed |
|---|---|---|---|
| G1 | Month-to-month leases may leave Lease ends blank, but schema 1.3 requires `end_date` | The row is held; it cannot be imported as-is | Supply a review end date or approve a documented schema change separately (schema is frozen) |
| G2 | Tenant pays may be blank, but `validateLeaseData_` requires `tenant_rent_cents` | The lease row is held | Enter `0` for fully subsidized or the actual tenant share |
| G3 | The template has fee evidence but no fee assessment date | `Charges.created_at` is ambiguous | Use the balance-checked date with review, or add an assessment-date column |
| G4 | "Renewal already agreed? Yes/No" does not distinguish signed, agreed or merely interested | `renewal_status` is inferred | Confirm Yes = `RENEWED` (or supply the canonical status) |
| G5 | Middle name has no canonical field | Only folded into `name` | Accept the loss of a separate middle name |
| G6 | SMS permission record has no canonical field | The reference lives outside `Tenants` | Retain it as owner evidence and in the onboarding audit record |
| G7 | Email permission has no record/reference field | Only a Yes/No flag is stored | Accept, or retain a separate owner record |
| G8 | Holds/disputes/other restrictions are not in the template | They would not suppress reminders | Supply them separately before cutover |
| G9 | Prior submissions are not in the template | A one-time duplicate notice is possible | Supply prior `SendLog` evidence or accept the risk explicitly |
| G10 | Rental # is capped at R001–R100 and maps to three-digit IDs | More than 99 properties per code or 100 agreements needs a new mapping | Request an expanded template before exceeding the range |
| G11 | Multiple tenants, sublets or overlapping agreements are Notes only | The app models one tenant/lease context per agreement | Adjudicate each case before import |
| G12 | Fee amount in the template is not a jurisdiction/policy authorization | A new fee cannot be posted automatically | Complete PRE-04; keep `FEE_AUTO_POST_ENABLED=false` |
| G13 | Time zone may be blank or inconsistent with Script Properties | Scheduling would fail closed | Approve one IANA zone and set `APP_TIME_ZONE` to match |

## 8. Recommended template corrections (necessary only)

1. **Unpaid Rent:** add a "Late fee assessed on" date (or state that the balance-checked date is the fee evidence date) so `Charges.created_at` is not guessed.
2. **Tenants & Rent:** replace the Yes/No renewal question with the canonical choices (`PENDING`, `INTERESTED`, `RENEWED`, `DECLINED`, `SIGNED`, `NOT_APPLICABLE`) or define Yes precisely.
3. **Tenants & Rent:** state that Lease ends is required for import; for month-to-month, require a review end date or hold the row explicitly.
4. **Tenants & Rent:** state that Tenant pays is required for import (`0` for fully subsidized; blank is not importable).
5. **Unpaid Rent:** state that a positive existing fee is an opening obligation, not a new policy-authorized fee, and request the policy/authorization reference if one exists.
6. **Optional:** add an email permission record/reference column for symmetry with SMS.
7. **Optional:** add a "Prior reminder submissions" field or a separate evidence sheet.

No template change is applied by this document.

## 9. Exit criteria for PRE-01

PRE-01 is complete only when:

1. The completed `Rental_Information_Template_v4.xlsx` and a signed mapping worksheet exist outside this repository.
2. Every template column is mapped or explicitly excluded; every gap in §7 is decided.
3. Every Tier A row passes the §5 validations in a disposable workbook.
4. Verified outstanding rent and any pre-existing unpaid fee reconcile to the owner's records.
5. The owner signs off on the identity scheme, money semantics, consent evidence, cutover and rollback plan.
6. No production workbook, deployment, trigger, provider or delivery state was changed to reach this point.

## 10. Out of scope

- Importing real data into a production workbook.
- Building a new importer, changing the schema or changing protected fixtures without separate approval.
- Inferring consent, a fee policy, a lease end date or a missing amount.
- Activating delivery, installing a trigger or deploying.
