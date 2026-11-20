# Product Requirements Document (PRD)

**Product:** Rent & Lease Reminder Manager  
**Release:** MVP 1.0  
**Status:** Implementation-ready draft; landlord policy and existing-sheet review required before production  
**Date:** 2026-11-19  
**Audience:** Landlord, developer, QA/reviewer

## 1. Problem and objective

A landlord manages approximately 50 residential tenants and currently maintains unpaid-rent information in Google Sheets. The landlord manually records and reconciles payments. This creates repetitive work and the risk of missed reminders, inaccurate balances after partial payments, duplicate late fees, and forgotten lease-expiration dates.

**Objective:** Provide a secure, low-cost browser application that allows the landlord to maintain rent and lease information and automatically sends three approved notification types by email and SMS. **The existing Google spreadsheet remains the system of record**; supporting tabs will be added, and the existing unpaid-rent view will be preserved.

**Primary outcome:** On a scheduled day, the correct tenant receives the correct message about the correct rent month or lease; the landlord can explain every amount and every send from the records.

## 2. Users, authority and assumptions

- **Landlord (one administrator):** Manages tenants, lease terms, rent charges, payments, reconciliation, late-fee approvals, communications and exceptions.
- **Tenants:** Receive email/SMS only; no tenant login in the MVP.
- **System:** Calculates balances from landlord-entered records, selects eligible recipients, sends approved templates, records events, and alerts on failures. It **does not** verify bank deposits, make legal determinations, or negotiate renewals.
- One landlord, approximately 50 active tenants, primarily US phone numbers; initial deployment has one authorized Google account and one configured property time zone.
- Rent is typically due on the first of the month; due dates may differ by lease. The **sixth** is the overdue-notification date, **not necessarily the date a late fee becomes lawful**.
- Amounts use USD; dates are interpreted in the configured property time zone. Use calendar arithmetic, never fixed 30/60-day approximations.

### Decisions to confirm before production

1. Current Google Sheet columns, calculation conventions, duplicate tenants, and opening unpaid balances.
2. Property jurisdiction, each lease's late-fee terms, grace periods, notice wording and permissible communication channels.
3. Evidence of SMS permission, opt-out handling and sender registration.
4. Owner's Google account, outgoing email identity, business contact details and SMS number.
5. Whether outstanding amounts from earlier months may appear in current-month notices (default: **separate disclosure, not merged silently**).

## 3. Scope

### In scope (MVP)

- Secure landlord web dashboard for desktop/mobile browsers.
- Tenant and lease management, including upcoming renewal dates and renewal status.
- Monthly rent charges and payment entry (including partial/multiple payments and reversals).
- Explicit payment allocation to rent/fees and period; unallocated funds visible as credit.
- Outstanding-rent calculations; authorized late fees, adjustments and waivers; prior balances displayed separately.
- Landlord-controlled reconciliation and per-account notice holds.
- Three automated notification workflows, email and SMS templates, send history, failure alerts and safe manual retries.
- Historical changes, backup/restore procedure and test-send mode.

### Out of scope (MVP)

- Collecting rent, Stripe/ACH, bank imports, automatic reconciliation or payment verification.
- Tenant portal, two-way conversations, inbound SMS parsing, automated lease negotiations or e-signatures.
- Eviction process, statutory notices, legal advice or collections automation.
- AI agent, generated legal language, multiple landlords, multi-user RBAC, accounting-system integration.
- Guaranteeing SMS handset delivery or that email reaches a recipient's inbox.

## 4. User journeys

1. **Set up:** Landlord imports/reviews tenants and lease dates, confirms opening balances and fee policies, validates contacts, and approves templates.
2. **Record payment:** Landlord enters payment amount/date/reference, explicitly allocates it to the intended charge(s), and marks it reconciled after checking the actual payment. An audit trail retains the original entry.
3. **Review unpaid balances:** Dashboard shows charge, applied payments, unpaid rent, outstanding fees, prior periods, credits and holds. Landlord investigates discrepancies before marking a month ready.
4. **Send rent reminder:** Scheduled workflow identifies next month's eligible active tenants and sends one message per allowed channel.
5. **Send overdue notice:** On the sixth, the workflow sends only where the current month is reconciliation-ready and there is an eligible, undisputed balance.
6. **Renew lease:** Landlord reviews expiring leases; the system asks tenants to contact the landlord two calendar months before expiration. Landlord records the outcome and, if signed, creates the new lease term.
7. **Review communication:** Landlord sees scheduled/held/accepted/failed/delivered-if-known entries, provider IDs and errors, and authorizes retries when needed.

## 5. Functional requirements

Priority definitions: **P0 = required for first live release**; **P1 = optional after pilot**.

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| FR-01 | P0 | Owner-only web access | Only the explicitly authorized Google account can load/use the application. |
| FR-02 | P0 | Tenant directory | Create/edit/deactivate tenant; store unit, email, E.164 phone, channel permissions and suppression. |
| FR-03 | P0 | Lease terms | Capture start/end, monthly rent, due day, active status and renewal outcome; historical signed terms remain identifiable. |
| FR-04 | P0 | Monthly charges | Create at most one base-rent charge per lease and rent period (YYYY-MM); store due date and amount. |
| FR-05 | P0 | Payment entry | Record any number of full/partial payments with date, reference, amount, allocations, reconciliation state and author. |
| FR-06 | P0 | Corrections and credit | Reverse or adjust with audit history; show unallocated payments as credit and never silently shift them to another month. |
| FR-07 | P0 | Balances | Show unpaid rent, unpaid approved fees and prior balance separately; never count unreconciled funds as paid for overdue-notice eligibility. |
| FR-08 | P0 | Late fees | Support one-time fixed or percentage fee under an approved policy, lease-specific eligibility, effective date, approval, adjustment and waiver. |
| FR-09 | P0 | Reconciliation/holds | Month-level READY gate plus tenant/month dispute/hold flags; incomplete or changed records must block relevant overdue notices. |
| FR-10 | P0 | Upcoming rent reminder | Send 5 calendar days before month-end, about **next** month's rent, once per tenant/channel/period when eligible. |
| FR-11 | P0 | Overdue notice | Send on the 6th only for the current rent month where reconciliation is ready and eligible outstanding total is positive; include approved breakdown. |
| FR-12 | P0 | Lease reminder | Send 2 calendar months before active lease end, unless already renewed, terminated or suppressed. |
| FR-13 | P0 | Templates and preview | Landlord-approved email/SMS copy with explicit fields; preview actual recipient and amounts before enabling live send. |
| FR-14 | P0 | Delivery/audit log | Record message event key, recipient, channel, payload snapshot/redacted content, timestamps, provider ID, state and errors. |
| FR-15 | P0 | Duplicate prevention | A repeated trigger or user retry cannot create another normal send for a previously accepted event. |
| FR-16 | P0 | Alerts and run history | Show last successful run, exceptions, held messages and owner alerts when scheduler/provider fails. |
| FR-17 | P0 | Backup/import | Back up the existing workbook before modifications; import and reconcile opening balances; document a restore procedure. |
| FR-18 | P0 | Administration | Set property time zone, sender details, approved fee rules, templates, notice enable/disable and test recipients. |
| FR-19 | P1 | CSV export | Export filtered transaction and notification summaries for local records. |
| FR-20 | P1 | SMS delivery polling | Poll Twilio IDs periodically and display final delivered/undelivered state, where supported. Initial release must at least log provider acceptance/failure. |

## 6. Business and calculation rules

### 6.1 Rent ledger

- Create a uniquely identified **rent charge** for a lease and its rent period; rent changes for future terms must not mutate historical charges.
- Record each payment as a transaction with a separate allocation to specified rent/fee charges. The sum of allocations must not exceed a reconciled payment; unapplied value remains credit.
- **Unpaid rent for a period** = posted rent charge(s) − reconciled payment allocations to rent − authorized rent credits/reversals, floored at zero for the displayed unpaid amount.
- **Unpaid approved fees** = posted eligible fee charge(s) − reconciled allocations to fees − waivers/credits, floored at zero.
- **Current-period total** = unpaid current rent + unpaid current fees. **Prior-period balance** is separate; an optional all-period total is also shown. No automatic cross-period allocation.
- All monetary calculations use integer cents in application logic. Reject negative input for a normal payment, invalid dates, and allocation totals greater than payment amount.
- A submitted payment cannot simply be deleted. Correct by audited reversal/replacement. Paid-in-full and paid-late are outcomes, not editable free-text statuses.

**Worked example:** December rent $1,500.00; landlord enters/reconciles $1,100.00 allocated to December rent; $400.00 rent remains. If an authorized $50.00 late fee is approved and posted, the December total is $450.00. Without an approved fee, the December total is $400.00.

### 6.2 Late-fee safety

- Fee rules are **configured and approved by the landlord** after checking lease and local law; the app cannot infer the legal maximum.
- Store fee type (fixed/percentage), amount or rate, assessment date/grace rule, base (if percentage), one-time vs recurrence (MVP supports one-time), policy ID and effective dates.
- A scheduled candidate fee is **not automatically posted unless the approved policy explicitly allows automatic posting**. Default MVP behavior: propose the fee for landlord review/approval.
- Prevent duplicate posting for the same lease, month and fee-policy key. No compounding by default.
- Waivers and adjustments are separate audit events, not silent row overwrites.

### 6.3 Reconciliation and eligibility

- The landlord is responsible for deciding which payments actually cleared. The application cannot claim financial verification.
- **READY** is explicitly set for the target month after review; if a payment, adjustment, fee or hold changes for the target month, readiness is invalidated for affected notices until reviewed again.
- The overdue workflow must re-read the latest records immediately before sending. It skips a tenant if there is an unresolved payment, dispute, reconciliation hold, invalid contact, suppression, or no eligible balance.
- Historical balances/fees remain distinguishable from the month being noticed. Amounts in the message must match a stored calculation snapshot captured at send time.

### 6.4 Calendar rules

| Workflow | Rule | Example |
|---|---|---|
| Upcoming rent | Last day of current month minus **5 calendar days**; refers to next rent period | 2026-11-25 → December 2026 rent |
| Overdue | **6th calendar day** of the current rent month; fee eligibility calculated separately | 2026-12-06 → December 2026 unpaid balance |
| Renewal | Lease end date minus **2 calendar months**, clamping invalid target day to target month-end | 2027-06-30 → 2027-04-30; 2027-08-31 → 2027-06-30 |

Scheduling follows the **property's configured time zone**. Runs are once daily in an approximate hour window; exact-minute timing is not promised. Missed scheduled notices are reported and **not sent late automatically** without owner review.

### 6.5 Recipient and consent rules

- Upcoming rent: active tenant with a valid active/upcoming lease for the next rent period and approved channel, unless suppressed or already fully prepaid (configurable exclusion; default is to send to all eligible active tenants).
- Overdue: target rent period READY + positive eligible outstanding balance + no per-tenant hold; may include fee-only outstanding balance only if separately permitted and explicitly labeled.
- Renewal: active lease, expiration reminder due, no signed replacement lease, no termination, and approved channel.
- Send only to verified configured contact channels; suppress SMS for opt-out or missing consent. Respect provider-level STOP blocks and update application suppression records when known.
- Do not represent ordinary account messages as statutory demands, eviction notices, legal nonrenewal notices or guarantees of delivery.

## 7. Screens and fields

| Screen | MVP contents/actions |
|---|---|
| Dashboard | Rent charged, payments reconciled, unpaid rent, approved fees, prior balances, tenant counts, expiring leases, scheduler status and holds. |
| Tenants | Search/list, tenant contacts, unit, active flag, consent and communications preferences. |
| Leases | Lease terms, rent and due day, expiration timeline, renewal status, new signed term entry. |
| Rent & Payments | Period selector, charge/payment history, enter/reverse payment, allocate amounts, reconcile, hold/dispute and mark month READY. |
| Fees | Review fee candidates, approve/post, waive and audit manual adjustment. |
| Notifications | Preview/enable templates, run eligibility preview, send logs and error review/manual resend. |
| Settings | Time zone, sender identity, approved policy, admin access, test destinations and retention settings. |

## 8. Notification content

- **Upcoming rent:** tenant name, unit (optional), next month's rent and due date, payment instructions/contact, business identity.
- **Overdue:** rent period, unpaid rent amount, separately identified approved late fee, amount due (and optionally distinct earlier balance), date the statement reflects, action to take/contact. Do not claim a payment has not been made when it may simply not yet have been reconciled.
- **Renewal:** lease end date and invitation to discuss renewal; never imply an automatic new contract or undisclosed new rent.
- Email and SMS use separate approved templates. Avoid highly sensitive data or unnecessary details in SMS; support opt-out language as required by the chosen messaging service and applicable rules.

## 9. Nonfunctional requirements

- **Reliability:** Daily scheduler; no duplicate accepted sends; explicit unknown state on ambiguous transport outcomes; run log and failure alert.
- **Security:** Only landlord access; Sheet not publicly shared; no Twilio keys in HTML, Sheet or repository; server-side validation on every mutation.
- **Performance:** Typical tenant table and balance dashboard usable in under ~3 seconds for 50 tenants in normal Google conditions (target, not SLA).
- **Data integrity:** Stable IDs, controlled mutations, write locks, cents-based arithmetic, auditable reversals and deterministic derived balances.
- **Backup:** Initial full snapshot before migration and automated recurring backup to owner-controlled restricted Drive; tested restore exercise before launch.
- **Accessibility:** Readable mobile layout, labeled fields, keyboard-friendly actions, meaningful errors.
- **Operations:** No separate server/database/LLM; use Apps Script execution logs and owner email alerting; monitor service quotas.

## 10. MVP acceptance tests (release blockers)

| Test ID | Scenario | Required outcome |
|---|---|---|
| AT-01 | 28/29/30/31-day months | Upcoming reminder fires on correct month-end-minus-5 day, once per channel. |
| AT-02 | $1,500 rent, $1,100 reconciled rent payment | Unpaid rent $400; with approved $50 fee, due $450. |
| AT-03 | Two partial payments to same rent charge | Correct $ remaining; full audit history; no duplicate application. |
| AT-04 | Unreconciled or disputed payment exists | Overdue send held and landlord warned. |
| AT-05 | Entire eligible balance paid | No overdue notice. |
| AT-06 | Reconciliation not READY | No automatic overdue send for that month. |
| AT-07 | Fee waived / duplicate fee proposal | Waiver respected; only one fee posting per policy key. |
| AT-08 | Tenant has older debt but current rent paid | No inaccurate claim that current-month rent is unpaid. |
| AT-09 | June 30 / August 31 lease endings | Renewal sends April 30 / June 30; excludes renewed/terminated leases. |
| AT-10 | Trigger runs twice or times out after provider accepts | No automatic duplicate; ambiguous event marked REVIEW. |
| AT-11 | Missing email, SMS opt-out, invalid phone | Channel suppressed, other eligible channel can still send; logged. |
| AT-12 | Provider API error or expired credentials | Failure logged, owner alerted, safe retry available. |
| AT-13 | Spreadsheet backup/import | Opening balances reconcile to validated existing-sheet totals; recoverable backup confirmed. |
| AT-14 | Unauthorized user opens web URL | Access denied; no tenant data exposed. |
| AT-15 | Live test mode | Only designated test contact receives messages; production notice keys untouched. |

## 11. Success criteria

MVP is accepted when the landlord can manage rent/payment/lease records without direct sheet editing; every acceptance test passes; three schedules work in dry-run and live test; no overdue messages can bypass reconciliation gates; and actual communication results/unknowns are visible in the dashboard.

No acceptance criterion assumes messages are guaranteed to reach inboxes or handsets.

## 12. Dependencies, risks and unresolved questions

| Risk / dependency | Required response |
|---|---|
| Existing Sheet has no full tenant roster | Add complete Tenants and Leases tabs; migrate verified information. |
| Opening balances are summary-only | Import dated **opening balance adjustments** with evidence, avoid inventing historical payments. |
| Late-fee law/lease terms unclear | Disable late-fee posting and fee-inclusive notices until landlord approves policy and copy. |
| Consent or SMS registration missing | Keep SMS disabled; email-only pilot if permitted. |
| Google consumer-email quota reached | Preflight `MailApp` remaining quota, hold excess, alert owner; consider Workspace before launch. |
| Apps Script/SMS outage | Preserve pending/unknown events; alert owner; do not replay blindly. |
| Direct Sheet edits break ledger consistency | Protect structured tabs and use the web app after cutover; implement discrepancy detection. |
| Complex multi-year arrears and allocations | Keep separate per-period ledger; defer automated aging/collections beyond MVP. |

## 13. References

- Architecture: [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md)
- Incremental backlog and release gates: [`03-IMPLEMENTATION-PLAN.md`](03-IMPLEMENTATION-PLAN.md)
- Google Apps Script web apps: https://developers.google.com/apps-script/guides/web
- Google Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas
- Twilio US A2P 10DLC: https://www.twilio.com/docs/messaging/compliance/a2p-10dlc
