# Product Requirements Document — Rent & Lease Reminder Manager

**Version:** Simplified MVP 1.1  
**Updated:** November 26, 2026  
**Status:** Approved direction for product simplification; implementation changes pending  
**Replaces:** MVP 1.0 scope in the November 19, 2026 PRD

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
| **Overdue rent** | **6th of every month** | Tenants with a **positive, current, accountant-confirmed outstanding rent amount** | Unpaid rent, applicable approved late fee, total due, as-of date, payment/contact instructions |
| **Lease renewal** | **Two calendar months before lease expiration** | Active tenants with leases not already renewed/ended | Lease end date and request to discuss renewal |

Dates use the property's time zone and calendar arithmetic. Examples: November 25 → December rent reminder; December 6 → December overdue notice; June 30 lease expiration → April 30 renewal reminder.

**Channels:** Send both email and SMS independently **where permitted**. SMS requires verified affirmative consent; honor opt-outs, STOP requests, invalid contacts and paused reminders. Missing SMS permission must not block an authorized email. Prevent duplicate sends for the same tenant, channel and reminder cycle.

## 4. Accountant's outstanding-rent workflow

1. Open **Outstanding Rent** in the web app.
2. Search/select the **tenant**, confirming the **property address and unit/apartment**. Standalone houses have no unit number.
3. Enter the **remaining unpaid rent**, as determined from the accountant's existing records, and its **as-of date**. The app uses the current rent month by default. The accountant may enter **$0** when paid in full.
4. Save. The latest confirmed entry **replaces** the previous snapshot; it is not an additional rent charge.
5. On the 6th, the system reads that snapshot, adds an **applicable, landlord-approved late fee**, and sends the overdue reminder if unpaid rent is positive.

**Formula:** `Amount in overdue reminder = accountant-entered outstanding rent + applicable approved late fee`.

**Example:** Rent $1,500; accountant knows $1,000 was paid and enters **$500 unpaid rent**. If an approved $50 late fee applies, the reminder states **$500 + $50 = $550 due**. The accountant **does not enter the $1,000 payment** into this application.

Safeguards: A missing or stale accountant entry is **unknown**, not automatically $0 or unpaid; do not send an overdue reminder with an invented amount. Fees are configured per applicable lease/policy, applied only after its grace period, and never doubled by repeat runs or edited balances. If fee authorization is uncertain, do not invent a fee; flag it for review. Accountant balances **exclude** late fees to avoid double-counting.

## 5. Dashboard — only four cards

| Metric | Definition |
|---|---|
| **Total outstanding rent** | Sum of the latest confirmed outstanding rent amounts, **excluding late fees** (fees are added only when computing an overdue notice), with no duplicate amounts. |
| **Late tenants** | Count of tenants with **positive confirmed unpaid rent**. |
| **Vacant properties/units** | Count of individual rentable units marked **Vacant**. One unit per property record, including separate apartments at the same address. |
| **Expiring leases** | Count of active, unrenewed leases ending within the **next two calendar months**. |

Optionally display a short **Needs attention** notice for missing balance updates, upcoming renewals or delivery failures. Do **not** display financial ledgers, reconciliation metrics, payment histories, extensive technical logs, repeated navigation buttons or large tables on the dashboard.

## 6. Minimal web-app screens

| Screen | Purpose |
|---|---|
| Dashboard | Four numbers and brief actionable alerts. |
| Tenants & Properties | Add/edit tenants and rentable units; link tenant to address/unit; mark **Occupied/Vacant**; maintain contact permissions. |
| Leases | Monthly rent, due date, start/end dates, renewal status and approved late-fee rule. |
| Outstanding Rent | Fast accountant entry of latest unpaid-rent amount and as-of date by selected tenant/property. |
| Notifications | Choose reminder type; preview real eligible recipients and personalized email/SMS; show skipped reasons and basic delivery outcomes. |
| Settings | Authorized users, sender/contact information, late-fee policy, templates and delivery on/off. |

The landlord-facing UI must use familiar terms, not internal database fields. The initial onboarding workbook remains a **one-time seed-data source**; ongoing work is done in the web app.

## 7. MVP requirements and boundaries

**Required (P0):**

- Accurate tenant–property/unit–lease records, with separate first/middle/last name fields and a unit-level **Occupied/Vacant** status.
- Accountant enters the latest unpaid rent directly; system does **not** need a payment transaction ledger in the MVP workflow.
- Approved late-fee calculation without duplicate fees; three scheduled notification types; independent email/SMS eligibility.
- Four dashboard metrics; simple read-only notification preview and understandable skipped-recipient reasons.
- Minimal history of sent/failed/unknown notices; error visibility, duplicate prevention, access protection, and dry-run safeguards.

**Deferred, not forbidden:** Detailed payment ledgers, allocation, reconciliation screens, dispute management, fee-approval queues, bank feeds, accounting integration, advanced collections, tenant portal, AI and complex financial dashboards. Existing internal safeguards may remain, but must not force the landlord or accountant through those workflows to send ordinary reminders.

**Production safety remains mandatory:** Authorized fee terms and lawful timing; valid SMS consent/opt-out handling; suppression of manually paused tenants; correct, current balances; no duplicate reminders; delivery defaults OFF until the owner explicitly approves live email/SMS and completes provider readiness.

## 8. Acceptance tests

| Test | Expected result |
|---|---|
| Month-end dates vary (28/29/30/31 days) | Upcoming reminder occurs exactly 5 calendar days before month-end. |
| Accountant enters $500 outstanding; approved fee $50 | December 6 overdue preview shows **$550**; no payment transaction entry needed. |
| Accountant enters $0 or no current balance | $0: no overdue reminder; missing/stale: flag for review, never guess the balance. |
| Tenant/contact lacks SMS consent | SMS excluded; authorized email may proceed. |
| Reminder runs twice | No duplicate email, SMS or late fee for the same cycle. |
| Lease expires in two months; another was renewed | Only the active unrenewed tenant receives a renewal reminder. |
| One apartment becomes vacant | Vacancy count increases by one; that unit's former tenant does not receive new rent reminders. |
| Mixed synthetic test data | Dashboard shows exactly four correct primary metrics. |
| DEV mode | Preview does not send messages, post fees or install triggers. |
| Accountant access | Can update balances but cannot manage sender settings or activate delivery. |

## 9. Technical approach and next implementation step

**Retain the existing affordable stack:** Google Apps Script web app, Google Sheets storage, existing email adapter and Twilio SMS. No new platform or architecture is necessary.

The current INC-08 application already has much more accounting/reconciliation functionality than this PRD requires. **Do not rewrite or delete those internals wholesale.** Align the web app and eligibility inputs with the simplified accountant-entered balance workflow, add a simple unit vacancy indicator, and retain notification safety. The known paused-reminder requests for synthetic tenants **T-007 and T-016** must be enforced before enabling actual delivery.

**Next step:** Review the implementation gaps against this revised PRD and make one focused, minimal change set. Preserve the existing 20-tenant DEV dataset; no new importer, database, infrastructure or production activation is authorized by this document.
