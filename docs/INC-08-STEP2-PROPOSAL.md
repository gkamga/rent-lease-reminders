# INC-08 Step 2 — SMS Consent and Opt-Out Management

**Status:** **Proposal only — not authorized for implementation.** No code, provider call, credential, SMS, trigger, deployment, manifest scope or production configuration change is authorized or performed by this document.

**Baseline:** accepted `main` at `1fbff42` (INC-08 Step 1 merged and closed).

**Companion:** [`INC-08-PLAN.md`](INC-08-PLAN.md) — §§3.3, 5.2–5.8, 6.1–6.10, 8, 9.1, 11.1 (Steps 2a/2b), 12.2–12.3.

**Audience:** Landlord/owner, developer, QA/reviewer.

This proposal turns the approved plan's Step 2a and 2b into a reviewable implementation design. It preserves every approved decision in `INC-08-PLAN.md` §12.3 and adds no approved decision on its own. New decisions are proposed only as `S2-D*` items in §13 and take effect only when the owner records them.

---

## 0. Authorization state and stop point

Step 1 (SMS configuration gate) is implemented and merged. Step 2 is **not** authorized.

This proposal deliberately stops before implementation. It does **not**:

- add a Twilio account, number, Messaging Service, credential, registration or provider test;
- make any `UrlFetchApp` call or any other external network request;
- send, schedule or preview a real SMS;
- add a trigger, deployment or OAuth scope;
- change the manifest, the workbook schema, the INC-06 decision rules, the INC-07 email path or any financial rule;
- create a `SmsAdapter`, `SmsDispatcher`, `SmsPlanner` or `SmsTesting` module;
- enable `SMS_SEND_MODE=TEST` or `LIVE`, or clear `SMS_KILL_SWITCH`.

**Stop point:** owner review of §13. Implementation begins only after the owner approves the Step 2 scope and records the open decisions listed there. If a decision is unresolved when its sub-step begins, stop and record it rather than implementing an assumption.

---

## 1. Scope and sequencing

The approved plan splits Step 2 into two reviewable sub-steps. This proposal keeps that split.

| Sub-step | Deliverable | Provider? | Sends? |
|---|---|---|---|
| **2A — Consent state and evidence** | Pure consent/opt-out state model, transition validation, evidence and audit payload builders, contact normalization, consent status RPC, owner consent/clear RPCs, tenant-form guard and consent panel. | No | No |
| **2B — Inbound reconciliation** | Exact STOP/START/HELP classification, matching, shared-handset fan-out, unmatched review queue, watermark/overlap/pagination/dedupe planning, fail-closed sync state, locked apply layer, sync/backfill RPCs, synthetic-response fixtures. | No | No |

### 1.1 In scope

1. Consent state derivation from `Tenants.sms_consent`, `sms_opt_out`, `active` and `phone_e164`.
2. Consent and opt-out transition rules, including sticky opt-out and owner-authorized re-consent.
3. Consent evidence requirements and append-only `AuditLog` representation.
4. Shared-handset and duplicate-number behaviour.
5. Exact STOP/START/HELP keyword classification.
6. Offline reconciliation against synthetic Twilio Messages responses.
7. Idempotency, locking, pagination and synchronization-state design.
8. Fail-closed behaviour when consent or synchronization state is uncertain.
9. Owner-only consent status, record, clear, sync and backfill RPCs, and the consent panel.
10. Tests, documentation and a Step 2 implementation report.

### 1.2 Out of scope

- Twilio account, number, brand, campaign, Messaging Service, credentials or registration.
- Any `UrlFetchApp` use, real provider read or real provider write.
- SMS template changes, landlord/STOP disclosure validation, and the enrollment confirmation (plan Step 3).
- The Twilio Create Message adapter and all sends (plan Step 4).
- The SMS planner, dispatcher, status sync, retry/resolve, caps preflight and trigger wiring (plan Steps 5–10).
- Any new Sheets tab or column. Step 2 uses the existing schema only (§12).
- A public webhook, `doPost`, anonymous deployment, secret-in-URL endpoint or second runtime.
- A generic tenant form that can change consent or opt-out without evidence.

### 1.3 Sequencing note — provider read adapter

Plan §11.1 lists `SmsAdapter.gs` read methods under Step 2b. This proposal recommends keeping Step 2 **entirely offline** and moving the read-only provider adapter to Step 4 with the rest of `SmsAdapter.gs`. Reasons:

- Step 2's security posture stays "no `UrlFetchApp` anywhere", matching the Step 1 static boundary.
- There is no half-wired provider client that could be called before the manifest scope, credentials, registration and owner authorization exist.
- The reconciliation logic is the risky part; it is fully testable against synthetic pages without a transport.
- Step 4 already owns the single adapter boundary, host validation, pagination parsing and the manifest scope change.

If the owner prefers the plan as written, Step 2b instead adds a read-only `listMessagesForConsent_` to a new `SmsAdapter.gs`, updates the static boundary to allow `UrlFetchApp`/the provider host only there, and still makes no real call. This is proposed as **S2-D6**; the offline design is recommended.

---

## 2. Consent state model and transition rules

### 2.1 Stored fields

Step 2 reuses four existing `Tenants` fields and adds no column.

| Field | Meaning | Canonical values |
|---|---|---|
| `sms_consent` | Operational permission to send SMS. Never inferred from a phone number. | `true` / `false`; blank is treated as `false`; any other value is malformed. |
| `sms_opt_out` | Sticky local suppression. Provider block and inbound STOP are authoritative signals. | `true` / `false`; blank is treated as `false`; any other value is malformed. |
| `active` | Tenant eligibility. | Existing boolean-like values. |
| `phone_e164` | Destination and inbound-match key. | Bare E.164, or blank. |

`updated_at` is refreshed on every consent/opt-out change. The authoritative evidence for *why* a value changed lives in `AuditLog`, not in the tenant row.

### 2.2 Derived consent state

`resolveSmsConsentState_(tenant)` returns one of five states. Opt-out deliberately outranks consent: a tenant may retain `sms_consent=true` while `sms_opt_out=true`, and that tenant is not sendable.

| Derived state | Condition | Sendable? | Reason code |
|---|---|---|---|
| `SMS_NOT_ELIGIBLE` | Tenant missing/inactive, or no phone. | No | `SMS_TENANT_INACTIVE`, `SMS_INVALID_CONTACT` or `SMS_NO_CONTACT` |
| `SMS_OPTED_OUT` | `sms_opt_out=true` (regardless of consent). | No | `SMS_OPTED_OUT` |
| `SMS_NO_CONSENT` | `sms_consent=false` or blank, and not opted out. | No | `SMS_NO_CONSENT` |
| `SMS_CONSENTED` | Active, valid phone, `sms_consent=true`, `sms_opt_out=false`. | Yes, if every later gate passes | `''` |
| `SMS_CONSENT_UNKNOWN` | Any consent/opt-out value that is not boolean-like. | No | `SMS_CONSENT_UNKNOWN` |

A sixth derived flag, `SMS_CONSENT_EVIDENCE_MISSING`, is reported by the status RPC when `sms_consent=true` but no `SMS_CONSENT_RECORDED` audit exists for the tenant. It is fail-closed for LIVE planning (subject to S2-D7) and does not change the stored value. This catches a direct Sheet edit that bypassed the owner controls.

### 2.3 Transition rules

| From | Event / actor | To | Conditions | Audit action |
|---|---|---|---|---|
| Any | Owner records consent | `SMS_CONSENTED` (unless opted out) | Valid source, evidence reference, consent text version, exact confirmation; never clears `sms_opt_out`. | `SMS_CONSENT_RECORDED` |
| `SMS_CONSENTED` | Owner revokes consent | `SMS_NO_CONSENT` | Evidence and reason; does not change `sms_opt_out`. | `SMS_CONSENT_REVOKED` |
| Any | Inbound exact STOP | `SMS_OPTED_OUT` | Matched tenant; sets `sms_opt_out=true`; never clears consent. | `SMS_OPT_OUT_RECORDED` |
| Any | Synchronous or asynchronous provider `21610` | `SMS_OPTED_OUT` | Handler is pure in Step 2; no provider call. Sets `sms_opt_out=true`. | `SMS_OPT_OUT_RECORDED` |
| Any | Owner reports an opt-out | `SMS_OPTED_OUT` | Evidence and reason. | `SMS_OPT_OUT_RECORDED` |
| `SMS_OPTED_OUT` | Inbound exact START/UNSTOP | `SMS_OPTED_OUT` | **No state change**; queue owner review. `YES` is not START. | `SMS_START_REQUIRES_OWNER_REVIEW` |
| `SMS_OPTED_OUT` | Inbound exact HELP/INFO | `SMS_OPTED_OUT` | Informational only; no consent change. | `SMS_INBOUND_HELP` (or counted only) |
| `SMS_OPTED_OUT` | Owner clears opt-out | `SMS_CONSENTED` only if consent is `true`; otherwise `SMS_NO_CONSENT` | Required evidence, reason, exact phrase; START alone is insufficient; refuses while consent is false. | `SMS_OPT_OUT_CLEARED` |
| `SMS_CONSENTED` | Owner clears opt-out (not set) | No change | Refused as a no-op or recorded as already clear. | None |
| `SMS_CONSENT_UNKNOWN` | Owner corrects the field | Derived state after correction | Owner must use the consent controls or the sanctioned tenant correction path; any change is audited. | `SMS_CONSENT_CORRECTED` |

**Invariants.**

1. A phone number alone never creates consent.
2. `sms_opt_out=true` always suppresses, even when consent is true.
3. START/UNSTOP never clears opt-out, never sets consent and never triggers a send.
4. Clearing opt-out never sets consent; a tenant without consent remains unsendable.
5. Re-consent after an opt-out requires **both** a new consent record and a separate opt-out clear (S2-D8 recommends two steps).
6. No bulk clear, automatic expiry or automatic re-subscription exists.
7. A provider block can outlive a local clear; the next real send still fails with `21610` until the provider unblocks the pair. The clear RPC must record whether the provider block was verified cleared (S2-D12).

---

## 3. Consent evidence and audit representation

### 3.1 Required evidence

| Change | Required fields | Refused when |
|---|---|---|
| Record consent | `source`, `evidence_ref`, `consent_text_version`, exact confirmation | Any field missing/blank; source not allowlisted; confirmation wrong; tenant not found. |
| Revoke consent | `reason`, `evidence_ref`, exact confirmation | Evidence/reason missing; confirmation wrong. |
| Set opt-out (owner report) | `source=OWNER_REPORT`, `evidence_ref`, `reason`, exact confirmation | Any missing. |
| Clear opt-out | `evidence_ref`, `reason`, provider-state confirmation, exact confirmation | Any missing; consent false; START-only evidence. |

**Consent sources (allowlist):** `SIGNED_FORM`, `LEASE_CLAUSE`, `RECORDED_VERBAL`, `INBOUND_START_REVIEWED`, `OWNER_REPORT`, `OTHER_APPROVED`.

**Opt-out sources:** `PROVIDER_SUBMISSION_21610`, `PROVIDER_STATUS_21610`, `PROVIDER_INBOUND_STOP`, `OWNER_REPORT`.

**Clear-out evidence:** `OWNER_VERIFIED_RE_CONSENT`, `OWNER_CORRECTION`, `PROVIDER_CONFIRMED_UNBLOCKED`.

`INBOUND_START_REVIEWED` is an **owner action** after reviewing a START; the START itself changes nothing.

### 3.2 Audit representation

Every change writes exactly one `AuditLog` row per affected tenant. Shared-handset fan-out therefore writes one row per tenant with the same SID. The row uses the existing columns:

`audit_id`, `at`, `actor`, `action`, `entity_type=TENANT`, `entity_id=<tenant_id>`, `reason`, `before_redacted`, `after_redacted`.

Example `after_redacted` payload:

```json
{
  "sms_consent": true,
  "sms_opt_out": false,
  "source": "SIGNED_FORM",
  "evidence_ref": "consent-form-2026-11-23",
  "consent_text_version": "v1",
  "recorded_at": "2026-11-23T15:00:00Z",
  "recipient_masked": "***0101"
}
```

Rules:

- No raw phone number, inbound body, credential, EIN or secret appears in `AuditLog`, `RunLog` or a UI response.
- Free text is bounded and passed through `redactContactText_`; phone evidence uses `maskNotificationRecipient_('SMS', value)`.
- `before_redacted` and `after_redacted` contain only the four consent/opt-out/active/contact-masked values and the evidence metadata, never the whole tenant row.
- Consent history is read from `AuditLog`; Step 2 adds no consent-history tab.

### 3.3 Audit actions added by Step 2

Plan §8.8 names the core actions. Step 2 uses them and adds only these clarifying actions:

| Action | Entity | Content |
|---|---|---|
| `SMS_CONSENT_RECORDED` | `TENANT` | source, evidence ref, consent text version, before/after. |
| `SMS_CONSENT_REVOKED` | `TENANT` | reason, evidence ref, before/after. |
| `SMS_CONSENT_CORRECTED` | `TENANT` | prior/new stored value and reason; used when repairing malformed data. |
| `SMS_OPT_OUT_RECORDED` | `TENANT` | source, SID (if any), timestamp, masked recipient, before/after. |
| `SMS_OPT_OUT_CLEARED` | `TENANT` | evidence, reason, provider-unblock state, before/after. |
| `SMS_START_REQUIRES_OWNER_REVIEW` | `TENANT` | SID, timestamp, masked sender; no state change. |
| `SMS_INBOUND_UNMATCHED` | `SMS_INBOUND` | SID, keyword class, timestamp, masked sender; no tenant state. |
| `SMS_INBOUND_DUPLICATE_SKIPPED` | `SMS_INBOUND` | SID and tenant; counted, not re-applied. |
| `SMS_INBOUND_SUPERSEDED` | `SMS_INBOUND` | SID, tenant, owner-clear timestamp; old STOP not re-applied. |
| `SMS_INBOUND_HELP` | `SMS_INBOUND` or `TENANT` | SID, timestamp, masked sender; informational. |
| `SMS_CONSENT_SYNC_STARTED` / `_COMPLETED` / `_FAILED` / `_PARTIAL` | `SMS_CONSENT_SYNC` | window, pages, records, keyword counts, new watermark, reason code. |
| `SMS_CONSENT_BACKFILL_COMPLETED` | `SMS_CONSENT_SYNC` | window, counts, watermark, mode. |

No action writes `SendLog`.

---

## 4. Sticky opt-out and authorized re-consent

### 4.1 Sticky opt-out

- An exact STOP, a synchronous `21610`, an asynchronous `21610` observed by status polling, or an owner-reported opt-out sets `sms_opt_out=true`.
- Nothing automatic ever sets it back to `false`. No timer, no START, no campaign update, no import and no mode change clears it.
- A repeated STOP or `21610` is idempotent for state; it still records evidence for the new SID or provider event.
- The provider's Advanced Opt-Out block remains authoritative. Local opt-out is a mirror and an audit record, not a substitute for the provider block.

### 4.2 Authorized re-consent

A tenant who opted out can become sendable again only through this sequence:

1. The owner verifies the tenant's identity and their new, affirmative request (never a guessed identity on a shared handset).
2. `recordSmsConsent` records the new consent source, evidence reference and consent text version. `sms_opt_out` **remains true**.
3. `clearSmsOptOut` clears local opt-out with separate evidence and reason, and records whether the provider block was verified cleared.
4. The next send still requires every other gate (phone, template, caps, enrollment, readiness) and a fresh consent sync.

**START/UNSTOP is evidence for review, not authorization.** The owner may use `INBOUND_START_REVIEWED` only after verifying the tenant; the START message by itself neither sets consent nor clears opt-out.

**Provider-state caveat.** If the pair is still blocked at Twilio, the first real send after a local clear fails with `21610`. The clear RPC must therefore require one of:

- `provider_state=VERIFIED_UNBLOCKED` with an evidence reference (for example a reviewed START or provider-console check); or
- `provider_state=LOCAL_ONLY` for an owner-reported opt-out where no provider block is known to exist.

The UI must show the warning and the recorded state. This is S2-D12.

### 4.3 Revocation

Revoking consent (`sms_consent=false`) is independent of opt-out. A tenant may revoke consent without opting out; the tenant is unsendable because the consent gate fails. An opt-out may exist without a consent revocation. The application never conflates them.

---

## 5. Shared-handset and duplicate-number suppression

### 5.1 Normalization

`normalizeSmsPhoneForMatch_(value)` accepts only a bare E.164-shaped value (optional formatting is removed first), returns canonical `+<country><subscriber>` or `''`. It never guesses a country code and never repairs a malformed number. Matching always uses this normalized value on both the tenant and provider sides.

### 5.2 Inbound fan-out

| Inbound event | Matching tenant rows | Effect |
|---|---|---|
| Exact STOP | One | Set `sms_opt_out=true` on that tenant; audit; alert. |
| Exact STOP | Multiple (shared handset) | Set `sms_opt_out=true` on **every** matching tenant; one audit row per tenant with the same SID; alert that a shared handset was suppressed. |
| Exact START/UNSTOP | One or many | Queue an owner review per tenant; **no** state change. |
| Exact HELP/INFO | One or many | Informational audit; no state change. |
| Any class | Zero | Queue `SMS_INBOUND_UNMATCHED` with masked sender; never create or modify a tenant. |

The shared-handset STOP fan-out is deliberately over-suppressive and fail-closed. The owner resolves the correct tenant with the tenant's evidence before clearing any flag. Under-suppression is not acceptable.

### 5.3 Duplicate-number policy

- Multiple tenant rows with the same normalized number are reported by `getSmsConsentStatus` as `shared_handset=true`.
- Step 2 does not merge tenant identities, infer which tenant sent a keyword, or create a synthetic identity.
- A repeated inbound SID is skipped by the processed-SID set. A repeated keyword with a new SID re-applies the idempotent state change and records new evidence.
- Distinct personalized notices to two tenants on one handset remain possible under the approved plan (§6.4); Step 2 only warns. Collapsing them would change the INC-06 decision surface and is not proposed.
- TEST recipient overlap continues to reject any normalized test number that matches any tenant number. Step 2 upgrades this comparison from raw string to normalized form.

---

## 6. STOP/START/HELP classification

### 6.1 Classification rules

`classifySmsInboundKeyword_(body)` trims the body and case-folds it, then requires an **exact whole-body** match. It returns a class only; it never returns or stores the body.

| Class | Exact whole-body values (trimmed, case-insensitive) | Effect |
|---|---|---|
| `STOP` | `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `REVOKE`, `OPTOUT` | Set `sms_opt_out=true`; audit; alert. |
| `START` | `START`, `UNSTOP` | Queue `SMS_START_REQUIRES_OWNER_REVIEW`; no state change. `YES` is `OTHER`. |
| `HELP` | `HELP`, `INFO` | Informational audit only; no consent change. |
| `OTHER` | Anything else, including `STOP please`, `STOPPED`, `S T O P`, an empty body, an over-length body or a non-keyword reply. | Count only; never store. |

The local STOP set is a deliberate superset of the provider's standard keywords. `YES` is excluded because only START/UNSTOP reliably undo a provider block.

### 6.2 Classification boundaries

- A body longer than a fixed maximum (proposed 1,600 characters) is `OTHER`; no truncation-based keyword match.
- Unicode case-folding is applied before comparison; the stored class is ASCII.
- Punctuation is not stripped. `STOP.` is `OTHER`. The provider block still protects the tenant; the local poller records the miss and the owner review can surface repeated non-keyword replies. This is an accepted limitation, not a reason to guess.
- No auto-reply is ever sent. Twilio sends the configured provider confirmation.
- HELP never changes consent or opt-out.

---

## 7. Offline reconciliation against synthetic Twilio responses

### 7.1 Design

Step 2 separates the reconciliation into a **pure planner** and a **locked apply layer**:

1. A caller obtains one or more already-fetched Messages pages. In Step 2 tests these are synthetic fixtures. No `UrlFetchApp` exists in Step 2.
2. `planSmsInboundConsentReconciliation_(pages, tenantRows, options)` validates and normalizes pages, classifies messages, matches tenants and returns a complete change plan. It makes no writes.
3. `applySmsInboundConsentPlanUnderLock_(plan, options)` takes one short script lock, re-reads the affected tenant rows and audit history, applies the planned changes, appends evidence, updates the processed-SID set and finally advances the watermark.

This mirrors the plan's "network outside the lock, writes inside the lock" rule even though Step 2 has no network.

### 7.2 Synthetic page shape

Fixtures use a Twilio-shaped envelope with synthetic values:

```json
{
  "page": 0,
  "page_size": 100,
  "start": 0,
  "end": 1,
  "next_page_uri": "/2010-04-01/Accounts/AC_SYNTHETIC/Messages.json?PageToken=SYNTH-2",
  "messages": [
    {
      "sid": "SM_SYNTHETIC_0001",
      "direction": "inbound",
      "status": "received",
      "from": "+14155550101",
      "to": "+14155550199",
      "date_created": "2026-11-23T14:00:00Z",
      "date_sent": "2026-11-23T14:00:01Z",
      "date_updated": "2026-11-23T14:00:01Z",
      "error_code": null,
      "num_segments": "1",
      "price": null,
      "body": "STOP"
    }
  ]
}
```

`AC_SYNTHETIC` and `SM_SYNTHETIC_*` are clearly non-credential identifiers. The message body is consumed for classification and discarded; it is never placed in the plan, audit, logs or a test snapshot of stored state.

### 7.3 Planner algorithm

1. Validate `SmsSettings` first (mode, kill switch state, inbound limits, allowed countries, backfill requirement). `DISABLED` returns without planning.
2. Compute the window start from the stored watermark minus `SMS_INBOUND_OVERLAP_HOURS`; on a first run or backfill, now minus `SMS_INBOUND_BACKFILL_DAYS`.
3. Iterate pages newest-first as supplied. Count pages and records. If a page/record cap is reached before the supplied pages are exhausted, mark the plan `complete=false` with `SMS_INBOUND_INCOMPLETE`.
4. Follow `next_page_uri` only when its host is the approved provider host; an unexpected host aborts the plan. The pure planner validates the URI shape; the future adapter owns the real request.
5. Accept one additional unfiltered recent page for records whose `date_sent` is null or late; dedupe by SID.
6. Keep only `direction === 'inbound'`; drop records whose sender is our own Messaging Service number.
7. Normalize the sender; classify the body; discard the body.
8. Sort candidates ascending by `date_created`, then SID, so a STOP and a later START in one batch apply in chronological order.
9. Match the sender to normalized tenant numbers. Apply the shared-handset rules in §5.
10. Skip a SID already in the processed-SID set. Skip an event older than the tenant's latest owner consent/clear action (the "owner-clear floor") and record `SMS_INBOUND_SUPERSEDED`.
11. Return changes, review items, duplicates, unmatched items, counts and the next watermark. No writes.

### 7.4 Synthetic fixture scenarios

| Fixture | Purpose |
|---|---|
| `one-stop` | Exact STOP for one tenant. |
| `one-start` | Exact START; review only, no state change. |
| `one-help` | HELP; informational only. |
| `other-and-punctuation` | `STOP please`, `STOP.`, `STOPPED`, `S T O P`, `YES`; all `OTHER`. |
| `shared-handset-stop` | Two tenants with one number; both opted out; two audit rows, same SID. |
| `unmatched-stop` | STOP from an unknown number; review queue, no tenant change. |
| `chronological-stop-start-stop` | Ordering proves the final state is opted out. |
| `duplicate-sid` | Same SID twice; second is skipped. |
| `null-date-sent` | Inbound record without `date_sent`; recent-page pass handles it. |
| `pagination-two-pages` | `next_page_uri` followed once, dedupe across pages. |
| `cap-reached` | Page cap reached before exhaustion; LIVE-planning result is incomplete. |
| `malformed-page` | Missing `messages` or bad JSON shape; plan fails closed. |
| `owner-clear-floor` | An old STOP inside the overlap is superseded by a later owner clear. |
| `own-number` | A record from our own sender is ignored. |
| `body-never-stored` | Asserts no returned/logged/audited field contains the body. |

### 7.5 Offline reconciliation meaning

The tests reconcile the **local state against recorded provider responses**, not against a live account. The expected tenant state after applying a fixture is asserted directly. The same fixtures can later be replayed through the Step 4 adapter and the Step 7 dispatcher without changing the planner's contract.

---

## 8. Idempotency, locking, pagination and synchronization state

### 8.1 Runtime state (Script Properties)

These are runtime state, not owner settings. Values contain no tenant PII beyond masked/classified data.

| Key | Shape | Rule |
|---|---|---|
| `SMS_INBOUND_WATERMARK_UTC` | ISO instant | Greatest processed `date_created`; advanced only after all writes commit. |
| `SMS_INBOUND_WATERMARK_SID` | SID string | Tie-breaker for equal timestamps. |
| `SMS_INBOUND_PROCESSED_SIDS` | Bounded JSON array | At most 100 newest keyword/unmatched SIDs; pruned by age and count. Losing it causes re-reads, never re-enables a tenant. |
| `SMS_INBOUND_BACKFILL_COMPLETED_AT` | ISO instant | Required before LIVE planning; set only after a complete backfill. |
| `SMS_INBOUND_LAST_SUCCESS_AT` | ISO instant | Last complete sync. |
| `SMS_INBOUND_LAST_ERROR` | Reason code only | No body, no phone, no provider message. |
| `SMS_INBOUND_SYNC_STATE` | State token | Current synchronization state (§8.4). |
| `SMS_INBOUND_LAST_ATTEMPT_AT` | ISO instant | Most recent attempt, success or failure. |
| `SMS_INBOUND_LAST_RUN_ID` | `SMSYNC-*` string | Correlates audit rows. |

Script Properties have per-value and total size limits. The processed-SID set is capped well below the per-value limit. If the owner later needs a larger history, a dedicated tab is a schema decision (S2-D9), not a Step 2 change.

### 8.2 Locking protocol

1. Fetch/obtain pages with **no lock held** (Step 2: pages are already supplied; no network).
2. Build the pure plan.
3. Acquire one script lock.
4. Re-read the affected tenant rows and the recent consent audit history.
5. For each planned change in chronological order:
   - if the tenant's current values already equal the target, record a duplicate/idempotent skip and do not rewrite the row;
   - if a later owner action supersedes the event, record `SMS_INBOUND_SUPERSEDED` and skip;
   - otherwise update only that tenant row and append its audit row.
6. Update the processed-SID set.
7. Advance the watermark and last-success/last-error/state values **only after every state change and evidence row commits**.
8. Flush and release via `withLock_`.

A property write failure after tenant writes leaves the watermark unchanged. The next sync reprocesses the overlap; state changes are idempotent and duplicate evidence is acceptable and visible, never a duplicate send. No `SendLog` row is written.

### 8.3 Failure atomicity

Sheets has no multi-row transaction. Step 2 therefore relies on:

- idempotent state targets (`sms_opt_out=true` is safe to set twice);
- SID dedupe and an unchanged watermark on failure;
- audit evidence per successful change;
- a `SMS_CONSENT_SYNC_PARTIAL` audit row when a batch stops mid-way;
- a rule that a partial batch never advances the watermark and never reports `OK`.

### 8.4 Synchronization state machine

| State | Meaning | LIVE outbound? |
|---|---|---|
| `NOT_CONFIGURED` | SMS mode `DISABLED` or inbound settings absent. | No (SMS disabled). |
| `NEVER_RUN` | Configured, but no backfill and no successful sync. | Blocked (`BLOCKED_CONSENT_BACKFILL_REQUIRED`). |
| `BACKFILL_REQUIRED` | No `SMS_INBOUND_BACKFILL_COMPLETED_AT`. | Blocked. |
| `RUNNING` | Attempt in progress. | Blocked until it completes. |
| `OK` | Complete sync, watermark fresh, backfill present. | Allowed if every other gate passes. |
| `STALE` | Last success older than `SMS_INBOUND_MAX_STALENESS_HOURS`. | Blocked (`BLOCKED_CONSENT_SYNC`). |
| `FAILED` | Provider/API/validation/state-write failure. | Blocked. |
| `INCOMPLETE` | Page/record cap reached before exhaustion. | Blocked. |
| `SKIPPED_NO_AUTHORIZATION` | Real sandbox has no named read-only provider authorization. | Blocked for LIVE; recorded for TEST. |

`SMS_INBOUND_SYNC_STATE` is diagnostic. The freshness/liveness decision is derived from `LAST_SUCCESS_AT`, the backfill marker, the last result and the current clock, so a stale state token cannot authorize a send.

### 8.5 Pagination

- Page size 100; `SMS_INBOUND_MAX_PAGES` (default 10) and `SMS_INBOUND_MAX_RECORDS` (default 500) are hard caps.
- Reaching a cap before the supplied pages are exhausted is `INCOMPLETE`.
- `next_page_uri` is followed only on the approved provider host; an unexpected host aborts.
- One extra unfiltered recent page covers null `date_sent` and late arrivals; it is deduped by SID.
- A missing `messages` array or a malformed page is a failure, not an empty result.

### 8.6 Counts and evidence

The sync RPC returns and audits: pages, records, inbound, STOP, START, HELP, OTHER, matched tenants, shared-handset tenants, unmatched, duplicates, superseded and the new watermark. Counts never include a body or raw number. Step 2 does not write `RunLog`; the Step 7 dispatcher will fold the same counters into the run's `error_summary`.

---

## 9. Fail-closed behaviour when consent status is uncertain

| Condition | Result | Writes? |
|---|---|---|
| SMS mode invalid/absent with inbound sync configured | `BLOCKED_CONFIG` | No |
| `SMS_KILL_SWITCH=true` | Outbound blocked; consent sync may run read-only and suppression-only. | Audit only |
| Inbound settings missing/invalid | `BLOCKED_CONSENT_SYNC` | No |
| No backfill marker in LIVE | `BLOCKED_CONSENT_BACKFILL_REQUIRED` | No |
| Last successful sync older than max staleness in LIVE | `BLOCKED_CONSENT_SYNC` | No |
| Sync API/validation/pagination/state-write failure in LIVE | `BLOCKED_CONSENT_SYNC`; nothing planned for send. | Failure audit |
| Sync failure in TEST | Recorded; TEST may continue because it contacts only the owner allowlist. | Failure audit |
| Page/record cap reached before exhaustion | `INCOMPLETE`; LIVE blocked. | Counts audit |
| Malformed consent/opt-out field | `SMS_CONSENT_UNKNOWN`; tenant suppressed. | No tenant write |
| `sms_consent=true` with no recorded consent evidence (LIVE policy) | `SMS_CONSENT_EVIDENCE_MISSING`; tenant held for owner review. | No |
| Duplicate/conflicting tenant rows for one normalized number | Shared-handset flag; STOP fans out; no automatic merge. | Audit per tenant |
| Inbound event has no usable timestamp | Queued for review as unmatched/undated; not applied. | Review audit |
| Owner clear is later than the inbound event | Event superseded; not re-applied. | Superseded audit |
| Audit or property write fails | Watermark unchanged; sync not `OK`; retry safe. | Partial evidence only |
| Any uncertainty not listed | Suppress and report; never guess. | Reason-code audit |

The consent gate returns a specific reason code for every suppression, so the planner and UI never collapse "unknown" into "allowed".

---

## 10. Proposed modules, functions and tests

### 10.1 New and modified files

| File | Change | Notes |
|---|---|---|
| `src/notifications/SmsConsent.gs` | **New, pure** | State model, boolean parsing, evidence builders, consent gate, contact normalization, keyword classification, inbound normalization/planning, shared-handset grouping, owner-clear floor, sync-state classification. No Sheet writes, no network, no locks. |
| `src/notifications/SmsConsentService.gs` | **New, orchestration** | Locked apply functions and owner RPC implementation: consent/clear writes, inbound plan application, watermark/processed-SID/state persistence, status aggregation. The only Step 2 module that writes consent fields or runtime properties. |
| `src/Code.gs` | Extended | Public owner-gated wrappers: `getSmsConsentStatus`, `recordSmsConsent`, `clearSmsOptOut`, `syncSmsConsentEvents`, `backfillSmsConsentEvents`. No send RPC. Health `smsConsentSync` reflects the derived sync state. |
| `src/services/TenantLease.gs` | Extended guard | `saveTenant_` refuses a direct `sms_consent`/`sms_opt_out` change and forces new tenants to `false`/`false`. Existing phone validation unchanged. |
| `src/services/Import.gs` | Extended guard | Imported tenants default both flags to `false`; an import that supplies `true` without the controlled path is rejected or coerced with a warning, per owner decision. |
| `src/ui/Index.html` | Extended | Remove consent/opt-out toggles from the tenant form; show read-only consent state; add the consent panel with masked phones, evidence fields, review queue and confirmation-gated record/clear/sync/backfill controls. No send control. |
| `src/notifications/SmsSettings.gs` | Small additive change | Use normalized phone comparison for TEST-recipient/tenant overlap. No new mode, property or default. |
| `tests/sms-consent.test.mjs` | **New** | State model, transitions, evidence, sticky opt-out, re-consent, redaction. |
| `tests/sms-inbound.test.mjs` | **New** | Classification, filtering, pagination, caps, watermark, dedupe, ordering, shared/unmatched, owner-clear floor, body-never-stored. |
| `tests/sms-consent-service.test.mjs` | **New** | Locked apply, expected-state/idempotency, audit rows, watermark-after-writes, RPC confirmations, no `SendLog`, no network. |
| `tests/sms-contacts.test.mjs` | **New** | E.164 normalization, country codes, shared grouping, TEST overlap. |
| `tests/helpers/sms-inbound-fixtures.mjs` | **New** | Synthetic page fixtures and expected-state builders. No provider call. |
| `tests/helpers/apps-script.mjs` | Additive | Add `SmsConsent.gs` and `SmsConsentService.gs` to the source list; keep the fail-closed proxy. |
| `tests/tenants.test.mjs`, `tests/ui.test.mjs`, `tests/foundation.test.mjs`, `tests/tooling.test.mjs` | Additive assertion updates | Tenant-form guard/defaults, consent panel masking/confirmations, `smsConsentSync` health, static boundary (`UrlFetchApp`, provider host and `doPost` remain absent). |
| `docs/CONFIGURATION.md`, `docs/READINESS-CHECKLIST.md`, `docs/INC-08-STEP2-REPORT.md` | Documentation | Runtime state, consent procedure, open gates and the implementation report. |

**No change:** `src/services/Schema.gs`, `src/appsscript.json`, `src/notifications/Email*.gs`, `src/notifications/Idempotency.gs`, `src/notifications/Dispatcher.gs`, `src/notifications/TriggerInstaller.gs`, financial modules.

### 10.2 Proposed functions

**Pure — `SmsConsent.gs`**

| Function | Contract |
|---|---|
| `parseSmsBooleanField_(value)` | `{ok, value}`; accepts boolean and `True/False/true/false`; blank → `{ok:true,value:false}`; anything else `{ok:false,reasonCode:'SMS_FIELD_MALFORMED'}`. |
| `resolveSmsConsentState_(tenant)` | Returns the §2.2 derived state, sendable flag and reason code. |
| `hasRecordedSmsConsentEvidence_(auditRows, tenantId)` | True only for a `SMS_CONSENT_RECORDED` row after the latest revocation/clear. |
| `evaluateSmsConsentGate_(tenant, config, syncState, options)` | Applies mode, kill switch, sync freshness, active/phone/consent/opt-out/evidence; returns `{allow, reasonCode, state}`. No writes. |
| `planSmsConsentChange_(tenant, change, now)` | Returns before/after and the audit action for record/revoke/correct. Validates source/evidence. |
| `planSmsOptOutChange_(tenant, source, evidence, now)` | Returns before/after for an opt-out set. |
| `planSmsOptOutClear_(tenant, evidence, now)` | Refuses while consent is false or evidence is START-only; returns before/after. |
| `normalizeSmsPhoneForMatch_(value)` | Canonical E.164 string or `''`; never guesses. |
| `parseSmsContactForMode_(value, config)` | Country allowlist and NANP shape; reserved fictional `555-01xx` rejected in LIVE. |
| `classifySmsInboundKeyword_(body)` | `STOP`/`START`/`HELP`/`OTHER`; body never returned. |
| `normalizeSmsInboundRecord_(record, config)` | Drops body, filters direction/own number, returns normalized event or a reason code. |
| `groupTenantsByNormalizedSmsPhone_(tenantRows)` | Deterministic map number → tenant ids; flags shared. |
| `latestSmsOwnerConsentActionAt_(auditRows, tenantId)` | Owner-clear floor timestamp from `SMS_OPT_OUT_CLEARED`/`SMS_CONSENT_RECORDED`. |
| `computeSmsInboundWindow_(watermark, now, config, backfill)` | Window start/end and overlap. |
| `pruneProcessedSmsSids_(sids, now, max, windowHours)` | Bounded, ordered, deduped list. |
| `isApprovedProviderPageUri_(uri)` | Pure host check for `next_page_uri`; rejects anything unexpected. |
| `planSmsInboundConsentReconciliation_(pages, tenantRows, options)` | The §7.3 plan object; no writes. |
| `classifySmsSyncState_(properties, config, now)` | `NOT_CONFIGURED`/`NEVER_RUN`/`BACKFILL_REQUIRED`/`OK`/`STALE`/`FAILED`/`INCOMPLETE`/`SKIPPED_NO_AUTHORIZATION`. |
| `smsSyncBlocksLive_(syncState, config)` | True unless the state is `OK`, fresh, complete and backed by the backfill marker. |
| `buildSmsConsentAuditPayload_(...)` | Redacted before/after JSON and bounded reason text. |

**Orchestration — `SmsConsentService.gs`**

| Function | Contract |
|---|---|
| `applySmsConsentChangeUnderLock_(payload)` | One locked tenant update + one audit row; refuses malformed/missing evidence; never touches `SendLog`. |
| `applySmsInboundConsentPlanUnderLock_(plan, options)` | Applies §8.2; idempotent, ordered, partial-safe; watermark last. |
| `readSmsInboundRuntimeState_()` | Reads and bounds the runtime properties; never returns a raw contact. |
| `writeSmsInboundRuntimeStateUnderLock_(state)` | Persists watermark/SIDs/last-success/error; no-op on invalid input. |
| `buildSmsConsentStatus_()` | Read-only aggregation for the RPC: tenants, masked phones, states, evidence gaps, shared flags, review queue, sync state. |
| `syncSmsConsentEventsInternal_(pages, options)` | Owner-gated sync entry used by the RPC/tests; no network in Step 2. |
| `backfillSmsConsentEventsInternal_(fromDate, options)` | Wider window; sets the backfill marker only on a complete pass. |

**Public RPC wrappers — `Code.gs`**

| RPC | Mode | Writes |
|---|---|---|
| `getSmsConsentStatus()` | Any owner | Nothing |
| `recordSmsConsent(tenantId, source, evidenceRef, consentTextVersion, confirmation)` | Any owner | `Tenants` + `AuditLog` |
| `clearSmsOptOut(tenantId, evidenceRef, reason, providerState, confirmation)` | Any owner | `Tenants` + `AuditLog` |
| `syncSmsConsentEvents(maxMessages, confirmation)` | TEST/LIVE owner | `Tenants` + `AuditLog` + runtime state |
| `backfillSmsConsentEvents(fromDate, confirmation)` | LIVE owner (TEST verification only with explicit config) | `Tenants` + `AuditLog` + runtime state |

There is no RPC that sends an SMS, writes `SendLog`, changes a template, installs a trigger or deploys.

### 10.3 Test matrix (target 130–190 local tests)

| Area | File | Coverage |
|---|---|---|
| A. State model | `sms-consent.test.mjs` | Every derived state; blank vs malformed; opt-out precedence; inactive/missing phone; evidence gap; no inferred consent. |
| B. Transitions | `sms-consent.test.mjs` | Record/revoke/opt-out/clear/START/HELP/correct; each refusal; before/after payload; sticky rules; two-step re-consent. |
| C. Evidence and redaction | `sms-consent.test.mjs` | Required fields; source allowlist; bounded text; no raw phone/body/secret; one row per tenant. |
| D. Contacts | `sms-contacts.test.mjs` | E.164 normalization, country allowlist, NANP shape, fictional `555-01xx`, shared grouping, TEST overlap, no guessing. |
| E. Classification | `sms-inbound.test.mjs` | Exact keywords; case/whitespace; punctuation/`STOP please`/`STOPPED`/`YES`; over-length; class only. |
| F. Inbound planning | `sms-inbound.test.mjs` | Direction/own-number filters; null `date_sent`; pagination/host; caps/incomplete; chronological ordering; dedupe; unmatched; shared fan-out; owner-clear floor; body never stored. |
| G. Locked apply | `sms-consent-service.test.mjs` | Idempotent re-apply; expected-state conflict; partial failure; watermark only after writes; duplicate skip; audit rows; no `SendLog`. |
| H. Sync state | `sms-consent-service.test.mjs` | Every state; freshness; backfill marker; LIVE block; TEST continue; kill switch allows sync/blocks send. |
| I. RPCs | `sms-consent-service.test.mjs` | Owner gate; exact confirmation phrases; missing evidence; mode restrictions; no batch send; masked responses. |
| J. UI/tenant form | `tenants.test.mjs`, `ui.test.mjs` | New tenant defaults false; direct save refused; panel controls; confirmation; masked data; no send control. |
| K. Health/static | `foundation.test.mjs`, `tooling.test.mjs` | `smsConsentSync` state; `UrlFetchApp`/provider host/`doPost` absent; no scope; no new tab. |
| L. Regression | Existing suite | 300/300 decisions, 3/3 run rows, 194/194 balances, email tests, security scan, data validation. |

### 10.4 Required regression assertions

- The 300-decision oracle is byte-for-byte unchanged in every mode.
- No Step 2 path writes `SendLog`, `RunLog`, `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds`, `FeePolicies`, `Templates` or `Settings`.
- `SendLog` row count is unchanged after every consent/sync RPC and every test.
- No raw phone number, inbound body, secret, SID credential or EIN appears in `AuditLog`, the status response or logs.
- A STOP applies to every matching shared-handset tenant and to no unmatched tenant.
- START/UNSTOP changes no consent/opt-out value.
- A failed/incomplete/stale sync blocks LIVE planning and sends nothing.
- The static boundary fails if `UrlFetchApp`, the provider host or `doPost` appears in `src/`.
- `src/appsscript.json` is unchanged; no scope is added.
- `npm run check` exits 0.

---

## 11. Acceptance criteria (proposed)

These continue the plan's criteria under a Step 2 prefix. They become part of the plan's AC register only if the owner approves them.

| ID | Criterion |
|---|---|
| S2-AC-01 | Step 2 adds no send path and writes no `SendLog`; every test and RPC leaves the `SendLog` row count unchanged. |
| S2-AC-02 | New tenants and imported tenants default `sms_consent=false` and `sms_opt_out=false`; a phone number alone never creates consent. |
| S2-AC-03 | The generic tenant save cannot change `sms_consent` or `sms_opt_out`; such changes require the owner consent RPCs with source, evidence, version and an exact confirmation. |
| S2-AC-04 | `recordSmsConsent` sets consent only with an allowlisted source and non-empty evidence/version; it writes one audit row and never clears opt-out. |
| S2-AC-05 | `clearSmsOptOut` requires evidence, reason, provider-state confirmation and an exact phrase; it refuses while consent is false and refuses START-only evidence; it never sets consent. |
| S2-AC-06 | An exact STOP or `21610` sets `sms_opt_out=true`; repeated signals are idempotent; START/UNSTOP only queues review; `YES` is not START; HELP changes nothing. |
| S2-AC-07 | A STOP from a shared number sets opt-out on every matching tenant and audits each with the same SID; an unmatched sender queues a review and changes no tenant. |
| S2-AC-08 | Classification is exact whole-body, trimmed and case-insensitive; `STOP please`, `STOP.` and `STOPPED` are `OTHER`; the body is never stored, returned or audited. |
| S2-AC-09 | The inbound planner filters `direction=inbound`, excludes our own sender, validates `next_page_uri` host, enforces page/record caps, dedupes by SID and orders events chronologically. |
| S2-AC-10 | The watermark and processed-SID set advance only after every tenant write and audit row commits; a failure leaves the watermark unchanged and the sync not `OK`. |
| S2-AC-11 | LIVE planning is blocked on a failed, incomplete, stale or never-run sync or a missing backfill marker; TEST records the failure and continues; the kill switch permits reconciliation and blocks outbound. |
| S2-AC-12 | An owner clear later than an inbound event supersedes that event within the overlap; the event is audited as superseded and does not re-apply. |
| S2-AC-13 | Malformed consent/opt-out values produce `SMS_CONSENT_UNKNOWN` and suppression; no tenant is sent on an uncertain value. |
| S2-AC-14 | `sms_consent=true` without recorded consent evidence is reported as `SMS_CONSENT_EVIDENCE_MISSING` and held under the approved LIVE evidence policy. |
| S2-AC-15 | No new tab or column is added; `Schema.gs` and `EVENT_KEY_PATTERN_` are unchanged in Step 2. |
| S2-AC-16 | No `UrlFetchApp`, provider host, `doPost`, manifest scope, trigger, deployment, credential or SMS is added; static and security tests pass. |
| S2-AC-17 | The UI shows masked phones and evidence, requires confirmations, exposes no batch send and removes the consent/opt-out toggles from the generic tenant form. |
| S2-AC-18 | The 300/300 decisions, 3/3 run rows, 194/194 balances, existing email behavior and all existing Node/Python tests remain green; `npm run check` exits 0 with the documented additive assertion updates. |

---

## 12. Schema impact assessment

### 12.1 Default: no schema change

Step 2 needs **no tab and no column**. It reuses:

| Existing storage | Use |
|---|---|
| `Tenants.sms_consent`, `sms_opt_out`, `phone_e164`, `active`, `updated_at` | Current state and matching. |
| `AuditLog` | Append-only evidence for every consent/opt-out/sync/review event. |
| Script Properties | Watermark, processed SIDs, backfill marker, last success/error, sync state. |
| `RunLog` | **Unchanged in Step 2**; the later dispatcher will add sync counters. |

### 12.2 Why no new consent tab

The approved PD-43 default is "no new tab; `AuditLog` evidence + required source on toggle; runtime state in Script Properties". Step 2 follows it. A dedicated `SmsConsent` or `SmsEvents` tab remains a separate decision, with migration, import/export and backup implications that Step 2 does not assume.

### 12.3 Unavoidable changes

There are **no unavoidable schema changes** for Step 2.

The only schema-layer change in the whole INC-08 plan is the additive `SMS_ENROLLMENT` alternative in `EVENT_KEY_PATTERN_`, and that belongs to Step 3. Step 2 does not touch `Schema.gs`.

### 12.4 When a schema change would become necessary

| Trigger | Then |
|---|---|
| More than 100 unpruned keyword SIDs must be retained, or the processed-SID value approaches the Script Properties per-value limit. | Propose a `SmsInboundEvents` tab or an external store; separate decision. |
| Consent evidence must be queried by field rather than parsed from `AuditLog` JSON. | Propose a `SmsConsent` tab; separate decision and migration. |
| Per-tenant owner-clear floors cannot be derived from `AuditLog` within the accepted row budget. | Propose a consent-state tab or a bounded property index; separate decision. |
| AuditLog growth threatens the workbook. | Owner retention/archival decision; not a Step 2 code change. |

### 12.5 Behavioural changes that are not schema changes

- The tenant form no longer writes consent/opt-out directly.
- New tenants default both flags to false.
- Import defaults both flags to false.
- The UI adds a consent panel and review queue.
- `getHealth().smsConsentSync` becomes a real state instead of `NOT_CONFIGURED`.

These are documented in `CONFIGURATION.md` and the implementation report.

---

## 13. Risks and outstanding owner decisions

### 13.1 Risks

| ID | Risk | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| R-S2-01 | Shared-handset STOP over-suppresses several tenants. | Medium | Medium | Fail-closed fan-out, per-tenant audit, owner alert, evidence-based clear. | Medium; owner resolution required. |
| R-S2-02 | A carrier/provider STOP is never observed locally. | Medium | Medium | Provider block remains authoritative; polling is best-effort; document the gap. | Medium; inherent. |
| R-S2-03 | An old STOP in the overlap re-applies after an owner clear. | Medium | High | Owner-clear floor by audit timestamp; `SMS_INBOUND_SUPERSEDED`; processed-SID set. | Low–Medium. |
| R-S2-04 | Watermark or processed-SID loss causes duplicate evidence. | Low | Low | Idempotent state targets; overlap re-read; duplicate audit is visible; never re-enables a tenant. | Low. |
| R-S2-05 | Direct Sheet edits bypass evidence. | Medium | High | Tenant-form guard, evidence-gap detection, LIVE hold, owner procedure. | Medium until LIVE review. |
| R-S2-06 | Script Properties or AuditLog growth. | Low | Medium | Bounded SIDs, no body, no raw phone; revisit storage if volume grows. | Low. |
| R-S2-07 | Inbound sync outage blocks LIVE reminders. | Medium | Medium | Bounded staleness, owner alert, no silent override, provider and sends usually fail together. | Medium; accepted. |
| R-S2-08 | Owner evidence quality is insufficient for legal consent. | Medium | High | Required source/evidence/version; legal review; no inferred consent. | Medium until legal approval. |
| R-S2-09 | Concurrent owner clear and sync write conflict. | Low | High | One short lock, expected-state check, owner-clear floor, idempotent targets. | Low. |
| R-S2-10 | Provider block outlives a local clear. | Medium | Medium | Provider-state confirmation, UI warning, next send still fails `21610`. | Low–Medium. |
| R-S2-11 | `date_sent` is null or inaccurate without a webhook. | Medium | Low–Medium | Unfiltered recent-page pass; window overlap; undated events queued for review. | Medium; inherent. |
| R-S2-12 | A malformed provider page is mistaken for "no STOP". | Low | High | Missing `messages` is a failure, not empty; LIVE blocks. | Low. |

### 13.2 Decisions already in the approved register (must be explicitly confirmed)

| ID | Relevance to Step 2 |
|---|---|
| PD-43 | Consent evidence storage: no new tab; `AuditLog` + required source. |
| PD-45 | Auto-suppress on `21610` (synchronous and asynchronous); Step 2 provides the pure handler; the send paths arrive later. |
| PD-46 | START/UNSTOP never auto-clears opt-out; review only; `YES` is not START. |
| PD-61 | Allowed destination countries (US only initially). |
| PD-64 | Inbound reconciliation, watermark, overlap, caps, keyword classes, unmatched policy. |
| PD-65 | Fail-closed consent-sync policy; backfill required before LIVE. |
| PD-69 | Retention: classifications, SIDs, timestamps, masked senders; never bodies. |

Step 1 already implemented the configuration keys these decisions depend on; Step 2 does not reopen them.

### 13.3 New decisions proposed for owner approval

| ID | Decision | Recommended default | Needed by |
|---|---|---|---|
| S2-D1 | Consent/opt-out evidence source allowlist and required fields. | The lists and fields in §3.1. | Step 2A |
| S2-D2 | Shared-handset STOP policy and outbound duplicate-number policy. | STOP fans out to every matching tenant; distinct personalized notices are not collapsed; shared handset is warned and alerted. | Step 2B |
| S2-D3 | Owner-clear floor for old inbound events. | Skip an event older than the latest owner clear/consent action; audit `SMS_INBOUND_SUPERSEDED`. | Step 2B |
| S2-D4 | Processed-SID retention. | 100 newest keyword/unmatched SIDs, pruned by age and count; re-reads are safe. | Step 2B |
| S2-D5 | Inbound content handling. | Classify only; never store/return/audit the body; keep class/SID/timestamp/masked sender. | Step 2B |
| S2-D6 | Offline Step 2 vs read-only provider adapter. | Offline pure planner + injected pages; provider read adapter moves to Step 4. | Step 2B |
| S2-D7 | Require recorded consent evidence for LIVE planning. | Yes; `SMS_CONSENT_EVIDENCE_MISSING` holds the tenant; direct Sheet edits are flagged. | Step 2A |
| S2-D8 | Re-consent workflow. | Two explicit steps: record new consent, then clear opt-out with separate evidence. | Step 2A |
| S2-D9 | Review-queue storage. | `AuditLog` only in Step 2; no new tab. | Step 2B |
| S2-D10 | `sms_consent`/`sms_opt_out` malformed values. | Fail closed as `SMS_CONSENT_UNKNOWN`; owner correction with audit. | Step 2A |
| S2-D11 | New `SmsConsentService.gs` orchestration module. | Yes; keeps `SmsConsent.gs` pure and gives Step 2 a locked apply layer without waiting for `SmsDispatcher.gs`. | Step 2A |
| S2-D12 | Provider-state confirmation when clearing opt-out. | Require `VERIFIED_UNBLOCKED` with evidence or `LOCAL_ONLY`; warn that a provider block still rejects the next send. | Step 2A |

If any of these is unresolved when its sub-step begins, stop and record it rather than implementing an assumption.

---

## 14. Estimate, exit criteria and stop point

### 14.1 Estimate

| Work | Size |
|---|---|
| `SmsConsent.gs` (pure) | ~600–800 lines |
| `SmsConsentService.gs` (locked orchestration) | ~300–450 lines |
| `Code.gs` RPC wrappers and health | ~80–120 lines |
| Tenant/import guards | ~40–80 lines |
| UI consent panel and form changes | ~250–350 lines |
| Tests and fixtures | ~1,200–1,800 lines, 130–190 tests |
| Documentation and report | `CONFIGURATION.md`, `READINESS-CHECKLIST.md`, `docs/INC-08-STEP2-REPORT.md` |

No external dependency, credential, provider account or manifest change is required.

### 14.2 Exit criteria

- `npm run check` exits 0.
- Every S2-AC in §11 passes, except criteria that explicitly require a later step.
- The 300/300 decision oracle, 3/3 run rows and 194/194 balances are unchanged.
- Only the files listed in §10.1 change.
- `src/services/Schema.gs` and `src/appsscript.json` are unchanged.
- No `UrlFetchApp`, provider host, `doPost`, trigger, deployment, credential, SMS or `SendLog` write exists.
- The security scan passes with only synthetic contacts and no secret/PII.
- `docs/INC-08-STEP2-REPORT.md` records files, tests, evidence, defects and open gates.
- Work stops at the review gate; Step 3 is not started.

### 14.3 What this proposal does not authorize

No implementation, Twilio purchase, registration, credential, provider call, SMS, trigger, deployment or production configuration change. No manifest scope. No merging without explicit owner approval.

---

## 15. References

- [`INC-08-PLAN.md`](INC-08-PLAN.md) — decision register PD-36–PD-70, consent and inbound sections, Step 2a/2b.
- [`INC-08-STEP1-REPORT.md`](INC-08-STEP1-REPORT.md) — Step 1 configuration gate, tests and merge record.
- [`INC-07-PLAN.md`](INC-07-PLAN.md) and [`INC-07-REPORT.md`](INC-07-REPORT.md) — owner RPC, evidence, state-machine and TEST-isolation patterns.
- [`CONFIGURATION.md`](CONFIGURATION.md) — Script Properties inventory and SMS mode matrix.
- [`READINESS-CHECKLIST.md`](READINESS-CHECKLIST.md) — PRE-01–PRE-10, D2 and SMS prerequisites.
- [`02-ARCHITECTURE.md`](02-ARCHITECTURE.md) — state model, adapters, audit and security model.
- Twilio Advanced Opt-Out: <https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out>
- Twilio Message resource and list filters: <https://www.twilio.com/docs/messaging/api/message-resource>
- Twilio error `21610`: <https://help.twilio.com/articles/223133627-Error-21610-The-message-From-To-pair-violates-when-sending-SMS>
- Google Apps Script `UrlFetchApp`: <https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app>

---

**End of proposal. No implementation, provider call, credential, SMS, trigger, deployment or production configuration change has been performed.**
