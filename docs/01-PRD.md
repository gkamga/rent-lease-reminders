# Product Requirements Document — Rent & Lease Reminder Manager

**Version:** Simplified MVP 1.2
**Updated:** November 26, 2026  
**Status:** Approved direction for product simplification
**Replaces:** Simplified MVP 1.1 and the MVP 1.0 scope in the November 19, 2026 PRD

## 1. Product goal

A straightforward notification tool for a landlord managing about 50 tenants. The accountant provides the **outstanding rent amount**; the system applies any approved late fee and sends scheduled reminders. It is **not intended to be a full accounting or property-management application**.

The MVP provides exactly **three reminders** and a **four-metric dashboard**.

## 2. Users

- **Landlord / Admin:** Maintains properties, tenants, leases, late-fee rules, contact permissions and reminder templates; views dashboard and notification results.
- **Accountant:** Selects a tenant and associated property/unit, then enters or corrects the verified **outstanding rent excluding late fees**, with an as-of date. No payment-by-payment entry or reconciliation workflow.
- **Tenant:** Receives email and/or SMS; does not log in.

Provide basic authorized access for landlord and accountant. The accountant should not require full administrative privileges.

## 3. Three automated reminders

| Type | When | Who receives it | Content |
|---|---|---|---|
| **Upcoming rent** | **Five calendar days before the last day of every month** | All active tenants whose leases cover the next rent month, on each authorized channel | Next rent due date, monthly rent, property/unit, payment instructions |
| **Overdue rent** | **6th of every month** | Tenants with a **positive, current, landlord-entered outstanding rent amount** for that month. A tenant with no entry receives no overdue reminder. | Unpaid rent, applicable approved late fee, total due, as-of date, payment/contact instructions |
| **Lease renewal** | **Three calendar months before lease expiration** | Active tenants with leases not already renewed/ended | Lease end date and request to discuss renewal |

Dates use the property's time zone and calendar arithmetic. Examples: November 25 → December rent reminder; December 6 → December overdue notice; June 30 lease expiration → April 30 renewal reminder.

**Upcoming-rent amount:** the monthly rent recorded on the covering lease for the target period. The app does not require, generate, post or reconcile a rent charge for this reminder. A covering lease without a valid rent amount is excluded with a clear reason rather than guessed.

**Channels:** Send both email and SMS independently **where permitted**. SMS requires verified affirmative consent; honor opt-outs, STOP requests, invalid contacts and paused reminders. Missing SMS permission must not block an authorized email. Prevent duplicate sends for the same tenant, channel and reminder cycle.

## 4. Landlord's outstanding-rent workflow

**Authoritative rule:** The landlord enters **only unpaid rent**. No outstanding-rent entry for a tenant in the applicable month means the tenant is **not reported late** and receives **no overdue reminder**. A missing entry is **not** proof of payment and must not be interpreted as one. The landlord does not need to enter $0 for every tenant who paid.

1. Open **Outstanding Rent** in the web app.
2. Search/select the **tenant**, confirming the **property address and unit/apartment**. Standalone houses have no unit number.
3. Enter the **remaining unpaid rent**, as determined from the landlord's existing records, and its **as-of date**. The app uses the current rent month by default. Entering **$0** is supported when the landlord wants to record that a previously outstanding balance is now paid in full.
4. Save. The latest entry **replaces** the previous snapshot for that tenant and month; it is not an additional rent charge.
5. On the 6th, the system considers only tenants with a **positive current-month entry**, adds an **applicable, landlord-approved late fee**, and sends the overdue reminder.

**Formula:** `Amount in overdue reminder = landlord-entered outstanding rent + applicable approved late fee`.

**Example:** Rent $1,500; the landlord knows $1,000 was paid and enters **$500 unpaid rent**. If an approved $50 late fee applies, the reminder states **$500 + $50 = $550 due**. The landlord **does not enter the $1,000 payment** into this application.

Safeguards: A missing entry produces no overdue reminder, no warning and no late-tenant count. A positive but **stale or invalid** entry is never guessed: no automatic reminder is sent and the entry is surfaced for review. Previous-month entries never carry into the current month. Fees are configured per applicable lease/policy, applied only after the grace period, and never doubled by repeat runs or edited balances. If fee authorization is uncertain, do not invent a fee; show the reminder rent-only and flag the policy for review. Landlord balances **exclude** late fees to avoid double-counting. A reminder never posts a fee charge.

## 5. Dashboard — only four cards

| Metric | Definition |
|---|---|
| **Total outstanding rent** | Sum of the latest landlord-entered outstanding rent amounts for the month, **excluding late fees** (fees are added only when computing an overdue notice), with no duplicate amounts. Missing entries add nothing. |
| **Late tenants** | Count of tenants with a **positive landlord-entered unpaid rent** for the month. Missing entries are **not** counted as late. |
| **Vacant properties/units** | Count of individual rentable units marked **Vacant**. One unit per property record, including separate apartments at the same address. |
| **Expiring leases** | Count of eligible active, unrenewed leases ending within the **next three calendar months** (the same population used by the dashboard Needs attention list). |

Optionally display a short **Needs attention** notice for stale or invalid balance entries, upcoming renewals or delivery failures. It must **not** warn about tenants with no balance entry. Do **not** display financial ledgers, reconciliation metrics, payment histories, extensive technical logs, repeated navigation buttons or large tables on the dashboard.

## 6. Minimal web-app screens

| Screen | Purpose |
|---|---|
| Dashboard | Four numbers and brief actionable alerts. |
| Tenants & Properties | Add/edit tenants and rentable units; link tenant to address/unit; mark **Occupied/Vacant**; maintain contact permissions. |
| Leases | Monthly rent, due date, start/end dates, renewal status and approved late-fee rule. |
| Outstanding Rent | Fast accountant entry of latest unpaid-rent amount and as-of date by selected tenant/property. |
| Notifications (Reminders) | Three reminder cards (upcoming rent, overdue rent, lease renewal); preview eligible tenants, email/SMS eligibility, the personalized message, collapsed exclusion reasons and a small recent-reminders history. Advanced delivery diagnostics live in Settings. |
| Settings | Authorized users, sender/contact information, a simple late-fee policy (fixed or percentage, effective date, applicable lease), templates and delivery on/off. |

The landlord-facing UI must use familiar terms, not internal database fields. The initial onboarding workbook remains a **one-time seed-data source**; ongoing work is done in the web app.

## 7. MVP requirements and boundaries

**Required (P0):**

- Accurate tenant–property/unit–lease records, with separate first/middle/last name fields and a unit-level **Occupied/Vacant** status.
- Landlord enters the latest unpaid rent directly; no entry means no reported arrears. The system does **not** need a payment transaction ledger in the MVP workflow.
- A simple Settings late-fee policy (fixed amount or percentage, effective date and applicable lease) using the existing approved-fee calculation, without duplicate fees or automatic posting.
- Three scheduled notification types; independent email/SMS eligibility.
- Four dashboard metrics; simple read-only notification preview with email/SMS eligibility, personalized messages and understandable skipped-recipient reasons.
- Minimal history of sent/failed/unknown notices; error visibility, duplicate prevention, access protection, and dry-run safeguards.

**Deferred, not forbidden:** Detailed payment ledgers, allocation, reconciliation screens, dispute management, fee-approval queues, bank feeds, accounting integration, advanced collections, tenant portal, AI and complex financial dashboards. Existing internal safeguards may remain, but must not force the landlord or accountant through those workflows to send ordinary reminders.

**Production safety remains mandatory:** Authorized fee terms and lawful timing; valid SMS consent/opt-out handling; suppression of manually paused tenants; correct, current balances; no duplicate reminders; delivery defaults OFF until the owner explicitly approves live email/SMS and completes provider readiness.

## 8. Acceptance tests

| Test | Expected result |
|---|---|
| Month-end dates vary (28/29/30/31 days) | Upcoming reminder occurs exactly 5 calendar days before month-end. |
| Upcoming rent with no generated rent charge | Preview uses the covering lease's monthly rent; no charge is created, posted or required. |
| No outstanding-rent entry for the month | No overdue reminder, no warning and no late-tenant count for that tenant. |
| Landlord enters $500 outstanding; approved fee $50 | December 6 overdue preview shows **$550**; no payment transaction entry needed. |
| Landlord corrects a $400 balance to $0 | The overdue reminder is suppressed. |
| Positive entry is stale or invalid | No automatic overdue reminder; the entry is flagged for review, never guessed. |
| Only the previous month has an entry | No current-month overdue reminder is produced. |
| Tenant/contact lacks SMS consent | SMS excluded; authorized email may proceed. |
| Reminder runs twice | No duplicate email, SMS or late fee for the same cycle. |
| Lease reaches its three-calendar-month renewal date; another was renewed | Only the active unrenewed tenant receives a renewal reminder. |
| One apartment becomes vacant | Vacancy count increases by one; that unit's former tenant does not receive new rent reminders. |
| Mixed synthetic test data | Dashboard shows exactly four correct primary metrics and counts only positive current-month entries as late. |
| DEV mode | Preview does not send messages, post fees or install triggers. |
| Balance access | Can update balances but cannot manage sender settings or activate delivery. |

## 9. Technical approach

**Retain the existing affordable stack:** Google Apps Script web app, Google Sheets storage, existing email adapter and Twilio SMS. No new platform or architecture is necessary.

The current application already has much more accounting/reconciliation functionality than this PRD requires. **Do not rewrite or delete those internals wholesale.** The simplified workflow uses the existing outstanding-rent snapshot, fee-policy and notification-eligibility services rather than a parallel engine. Preserve notification safety, consent, opt-out, suppression and duplicate prevention. The known paused-reminder requests for synthetic tenants **T-007 and T-016** must be enforced before enabling actual delivery. INC-13 implements the tenant-level pause mechanism and enforces it in eligibility and dispatch; the protected synthetic fixtures remain unchanged, so representing those two rows as paused in the baseline would require the separate D4 fixture review and owner authorization.

**Boundaries:** Preserve the existing 20-tenant DEV dataset; no new importer, database, infrastructure or production activation is authorized by this document. A reminder preview or dry run never sends a message, posts a fee charge or installs a trigger.
