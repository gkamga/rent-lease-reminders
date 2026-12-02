# Minimal Technical Architecture

**Product:** Rent & Lease Reminder Manager  
**Architecture version:** 1.0 · **Date:** 2026-11-19  
**Design target:** One landlord; ~50 tenants; minimal operating costs and maintenance  
**PRD:** [`01-PRD.md`](01-PRD.md)

## 1. Decision summary

**Choose:** Google Apps Script HTML web app + **the landlord's existing Google Sheets workbook** + Apps Script time-based trigger + Google `MailApp` + Twilio Programmable Messaging.

This is a scheduled, rules-based application—not an AI agent. There is **no** independently hosted API, Kubernetes instance, cloud VM, external database, LLM or always-on worker. The Apps Script deployment is both web application and server-side execution environment.

### Why this is appropriate

- Existing Google Sheets investment is preserved.
- ~50 tenants are compatible with low-volume, batch-driven workflows.
- Owner can access the dashboard via a private URL with Google authentication; no tenant-facing account system.
- App and scheduled jobs operate under the landlord's authorized Google account without an always-running computer.
- Google Sheets is suitable for this MVP **if** writes are serialized, audit data is append-oriented, and changes are controlled through the app.

**Do not migrate to PostgreSQL or build a separate frontend/backend unless** multi-landlord support, multi-user access, high-volume financial transactions, extensive reporting or complex authorization becomes a real requirement.

## 2. Context / system diagram

```mermaid
flowchart TB
    L[Landlord browser\nGoogle account] -->|Owner-only HTTPS web app| UI[Apps Script HTML Service\nDashboard and forms]
    UI -->|google.script.run| API[Apps Script server functions\nvalidate + authorize + transact]
    API <--> SHEET[(Existing Google Sheet\nplus structured ledger tabs)]
    API --> LOG[Run / send / audit records\nin same workbook]
    API -->|MailApp| GMAIL[Google mail service]
    API -->|UrlFetchApp API request| TWILIO[Twilio SMS]
    TRIG[Time-driven Apps Script trigger\nonce daily] --> JOB[Eligibility + scheduling engine]
    JOB --> API
    JOB -->|Run result alerts| OWNER[Landlord email]
    BAK[Backup trigger] --> DRIVE[(Private Drive backups)]
    SHEET -.-> BAK
```

**Trust boundary:** Only authenticated owner actions and internal scheduled jobs may read/change financial records. Tenants are message recipients only. The browser never receives Twilio credentials or raw unrestricted Sheet access tokens.

## 3. Runtime components and responsibilities

| Component | Choice | Responsibilities | Constraints |
|---|---|---|---|
| Web UI | Apps Script `HtmlService` + vanilla HTML/CSS/JS | Dashboard, form validation, previews, status/history | Server is authoritative; no credentials in client code. |
| Server | Apps Script `.gs` / JavaScript modules | Validation, owner authorization, balance calculations, mutations, reporting | Keep handlers thin and business logic testable. |
| Storage | Existing Google Sheet; structured tabs | Lease/payment/fee/send data and unpaid summary | Protect sheets from casual direct edits after migration. |
| Time scheduler | One installable time-driven trigger | Daily eligibility checks; scheduled work, backup / monitoring | Approximate execution time; not exact-minute service. |
| Email | `MailApp.sendEmail` | Approved notification templates and owner alerts | Sender quota; API call success != inbox delivery. |
| SMS | Twilio Messages API via `UrlFetchApp` | SMS send with provider ID/result | US 10DLC registration and channel consent needed. |
| Monitoring | RunLog + landlord email | Job errors, holds, missing reconciliation, quotas | Owner must review alerts. |
| Deployment | Apps Script project + `clasp` | Versioned deployments, environment setup, script publishing | No separate hosting billing. |

**No AI service** in MVP. Business rules must be deterministic and independently testable.

## 4. Data ownership, migration and integrity

**Authoritative location:** One existing landlord-owned Google Sheets **workbook**. The current **Unpaid Rent** tab is retained as the official visible balance summary; it becomes a **derived, read-only projection** of the new transaction tabs after migration. Underlying charge/payment/adjustment entries are the source facts used to calculate it. This reconciles the existing-sheet requirement with a reliable audit trail.

### 4.1 Tab-level schema

Names below are canonical; use a data dictionary and schema version stored in `Settings`.

| Tab | Key columns (minimum) | Write rule |
|---|---|---|
| `Tenants` | `tenant_id`, `name`, `property`, `unit`, `email`, `phone_e164`, `active`, `email_allowed`, `sms_consent`, `sms_opt_out`, `updated_at` | Editable with audit. |
| `Leases` | `lease_id`, `tenant_id`, `start_date`, `end_date`, `rent_cents`, `due_day`, `status`, `renewal_status`, `superseded_by_lease_id`, `updated_at` | New signed term = new lease ID; never overwrite historical terms. |
| `Charges` | `charge_id`, `lease_id`, `tenant_id`, `rent_period`, `category`, `amount_cents`, `due_date`, `policy_id`, `status`, `created_at`, `created_by`, `unique_key` | Ledger-style rows for `RENT`, `LATE_FEE`, `OPENING_BALANCE`, `ADJUSTMENT/CREDIT`; corrections audited. |
| `Payments` | `payment_id`, `tenant_id`, `received_date`, `amount_cents`, `reference`, `status`, `reconciled_at`, `reconciled_by`, `reverses_payment_id`, `created_at` | Append/reverse; never silently delete financial history. |
| `Allocations` | `allocation_id`, `payment_id`, `charge_id`, `amount_cents`, `status`, `created_at` | Explicit attribution; one payment may cover multiple charge items. |
| `FeePolicies` | `policy_id`, `lease_id_or_scope`, `type`, `amount_or_rate`, `base`, `effective_from`, `grace_rule`, `approved_by`, `active` | Landlord-controlled. |
| `Reconciliation` | `rent_period`, `status`, `ledger_revision`, `marked_ready_by`, `marked_ready_at`, `invalidated_at`, `note` | Monthly `OPEN` or `READY` gate. |
| `Holds` | `hold_id`, `tenant_id`, `rent_period_or_lease_id`, `reason`, `active`, `created_at`, `cleared_at` | Suppress disputed notices. |
| `Templates` | `template_id`, `notice_type`, `channel`, `subject`, `body`, `version`, `approved_by`, `active` | Approved copy only. |
| `SendLog` | `event_key`, `run_id`, `notice_type`, `tenant_id`, `lease_id`, `rent_period`, `channel`, `recipient_masked`, `amount_snapshot_cents`, `template_version`, `status`, `provider_id`, `error_code`, `attempted_at`, `updated_at` | Reserved before send; finalized after provider response; no duplicate accepted key. |
| `RunLog` | `run_id`, `job_name`, `scheduled_for`, `started_at`, `ended_at`, `status`, `eligible_count`, `sent_count`, `held_count`, `failed_count`, `error_summary` | Append per run. |
| `AuditLog` | `audit_id`, `at`, `actor`, `action`, `entity_type`, `entity_id`, `reason`, `before_redacted`, `after_redacted` | Append only via application. |
| `Settings` | `key`, `value`, `updated_at`, `updated_by` | No secrets; includes timezone, feature flags, schema version. |
| `Unpaid Rent` | existing fields + `tenant_id`, `rent_period`, `unpaid_rent_cents`, `unpaid_fee_cents`, `prior_balance_cents`, `total_due_cents`, `review_status`, `last_calculated_at` | **Derived from ledger**; protected after cutover. |

For this scope, a separate `Properties` table is not required unless the landlord manages differing time zones or configurations. `property` and `unit` remain on the tenant/lease records for MVP.

### 4.2 IDs, invariants and concurrency

- Generate opaque stable IDs (`tenant_id`, `lease_id`, etc.); never use row index as an identifier.
- Canonical rent charge unique key: `lease_id|YYYY-MM|RENT`. Canonical automatic fee unique key: `lease_id|YYYY-MM|policy_id|LATE_FEE`.
- Payment allocations must total **no more than** the reconciled payment and cannot assign money to unrelated tenants. Excess is unapplied credit, not a negative charge balance.
- Record every financial mutation in `AuditLog` and increment a logical ledger revision for the affected rent period; invalidate its `READY` state as appropriate.
- Use `LockService.getScriptLock()` for all read-modify-write operations on shared tabs. Read state, validate invariants, append/modify atomically **under the lock**, then release; no network call while holding the lock.
- Storage is not a relational database: emulate uniqueness/idempotency in the service layer; perform consistency checks and backups. Fail closed if headers/schema mismatch.
- Financial arithmetic uses signed **integer cents**; never perform money calculations using JavaScript floating-point dollars.

### 4.3 Data migration strategy

1. Clone/back up the original workbook with its original tabs and sharing settings.
2. Inventory actual columns, formulas, unique tenants, outstanding balances, phone formats, date formats and missing lease terms.
3. Generate preview mapping of original rows to tenant/lease/month identifiers; landlord approves mismatches.
4. If only current balances are known, create explicit `OPENING_BALANCE` items referencing the original row/date; **do not fabricate historical payments**.
5. Reconcile total and per-tenant/period balances against source, with documented adjustments signed off by landlord.
6. Cut over: protect ledger and `Unpaid Rent` summary; edit through web app; original retained as snapshot for rollback.
7. Add schema migration/version check and restore rehearsal. No destructive migration without backup.

## 5. Application interface and backend contracts

Use `google.script.run` for asynchronous UI-to-server calls. The client may format values for display but **must not supply trusted calculated balances or arbitrary Sheet ranges**.

| Server action | Inputs | Returns / side effects |
|---|---|---|
| `getDashboard(period)` | Validated `YYYY-MM` | Derived totals, expiring leases, pending actions. |
| `listTenants(filters)` | Search / active filters | Sanitized tenant list, no secrets. |
| `saveTenant(payload)` | Tenant fields + expected version | Upsert, audit log, change detection. |
| `saveLease(payload)` | Signed lease terms / renewal status | New lease term or update allowed metadata; audit. |
| `recordPayment(payload)` | Amount, date, reference, allocations | New unreconciled payment ID; no auto banking claim. |
| `reconcilePayment(paymentId)` | Owner-confirmed payment ID | Sets reconciled state, updates balances, invalidates readiness. |
| `reversePayment(id, reason)` | Payment ID + mandatory reason | Reversal entry, audited recalculation and readiness invalidation. |
| `previewFee(period, tenantId)` | Period and tenant | Eligible candidate and policy proof, no posting. |
| `approveFee(candidateId)` | Candidate/policy + owner confirmation | Unique approved fee charge, ledger revision, audit. |
| `setMonthReady(period)` | Period + review confirmation | Checks no blocking unresolved records; marks READY at current revision. |
| `setHold(payload)` | Tenant/period/reason/active | Sets or clears suppression, audit. |
| `previewNotifications(type, date)` | Notice type + calendar date | Redacted recipients, computed amounts, send/hold reasons. |
| `getSendHistory(filters)` | Date/tenant/type | Run and send state, error codes, provider IDs. |
| `runTestSend(payload)` | Approved test recipient/template | Sends sandbox/test-mode message; no production event keys. |

Every public server action must check the user is the configured administrator and validate types, amounts, permitted transitions and ownership of target IDs. Avoid exposing arbitrary CRUD or generic `readSheet/writeSheet` endpoints.

## 6. Notification engine

### 6.1 Scheduler

- Install **one daily time-driven trigger** (`dailyDispatcher`), running in a configured local hour window. A second weekly backup trigger is acceptable.
- At each run: acquire job lock; determine local date; identify due workflow(s); create a `RunLog`; refresh derived status; enforce month readiness and holds; select recipients; reserve sends; send through channel adapters; persist results; alert on exceptions.
- **Date calculations:** month-end minus five days; current-month sixth; lease-end minus three calendar months with target-month-day clamp. Unit-test leap years and month boundaries.
- Produce next-due views for landlord. If a job is missed, mark `MISSED`, alert, and require owner review to authorize a late send; do not silently backdate communications.

### 6.2 Delivery selection and idempotency

Canonical event key examples:

```text
UPCOMING_RENT|tenant_123|2026-12|EMAIL
OVERDUE_RENT|tenant_123|2026-12|SMS
LEASE_RENEWAL|lease_789|2027-06-30|EMAIL
```

A single notice has independent email and SMS event keys; failure in one channel does not prevent the other eligible channel from sending.

```mermaid
flowchart TD
    A[Due workflow] --> B[Compute eligible tenants and latest balances]
    B --> C{Ready, allowed, not held?}
    C -- No --> H[Record held/suppressed reason]
    C -- Yes --> D{Event key already reserved/accepted?}
    D -- Yes --> K[Skip; no automatic duplicate]
    D -- No --> E[Reserve event under lock]
    E --> F[Submit via MailApp / Twilio]
    F --> G{Provider result known?}
    G -- Accepted --> I[Log ACCEPTED with provider ID if available]
    G -- Failed --> J[Log FAILED, alert / review]
    G -- Timeout/unknown --> U[Log UNKNOWN_REVIEW; no auto-retry]
```

**State model:** `RESERVED → SUBMITTING → ACCEPTED` (or `FAILED` / `UNKNOWN_REVIEW`); optionally `ACCEPTED → DELIVERED` / `UNDELIVERED` via Twilio status query. `SUPPRESSED`/`HELD` are eligibility outcomes, not provider deliveries.

**Important limitation:** A Sheet write and an external provider API call cannot be committed as one transaction. Exactly-once delivery cannot be guaranteed. The system aims for **no automated duplicate submission** and escalates ambiguous results for manual review rather than optimistic retries.

### 6.3 Adapters and message semantics

- **Email:** `MailApp`; record script call completion as `ACCEPTED_BY_GOOGLE`, not `DELIVERED_TO_INBOX`. Preflight account quota before batch; reserve quota for owner alerts if possible.
- **SMS:** Twilio Messages REST endpoint; use Messaging Service or registered number; record returned message SID and initial status. Twilio `accepted/sent` is **not** equivalent to handset delivery. Optional later status polling via GET by SID; avoid publicly exposed callback URL in MVP.
- **Consent:** Check application permission/opt-out **and** provider-managed STOP/opt-out behavior; operational process must keep local suppression current. Inbound SMS responses are not automatically processed.
- **Template rendering:** Only approved placeholder set (`tenant_name`, `property_unit`, `rent_period`, `due_date`, `unpaid_rent`, `late_fee`, `prior_balance`, `total_due`, `lease_end`, `contact_details`). Escaping, formatting and maximum length enforced. No arbitrary text execution.
- Re-check account eligibility and ledger revision **immediately before** reserving a send. A stale UI preview is never sufficient authorization.

### 6.4 Dispatch example pseudocode

```js
function dailyDispatcher() {
  const today = propertyLocalDate();
  const dueTypes = determineDueNoticeTypes(today);
  for (const type of dueTypes) {
    const recipients = computeEligibility(type, today); // fresh ledger, holds, consent
    for (const recipient of recipients) {
      for (const channel of eligibleChannels(recipient)) {
        const reservation = reserveEventUnderLock(type, recipient, channel);
        if (!reservation.created) continue;
        try {
          const result = providerAdapter(channel).send(reservation.payload);
          finalizeEventUnderLock(reservation.key, result);
        } catch (error) {
          markUnknownOrFailedSafely(reservation.key, error);
        }
      }
    }
  }
  finalizeRunAndAlertOnExceptions();
}
```

`markUnknownOrFailedSafely` must distinguish a definite provider rejection from a timeout or lost response; the latter is **UNKNOWN_REVIEW**.

## 7. Security model

1. **Deployment:** Run as the landlord/deployer, accessible **only to that owner**. Never deploy `execute as me` with anonymous or `anyone with link` access. Fail closed if active-user identity cannot be confirmed where checked.
2. **Least privilege:** Private workbook and backup folder; project collaborators restricted; no tenant credentials; minimize Google OAuth scopes.
3. **Secrets:** Twilio account credentials in Apps Script `PropertiesService.getScriptProperties()` (or an approved secret store if adding editors later). Only owner/trusted script editors may see or alter script properties; do not put secrets in `Settings`, GitHub, logs or client HTML.
4. **Input validation:** Reject unexpected fields, HTML injection, malformed phone/email, invalid lease dates, non-integer currency, unauthorized operations and unsafe template variables.
5. **Audit and privacy:** Keep business-relevant events, redact recipient/contact values in operational logs where practical; use access-controlled Sheet and Drive retention. Do not store SSNs or banking credentials.
6. **Messaging compliance:** Review tenant consent, Twilio A2P 10DLC registration and opt-out workflow before SMS goes live; landlord/legal advisor approves late-fee and lease notices for local law.
7. **Recovery:** Restricted backup snapshots, documented versioned deployment rollback, operator procedure for provider outages, and tested restoration.

**Future multi-user access is a redesign trigger**, not a simple switch from `only myself` to `anyone`. It would require explicit identity verification, authorization, tenant-data separation and harder concurrency constraints.

## 8. Repository layout and developer workflow

```text
rent-lease-reminders/
├── docs/
│   ├── 01-PRD.md
│   ├── 02-ARCHITECTURE.md
│   └── 03-IMPLEMENTATION-PLAN.md
├── src/
│   ├── appsscript.json
│   ├── Code.gs                 # doGet + public handlers
│   ├── services/              # ledgers, leases, reconciliations, policies
│   ├── notifications/         # dates, eligibility, templates, idempotency
│   ├── integrations/          # Sheets, MailApp, Twilio, backup
│   └── ui/                    # HTML/CSS/client JavaScript
├── tests/                     # pure JavaScript business-rule tests and fakes
├── scripts/                   # optional clasp deployment/seed/validation
├── .clasp.json.example        # placeholders only
├── .gitignore
└── README.md
```

Use `clasp` for Apps Script synchronization and Git for code review/versioning. Keep pure calendar/ledger/eligibility functions decoupled from Apps Script globals so they can be unit tested locally with Node.js. Tests should use fake sheets, mail and SMS services; no production credentials or phone numbers.

## 9. Environments, delivery and operational procedures

**Recommended:** Two separate Apps Script projects and Google workbooks: `DEV/TEST` with synthetic tenants and `PROD` with real records. Use separate Twilio test credentials or a strictly isolated test number; never send production messages during automated tests.

**Production deployment checklist:**

1. Workbook backed up and imported/reconciled; protected ranges configured.
2. Owner-only deployment and actual unauthorized-access test passed.
3. Script secrets set only in production; `Settings` has no credentials.
4. Sender identity, SMS consent, required registration and templates approved.
5. Trigger installed once; duplicate-trigger check and expected time zone verified.
6. Dry-run all three workflows and cross-month tests; live send to approved test contacts.
7. Daily-run alert and exception monitoring configured; restore plan rehearsed.
8. Business owner signs off on reconciliation and fee rules; then enable production sends.

**Daily operations:** Landlord enters/reconciles payments and resolves holds. Before the sixth, landlord marks the rent month READY. The system handles due schedules and produces a run summary. After failures, owner reviews UNKNOWN events before authorizing any resend.

**Backups:** Take a full pre-migration backup; schedule weekly restricted Drive workbook copies and keep at least 12 recent snapshots or the agreed retention period. Verify a restore with synthetic data during pilot. Note that backups may contain tenant personal data and require controlled access.

## 10. Capacity, costs and constraints

- At 50 tenants, a typical month has up to 50 upcoming emails, up to 50 upcoming SMS, and at most 50 overdue messages/channel, plus occasional renewal reminders; true count depends on balances and consents.
- Google consumer MailApp daily recipient quota is finite (currently documented as 100/day for consumer accounts), so overlapping workflows, owner alerts and test sends can hit limits. Check remaining quota every run; consider one-user Google Workspace for business reliability.
- Apps Script execution/runtime, URL Fetch, MailApp and trigger quotas can change; log quota exceptions and avoid assuming availability guarantees.
- Twilio incurs number, SMS segments/carrier and registration/campaign fees; the planning budget is **approximately $5–$20/month** on an existing Google account, subject to actual campaign tier and traffic. Do not hard-code price assumptions.
- The solution is a best-effort low-volume administrative tool, **not** a payment processor, regulated accounting ledger or statutory-notice platform.

## 11. Acceptance mapping and exit criteria

- Functional needs and test IDs: [`01-PRD.md`](01-PRD.md), sections 5 and 10.
- Build order, gates, configuration/secrets checklist, deployment and pilot: [`03-IMPLEMENTATION-PLAN.md`](03-IMPLEMENTATION-PLAN.md).
- **Go-live gate:** no unauthorized access, no unapproved fee posting, no notices without reconciliation/consent, no silent duplicate submissions, and a recoverable backup.

## 12. Primary platform references

- Web app execution/access model: https://developers.google.com/apps-script/guides/web
- Installable scheduled triggers: https://developers.google.com/apps-script/guides/triggers/installable
- Apps Script quotas: https://developers.google.com/apps-script/guides/services/quotas
- `MailApp`: https://developers.google.com/apps-script/reference/mail/mail-app
- Twilio Message statuses/API: https://www.twilio.com/docs/messaging/api/message-resource
- US A2P 10DLC: https://www.twilio.com/docs/messaging/compliance/a2p-10dlc
