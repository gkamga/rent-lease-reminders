# INC-08 Step 2 — Simplified SMS Authorization Design

**Status:** **Proposal only — not authorized for implementation.** No code, provider call, credential, SMS, trigger, deployment, manifest scope or production configuration change is authorized or performed by this document. PR #6 remains documentation-only.

**Revision:** 4 (2026-11-23). This revision replaces the Step 2 scope at the owner's direction. Revisions 1–3 proposed a large consent infrastructure: a dedicated consent service, an HMAC suppression ledger with sharding, a write-ahead journal, an inbound consent reconciliation engine, a complex consent state machine and consent-specific Script Properties. The owner has rejected that architecture and finalized the simplified business requirements in §1.1. Revision 4 is a full rewrite; the superseded design remains available in Git history and is summarized in §1.3. It does not change the authorization state: Step 2 remains unauthorized.

**Baseline:** accepted `main` at `1fbff42` (INC-08 Step 1 merged and closed).

**Companion:** [`INC-08-PLAN.md`](INC-08-PLAN.md) — §§5.2–5.3, 5.8, 6.1–6.3, 8.8, 11.1 (Steps 2a/2b), 12.3 (PD-43, PD-45, PD-46, PD-64, PD-65) and 14.4. The plan records the status of this revision.

**Audience:** Landlord/owner, developer, QA/reviewer.

This proposal defines a small, reviewable Step 2: an owner authorization control on the existing tenant screen, a bounded bulk authorization action, an `AuditLog` evidence record for every change, and a pure send-eligibility helper that preserves the existing opt-out and notification rules. It adds no provider path, no background job, no consent-specific storage and no new schema object.

---

## 0. Authorization state and stop point

Step 1 (SMS configuration gate) is implemented and merged. **Step 2 is not authorized.**

This proposal deliberately stops before implementation. It does **not**:

- add a Twilio account, number, Messaging Service, credential, registration or provider test;
- make any `UrlFetchApp` call or any other external network request;
- send, schedule or preview a real SMS;
- add a trigger, deployment or OAuth scope;
- change the manifest, the workbook schema, the INC-06 decision rules, the INC-07 email path or any financial rule;
- create a `SmsAdapter`, `SmsDispatcher`, `SmsPlanner`, `SmsTesting` or `SmsConsentService` module;
- add a consent tab, column, ledger, journal, suppression key or runtime property;
- enable `SMS_SEND_MODE=TEST` or `LIVE`, or clear `SMS_KILL_SWITCH`.

**Stop point:** owner review of §1 and §13. Implementation begins only after the owner approves this simplified Step 2 scope. Approval is **architectural only**; the legal question of whether the signed-lease initials process satisfies applicable consent law remains an owner/legal determination (§12).

---

## 1. Final scope

### 1.1 Owner requirements and where they are addressed

| # | Requirement | Design |
|---|---|---|
| 1 | Reuse the existing `sms_consent` field. | §2.1. No new consent field, tab, column or property. |
| 2 | SMS recipients are explicitly authorized by the landlord after verifying affirmative initials in the signed lease. | §3.1–3.3. The owner selects the tenant's `lease_id` and attests to the initials; the application records the attestation. |
| 3 | Unverified tenants default `sms_consent=false`. | §2.2. New and imported tenants default false; the one-time legacy reset removes unverified `true` values. |
| 4 | Add an "SMS reminders authorized" checkbox to the existing tenant management screen. | §5.1. The existing "SMS consent" checkbox is replaced; it is a controlled authorization action, not a plain form field. |
| 5 | Support bulk authorization of selected tenants, with confirmation that each selected tenant has valid signed-lease authorization. | §5.2. Per-tenant `lease_id`, per-tenant attestation, exact confirmation phrase, all validation before any write. |
| 6 | Record authorization changes and lease references in the existing `AuditLog`. | §4. One audit row per tenant with `lease_id`, optional document reference, actor, time and before/after. |
| 7 | Send SMS only to eligible tenants with `sms_consent=true`, valid phone numbers and no opt-out/provider suppression. | §6. `evaluateSmsConsentGate_` returns `allow` only when all conditions hold; provider block remains authoritative. |
| 8 | Retain `sms_opt_out` and Twilio Advanced Opt-Out protections. | §6.2. The field, the existing eligibility check and the provider block are unchanged. |
| 9 | Prevent automatic re-enablement following a provider opt-out. | §6.2. Nothing in Step 2 clears `sms_opt_out`; START is not authorization; only an explicit owner action with evidence may clear it in a later step. |
| 10 | Preserve existing notification eligibility and idempotency safeguards. | §7. `Eligibility.gs`, `SendLog`, event keys and the 300-decision oracle are untouched. |

### 1.2 In scope

1. A pure consent module: boolean parsing, send-eligibility evaluation, authorization validation, audit payload builders, redaction.
2. Owner-gated authorization RPCs: single, bulk and revoke.
3. A one-time, owner-run reset of legacy `sms_consent=true` values that have no signed-lease authorization.
4. The tenant-screen checkbox and bulk selection dialog.
5. Tenant-save and import guards that force unverified tenants to `false` and refuse a direct consent change.
6. `AuditLog` evidence for every authorization, revocation and reset.
7. Tests, documentation and a Step 2 implementation report.

### 1.3 Explicitly removed from the proposed architecture

The following earlier proposals are **withdrawn** and are not part of Step 2:

| Withdrawn component | Reason |
|---|---|
| Dedicated `SmsConsentService.gs` and state-store abstraction | The existing `TenantLease.gs` locked write path is sufficient. |
| HMAC suppression ledger, sharded entries and hash key | `sms_opt_out` plus the provider block already provide the required suppression. |
| Write-ahead replay journal and crash-replay protocol | Step 2 has no batch state machine; writes are small, locked and audited. |
| Inbound consent reconciliation engine, watermark, processed SIDs and synthetic fixtures | Inbound polling is not part of this Step 2. The approved plan's later inbound step is unchanged and remains unauthorized. |
| Seven-state consent state machine and strict evidence-level verification | Replaced by a four-condition send gate and a boolean authorization record. |
| Consent-specific Script Properties, `SMS_CONSENT_TEXT_VERSIONS`, `recipient_hash`, `kfp`, `generation` and `checksum` | No consent-specific runtime storage is added. |
| `S2-D1`–`S2-D12` decision table | Superseded by the finalized owner requirements in §1.1. |

If a future step needs inbound polling, suppression ledgers or a larger consent history, it must be separately proposed and authorized. Step 2 does not leave half-built infrastructure behind.

### 1.4 Sequencing

| Sub-step | Deliverable | Provider? | Sends? |
|---|---|---|---|
| **2A — Authorization** | Pure consent helpers, single/bulk/revoke RPCs, legacy reset, `AuditLog` evidence, tenant-save and import guards, tenant-screen checkbox and bulk dialog. | No | No |
| **2B — Send gate and regression** | `evaluateSmsConsentGate_`, opt-out preservation assertions, status aggregation, regression proof that eligibility and idempotency are unchanged. | No | No |

Both sub-steps stay entirely offline and code-only.

---

## 2. Data model

### 2.1 Reused fields

Step 2 reuses existing `Tenants` fields and adds no column:

| Field | Meaning in Step 2 | Values |
|---|---|---|
| `sms_consent` | The owner's explicit authorization to send SMS reminders, recorded after verifying affirmative initials in the signed lease. | `true` / `false`; blank is treated as `false`; any other value is treated as `false` and reported for correction. |
| `sms_opt_out` | Sticky local suppression mirroring the provider block. | `true` / `false`; blank is treated as `false`. Step 2 never writes `false` to this field. |
| `phone_e164` | Destination and validity check. | Bare E.164 or blank. |
| `active` | Tenant eligibility. | Existing boolean-like values. |
| `updated_at` | Refreshed when an authorization or revocation changes the tenant row. | Existing timestamp format. |

The existing `Leases` tab supplies the lease reference. No lease column is added to `Tenants`; the authorization audit row records the `lease_id` and the optional document reference.

### 2.2 Defaults and legacy data

- A new tenant is created with `sms_consent=false` and `sms_opt_out=false`.
- An imported tenant defaults both fields to `false`; an import that supplies `true` is coerced to `false` with a warning unless the owner uses the authorization control afterward.
- A phone number never implies consent.
- **Legacy reset.** Existing workbooks may contain `sms_consent=true` values created by the old tenant form, an import or a direct edit, with no signed-lease authorization record. Step 2 therefore includes a one-time, owner-run reset (`resetLegacySmsConsent`) that:
  1. refuses if any `SMS_CONSENT_RECORDED` audit row already exists;
  2. sets `sms_consent=false` for every tenant currently `true`;
  3. leaves `sms_opt_out`, `phone_e164` and every other field unchanged;
  4. writes one `SMS_CONSENT_RESET_UNVERIFIED` audit row per changed tenant and one summary row;
  5. reports the count so the owner can re-authorize the verified tenants in bulk.

  The reset is safe because no SMS send path exists in Step 2. It is audited and cannot run twice through the RPC once an authorization record exists.

### 2.3 Why no consent-specific storage

The `AuditLog` already provides append-only, owner-readable evidence with actor, timestamp, action and redacted payloads. The tenant boolean is the operational state; the audit row is the evidence of why it changed. A separate consent tab, ledger or property family would duplicate this without adding a needed capability. If authorization history volume later requires a dedicated tab, that is a separate schema decision (PD-43), not part of Step 2.

---

## 3. Authorization model

### 3.1 What the owner verifies

Before authorizing a tenant, the owner verifies the signed lease and confirms:

1. the lease belongs to that tenant;
2. the lease contains the approved SMS-reminder clause or addendum;
3. the tenant (or every tenant on the lease) placed **affirmative initials** next to that clause;
4. the phone number to be used is the tenant's current number.

The application cannot read the lease document. It records the owner's attestation and the `lease_id` as evidence; it does not claim to have verified the initials itself.

### 3.2 Single authorization

`recordSmsConsentAuthorization(request, confirmation)` where `request` is `{tenantId, leaseId, documentReference, initialsAttested}`:

| Check | Refusal |
|---|---|
| Caller is the active owner. | `SMS_AUTHORIZATION_OWNER_REQUIRED` |
| Tenant exists and is not a duplicate id. | `SMS_AUTHORIZATION_TENANT_NOT_FOUND` |
| `leaseId` is present. | `SMS_AUTHORIZATION_LEASE_REQUIRED` |
| `leaseId` exists and belongs to the tenant. | `SMS_AUTHORIZATION_LEASE_NOT_FOUND` / `SMS_AUTHORIZATION_LEASE_MISMATCH` |
| The lease is not superseded or ended before the authorization date, unless the owner records a renewal reference. | `SMS_AUTHORIZATION_LEASE_INACTIVE` (warning or refusal per owner decision, §13) |
| `documentReference` is optional but, when supplied, is non-empty bounded text. | `SMS_AUTHORIZATION_REFERENCE_INVALID` |
| `initialsAttested === true`. | `SMS_AUTHORIZATION_ATTESTATION_REQUIRED` |
| Exact confirmation phrase matches. | `SMS_AUTHORIZATION_CONFIRMATION_REQUIRED` |
| The change is not a no-op. | `SMS_AUTHORIZATION_ALREADY_SET` |

On success, in one locked operation:

1. set `sms_consent=true` and refresh `updated_at`;
2. append one `SMS_CONSENT_RECORDED` audit row;
3. leave `sms_opt_out` unchanged — an authorized tenant who has opted out remains unsendable.

### 3.3 Bulk authorization

`recordSmsConsentAuthorizationBulk(items, confirmation)` where `items` is an array of `{tenantId, leaseId, documentReference, initialsAttested}`.

Rules:

1. The caller is the active owner and supplies the exact bulk confirmation phrase.
2. At least one item; a configurable maximum (proposed 100) prevents an unbounded write.
3. Every item is validated against §3.2 **before any write**. If any item fails, the whole batch is refused and no tenant is changed.
4. The UI requires the owner to confirm, for **each** selected tenant, that affirmative initials were verified in that tenant's signed lease. A single blanket checkbox is not sufficient; the dialog shows one row per tenant with its own lease selection and attestation.
5. The application writes one `SMS_CONSENT_RECORDED` row per tenant and one `SMS_CONSENT_BATCH_RECORDED` summary row containing the batch id, item count and tenant ids.
6. A tenant already authorized with the same lease is reported as unchanged, not rewritten.
7. A partial write failure (for example, a Sheet quota error) stops the batch, returns `PARTIAL` with the exact tenant ids already changed, and ensures every changed tenant has its audit row. The caller can retry the remaining items; retries are idempotent.

A batch is not a send and does not change `SendLog`.

### 3.4 Revocation

`revokeSmsConsentAuthorization(tenantId, reason, confirmation)`:

- requires the owner, a non-empty reason and an exact confirmation phrase;
- sets `sms_consent=false`;
- never changes `sms_opt_out` or the phone;
- appends one `SMS_CONSENT_REVOKED` audit row with the reason and before/after values;
- refuses if the tenant is not currently authorized.

Bulk revocation is deliberately not provided. Revocation is a safety action; it stays one tenant at a time and fully audited.

### 3.5 What is never authorization

- A phone number, an import, a lease row, a prior send, an email address, `preferred_channel`, an enrollment confirmation or a START message.
- A direct edit to the `Tenants` sheet or a generic tenant-form save.
- A bulk checkbox without the per-tenant lease selection and attestation.
- A retry or a mode change.

---

## 4. Audit evidence

### 4.1 Actions

| Action | Entity | Payload |
|---|---|---|
| `SMS_CONSENT_RECORDED` | `TENANT` | before/after `sms_consent` and `sms_opt_out`, `source=SIGNED_LEASE`, `lease_id`, optional `document_reference`, `initials_verified=true`, `batch_id` (bulk only), `phone_masked`. |
| `SMS_CONSENT_BATCH_RECORDED` | `SMS_CONSENT_BATCH` | `batch_id`, item count, tenant ids, success/unchanged counts. No lease references are duplicated here; they are on the per-tenant rows. |
| `SMS_CONSENT_REVOKED` | `TENANT` | reason, before/after values, `phone_masked`. |
| `SMS_CONSENT_RESET_UNVERIFIED` | `TENANT` | prior value, new value `false`, reason `LEGACY_UNVERIFIED`, `phone_masked`. |
| `SMS_CONSENT_RESET_BATCH` | `SMS_CONSENT_BATCH` | reset count, tenant ids, reason. |

Existing `SMS_OPT_OUT_RECORDED` and `SMS_OPT_OUT_CLEARED` remain part of the later send/opt-out steps. Step 2 does not write them and does not write `SendLog`.

### 4.2 Payload example

```json
{
  "sms_consent": true,
  "sms_opt_out": false,
  "source": "SIGNED_LEASE",
  "lease_id": "L-2026-001",
  "document_reference": "signed-lease-2026-001.pdf",
  "initials_verified": true,
  "authorized_at": "2026-11-23T15:00:00Z",
  "batch_id": "SMSAUTH-20261123-01",
  "phone_masked": "***0101"
}
```

### 4.3 Redaction rules

- No raw phone number, secret, EIN or lease-document content appears in `AuditLog`, a status response or a log.
- `phone_e164` is represented only by `maskNotificationRecipient_('SMS', value)`.
- `document_reference` is bounded (proposed 200 characters) and passed through `redactContactText_`.
- `before_redacted` and `after_redacted` contain only the consent/opt-out values and the authorization metadata, never the whole tenant row.
- The audit row is the evidence; no consent-history tab is added.

---

## 5. Owner interface

### 5.1 Tenant screen checkbox

The existing tenant form's "SMS consent" checkbox is replaced with:

> **SMS reminders authorized**
> The tenant placed affirmative initials next to the SMS-reminder clause in the signed lease.

Behavior:

- New tenants start unchecked.
- Checking the box opens an authorization panel with:
  - a required **lease** selector (the tenant's leases; the active lease is preselected);
  - an optional **document reference** (for example, the signed PDF file name);
  - an attestation checkbox: "I verified affirmative initials in the signed lease for this tenant";
  - the exact confirmation phrase.
- The checkbox is applied through `recordSmsConsentAuthorization`, not through the generic tenant save. It takes effect only after the confirmation succeeds.
- Unchecking the box opens the revocation dialog with a required reason and confirmation phrase.
- `sms_opt_out` is displayed read-only, with the text "Provider opt-out — cleared only by an owner action with evidence." It is not editable on this screen.
- The panel shows the tenant's phone masked and warns when no valid phone exists. Authorization may still be recorded, but the tenant is not sendable until the phone is valid.

### 5.2 Bulk authorization

The tenant list gains selection checkboxes and a button:

> **Authorize SMS reminders for selected tenants**

The bulk dialog:

1. lists every selected tenant with its masked phone, current consent state and a per-tenant lease selector;
2. requires a lease for each tenant and an individual attestation row for each tenant;
3. requires the exact bulk confirmation phrase;
4. refuses the batch if any row is incomplete or any tenant fails server validation;
5. reports per-tenant `AUTHORIZED`, `UNCHANGED`, `REFUSED` results and does not send anything.

A "select all visible" convenience may be offered, but the owner must still review the per-tenant rows and attestations before confirming.

### 5.3 Status and review

`getSmsConsentStatus()` is read-only and returns:

- summary counts: authorized, not authorized, opted out, missing/invalid phone, legacy unverified;
- per-tenant rows with `tenant_id`, name, masked phone, `sms_consent`, `sms_opt_out`, `sendable`, `reasonCode` and the latest authorization evidence (`lease_id`, `authorized_at`, batch id);
- the list of tenants whose stored value is malformed and needs correction.

The status response never includes a raw phone, lease document content or a secret.

---

## 6. Send eligibility and opt-out

### 6.1 Pure gate

`evaluateSmsConsentGate_(tenant)` returns `{allow, reasonCode}`. It reads only the tenant row and does not scan `AuditLog`; authorization evidence is reviewed through `getSmsConsentStatus`. It is the single consent gate the future SMS planner and dispatcher must call before reservation; Step 2 exposes it and tests it but adds no send path.

Evaluation order:

| Condition | Result |
|---|---|
| Tenant missing or `active` is not true | `SMS_TENANT_INACTIVE` |
| `phone_e164` missing | `SMS_NO_CONTACT` |
| `phone_e164` is not a valid E.164 value | `SMS_INVALID_CONTACT` |
| `sms_consent` is not a recognized boolean | `SMS_CONSENT_UNKNOWN` |
| `sms_opt_out` is true | `SMS_OPTED_OUT` |
| `sms_consent` is false or blank | `SMS_NO_CONSENT` |
| All checks pass | `allow=true`, `reasonCode=''` |

There is no evidence-timeline scan, no per-tenant state machine and no separate suppression store. Through the application, `sms_consent=true` can only have been written by the audited authorization path (the legacy reset writes `false`), so the boolean is the operational state. A direct workbook edit bypasses the UI; `getSmsConsentStatus` reports any `sms_consent=true` row with no `SMS_CONSENT_RECORDED` audit row as `review_required`, and the owner corrects it through the authorization control. Step 2 does not attempt to prevent an owner from editing the owner-only workbook.

### 6.2 Opt-out and provider protection

- `sms_opt_out=true` always blocks, even when `sms_consent=true`.
- Twilio Advanced Opt-Out remains the provider-level guarantee. A synchronous or asynchronous `21610` sets `sms_opt_out=true` in the later send/status steps (PD-45, PD-67); Step 2 neither removes nor weakens that rule.
- Step 2 adds no code that writes `sms_opt_out=false`. The opt-out checkbox is read-only.
- A START/UNSTOP message is never authorization and never clears opt-out. Any inbound handling remains the later step described in the plan (PD-46, PD-64); Step 2 does not implement it.
- Clearing an opt-out is a separate owner action with evidence in a later step. A cleared opt-out does not set `sms_consent=true`; the tenant still needs an authorization record.
- A provider block can outlive local state; the next real send still fails with `21610` until the provider unblocks the pair. The application must never claim that a successful poll or a local clear proves provider consent.

### 6.3 Fail-closed values

- A blank `sms_consent` is treated as false.
- An unrecognized value (`Y`, `1`, `yes`, a timestamp, formula text) is treated as false and reported as `SMS_CONSENT_UNKNOWN`; the owner corrects it through the authorization control.
- A blank `sms_opt_out` is treated as false only because the provider block is authoritative; the value is never inferred from a phone number.

---

## 7. Preservation of existing eligibility and idempotency

Step 2 is additive. It does not change:

- `Eligibility.gs`, `tenantChannelEligibility_`, the 300-decision oracle, the 3 run rows or the 194 balances;
- `SendLog`, event keys, the reservation state machine or duplicate classification;
- `Idempotency.gs`, `Dispatcher.gs`, `TriggerInstaller.gs`, email behavior or any financial rule;
- `Schema.gs` or `appsscript.json`.

The authorization RPCs write only `Tenants.sms_consent`/`updated_at` and append `AuditLog` rows. The bulk path writes no `SendLog` row and creates no event key. A test asserts the `SendLog` row count is unchanged after every RPC and after the legacy reset.

The future SMS planner will add `evaluateSmsConsentGate_` as an additional pre-send check, but that wiring belongs to the later send steps. Step 2 does not modify the planner because no SMS planner exists yet.

---

## 8. Failure and refusal behavior

| Condition | Result | Writes |
|---|---|---|
| Caller is not the active owner | Refused before any read/write | None |
| Tenant missing | `SMS_AUTHORIZATION_TENANT_NOT_FOUND` | None |
| Lease missing or not the tenant's | `SMS_AUTHORIZATION_LEASE_NOT_FOUND` / `_MISMATCH` | None |
| Lease reference blank | `SMS_AUTHORIZATION_LEASE_REQUIRED` | None |
| Attestation missing | `SMS_AUTHORIZATION_ATTESTATION_REQUIRED` | None |
| Confirmation phrase wrong | `SMS_AUTHORIZATION_CONFIRMATION_REQUIRED` | None |
| Row already in the requested state | `SMS_AUTHORIZATION_ALREADY_SET`; no duplicate audit | None |
| Bulk contains one invalid item | Whole batch refused; no tenant changed | None |
| Bulk write fails partway | `PARTIAL`; report exactly which tenants changed; every changed tenant has an audit row | Partial, audited |
| `sms_consent` malformed | Treated as false; `SMS_CONSENT_UNKNOWN` in status | None |
| `sms_opt_out` true | Authorization can be recorded; send gate returns `SMS_OPTED_OUT` | Tenant + audit |
| Legacy reset requested after an authorization record exists | `SMS_RESET_ALREADY_AUTHORIZED`; refused | None |
| Any unexpected error | Fail closed; report a reason code; never guess consent | None or audited partial |

No uncertainty is resolved by inferring consent.

---

## 9. Proposed modules, functions and tests

### 9.1 Files

| File | Change | Notes |
|---|---|---|
| `src/notifications/SmsConsent.gs` | **New, pure** | Flag parsing, `evaluateSmsConsentGate_`, authorization/revocation validation, bulk item validation, lease-binding check, audit payload builders, redaction. No Sheet writes, no network, no locks. |
| `src/services/TenantLease.gs` | Extended | `applySmsConsentAuthorizationUnderLock_` (single/bulk), `revokeSmsConsentUnderLock_`, `resetLegacySmsConsentUnderLock_`; `saveTenant_` guard that forces new tenants to `false`/`false` and refuses a direct consent/opt-out change; existing phone validation unchanged. |
| `src/services/Import.gs` | Extended guard | Imported tenants default both flags to `false`; a supplied `true` is coerced with a warning unless the owner authorizes afterward. |
| `src/Code.gs` | Extended | Owner-gated wrappers: `getSmsConsentStatus`, `recordSmsConsentAuthorization`, `recordSmsConsentAuthorizationBulk`, `revokeSmsConsentAuthorization`, `resetLegacySmsConsent`. No page-accepting RPC, no send RPC. |
| `src/ui/Index.html` | Extended | Replace the consent checkbox, add the lease/attestation panel, bulk selection and dialog, read-only opt-out display, status summary. No send control. |
| `tests/sms-consent.test.mjs` | **New** | Pure model, gate, validation and redaction. |
| `tests/sms-consent-authorization.test.mjs` | **New** | RPCs, audit rows, bulk atomicity, legacy reset, defaults, no `SendLog`, no network. |
| `tests/tenants.test.mjs`, `tests/import.test.mjs`, `tests/ui.test.mjs`, `tests/foundation.test.mjs`, `tests/tooling.test.mjs` | Additive | Guard/default assertions, UI text and confirmation, static boundary, health unchanged. |
| `docs/CONFIGURATION.md`, `docs/INC-08-STEP2-REPORT.md` | Documentation | Authorization procedure, audit evidence and implementation report. |

**No change:** `src/services/Schema.gs`, `src/appsscript.json`, `src/notifications/Email*.gs`, `src/notifications/Idempotency.gs`, `src/notifications/Dispatcher.gs`, `src/notifications/TriggerInstaller.gs`, `src/notifications/Eligibility.gs`, financial modules.

### 9.2 Functions

**Pure — `SmsConsent.gs`**

| Function | Contract |
|---|---|
| `parseSmsConsentFlag_(value)` | `{ok, value}`; blank → `{ok:true,value:false}`; recognized booleans → value; anything else `{ok:false,reasonCode:'SMS_CONSENT_UNKNOWN'}`. |
| `evaluateSmsConsentGate_(tenant)` | The §6.1 result. No writes, no audit scan, no network. |
| `validateSmsConsentAuthorization_(item, tenant, leases)` | Checks tenant, `lease_id` ownership, reference bounds and attestation; returns a reason code. |
| `validateSmsConsentBulk_(items, tenantIndex, leaseIndex, max)` | Validates every item; returns the complete list of refusals before any write. |
| `buildSmsConsentAuditPayload_(tenant, item, batchId, now)` | Redacted before/after payload from §4.2. |
| `buildSmsConsentBatchPayload_(batchId, items, results, now)` | Batch summary payload. |
| `buildSmsConsentResetPayload_(tenant, now)` | Legacy-reset payload. |
| `summarizeSmsConsentStatus_(tenants, leases, auditRows)` | Counts and per-tenant status; masks phones. |

**Locked writes — `TenantLease.gs`**

| Function | Contract |
|---|---|
| `applySmsConsentAuthorizationUnderLock_(items, batchId, now)` | Validates all items again under the lock, writes tenant rows and one audit row per tenant plus the batch summary; all-or-nothing on validation; reports `PARTIAL` on a write failure. |
| `revokeSmsConsentUnderLock_(tenantId, reason, now)` | One tenant, one audit row, no opt-out change. |
| `resetLegacySmsConsentUnderLock_()` | One-time reset from §2.2; refuses after any authorization record exists; one audit row per changed tenant plus a summary. |

**RPC wrappers — `Code.gs`**

| RPC | Writes |
|---|---|
| `getSmsConsentStatus()` | Nothing |
| `recordSmsConsentAuthorization(request, confirmation)` | `Tenants` + `AuditLog` |
| `recordSmsConsentAuthorizationBulk(items, confirmation)` | `Tenants` + `AuditLog` |
| `revokeSmsConsentAuthorization(tenantId, reason, confirmation)` | `Tenants` + `AuditLog` |
| `resetLegacySmsConsent(confirmation)` | `Tenants` + `AuditLog` |

There is no RPC that sends an SMS, accepts provider data, writes `SendLog`, changes a template, installs a trigger or deploys.

### 9.3 Tests (target 45–70 local tests)

| Area | Coverage |
|---|---|
| A. Flag and gate | Every §6.1 branch; blank/malformed values; opt-out precedence; inactive/missing phone; no inferred consent. |
| B. Single authorization | Owner gate; tenant/lease lookup; lease mismatch; document reference bounds; exact confirmation; idempotent no-op; audit payload; opt-out unchanged. |
| C. Bulk authorization | Per-tenant lease and attestation; one invalid item refuses all; max size; already-set items; batch summary; partial write reporting; retry idempotency. |
| D. Revocation and reset | Reason required; opt-out unchanged; reset refuses after authorization; reset leaves opt-out and phone; audit rows. |
| E. Defaults and guards | New tenant false/false; import coercion; direct tenant save refused; a direct Sheet edit surfaced as `review_required` by status; malformed value reported. |
| F. UI | Checkbox label; lease/attestation panel; per-tenant bulk rows; confirmation; read-only opt-out; no send control; masked data. |
| G. Regression | `SendLog` unchanged; event keys unchanged; 300/300 decisions, 3/3 run rows, 194/194 balances; email tests; security scan; no `UrlFetchApp`, provider host, `doPost`, scope or new tab. |

### 9.4 Required regression assertions

- The 300-decision oracle, 3/3 run rows and 194/194 balances are unchanged.
- No Step 2 path writes `SendLog`, `RunLog`, `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds`, `FeePolicies`, `Templates` or `Settings`.
- `SendLog` row count is unchanged after every RPC and test.
- No raw phone number, secret, EIN or lease document content appears in `AuditLog`, status responses or logs.
- New tenants and imports default `sms_consent=false`; a phone number alone never grants consent.
- A generic tenant save cannot change `sms_consent` or `sms_opt_out`.
- Every authorization has one `AuditLog` row with `lease_id`; bulk adds a summary row and no duplicate per-tenant rows.
- `sms_opt_out=true` blocks every gate result; no Step 2 code writes it to `false`.
- `src/appsscript.json` is unchanged; no scope is added.
- `npm run check` exits 0.

---

## 10. Acceptance criteria (proposed)

| ID | Criterion |
|---|---|
| S2-AC-01 | Step 2 adds no send path and writes no `SendLog`; every test and RPC leaves the `SendLog` row count unchanged. |
| S2-AC-02 | New and imported tenants default `sms_consent=false` and `sms_opt_out=false`; a phone number alone never creates consent. |
| S2-AC-03 | Only an owner-gated authorization RPC can set `sms_consent=true`; the generic tenant save cannot change `sms_consent` or `sms_opt_out`. |
| S2-AC-04 | Single authorization requires an existing lease that belongs to the tenant, the owner's initials attestation and the exact confirmation phrase; it writes one audit row with `lease_id` and optional document reference. |
| S2-AC-05 | Bulk authorization validates every selected tenant, lease and attestation before writing; one invalid item refuses the whole batch; each authorized tenant gets one audit row and the batch gets one summary row. |
| S2-AC-06 | Revocation requires a reason and the exact confirmation phrase; it never changes `sms_opt_out` or the phone; it writes one audit row. |
| S2-AC-07 | Audit payloads contain no raw phone number, secret, EIN or lease document content; the phone is masked. |
| S2-AC-08 | `evaluateSmsConsentGate_` allows only an active tenant with a valid phone, `sms_consent=true` and `sms_opt_out=false`; every refusal has a specific reason code. |
| S2-AC-09 | `sms_opt_out=true` always blocks; no Step 2 code writes it to `false`; START/UNSTOP is not authorization; provider opt-out remains authoritative. |
| S2-AC-10 | No new tab, column, Script Property, ledger, journal or consent-specific storage is added; `Schema.gs` and `appsscript.json` are unchanged. |
| S2-AC-11 | `Eligibility.gs`, `SendLog`, event keys, idempotency and the 300/3/194 regression counts are unchanged. |
| S2-AC-12 | The tenant screen shows the "SMS reminders authorized" checkbox, the lease/attestation panel, read-only opt-out and the bulk dialog; there is no send control. |
| S2-AC-13 | The legacy reset refuses once an authorization record exists, leaves `sms_opt_out` and phone unchanged, and audits every changed tenant. |
| S2-AC-14 | `getSmsConsentStatus` is read-only, returns masked data and reports legacy-unverified and malformed rows. |
| S2-AC-15 | No `UrlFetchApp`, provider host, `doPost`, page-accepting RPC, manifest scope, trigger, deployment, credential or SMS is added; static and security tests pass. |
| S2-AC-16 | PR #6 remains documentation-only; Step 2 code is not implemented until the owner authorizes it. |

---

## 11. Schema impact

**No schema change.** Step 2 reuses `Tenants.sms_consent`, `Tenants.sms_opt_out`, `Tenants.phone_e164`, `Tenants.active`, `Tenants.updated_at`, the existing `Leases.lease_id` and `AuditLog`. It adds no tab, column, Script Property or external store.

If authorization history later outgrows `AuditLog` or needs field-level querying, a dedicated consent tab is a separate decision (PD-43) with migration and backup implications. Step 2 does not assume it.

---

## 12. Risks and open determinations

| ID | Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| R-S2-01 | Owner attests initials that are not actually in the lease. | Medium | High | Per-tenant lease selection, attestation and audit; legal review; no bulk blanket checkbox. | Medium until the owner's procedure is reviewed. |
| R-S2-02 | Bulk authorization selects the wrong tenants. | Medium | High | Per-tenant lease and attestation rows; exact confirmation; per-tenant audit; no bulk revoke. | Low–Medium; reversible one tenant at a time. |
| R-S2-03 | A direct Sheet edit or import sets `sms_consent=true` without evidence. | Medium | High | Import coercion; tenant-save guard; legacy reset; malformed values treated as false; status reports unverified rows. | Low; the sheet is owner-only. |
| R-S2-04 | An opted-out tenant is re-enabled automatically. | Low | Critical | No Step 2 code writes `sms_opt_out=false`; START is not authorization; provider block authoritative; later clear requires owner evidence. | Low. |
| R-S2-05 | Legacy `true` values remain without signed-lease evidence. | Medium | Medium | One-time audited reset before any send path exists; owner re-authorizes in bulk. | Low. |
| R-S2-06 | Authorization is mistaken for legal consent. | Medium | High | UI and docs state the owner verifies the lease; application records attestation only; legal review remains open. | Medium until legal review. |
| R-S2-07 | The simplified gate omits a later suppression signal. | Low | Medium | The later send/status steps retain `21610` and provider handling; the gate already blocks on `sms_opt_out`; tests lock the behavior. | Low. |

**Open determinations (owner/legal, not architectural):**

- Whether affirmative initials in the signed lease satisfy the applicable consent requirement, and the exact clause wording.
- Whether an ended or superseded lease may still support an authorization (recommended: refuse; require a current lease or renewal).
- The maximum bulk size and the document-reference retention period.
- When a legacy authorization from before Step 2 may be grandfathered instead of reset (recommended: never; re-authorize from the signed lease).

These do not block documentation review. They must be recorded before Step 2 implementation begins.

---

## 13. Approval and stop point

**What approval of this proposal would authorize:** implementation of Step 2A/2B in code-only, `DISABLED` form, with no provider call, no send, no trigger, no deployment and no manifest change.

**What it would not authorize:** any Twilio account action, credential, provider read/write, SMS, LIVE mode, trigger, deployment or production configuration change; any later step; merging PR #6.

**Before implementation, the owner records:**

1. approval of the simplified scope in §1;
2. the legal determination in §12;
3. whether an ended/superseded lease may support an authorization;
4. the bulk maximum and document-reference retention;
5. confirmation that the legacy reset is acceptable (recommended) or an explicit alternative.

If a determination is unresolved when its sub-step begins, stop and record it rather than implementing an assumption.

---

## 14. Estimate and exit criteria

### 14.1 Estimate

| Work | Size |
|---|---|
| `SmsConsent.gs` (pure helpers) | ~150–250 lines |
| `TenantLease.gs` locked writes and guard | ~150–220 lines |
| `Import.gs` guard | ~20–40 lines |
| `Code.gs` RPC wrappers | ~60–100 lines |
| `Index.html` checkbox, panel, bulk dialog and status | ~200–300 lines |
| Tests | ~500–800 lines, 45–70 tests |
| Documentation and report | `CONFIGURATION.md`, `docs/INC-08-STEP2-REPORT.md` |

No external dependency, credential, provider account or manifest change is required.

### 14.2 Exit criteria

- `npm run check` exits 0.
- Every S2-AC in §10 passes.
- The 300/300 decisions, 3/3 run rows and 194/194 balances are unchanged.
- Only the files in §9.1 change.
- `src/services/Schema.gs` and `src/appsscript.json` are unchanged.
- No `UrlFetchApp`, provider host, `doPost`, page-accepting RPC, trigger, deployment, credential, SMS or `SendLog` write exists.
- No new tab, column or Script Property exists.
- The security scan passes with only synthetic contacts and no secret, raw number or PII.
- `docs/INC-08-STEP2-REPORT.md` records files, tests, evidence, defects and open gates.
- Work stops at the review gate; Step 3 is not started.

### 14.3 What this proposal does not authorize

No implementation, Twilio purchase, registration, credential, provider call, SMS, trigger, deployment or production configuration change. No manifest scope. No merging without explicit owner approval.

---

## 15. References

- [`INC-08-PLAN.md`](INC-08-PLAN.md) — decision register PD-36–PD-70, consent and opt-out sections, Step 2a/2b.
- [`INC-08-STEP1-REPORT.md`](INC-08-STEP1-REPORT.md) — Step 1 configuration gate, tests and merge record.
- [`INC-07-PLAN.md`](INC-07-PLAN.md) and [`INC-07-REPORT.md`](INC-07-REPORT.md) — owner RPC, evidence, state-machine and TEST-isolation patterns.
- [`CONFIGURATION.md`](CONFIGURATION.md) — Script Properties inventory and SMS mode matrix.
- [`READINESS-CHECKLIST.md`](READINESS-CHECKLIST.md) — PRE-01–PRE-10, D2 and SMS prerequisites.
- [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md) — state model, adapters, audit and security model.
- Twilio Advanced Opt-Out: <https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out>
- Twilio error `21610`: <https://help.twilio.com/articles/223133627-Error-21610-The-message-From-To-pair-violates-when-sending-SMS>

---

**End of proposal. No implementation, provider call, credential, SMS, trigger, deployment or production configuration change has been performed.**
