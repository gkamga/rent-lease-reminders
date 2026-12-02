---
name: notification-engineering
description: This skill should be used when the user asks to "change reminder scheduling", "work on rent, overdue or lease-renewal notices", "review notification eligibility", "touch email or SMS delivery modes", "fix SendLog idempotency or duplicate sends", or "test notification behavior with mocked providers". It separates accepted requirements from unapproved plans and covers dates, financial gates, consent, mode gates, provider failures, idempotency and evidence.
version: 1.0.0
---

# Notification Engineering

## Activation criteria

Use this skill when a task touches `src/notifications/`, notification decisions, reminder dates, `SendLog`/`RunLog`/`AuditLog`, email or SMS settings/modes, templates, provider adapters, consent/opt-out fields, or notification tests.

Do not use it for pure ledger arithmetic (use `apps-script-engineering` plus `financial-integrity-reviewer`) or for the general increment process (use `inc-workflow`).

## Accepted versus proposed — read this first

**Accepted and implemented:** INC-06's dry-run decision engine for `UPCOMING_RENT`, `OVERDUE_RENT` and `LEASE_RENEWAL` on `EMAIL` and `SMS`; the INC-07 email path (mode gate, planner, adapter, dispatcher, TEST isolation, retry/resolve); and the full INC-08 SMS path — the configuration gate (`SmsSettings.gs`), the owner/bulk authorization control, the isolated transport-injected Twilio adapter (`SmsAdapter.gs`), planner, dispatcher, provider status sync, opt-out suppression, the dual-channel scheduled dispatch path, and the Phase 2 hardening (SMS balance/registration LIVE gates, deduplicated owner alerts, owner-recorded inbound STOP via `reconcileSmsStop`). Email and SMS remain `DISABLED`; the one authorized TEST message was sent in a disposable sandbox and restored to `DISABLED`; the adapter's real transport is unreachable because `appsscript.json` has no `script.external_request` scope.

**Not authorized / not activated:** any live email or SMS send, the `script.external_request` (URL Fetch) scope that would enable the adapter's real transport, an inbound provider webhook/callback for STOP, Twilio Messaging Service / A2P registration, tenant consent attestation, a production trigger or a deployment. The Step 2 owner-attestation authorization and the SMS adapter/planner/dispatcher/status path that `docs/INC-08-STEP2-PROPOSAL.md` and `docs/INC-08-PLAN.md` described as future work are now implemented and merged; the remaining proposal items (inbound polling, a consent ledger) are still not authorized. Plans and proposals are not proof of code or authorization.

See `docs/INC-06-REPORT.md`, `docs/INC-07-REPORT.md`, `docs/INC-08-STEP1-REPORT.md` and `docs/INC-08-PHASE2-REPORT.md` for accepted evidence. The Twilio path exists as code but is not live; do not describe it as delivering messages or add the URL Fetch scope without authorization.

## Authoritative references

| Topic | Source |
|---|---|
| Functional requirements and acceptance tests | `docs/01-PRD.md` sections 5–6 and 10 |
| Notification engine, date rules, idempotency, security | `docs/02-ARCHITECTURE.md` sections 6–7 |
| Accepted INC-06 decisions | `docs/INC-06-REPORT.md`; `src/notifications/Eligibility.gs` header |
| Accepted email implementation | `docs/INC-07-REPORT.md`; `src/notifications/Email*.gs` |
| SMS scope | `docs/INC-08-PHASE2-REPORT.md`; `docs/INC-08-STEP1-REPORT.md`; `src/notifications/Sms*.gs` |
| SMS modes and properties | `docs/CONFIGURATION.md` |
| Remaining SMS design (inbound polling/consent ledger, provider activation) | `docs/INC-08-PLAN.md`, `docs/INC-08-STEP2-PROPOSAL.md` (proposal/plan, not proof of code) |
| Current status | `README.md` |

## Reminder scheduling and date boundaries

- **Upcoming rent:** the last day of the current month minus five calendar days; refers to the **next** rent period. Example: 2026-11-25 → December 2026 rent.
- **Overdue rent:** the 6th calendar day of the current rent month; refers to the current period and requires effective `READY`.
- **Lease renewal:** lease end date minus three calendar months, clamping an invalid target day to the target month's last day. Examples: 2027-06-30 → 2027-03-30; 2027-05-31 → 2027-02-28 (2027-02-29 in a leap year).
- Scheduling resolves the time zone in code order: `APP_TIME_ZONE` Script Property, then `Settings.timezone`, then the script time zone; no valid zone fails closed. (`docs/CONFIGURATION.md` describes only the Settings fallback.) `src/notifications/Calendar.gs` and `src/services/DateTime.gs` own the date math; do not reimplement month arithmetic in a dispatcher.
- Test leap years, month ends, DST transitions and the day before/on/after each boundary. The 6th is a date boundary, not a 24-hour timer.
- A missed run is reported, not silently backdated. Late notices require owner review.

## Verified financial data and reconciliation gates

- Notification amounts must match the stored ledger snapshot captured at send time. Recompute from current ledger state immediately before reservation; a stale UI preview is never sufficient authorization.
- The overdue workflow is blocked unless the target period is effectively `READY`, has no blockers or active holds, and the eligible outstanding total is positive. Readiness is invalidated by any later financial change.
- `computeReconciliationBlockers_` blocks on: unreconciled payments allocated to the period, active dispute holds covering the period, and `PROPOSED` late fees awaiting review.
- Unreconciled payments never reduce a balance and never satisfy a late-fee deadline. Only `RECONCILED` payments with active allocations to the relevant charges count.
- Prior-period balances, fees and other leases are shown separately and never silently offset the period being noticed.
- Dispute holds suppress overdue notices; under the accepted PD-01 rule they do **not** suppress ordinary upcoming-rent or renewal reminders. Do not generalize a hold into a blanket silence.
- Fee-only overdue notices require the separate `OVERDUE_FEE_ONLY_ENABLED` permission and explicit labeling. The default remains off.

## Late-fee eligibility

- Landlord policy (PRE-04): rent due the 1st, grace through the 5th at 11:59:59 PM `America/New_York`; late-fee eligibility begins the 6th. The grace deadline is inclusive.
- Eligibility is lease-specific: posted rent for that lease/period minus reconciled allocations whose `received_date` is on or before the deadline. Exclude other leases, tenants, periods, fees and prior balances.
- Fees are `PROPOSED` and require owner review. Approval requires a verified active per-lease policy and posts the fee; waiver and adjustment require a mandatory reason and apply only while `PROPOSED`. No automatic posting.
- Notification decisions must reflect the approved/waived/posted state. A waived fee is not unpaid; a proposed fee is not yet a charge.

## SMS authorization and consent — accepted state

- `tenantChannelEligibility_` checks contact and consent only: a valid email or E.164 phone, `email_allowed`, `sms_consent` and `sms_opt_out`. Tenant active status, lease coverage, holds and reconciliation are separate workflow gates; never treat the helper as the whole eligibility decision.
- Consent is explicit and never inferred from a phone number. `sms_opt_out` is sticky; START/UNSTOP never auto-clears it.
- Provider-level STOP/Advanced Opt-Out is authoritative when a provider path exists. Local suppression must be kept current; the application cannot prove every carrier-level STOP was observed.
- Missing phone, consent or permission suppresses the SMS channel only; the independent email channel is unaffected.
- The owner-attestation authorization control (single and bulk) is implemented and owner-gated. The INC-08 plan's inbound consent-sync engine (a webhook or polling service, an HMAC consent ledger) is **not implemented**; a STOP is reconciled either owner-recorded via `reconcileSmsStop` or from provider-confirmed status sync. Do not add consent storage, an HMAC ledger, a consent service, a webhook or polling under any other increment.

## Email and SMS mode gates

- `EMAIL_SEND_MODE` and `SMS_SEND_MODE` are independent. Each is `DISABLED`, `TEST` or `LIVE`; absent/empty means `DISABLED`.
- `TEST` is DEV-only; `LIVE` is PROD-only. Any other environment/mode pair fails closed.
- Each mode requires exact flag consistency, and the key names differ by channel. Email uses `EMAIL_ENABLED`, `LIVE_SEND_ENABLED` and `DRY_RUN_DEFAULT`; SMS uses `SMS_ENABLED`, `SMS_LIVE_SEND_ENABLED` and `SMS_DRY_RUN_DEFAULT`. There is no `EMAIL_LIVE_SEND_ENABLED` or `EMAIL_DRY_RUN_DEFAULT`.
- `DISABLED` accepts the enabled/live keys absent or `false` and the dry-run key absent or `true`. `TEST` requires enabled true, live false, dry run true; `LIVE` requires enabled true, live true, dry run false. See `docs/CONFIGURATION.md` for the full matrix.
- `FEE_AUTO_POST_ENABLED` must always be false; `REQUIRE_RECONCILIATION_READY` true/absent; `OVERDUE_FEE_ONLY_ENABLED` false/absent.
- A disagreement between Script Properties and the workbook `Settings` tab fails closed. Configuration checks must not make a network request or write evidence.
- The email kill switch (`EMAIL_KILL_SWITCH=true`) stops submission and alerts; the SMS kill switch (`SMS_KILL_SWITCH`) defaults **ON** and only explicit `false` permits TEST/LIVE. `DISABLED` still sends nothing.
- Never change committed modes, clear a kill switch, or enable TEST/LIVE as part of a code change.

## Provider integration and failure handling

- **Email:** `MailApp` is confined to `EmailAdapter.gs`. A completed `MailApp` call is `ACCEPTED_BY_GOOGLE`, not `DELIVERED_TO_INBOX`. Preflight the whole batch against quota and reserve capacity for owner alerts; hold the remainder rather than partially exceeding the cap.
- **SMS:** the adapter exists (`SmsAdapter.gs`, the only module allowed to reference `UrlFetchApp`/`api.twilio.com`) but the real transport is unreachable: `appsscript.json` has no `script.external_request` scope and `SMS_SEND_MODE` is `DISABLED`. The `TWILIO_*` keys are validated for presence only and never returned by configuration or health. Do not add the URL Fetch scope, a Twilio request outside the adapter, a webhook or a provider scope without explicit authorization.
- Treat timeouts, 5xx responses and lost responses as `UNKNOWN_REVIEW`; never blind-retry. A definite provider rejection is `FAILED` and requires owner retry with a reason and full revalidation.
- Check the kill switch and mode again immediately before submission. A reservation made under an old mode is not permission to send.
- Provider acceptance is not handset delivery. Record what is known and do not overclaim.

## Duplicate prevention and idempotency

- Canonical event key: `noticeType|id|reference|channel`, for example `UPCOMING_RENT|tenant_123|2026-12|EMAIL`. Email and SMS have independent keys; one channel failing does not block the other.
- `SendLog` states: `RESERVED → SUBMITTING → ACCEPTED` (or `FAILED` / `UNKNOWN_REVIEW`), with optional later `DELIVERED`/`UNDELIVERED`. `SUPPRESSED` and `HELD` are eligibility outcomes, not sends.
- Reserve the event key under the script lock **before** the provider call; finalize under a short lock **after** it. Never hold the lock during the network call.
- `classifyEventKeySendLog_` treats `RESERVED`, `SUBMITTING`, `ACCEPTED`, `DELIVERED`, `UNKNOWN_REVIEW` and `FAILED` as blocking; `FAILED` requires an explicit owner retry. Duplicate rows for one key are a data conflict, not a silent win.
- A TEST send must never write a production `SendLog` row or consume a production event key. Dry runs write only `RunLog`/`AuditLog`, and only when evidence recording is requested.
- Stale `RESERVED`/`SUBMITTING` attempts are recovered by the existing sweep; do not add a second sweeper.

## Delivery tracking and auditability

- Record event key, run id, notice type, tenant/lease/period, channel, masked recipient, amount snapshot, template version, status, provider id, error code and timestamps in `SendLog`.
- Record one `RunLog` row per run with status and eligible/sent/held/failed counts; append `AuditLog` entries for owner actions and state changes.
- Redact recipient values, phone numbers, message bodies and secrets in evidence, UI responses and logs. Store SIDs/status codes and payload digests, not raw bodies.
- The 300/300 fixture channel decisions, 3/3 aggregate run rows and 194/194 balances are regression oracles. Preserve them unless the increment explicitly changes a rule and the change is authorized.

## Mocked providers and synthetic tests

- Use `tests/helpers/apps-script.mjs` and `tests/helpers/email-runtime.mjs`. Fakes throw on unexpected access, which proves a test did not reach Google or a provider.
- Cover success, refusal, hold, malformed configuration, quota insufficiency, duplicate event key, concurrent reservation, provider timeout/5xx, stale attempt, owner retry/resolve, kill switch and mode boundaries.
- Use only synthetic tenants, `.test` email addresses and `555-01xx` phone numbers. Never put a real number, address or message body in a fixture, test, report or commit.
- Test the decision layer separately from the provider layer. A dry-run decision test does not prove a send path; a fake provider test does not prove Google-hosted behavior.

## Production notification safeguards

- Email and SMS remain disabled by default. No production trigger is installed; no deployment is authorized by a code change.
- The owner-only web app, owner identity gate and private workbook are preconditions, not options. Do not add an anonymous endpoint to receive callbacks or STOP messages.
- Any real TEST or LIVE send requires a new, explicit owner authorization naming recipients, notice types, maximum messages and time window. Prior authorization does not carry over.
- Do not claim delivery, activation or live verification without evidence. Local tests and fake providers are not live verification.

## Pitfalls and failure scenarios

- **Proposal treated as code:** implementing an inbound consent webhook, consent ledger or provider activation because a plan or proposal describes it. The merged SMS path is the accepted scope; anything beyond it still needs explicit authorization.
- **Rule change smuggled in:** altering eligibility, dates, holds or fee logic while adding a channel. INC-06/07/08 require reuse of the accepted decision engine.
- **Send before reserve:** calling the provider before the `SendLog` reservation creates duplicates under concurrency.
- **Lock around the provider:** holding the script lock during `MailApp`/`UrlFetchApp` blocks every writer and risks lock timeout.
- **Auto-retry after timeout:** creates a second message that cannot be recalled. Use `UNKNOWN_REVIEW`.
- **Stale snapshot:** using a preview captured before a payment, hold or fee change. Re-read and revalidate immediately before reservation.
- **Bypassing READY:** sending an overdue notice from a cached "ready" flag or an owner override that does not exist.
- **PII in evidence:** raw phone numbers, email addresses, message bodies or provider credentials in `SendLog`, `RunLog`, `AuditLog`, UI output or logs.
- **Mode drift:** enabling TEST/LIVE, flipping a kill switch, or accepting a Settings/Script-Property conflict during a harmless-looking change.
- **Quota exhaustion:** sending the batch and leaving no capacity for owner alerts. Preflight the whole batch.

## Validation commands

```bash
node --test tests/notifications.test.mjs tests/notification-calendar.test.mjs tests/email-*.test.mjs tests/sms-settings.test.mjs tests/holds.test.mjs tests/late-fee.test.mjs
npm run lint
npm test
npm run check
```

Report exact Node and Python counts. Do not report a dry-run or fake-provider result as a live delivery.
