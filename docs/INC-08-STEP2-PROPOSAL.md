# INC-08 Step 2 — SMS Consent and Opt-Out Management

**Status:** **Proposal only — not authorized for implementation.** No code, provider call, credential, SMS, trigger, deployment, manifest scope or production configuration change is authorized or performed by this document.

**Revision:** 3 (2026-11-23). Revision 2 tightened consent-evidence verification, added number-level opt-out persistence, specified crash-safe replay, bounded Script Properties capacity, separated synthetic reconciliation from real provider synchronization, and split polling health from provider consent authority. Revision 3 consolidates that refinement and closes three remaining review gaps: recovery from suppression-ledger loss, corruption or an incorrect restore; conservative handling of missing or ambiguous inbound timestamps; and an explicit boundary between architectural approval and outstanding legal/provider decisions. It does not change the authorization state: Step 2 remains unauthorized.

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

**Stop point:** owner review of §13. Implementation begins only after the owner approves the Step 2 scope and records the open decisions listed there. That approval is **architectural only**; it does not clear the legal and provider decisions described in §13, which remain outstanding. If a decision is unresolved when its sub-step begins, stop and record it rather than implementing an assumption.

---

## 1. Scope and sequencing

The approved plan splits Step 2 into two reviewable sub-steps. This proposal keeps that split.

| Sub-step | Deliverable | Provider? | Sends? |
|---|---|---|---|
| **2A — Consent state and evidence** | Pure consent/opt-out state model, transition validation, evidence and audit payload builders, contact normalization, consent status RPC, owner consent/clear RPCs, tenant-form guard and consent panel. | No | No |
| **2B — Inbound reconciliation** | Exact STOP/START/HELP classification, matching, shared-handset fan-out, unmatched review queue, watermark/overlap/pagination/dedupe planning, fail-closed sync state, locked apply layer, sync/backfill RPCs, synthetic-response fixtures. | No | No |

### 1.1 In scope

1. Consent state derivation from `Tenants.sms_consent`, `sms_opt_out`, `active`, `phone_e164`, verified evidence and the number-level ledger.
2. Consent and opt-out transition rules, including sticky opt-out and owner-authorized re-consent.
3. Strict consent-evidence verification and the append-only `AuditLog` representation, including safe behaviour when evidence is missing or the audit is unreadable.
4. Number-level opt-out persistence across tenant phone changes, row replacement and number reuse, including detection and audited recovery when the ledger is lost, corrupted or restored incorrectly.
5. Shared-handset and duplicate-number behaviour.
6. Exact STOP/START/HELP keyword classification.
7. Offline reconciliation against synthetic Twilio Messages responses, explicitly separated from real provider synchronization.
8. Idempotency, locking, pagination, crash-safe replay, Script Properties capacity and synchronization-state design.
9. Fail-closed behaviour when consent, evidence, suppression or synchronization state is uncertain.
10. Health that distinguishes a successful poll, evidence quality and provider consent authority.
11. Owner-only consent status, record, clear, sync and backfill RPCs, and the consent panel.
12. Tests, documentation and a Step 2 implementation report.

### 1.2 Out of scope

- Twilio account, number, brand, campaign, Messaging Service, credentials or registration.
- Any `UrlFetchApp` use, real provider read or real provider write.
- SMS template changes, landlord/STOP disclosure validation, and the enrollment confirmation (plan Step 3).
- The Twilio Create Message adapter and all sends (plan Step 4).
- The SMS planner, dispatcher, status sync, retry/resolve, caps preflight and trigger wiring (plan Steps 5–10).
- Any new Sheets tab or column. Step 2 uses the existing schema only (§12).
- A public webhook, `doPost`, anonymous deployment, secret-in-URL endpoint or second runtime.
- A generic tenant form that can change consent or opt-out without evidence.
- Any RPC, UI control or configuration that accepts provider pages, messages or a synthetic fixture from a caller.
- Reading the provider opt-out list directly; Twilio exposes no such API (plan §6.9). Step 2 only models what can be observed from messages and `21610`.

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

`resolveSmsConsentState_(tenant, evidence, numberLedger)` returns one of seven states. Precedence is fixed: eligibility, then malformed stored data, then number-level suppression, then tenant opt-out, then missing consent, then evidence validity. Opt-out deliberately outranks consent: a tenant may retain `sms_consent=true` while `sms_opt_out=true`, and that tenant is not sendable.

| Derived state | Condition | Sendable? | Reason code |
|---|---|---|---|
| `SMS_NOT_ELIGIBLE` | Tenant missing/inactive, or no phone. | No | `SMS_TENANT_INACTIVE`, `SMS_INVALID_CONTACT` or `SMS_NO_CONTACT` |
| `SMS_CONSENT_UNKNOWN` | Any consent/opt-out value that is not boolean-like; a stored value that contradicts the verified timeline; or an `AuditLog` that cannot be read safely. | No | `SMS_CONSENT_UNKNOWN`, `SMS_CONSENT_FIELD_CONFLICT` or `SMS_CONSENT_EVIDENCE_UNREADABLE` |
| `SMS_NUMBER_SUPPRESSED` | The normalized phone's keyed hash is in the number-level suppression ledger (§4.4), regardless of the tenant flag. | No | `SMS_NUMBER_SUPPRESSED` |
| `SMS_OPTED_OUT` | `sms_opt_out=true` (regardless of consent). | No | `SMS_OPTED_OUT` |
| `SMS_NO_CONSENT` | `sms_consent=false` or blank, and not opted out. | No | `SMS_NO_CONSENT` |
| `SMS_CONSENT_EVIDENCE_MISSING` | `sms_consent=true`, not otherwise suppressed, but evidence verification is `MISSING` or `UNVERIFIABLE` (§2.4). | No | `SMS_CONSENT_EVIDENCE_MISSING` or `SMS_CONSENT_EVIDENCE_UNVERIFIABLE` |
| `SMS_CONSENTED` | Active, valid phone, `sms_consent=true`, `sms_opt_out=false`, number not suppressed, evidence `VERIFIED`. | Yes, if every later gate passes | `''` |

Evidence validity is now a **state**, not a side flag: a `true` checkbox with no verifiable evidence is never sendable in any mode when the destination is a tenant. The status RPC reports the evidence level and the missing or invalid fields so the owner can re-record consent through the controlled path. Direct Sheet edits therefore fail closed rather than producing a sendable tenant.

### 2.3 Transition rules

| From | Event / actor | To | Conditions | Audit action |
|---|---|---|---|---|
| Any | Owner records consent | `SMS_CONSENTED` (unless opted out) | Valid source, evidence reference, approved consent text version, current-phone `recipient_hash`, exact confirmation; never clears `sms_opt_out` or the number entry. | `SMS_CONSENT_RECORDED` |
| `SMS_CONSENTED` | Owner revokes consent | `SMS_NO_CONSENT` | Evidence and reason; does not change `sms_opt_out` or the number entry. | `SMS_CONSENT_REVOKED` |
| Any | Inbound exact STOP | `SMS_OPTED_OUT` (+ `SMS_NUMBER_SUPPRESSED` by number) | Matched tenant; sets `sms_opt_out=true` and adds the number-ledger entry; never clears consent. | `SMS_OPT_OUT_RECORDED`, `SMS_NUMBER_OPT_OUT_RECORDED` |
| Any | Synchronous or asynchronous provider `21610` | `SMS_OPTED_OUT` (+ `SMS_NUMBER_SUPPRESSED` by number) | Handler is pure in Step 2; sets `sms_opt_out=true` and adds the number-ledger entry. | `SMS_OPT_OUT_RECORDED`, `SMS_NUMBER_OPT_OUT_RECORDED` |
| Any | Owner reports an opt-out | `SMS_OPTED_OUT` (+ `SMS_NUMBER_SUPPRESSED` by number) | Evidence and reason; adds the number-ledger entry. | `SMS_OPT_OUT_RECORDED`, `SMS_NUMBER_OPT_OUT_RECORDED` |
| `SMS_OPTED_OUT` / `SMS_NUMBER_SUPPRESSED` | Inbound exact START/UNSTOP | No change | **No state change**; queue owner review. `YES` is not START. | `SMS_START_REQUIRES_OWNER_REVIEW` |
| `SMS_OPTED_OUT` / `SMS_NUMBER_SUPPRESSED` | Inbound exact HELP/INFO | No change | Informational only; no consent change. | `SMS_INBOUND_HELP` (or counted only) |
| `SMS_OPTED_OUT` / `SMS_NUMBER_SUPPRESSED` | Owner clears opt-out | `SMS_CONSENTED` only if consent is `true` and evidence verifies; otherwise `SMS_NO_CONSENT` or `SMS_CONSENT_EVIDENCE_MISSING` | Required evidence, reason, exact phrase; START alone is insufficient; refuses `LOCAL_ONLY` for a STOP/`21610`-origin entry; refuses while consent is false or unverifiable; removes the tenant flag **and** the number-level ledger entry in the same locked operation; refuses when the number is held by more than one tenant. | `SMS_OPT_OUT_CLEARED` |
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
8. Suppression is attached to the **normalized number**, not only to the tenant row. A phone change, tenant-row replacement or number reuse cannot re-enable a suppressed number (§4.4).
9. Consent is sendable only when its evidence verifies under §2.4. Missing, unreadable, superseded or contradictory evidence suppresses; it is never repaired automatically or inferred from the checkbox, the phone, an import or a prior send.

### 2.4 Strict consent-evidence verification

`verifySmsConsentEvidence_(auditRows, tenant, options)` returns one of six levels. The function is pure: it reads no workbook, makes no network call and writes nothing. The service layer supplies the tenant's `AuditLog` rows read under the lock.

| Level | Condition | Gate result |
|---|---|---|
| `NOT_REQUIRED` | `sms_consent=false` or blank. | Consent is already absent; no evidence is needed. |
| `VERIFIED` | The latest consent-affecting action is a structurally valid `SMS_CONSENT_RECORDED` or `SMS_CONSENT_CORRECTED` and every check below passes. | Eligible for `SMS_CONSENTED`. |
| `MISSING` | `sms_consent=true` and the tenant has no consent-affecting audit row. | `SMS_CONSENT_EVIDENCE_MISSING`; suppress; queue owner review. |
| `REVOKED` | The latest consent-affecting action is `SMS_CONSENT_REVOKED`. | If the stored field is still `true`, report `SMS_CONSENT_FIELD_CONFLICT`; suppress and queue correction. If it is `false`, treat as `NOT_REQUIRED`. |
| `UNVERIFIABLE` | Evidence exists but fails any structural check below, or the timeline is ambiguous. | `SMS_CONSENT_EVIDENCE_UNVERIFIABLE`; suppress; queue owner review. |
| `UNREADABLE` | `AuditLog` is missing, malformed or cannot be read within the bounded scan. | Global fail-closed condition: no tenant is planned for send, LIVE is blocked, and health reports `evidence=UNREADABLE`. |

**A `VERIFIED` record must satisfy all of the following.** Any failure yields `UNVERIFIABLE` with the failing field named in the response and audit reason.

1. **Identity and action.** `action` is `SMS_CONSENT_RECORDED` or `SMS_CONSENT_CORRECTED`; `entity_type` is `TENANT`; `entity_id` equals the tenant id; the row is not a duplicate of an identical `(at, audit_id)` pair.
2. **Actor.** `actor` is the authenticated owner identity recorded by the application. A row written by an import, migration, unknown actor or blank actor is not evidence.
3. **Structured payload.** `after_redacted` parses as JSON and contains `sms_consent=true`, a non-empty `source` from the §3.1 allowlist, a non-empty `evidence_ref`, a non-empty `consent_text_version`, and a parseable ISO `recorded_at`.
4. **Version approval.** `consent_text_version` is listed in the owner-maintained `SMS_CONSENT_TEXT_VERSIONS` property (§8.1). In LIVE an absent or malformed version list is `BLOCKED_CONFIG`; it is never treated as "any version".
5. **Phone binding.** The payload contains `recipient_hash`, the keyed hash of the normalized number the consent covered (§4.4), and it equals the hash of the tenant's current `phone_e164`. A consent recorded for a previous number does not authorize the new number; the owner must re-record it. A missing `recipient_hash` is `UNVERIFIABLE`, not "legacy valid".
6. **Timeline ordering.** Consent-affecting actions (`SMS_CONSENT_RECORDED`, `SMS_CONSENT_REVOKED`, `SMS_CONSENT_CORRECTED`) are sorted by `at` ascending and then by `audit_id` ascending. The latest action decides the level. If the latest timestamp is shared by two actions with different effects, the result is `UNVERIFIABLE` rather than a tie-break guess.
7. **No contradiction.** A later `SMS_CONSENT_REVOKED` cannot coexist with a `VERIFIED` result. A `SMS_CONSENT_CORRECTED` row must record both the prior and new stored value and the reason; correcting a malformed value does not by itself record affirmative consent unless the correction row explicitly records `sms_consent=true` with source, evidence and version.
8. **No implicit evidence.** An `SMS_OPT_OUT_CLEARED`, `SMS_START_REQUIRES_OWNER_REVIEW`, `SMS_INBOUND_*`, import row, phone change, enrollment confirmation or previous send is never consent evidence. Only the two actions above can verify consent.

**Safe behaviour when evidence is missing or unreadable.**

- The status RPC lists the tenant under `evidence_missing` or `evidence_unverifiable` with masked contact and the failing check; if the audit is unreadable it reports a global `evidence_unreadable` condition. It never displays "consented" from the stored boolean alone.
- The tenant is suppressed with a specific reason code; the planner and UI never collapse `MISSING` or `UNVERIFIABLE` into "allowed".
- No automatic repair exists. The owner must record consent again through `recordSmsConsent` with a current phone binding and an approved version. Writing a synthetic `SMS_CONSENT_RECORDED` row to paper over a direct Sheet edit is prohibited.
- If `AuditLog` is unreadable, the sync and every LIVE plan fail closed before any tenant write; TEST records the condition and still sends nothing to a tenant.
- Any future send path must re-read and re-verify evidence under the lock immediately before the tenant is reserved. Step 2 exposes the verification function and status only; it never caches an evidence decision across a lock boundary, and an evidence change between plan and send must abort that tenant with a conflict.

---

## 3. Consent evidence and audit representation

### 3.1 Required evidence

| Change | Required fields | Refused when |
|---|---|---|
| Record consent | `source`, `evidence_ref`, `consent_text_version` from the approved list, exact confirmation | Any field missing/blank; source or version not allowlisted; current phone cannot be normalized or hashed; confirmation wrong; tenant not found. |
| Revoke consent | `reason`, `evidence_ref`, exact confirmation | Evidence/reason missing; confirmation wrong. |
| Set opt-out (owner report) | `source=OWNER_REPORT`, `evidence_ref`, `reason`, exact confirmation | Any missing; current phone cannot be normalized. |
| Clear opt-out | `evidence_ref`, `reason`, provider-state confirmation, exact confirmation | Any missing; consent false or evidence unverifiable; START-only evidence; `LOCAL_ONLY` for a STOP/`21610`-origin entry; the number is held by more than one tenant. |

`SMS_CONSENT_TEXT_VERSIONS` is the owner-maintained comma-separated list of approved consent wording versions (for example `v1,v2`). It is required in LIVE and recommended in TEST. A version outside the list is not evidence. The canonical wording for each version remains in the owner's evidence folder; the application stores only the version token.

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
  "recipient_masked": "***0101",
  "recipient_hash": "SYNTH-HMAC-0001"
}
```

Rules:

- No raw phone number, inbound body, credential, EIN or secret appears in `AuditLog`, `RunLog` or a UI response.
- Free text is bounded and passed through `redactContactText_`; phone evidence uses `maskNotificationRecipient_('SMS', value)`.
- `recipient_hash` is a keyed SHA-256 digest of the normalized number (§4.4). It is not reversible without the key, is never displayed, and is not a credential. A missing hash is reported as `UNVERIFIABLE`, never replaced by the mask or a guess.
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
| `SMS_NUMBER_OPT_OUT_RECORDED` | `SMS_NUMBER` | masked last-4, source, SID, timestamp, resulting `ledger_generation`/`ledger_checksum`; records the number-level ledger write without a raw number. |
| `SMS_NUMBER_OPT_OUT_CLEARED` | `SMS_NUMBER` | masked last-4, evidence, provider state, timestamp, resulting `ledger_generation`/`ledger_checksum`. |
| `SMS_SUPPRESSION_LEDGER_SUSPECT` | `SMS_NUMBER` | integrity failure reason (`_CORRUPT`/`_MISMATCH`/`_STALE_RESTORE`); no state change; blocks all SMS. |
| `SMS_SUPPRESSION_LEDGER_RECOVERED` | `SMS_NUMBER` | recovery source, entries rebuilt, unrecoverable count, new generation/checksum; never a hash or raw number. |
| `SMS_OPT_OUT_CLEARED` | `TENANT` | evidence, reason, provider-unblock state, before/after. |
| `SMS_CONSENT_EVIDENCE_REVIEW` | `TENANT` | evidence level, failing check, masked contact; no state change. |
| `SMS_SUPPRESSION_LEDGER_PRUNED` | `SMS_NUMBER` | count, age floor, reason; never includes a hash or raw number. |
| `SMS_START_REQUIRES_OWNER_REVIEW` | `TENANT` | SID, timestamp, masked sender; no state change. |
| `SMS_INBOUND_UNMATCHED` | `SMS_INBOUND` | SID, keyword class, timestamp, masked sender; no tenant state. |
| `SMS_INBOUND_DUPLICATE_SKIPPED` | `SMS_INBOUND` | SID and tenant; counted, not re-applied. |
| `SMS_INBOUND_SUPERSEDED` | `SMS_INBOUND` | SID, tenant, owner-clear timestamp; old STOP not re-applied. |
| `SMS_INBOUND_UNDATED` | `SMS_INBOUND` | SID, keyword class, bounded timestamp fields, masked sender, reason (`MISSING`, `FUTURE`, `AMBIGUOUS_ORDER`); no state or watermark change. |
| `SMS_INBOUND_HELP` | `SMS_INBOUND` or `TENANT` | SID, timestamp, masked sender; informational. |
| `SMS_CONSENT_SYNC_STARTED` / `_COMPLETED` / `_FAILED` / `_PARTIAL` | `SMS_CONSENT_SYNC` | window, pages, records, keyword counts, new watermark, reason code, source (`PROVIDER` only). |
| `SMS_CONSENT_BACKFILL_COMPLETED` | `SMS_CONSENT_SYNC` | window, counts, watermark, mode, source (`PROVIDER` only). |
| `SMS_INBOUND_REPLAY_STARTED` / `_COMPLETED` / `_FAILED` | `SMS_CONSENT_SYNC` | run id, journal phase, operations replayed, duplicates skipped, reason code. |
| `SMS_INBOUND_REPLAY_SKIPPED` | `SMS_INBOUND` | SID, tenant id, reason (tenant missing, superseded, conflict); no re-apply. |

No action writes `SendLog`.

---

## 4. Sticky opt-out and authorized re-consent

### 4.1 Sticky opt-out

- An exact STOP, a synchronous `21610`, an asynchronous `21610` observed by status polling, or an owner-reported opt-out sets `sms_opt_out=true` **and** writes the number-level suppression entry in the same locked operation (§4.4).
- Nothing automatic ever sets it back to `false`. No timer, no START, no campaign update, no import, no phone change and no mode change clears it.
- A repeated STOP or `21610` is idempotent for state; it still records evidence for the new SID or provider event.
- The provider's Advanced Opt-Out block remains authoritative. Local opt-out is a mirror and an audit record, not a substitute for the provider block.
- The tenant flag and the number-level entry are both required. A flag without the number entry loses protection when the tenant's phone changes; a number entry without the flag loses the tenant-level explanation. The locked apply writes both, and if either write fails the operation is not reported as complete.

### 4.2 Authorized re-consent

A tenant who opted out can become sendable again only through this sequence:

1. The owner verifies the tenant's identity and their new, affirmative request (never a guessed identity on a shared handset).
2. `recordSmsConsent` records the new consent source, evidence reference, approved consent text version and `recipient_hash` for the current phone. `sms_opt_out` **remains true**; the number ledger entry also remains.
3. `clearSmsOptOut` clears the tenant flag **and** the number ledger entry with separate evidence and reason, and records whether the provider block was verified cleared. It refuses while the number is shared.
4. The next send still requires every other gate (phone, template, caps, enrollment, readiness, evidence and ledger) and a fresh consent sync.

**START/UNSTOP is evidence for review, not authorization.** The owner may use `INBOUND_START_REVIEWED` only after verifying the tenant; the START message by itself neither sets consent nor clears opt-out.

**Provider-state caveat.** If the pair is still blocked at Twilio, the first real send after a local clear fails with `21610`. The clear RPC must therefore require one of:

- `provider_state=VERIFIED_UNBLOCKED` with an evidence reference (for example a reviewed START or provider-console check); or
- `provider_state=LOCAL_ONLY` for an owner-reported opt-out where no provider block is known to exist.

**Source requirement — STOP/21610 suppression is never cleared on local evidence alone.** The origin of the suppression decides what may clear it:

| Suppression source | `LOCAL_ONLY` clear | Required clear evidence |
|---|---|---|
| `PROVIDER_INBOUND_STOP` | **Refused** | `VERIFIED_UNBLOCKED` with an evidence reference; START alone is insufficient until reviewed and recorded. |
| `PROVIDER_SUBMISSION_21610`, `PROVIDER_STATUS_21610` | **Refused** | `VERIFIED_UNBLOCKED` with an evidence reference (provider-console check or a recorded reviewed unblock); the application never infers an unblock from silence or a successful poll. |
| `OWNER_REPORT` only | Allowed | `LOCAL_ONLY` with reason and evidence reference, or `VERIFIED_UNBLOCKED` if one exists. |
| Mixed sources (for example owner report plus a later STOP) | **Refused** | Treated as provider-origin: `VERIFIED_UNBLOCKED` only. |

A clear that supplies `LOCAL_ONLY` for a provider-origin entry is refused with `SMS_STOP_CLEAR_REQUIRES_PROVIDER_EVIDENCE`; the tenant flag and ledger entry are unchanged. This is the S2-D3/S2-D12 recommended default, and it must be recorded before Step 2A. The UI must show the warning and the recorded state; it must never display "provider consent verified" from a local clear.

### 4.3 Revocation

Revoking consent (`sms_consent=false`) is independent of opt-out. A tenant may revoke consent without opting out; the tenant is unsendable because the consent gate fails. An opt-out may exist without a consent revocation. The application never conflates them.

### 4.4 Number-level opt-out persistence

A tenant-row flag alone is not sufficient. If `phone_e164` changes, the row is replaced by an import, or the number is later assigned to another tenant, a row-only flag would silently lose the suppression. Step 2 therefore keeps a **number-level suppression ledger** in Script Properties, keyed by a pseudonymous digest rather than the raw number.

**Key derivation.**

- `SMS_SUPPRESSION_HASH_KEY` is a random secret generated once by the application and stored in Script Properties. It is never logged, returned, committed or displayed.
- `suppressionKey_(normalizedE164)` is `HMAC-SHA-256(key, normalizedE164)`, base64url-encoded with padding removed and truncated to **128 bits (22 characters)**. Apps Script provides `Utilities.computeHmacSha256Signature`; the Node harness supplies a deterministic test double.
- `SMS_SUPPRESSION_LEDGER_META` stores `{kfp, count, generation, checksum, updated_at}`, where `kfp` is the first 12 characters of `HMAC(key, 'sms-suppression-key-v1')`. On every read, a missing or mismatched `kfp` means the key changed; the ledger is `UNAVAILABLE` rather than "empty". `count`, `generation` and `checksum` are verified as described below.
- The raw number is never stored in the ledger. The audit row records the masked last-4 and never the hash.
- The key is not a provider credential and creates no network access. Losing or rotating it makes existing entries unmatchable, which would fail **open** unless handled: if the key is absent, unreadable or its fingerprint does not match the ledger, the application reports `SMS_SUPPRESSION_LEDGER_UNAVAILABLE` and blocks every SMS send until the owner re-establishes suppression. Rotation is not supported in Step 2 (S2-D2).

**Ledger entry and write points.**

| Event | Tenant write | Ledger write | Audit |
|---|---|---|---|
| Inbound exact STOP | `sms_opt_out=true` | Add `{h, at, source=PROVIDER_INBOUND_STOP}` | `SMS_OPT_OUT_RECORDED` + `SMS_NUMBER_OPT_OUT_RECORDED` |
| Inbound exact STOP, no tenant match | None | Add `{h, at, source=PROVIDER_INBOUND_STOP}` | `SMS_INBOUND_UNMATCHED` + `SMS_NUMBER_OPT_OUT_RECORDED` |
| Provider `21610` (sync or async) | `sms_opt_out=true` | Add `{h, at, source=PROVIDER_*_21610}` | Same pair |
| Owner-reported opt-out | `sms_opt_out=true` | Add `{h, at, source=OWNER_REPORT}` | Same pair |
| Owner clear | `sms_opt_out=false` | Remove the exact `h` | `SMS_OPT_OUT_CLEARED` + `SMS_NUMBER_OPT_OUT_CLEARED` |

The ledger is **additive and idempotent**: adding an existing hash updates only its `at` and source; it never duplicates.

**Integrity metadata and restore detection.** A readable-but-incomplete ledger is more dangerous than a missing one because it fails **open**. The ledger therefore carries integrity metadata and a cross-store checkpoint:

- `SMS_SUPPRESSION_LEDGER_META` stores `{kfp, count, generation, checksum, updated_at}`. `generation` is a monotonically increasing integer advanced on every ledger write; `checksum` is a truncated SHA-256 digest over the canonical ordered `{h, at, source}` entries; `count` is the exact entry count.
- Every `SMS_NUMBER_OPT_OUT_RECORDED` and `SMS_NUMBER_OPT_OUT_CLEARED` audit row records the resulting `ledger_generation` and `ledger_checksum`. `AuditLog` lives in the workbook, a different store from Script Properties, so the two are not normally restored together.
- On every ledger read, all shards are parsed and verified: each shard is valid JSON, every entry has the expected shape, the parsed entry count equals `count`, the checksum matches, and `kfp` matches the key. Any failure is `SMS_SUPPRESSION_LEDGER_UNAVAILABLE` with a specific reason (`_CORRUPT`, `_MISMATCH` or `_STALE_RESTORE`), never "empty" and never "not suppressed".
- The reader also compares `generation`/`checksum` with the latest number-ledger checkpoint in `AuditLog`. If the audit checkpoint is **newer** than the ledger meta, the ledger was restored from an older snapshot (or partially lost) and is `UNAVAILABLE` with `SMS_SUPPRESSION_LEDGER_STALE_RESTORE`. If the ledger is newer than the audit, that is the normal crash window; replay/repair reconciles the missing audit row before the ledger is trusted (S2-D2).

**Recovery from loss, corruption or an incorrect restore.** Because Twilio exposes no opt-out-list read and no raw number is stored, a lost unmatched suppression entry cannot be reconstructed from audit alone. Recovery is therefore explicit, owner-only and audited:

1. Any `UNAVAILABLE` integrity state blocks **every** SMS send in every mode, including TEST tenant paths. It is never auto-cleared by a restart, a re-read or a mode change.
2. The owner first attempts a restore whose `generation`/`checksum` matches the latest audit checkpoint. A restore that does not match is rejected.
3. If no matching backup exists, the owner runs `recoverSmsSuppressionLedger`, which rebuilds entries only from verifiable sources: every tenant currently `sms_opt_out=true` (hash of its current normalized phone) and every `SMS_NUMBER_OPT_OUT_RECORDED` audit row that can still be tied to a current tenant number. It writes a new `generation`, `checksum` and `SMS_SUPPRESSION_LEDGER_RECOVERED` audit row (counts and sources only, never a hash or raw number).
4. Suppression history that cannot be tied to any current tenant number is reported as `SMS_SUPPRESSION_LEDGER_UNRECOVERABLE` and coverage becomes `INCOMPLETE`. In that state an import or phone change that introduces a number not already present in the rebuilt ledger is refused, because the application cannot prove that number was never suppressed. LIVE stays blocked until the owner either supplies matching backup evidence or records an explicit, audited per-number verification decision.
5. Recovery never removes an entry for an in-use number, never clears a tenant flag, and never reports `OK` until the integrity check passes again. A rebuild that would lose a known suppression fails rather than simplifying the ledger.

This recovery path is part of S2-D2; the recovery RPC is listed in §10.2. Key rotation remains unsupported in Step 2.

**Gate and phone-change behaviour.**

1. Every tenant-directed gate normalizes the current `phone_e164`, derives the hash and checks membership. A match yields `SMS_NUMBER_SUPPRESSED` even when the tenant row says `sms_opt_out=false`.
2. A tenant phone change does not clear anything. The old hash stays suppressed; the new number is suppressed only if it has its own entry. If the new number is already suppressed (for example, a previously reassigned number), the tenant is suppressed immediately and the UI explains why.
3. An import that creates or updates a tenant with a suppressed number produces a suppressed tenant; it never resets the ledger.
4. A tenant-row replacement cannot resurrect the number.
5. The gate re-checks the ledger under the lock immediately before an apply, so a concurrent STOP cannot be missed by a stale plan.

**Clearing and shared handsets.** `clearSmsOptOut` removes both the tenant flag and the number entry only when:

- the supplied evidence, reason, confirmation and provider state are valid (§4.2); and
- exactly one tenant row holds that normalized number at clear time.

If two or more tenants hold the number, the clear is refused with `SMS_SHARED_HANDSET_CLEAR_REFUSED`: clearing the number entry would re-enable messaging to everyone on that handset. The owner must first correct the contact data (split the shared number) or keep the suppression. This is deliberately fail-closed and is part of S2-D2/S2-D8.

**Retention and capacity.** The ledger is sharded and bounded (§8.8). Entries are never pruned while any tenant row holds the number. An entry whose number is held by no tenant may be pruned only after the owner-defined retention floor and only with `SMS_SUPPRESSION_LEDGER_PRUNED` evidence. If the ledger cannot accept a new entry, the tenant flag and audit are still written, health becomes `DEGRADED_SUPPRESSION_LEDGER`, LIVE is blocked (`BLOCKED_SUPPRESSION_CAPACITY`), and no entry is silently dropped.

---

## 5. Shared-handset and duplicate-number suppression

### 5.1 Normalization

`normalizeSmsPhoneForMatch_(value)` accepts only a bare E.164-shaped value (optional formatting is removed first), returns canonical `+<country><subscriber>` or `''`. It never guesses a country code and never repairs a malformed number. Matching always uses this normalized value on both the tenant and provider sides.

### 5.2 Inbound fan-out

| Inbound event | Matching tenant rows | Effect |
|---|---|---|
| Exact STOP | One | Set `sms_opt_out=true` on that tenant and add the number-level ledger entry; audit; alert. |
| Exact STOP | Multiple (shared handset) | Set `sms_opt_out=true` on **every** matching tenant and write one number-level entry; one audit row per tenant with the same SID; alert that a shared handset was suppressed. |
| Exact START/UNSTOP | One or many | Queue an owner review per tenant; **no** state change, consent or ledger change. |
| Exact HELP/INFO | One or many | Informational audit; no state or ledger change. |
| STOP | Zero | Write one number-level ledger entry from the STOP sender, record `SMS_NUMBER_OPT_OUT_RECORDED`, and queue `SMS_INBOUND_UNMATCHED` with masked sender; never create or modify a tenant. A later tenant match with that number is suppressed immediately. |
| START/HELP/OTHER | Zero | Queue/count the review with masked sender; no tenant or ledger write. |

The shared-handset STOP fan-out is deliberately over-suppressive and fail-closed. The owner resolves the correct tenant with the tenant's evidence before clearing any flag. Under-suppression is not acceptable.

### 5.3 Duplicate-number policy

- Multiple tenant rows with the same normalized number are reported by `getSmsConsentStatus` as `shared_handset=true`.
- Step 2 does not merge tenant identities, infer which tenant sent a keyword, or create a synthetic identity.
- A repeated inbound SID is skipped by the processed-SID set. A repeated keyword with a new SID re-applies the idempotent state change and records new evidence.
- Distinct personalized notices to two tenants on one handset remain possible under the approved plan (§6.4); Step 2 only warns. Collapsing them would change the INC-06 decision surface and is not proposed.
- A single STOP on a shared handset writes one number-level entry and one tenant flag per matching tenant. The number-level entry is what keeps the handset suppressed if one tenant later changes phone; the per-tenant rows explain which tenants were affected.
- A shared handset is never auto-cleared. `clearSmsOptOut` refuses while more than one tenant holds the number (§4.4), so resolving a shared-handset STOP requires correcting the contact data first.
- TEST recipient overlap continues to reject any normalized test number that matches any tenant number, and also rejects a number whose hash is in the suppression ledger. Step 2 upgrades this comparison from raw string to normalized form.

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

Step 2 separates the reconciliation into a **pure planner** and a **locked apply layer**, and separates both from the future provider transport:

1. A caller obtains one or more already-fetched Messages pages. In Step 2 tests these are synthetic fixtures supplied by the harness. No `UrlFetchApp` exists in Step 2.
2. `planSmsInboundConsentReconciliation_(pages, tenantRows, ledger, options)` validates and normalizes pages, classifies messages, matches tenants and returns a complete, deterministic change plan. It makes no writes.
3. `applySmsInboundConsentPlanUnderLock_(plan, deps)` takes one short script lock, writes a replay journal, applies the planned operations with audit dedupe, re-verifies evidence and the number ledger, and updates runtime state only after every operation commits (§8.7).

`deps` is an explicit dependency bundle: `{ stateStore, auditSink, tenantStore, clock, lock }`. Production wiring passes the Script Properties store and the workbook stores; tests pass an in-memory store and sink. This mirrors the plan's "network outside the lock, writes inside the lock" rule even though Step 2 has no network, and it makes synthetic runs structurally incapable of writing production state (§7.6).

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
8. Sort candidates ascending by the §7.3.1 event time (`date_created`, else `date_sent`), then SID, so a STOP and a later START in one batch apply in chronological order; unresolved time is queued, not guessed.
9. Match the sender to normalized tenant numbers. Apply the shared-handset rules in §5, and check the number ledger so an already-suppressed number produces an idempotent update rather than a new claim.
10. Skip a SID already in the processed-SID set. Skip an event older than the tenant's latest owner consent/clear action (the "owner-clear floor") and record `SMS_INBOUND_SUPERSEDED`.
11. Emit one operation per affected tenant (`SET_OPT_OUT`, `REVIEW_START`, `SUPERSEDED`) plus `SUPPRESS_NUMBER` for an unmatched STOP and `REVIEW_UNMATCHED` for other unmatched classes, each with an expected-state precondition, and cap the operation count at the journal bound (§8.8). If the bound would be exceeded, return `INCOMPLETE` and apply nothing.
12. Return changes, review items, duplicates, unmatched items, counts and the next watermark. No writes.

### 7.3.1 Inbound timestamp policy

Timestamps decide whether an old STOP is still current and how same-batch events order. Missing or ambiguous time is therefore handled conservatively rather than guessed:

| Condition | Handling |
|---|---|
| `date_created` parses as ISO-8601 UTC | Canonical event time; used for ordering, the owner-clear floor and the watermark. |
| `date_created` absent or malformed, `date_sent` parses | `date_sent` is used as the event time for ordering and the owner-clear floor, and the event carries `timestamp_source=date_sent` in the review/audit metadata. |
| Both absent or malformed | Event is **not applied**; queued as `SMS_INBOUND_UNDATED` with SID, keyword class and masked sender; no tenant, ledger or watermark change. |
| Timestamp in the future by more than the fixed 15-minute clock-skew allowance | Treated as undated: review only, not applied. |
| Timestamp older than the current window by more than the overlap | Ignored as out of window; counted, not applied. |
| Two events for the same normalized number share one timestamp and conflict (for example STOP and START) | Never infer order from SID or arrival. The suppressing event (`STOP`) is applied; the non-suppressing event is queued for owner review. A non-STOP event is never treated as logically later in order to avoid suppression. |
| Two events share one timestamp without conflict | Processed in deterministic SID order; no review required. |

Rules:

- A missing or ambiguous timestamp never advances the watermark past the last event whose state change was actually applied. Undated events are re-evaluated on the next run only through the same review path, not by assuming an order.
- `date_sent` is never used to override a usable `date_created`; a disagreement between them is recorded in the review metadata and the earlier (`date_created`) value governs.
- Timezone-less or locale-format timestamps are malformed, not local time. No implicit timezone is applied.
- The ambiguity outcome is deterministic: a STOP is always the safe result. If the owner later determines the START came later, they must clear opt-out through the controlled clear path with provider evidence (§4.2); the sync never does it.
- When timestamps are ambiguous, the resulting `SMS_INBOUND_UNDATED` or review row contains only the SID, class, bounded raw timestamp fields and masked sender — never the body or raw number.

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
| `phone-change-suppression` | A tenant changes phone after a STOP; the old number stays suppressed, the new number is evaluated independently. |
| `number-reuse-suppression` | A suppressed number is assigned to a different tenant; the new tenant is suppressed without inheriting the old tenant's flag. |
| `shared-handset-clear-refused` | A clear is attempted while two tenants hold the number; refused, no state change. |
| `ledger-idempotent` | A repeated STOP for an already-suppressed number adds no duplicate ledger entry and one new SID evidence row. |
| `undated-event` | Inbound STOP with no usable `date_created`/`date_sent`; queued as undated, no state or watermark change. |
| `ambiguous-stop-start` | STOP and START share one timestamp; STOP applied, START queued, order not inferred. |
| `future-timestamp` | Event beyond the clock-skew allowance; review only, not applied. |
| `ledger-corrupt-shard` | One ledger shard is invalid JSON or fails its entry shape; ledger `UNAVAILABLE`, all SMS blocked. |
| `ledger-stale-restore` | Ledger generation/checksum is older than the audit checkpoint; `UNAVAILABLE` (`STALE_RESTORE`), all SMS blocked. |
| `ledger-recovery-rebuild` | Recovery rebuilds entries from `sms_opt_out=true` tenants plus tied audit evidence; audit records generation and counts; no hash or raw number. |
| `ledger-recovery-incomplete` | An unmatched suppression entry cannot be rebuilt; coverage `INCOMPLETE`; new numbers and phone changes refused; LIVE blocked. |

### 7.5 Offline reconciliation meaning

The tests reconcile the **local state against recorded provider responses**, not against a live account. The expected tenant state after applying a fixture is asserted directly. The same fixtures can later be replayed through the Step 4 adapter and the Step 7 dispatcher without changing the planner's contract.

### 7.6 Synthetic reconciliation is not provider synchronization

A passing fixture suite proves that the local planner and apply layer behave correctly for known inputs. It proves **nothing** about the live provider's opt-out state, the completeness of Twilio's Messages API, or the owner's legal consent. Step 2 therefore keeps the two paths structurally separate.

| Concern | Synthetic reconciliation (Step 2 tests only) | Real provider synchronization (Step 4+) |
|---|---|---|
| Transport | None; pages are in-memory fixtures. | `UrlFetchApp` in the approved adapter, outside the lock. |
| Entry point | Called directly by the Node harness / VM tests. **No `Code.gs` RPC accepts pages.** | Owner-gated `syncSmsConsentEvents` calling the adapter. |
| State store | In-memory `stateStore` injected via `deps`; no production property is read or written. | Script Properties store. |
| Audit sink | In-memory sink; no workbook row. | `AuditLog` with `source=PROVIDER`. |
| Backfill marker | Never sets `SMS_INBOUND_BACKFILL_COMPLETED_AT`. | Sets it only after a complete provider backfill. |
| Last success/failure | Never sets `SMS_INBOUND_LAST_SUCCESS_AT` or `_LAST_ERROR`. | Sets them from the real attempt. |
| LIVE eligibility | Never contributes. | The only source of `liveEligible=true`. |
| Health | Harness-only `smsSyntheticReconciliation`; absent from the production UI. | Production `smsConsentSync`. |
| Audit actions allowed | None in the workbook; in-memory `SMS_INBOUND_*` records only. | `SMS_CONSENT_SYNC_*`, `SMS_CONSENT_BACKFILL_COMPLETED`. |

Rules:

- Step 2 ships **no owner RPC that accepts arbitrary pages or messages**. A page-accepting RPC would let a caller manufacture STOP evidence or advance sync state; it is not included even behind a confirmation.
- If a future DEV sandbox needs fixture reconciliation, it requires a separate owner decision, a DEV-only guard (`APP_ENV=DEV`, `SMS_SEND_MODE=TEST`), a separate state namespace and a test that asserts no production key is touched.
- `syncSmsConsentEvents` in Step 2 has no provider adapter. If called, it returns `SMS_PROVIDER_READ_NOT_AUTHORIZED` and writes only a refusal audit; it never falls back to fixtures.
- The `source` field is explicit everywhere (`SYNTHETIC_FIXTURE` vs `PROVIDER`), and the production health and LIVE gate ignore `SYNTHETIC_FIXTURE` state entirely.
- The test suite asserts that after every fixture scenario the production key set is byte-for-byte unchanged.

---

## 8. Idempotency, locking, pagination and synchronization state

### 8.1 Runtime state (Script Properties)

These are runtime state, not owner settings. Values contain no tenant PII beyond masked, classified or keyed-hash data. Every value is written through `putBoundedProperty_`, which refuses a serialized value over **8 KB** and validates the total Step 2 budget before writing (§8.8).

| Key family | Shape | Hard bound |
|---|---|---|
| `SMS_INBOUND_WATERMARK_UTC`, `_WATERMARK_SID` | ISO instant; SID string | < 128 B each. Advanced only after every operation commits. |
| `SMS_INBOUND_PROCESSED_SIDS` | JSON array of `[sid, at]` | ≤ 100 newest keyword/unmatched SIDs; ≤ 8 KB; pruned by 30-day age and count. Losing it causes re-reads, never re-enables a tenant. |
| `SMS_INBOUND_BACKFILL_COMPLETED_AT` | ISO instant | Set only by a complete **provider** backfill. Never set by a synthetic run. |
| `SMS_INBOUND_LAST_SUCCESS_AT`, `_LAST_ATTEMPT_AT` | ISO instant | < 128 B each. |
| `SMS_INBOUND_LAST_ERROR`, `_SYNC_STATE`, `_LAST_RUN_ID` | Reason code; state token; `SMSYNC-*` | < 256 B each. No body, phone or provider message. |
| `SMS_INBOUND_JOURNAL_META` | `{run_id, phase, started_at, window, op_count, shards}` | ≤ 2 KB. One active batch at a time. |
| `SMS_INBOUND_JOURNAL_0` … `_4` | Compact operation arrays | ≤ 100 operations and ≤ 8 KB per shard; ≤ 500 operations per batch. (§8.7) |
| `SMS_SUPPRESSED_NUMBER_HASHES_0` … `_3` | JSON array of `{h, at, source}` | ≤ 64 entries and ≤ 8 KB per shard; ≤ 256 entries total. (§4.4, §8.8) |
| `SMS_SUPPRESSION_LEDGER_META` | `{kfp, count, generation, checksum, updated_at}` | ≤ 256 B. Any `kfp`, count, checksum or generation mismatch makes the ledger `UNAVAILABLE` (§4.4). |
| `SMS_SUPPRESSION_HASH_KEY` | Base64url secret | 32 random bytes. Local only; never logged, returned or committed. |
| `SMS_CONSENT_TEXT_VERSIONS` | Comma-separated tokens | Owner configuration (not runtime); required in LIVE. |

There is **no** `SMS_SYNTHETIC_*` production key. Synthetic reconciliation uses an injected in-memory store and never reads or writes this key family (§7.6). If the owner later needs a larger SID or suppression history, a dedicated tab is a schema decision (S2-D9), not a Step 2 change.

### 8.2 Locking protocol

1. If a replay journal exists, complete its replay **before** planning new work (§8.7).
2. Fetch/obtain pages with **no lock held** (Step 2: pages are already supplied; no network).
3. Build the pure plan, including expected-state preconditions and the number-ledger check.
4. Acquire one script lock.
5. Re-read the affected tenant rows, the recent consent/opt-out audit history and the number ledger. If the ledger or an owner action changed since planning, recompute the affected operations or abort them with a conflict.
6. Write the journal metadata and operation shards; abort before any tenant write if the journal cannot be written in full.
7. For each operation in chronological order, call `applySmsConsentOperation_`, which:
   - checks the `(run_id, sid, tenant_id, action)` audit-dedupe key and skips the audit append if already present;
   - checks the expected-state precondition;
   - applies the tenant flag and the number-ledger entry (both or neither in intent);
   - appends one audit row;
   - records the operation index in the journal.
8. Update the processed-SID set.
9. Advance the watermark, last-attempt, last-success, last-error and sync-state values **only after every operation and evidence row commits**.
10. Mark the journal `COMMITTED` and clear it. Flush and release via `withLock_`.

A property write failure after tenant writes leaves the watermark unchanged and the journal replayable. The next sync replays the journal before doing anything else; state changes are idempotent and audit dedupe prevents duplicate evidence. No `SendLog` row is written.

### 8.3 Failure atomicity

Sheets has no multi-row transaction, and Script Properties writes are not transactional with Sheet writes. Step 2 therefore relies on:

- a write-ahead replay journal containing every operation, written before the first tenant write (§8.7);
- idempotent state targets (`sms_opt_out=true` is safe to set twice) and an idempotent number-ledger add;
- an audit-dedupe key `(run_id, sid, tenant_id, action)` embedded in the evidence payload;
- SID dedupe and an unchanged watermark on failure;
- audit evidence per successful change;
- a `SMS_CONSENT_SYNC_PARTIAL` audit row when a batch stops mid-way;
- a rule that a partial batch never advances the watermark, never clears the journal and never reports `OK`.

The tenant flag and its number-level ledger entry are written in the same operation. A crash between them leaves the journal entry replayable; the operation is not considered complete until both writes and the audit row are observed. A failed ledger write is never silently ignored: the tenant flag and audit remain, health becomes `DEGRADED_SUPPRESSION_LEDGER`, and LIVE is blocked (§4.4).

### 8.4 Synchronization state machine

| Polling state | Meaning | LIVE outbound? |
|---|---|---|
| `NOT_CONFIGURED` | SMS mode `DISABLED` or inbound settings absent. | No (SMS disabled). |
| `NEVER_RUN` | Configured, but no backfill and no successful sync. | Blocked (`BLOCKED_CONSENT_BACKFILL_REQUIRED`). |
| `BACKFILL_REQUIRED` | No `SMS_INBOUND_BACKFILL_COMPLETED_AT`. | Blocked. |
| `RUNNING` | Attempt in progress. | Blocked until it completes. |
| `OK` | A complete **read** of the provider Messages window, watermark fresh, backfill present. | Allowed only if every other gate (including evidence and ledger health) passes. |
| `STALE` | Last success older than `SMS_INBOUND_MAX_STALENESS_HOURS`. | Blocked (`BLOCKED_CONSENT_POLLING_STALE`). |
| `FAILED` | Provider/API/validation/state-write failure. | Blocked (`BLOCKED_CONSENT_SYNC`). |
| `INCOMPLETE` | Page/record/operation cap reached before exhaustion. | Blocked. |
| `SKIPPED_NO_AUTHORIZATION` | Real sandbox has no named read-only provider authorization. | Blocked for LIVE; recorded for TEST. |
| `SKIPPED_NO_PROVIDER_ADAPTER` | Step 2 has no transport; a real sync was requested. | Blocked (`SMS_PROVIDER_READ_NOT_AUTHORIZED`); never falls back to fixtures. |

`SMS_INBOUND_SYNC_STATE` is diagnostic and describes **polling only**. The freshness/liveness decision is derived from `LAST_SUCCESS_AT`, the backfill marker, the last result and the current clock, so a stale state token cannot authorize a send. Crucially, `polling=OK` does **not** mean the provider's opt-out state is known: Twilio publishes no opt-out-list API (plan §6.9), so `providerAuthority` is tracked separately (§8.9).

### 8.5 Pagination and operation caps

- Page size 100; `SMS_INBOUND_MAX_PAGES` (default 10) and `SMS_INBOUND_MAX_RECORDS` (default 500) are hard caps.
- The expanded operation count (records × matched tenants, plus review items) is capped at **500** by the journal bound. Reaching any cap before the supplied pages are exhausted is `INCOMPLETE`, and the batch applies nothing.
- `next_page_uri` is followed only on the approved provider host; an unexpected host aborts.
- One extra unfiltered recent page covers null `date_sent` and late arrivals; it is deduped by SID.
- A missing `messages` array or a malformed page is a failure, not an empty result.

### 8.6 Counts and evidence

The sync RPC returns and audits: pages, records, inbound, STOP, START, HELP, OTHER, matched tenants, shared-handset tenants, unmatched, duplicates, superseded, operations planned/applied/replayed, ledger entries added/pruned, journal phase and the new watermark. Counts never include a body or raw number. Step 2 does not write `RunLog`; the Step 7 dispatcher will fold the same counters into the run's `error_summary`.

### 8.7 Crash-safe replay protocol

A crash can occur between any two writes: tenant flag, number-ledger entry, audit row, journal index, processed-SID set, watermark. The journal makes every crash point recoverable without losing suppression and without duplicate sends (there are no sends in Step 2; the same protocol is reused later).

**Journal shape.** `SMS_INBOUND_JOURNAL_META` holds `{run_id, phase, started_at, window_start, window_end, op_count, shards}`. Each `SMS_INBOUND_JOURNAL_<n>` shard holds up to 100 compact operations:

```json
{"k":"OP-0001","sid":"SM_SYNTHETIC_0001","tenant":"T-001","a":"SET_OPT_OUT","src":"PROVIDER_INBOUND_STOP","at":"2026-11-23T14:00:01Z","exp":false,"h":"SYNTH-HASH-0001"}
```

`exp` is the expected prior `sms_opt_out` value. `h` is the truncated keyed hash needed to replay the number-ledger write if the tenant row disappears. The journal contains classifications, SIDs, tenant ids, timestamps and keyed hashes only — never a body or raw number. The property uses a compact array encoding; the object above is expanded for readability so that 100 operations fit under 8 KB.

**Commit protocol.**

| Step | Write | Crash before this completes means |
|---|---|---|
| J0 | Journal meta `PREPARED`, shards | No tenant/audit change; next run discards the incomplete journal and replans. |
| J1 | Journal meta `APPLYING` | No operation has started; replay applies the stored operations from the beginning. |
| O1 | Tenant flag at target | Replay re-applies the same target (idempotent) and continues. |
| O2 | Number-ledger entry (add/remove) | Replay re-adds/removes the same hash (idempotent). |
| O3 | Audit row with `(run_id, sid, tenant, action)` | Replay finds no evidence and appends it. |
| O4 | Journal operation index `i+1` | Replay repeats O1–O3; all are idempotent and audit dedupe prevents a duplicate row. |
| P1 | Processed-SID set, watermark, last-success/error/state | Replay checks every stored operation's target, ledger entry and audit presence; only then does it write P1. |
| P2 | Journal meta `COMMITTED`, shards cleared | Next run clears the committed journal; no re-apply. |

**Replay rules.**

1. On entry, if a journal exists, replay runs **before** planning and holds the same lock. A `PREPARED` journal with no operations is discarded after an audit note; an `APPLYING` journal is always replayed, never discarded.
2. Replay reads the stored operations, not a re-plan, so a mutated tenant row cannot hide a missing audit row.
3. Before appending evidence, replay scans a bounded recent `AuditLog` slice for the operation's dedupe key. If the slice cannot be bounded (missing sheet, malformed rows, more than the scan cap), replay stops, the sync is `FAILED`, and LIVE stays blocked. It never guesses.
4. If the tenant no longer exists, the operation is skipped with `SMS_INBOUND_REPLAY_SKIPPED` (reason `TENANT_MISSING`); the number-ledger entry is still applied because suppression must survive.
5. If the current state already equals the operation's target, the operation is complete regardless of the stored `exp` value. If the current state is neither the target nor the expected prior value (an owner action won the race, or the value is malformed), the operation is skipped with `SMS_INBOUND_REPLAY_SKIPPED` (reason `STATE_CONFLICT`) and the conflict is surfaced. A later owner clear is not undone by a replayed STOP.
6. Replay is bounded by the same 500-operation journal; it uses no network and writes no `SendLog`.
7. A journal older than the maximum staleness window is still replayed. Age never authorizes discarding suppression evidence; the owner may resolve a persistent failure only through a documented recovery procedure.

**Why this is safe without Sheet transactions.** Every state target is idempotent, every evidence append is guarded by a deterministic dedupe key, the journal is written before the first mutation, and the watermark advances last. Any crash point converges on replay to the same state with one audit row per operation.

### 8.8 Script Properties capacity budget

Apps Script documents **9 KB per property value** and **500 KB total** for Script Properties. The Step 2 runtime budget is kept under 80 KB so the existing configuration and credential properties retain ample headroom.

| Item | Worst case | Bound |
|---|---|---|
| Watermark, backfill, last-attempt/success/error, sync state, run id | ~1 KB total | Fixed keys. |
| Processed SIDs | 100 × ~45 B ≈ 4.5 KB | One value; ≤ 8 KB; 30-day and count pruning. |
| Suppression ledger | 256 × ~70 B ≈ 18 KB | 4 shards × 64 entries; ≤ 8 KB per shard. |
| Replay journal (active batch) | 500 × ~80 B ≈ 40 KB | Meta ≤ 2 KB + 5 shards × 100 ops; cleared after commit. |
| Hash key | 64 B | One value. |
| **Step 2 runtime total** | **< 70 KB** | **< 80 KB budget; > 6× headroom under 500 KB.** |

Rules:

- `putBoundedProperty_` serializes, checks the 8 KB per-value limit, and rejects an over-size write before calling `PropertiesService`. A rejection is a `FAILED`/`INCOMPLETE` run, not a partial write.
- A sync performs a **capacity preflight before the first write**: it serializes each candidate journal shard, processed-SID array and ledger shard exactly as it will be stored (the same compact encoding used by `putBoundedProperty_`, not an estimate), compares the **actual UTF-8 byte length** against the 8 KB per-value guard, and sums the projected post-write totals against the 80 KB budget. If any value or the total would exceed its bound, the run fails closed before any write (`INCOMPLETE`/`FAILED`, LIVE blocked); it never writes a partial journal, truncates an array or drops a ledger entry to fit.
- SID-history pruning is safe: losing a SID causes a re-read and duplicate evidence, never a re-enabled tenant. Ledger pruning is **not** equally safe: an entry is pruned only when no tenant row holds the number and the owner retention floor has passed, and only with audit evidence. Unknown or in-use suppression entries are never pruned.
- If the ledger is full and nothing is prunable, the opt-out still sets the tenant flag and audit, health reports `DEGRADED_SUPPRESSION_LEDGER`, and LIVE is blocked with `BLOCKED_SUPPRESSION_CAPACITY`. Silent dropping is prohibited.
- If a property write fails (quota, transient error, concurrent update), the watermark does not advance, the journal remains, the sync is not `OK`, and the failure is audited. The next run replays.
- No Step 2 path writes a property during a read-only status RPC. Synthetic tests use an in-memory store and never consume this budget.

### 8.9 Consent health model

Health must not let a successful poll masquerade as verified provider consent. `getHealth().smsConsentSync` becomes a structured object:

| Field | Values | Meaning |
|---|---|---|
| `polling` | `NOT_CONFIGURED`, `NEVER_RUN`, `BACKFILL_REQUIRED`, `RUNNING`, `OK`, `STALE`, `INCOMPLETE`, `FAILED`, `SKIPPED_NO_AUTHORIZATION`, `SKIPPED_NO_PROVIDER_ADAPTER` | The result of reading the provider Messages window. `OK` means the read completed; it says nothing about provider opt-out state. |
| `backfill` | `REQUIRED`, `COMPLETE`, `NOT_APPLICABLE` | Whether a complete provider backfill exists. Synthetic runs never change this. |
| `evidence` | `OK`, `DEGRADED`, `UNREADABLE` | Aggregate result of §2.4. `DEGRADED` means one or more tenants are individually suppressed for missing/unverifiable evidence; `UNREADABLE` means the audit cannot be read safely and the whole run is blocked. |
| `ledger` | `OK`, `DEGRADED`, `UNAVAILABLE`, `FULL` | Number-level suppression ledger health (§4.4). `UNAVAILABLE` covers key mismatch, missing/corrupt shard, count/checksum mismatch or a stale restore; the accompanying reason code names which (`_CORRUPT`, `_MISMATCH`, `_STALE_RESTORE`). `DEGRADED` includes recovery coverage `INCOMPLETE`. |
| `providerAuthority` | `UNOBSERVED`, `BLOCK_OBSERVED`, `UNBLOCK_EVIDENCE_ONLY`, `UNKNOWN`, `NOT_APPLICABLE` | What the application actually knows about the provider's opt-out state. |
| `liveEligible` | boolean | Derived: polling `OK` **and** backfill `COMPLETE` **and** evidence not `UNREADABLE` **and** ledger `OK` **and** no unresolved journal. Per-tenant evidence gaps suppress those tenants but do not, by themselves, block verified tenants. |
| `reasonCodes` | array | Specific codes, never a collapsed "not allowed". |

**Provider authority semantics.**

- `UNOBSERVED` (the default): no provider `21610` or inbound STOP has been observed since the last verified clear. This is **not** a statement that the provider considers the number unblocked.
- `BLOCK_OBSERVED`: the latest provider signal for a tenant/number was `21610` and no later owner clear exists.
- `UNBLOCK_EVIDENCE_ONLY`: the owner recorded `provider_state=VERIFIED_UNBLOCKED` with evidence. The application still did not read the provider's opt-out list, because no such API exists.
- `UNKNOWN`: evidence or provider state cannot be established safely.
- Twilio exposes no opt-out-list read (plan §6.9). Health and UI text must say "last successful poll" and "provider opt-out state is not directly readable"; they must never say "consent verified", "opt-out list synced" or "all STOPs received".

**Blocking rules.** `liveEligible=false` if polling is not `OK`, backfill is not `COMPLETE`, evidence is `UNREADABLE`, the ledger is `DEGRADED`/`UNAVAILABLE`/`FULL`, or a replay journal is unresolved. A `polling=OK` alone never satisfies the consent gate. Missing or unverifiable evidence for an individual tenant suppresses that tenant (`SMS_CONSENT_EVIDENCE_MISSING`) and lists it for owner review; it does not authorize sending to that tenant, and it does not block a run for other verified tenants. TEST continues to contact only the owner allowlist; a tenant-directed decision still requires `SMS_CONSENTED`.

---

## 9. Fail-closed behaviour when consent status is uncertain

| Condition | Result | Writes? |
|---|---|---|
| SMS mode invalid/absent with inbound sync configured | `BLOCKED_CONFIG` | No |
| `SMS_KILL_SWITCH=true` | Outbound blocked; consent sync may run read-only and suppression-only. | Audit only |
| Inbound settings missing/invalid | `BLOCKED_CONSENT_SYNC` | No |
| No backfill marker in LIVE | `BLOCKED_CONSENT_BACKFILL_REQUIRED` | No |
| Last successful sync older than max staleness in LIVE | `BLOCKED_CONSENT_POLLING_STALE` | No |
| Sync API/validation/pagination/state-write failure in LIVE | `BLOCKED_CONSENT_SYNC`; nothing planned for send. | Failure audit |
| Sync failure in TEST | Recorded; TEST may continue because it contacts only the owner allowlist. | Failure audit |
| A real sync is requested but no provider adapter exists (Step 2) | `SMS_PROVIDER_READ_NOT_AUTHORIZED`; never substitutes fixtures. | Refusal audit |
| Page/record/operation cap reached before exhaustion | `INCOMPLETE`; LIVE blocked; nothing applied. | Counts audit |
| Malformed consent/opt-out field | `SMS_CONSENT_UNKNOWN`; tenant suppressed. | No tenant write |
| `sms_consent=true` with no consent evidence | `SMS_CONSENT_EVIDENCE_MISSING`; suppress and queue review in every mode for a tenant destination. | Review audit |
| Evidence fails a structural check (actor, version, phone binding, payload) | `SMS_CONSENT_EVIDENCE_UNVERIFIABLE`; suppress and queue review. | Review audit |
| `AuditLog` missing, malformed or unbounded for the evidence/dedupe scan | `SMS_CONSENT_EVIDENCE_UNREADABLE`; no tenant planned; LIVE blocked. | Failure audit |
| Tenant field contradicts the audit timeline (for example revoked but `true`) | `SMS_CONSENT_FIELD_CONFLICT`; suppress; owner correction required. | Review audit |
| Suppression ledger key missing or changed | `SMS_SUPPRESSION_LEDGER_UNAVAILABLE`; all SMS blocked until re-established. | Failure audit |
| Suppression ledger shard missing, unreadable, corrupt or count/checksum mismatch | `SMS_SUPPRESSION_LEDGER_UNAVAILABLE` (`_CORRUPT`/`_MISMATCH`); all SMS blocked; never treated as empty. | Failure audit |
| Ledger generation older than the latest audit checkpoint (incorrect restore) | `SMS_SUPPRESSION_LEDGER_UNAVAILABLE` (`_STALE_RESTORE`); all SMS blocked until a matching restore or audited recovery. | Failure audit |
| Recovery cannot rebuild an unmatched suppression entry | `SMS_SUPPRESSION_LEDGER_UNRECOVERABLE`; coverage `INCOMPLETE`; new numbers, imports and phone changes refused; LIVE blocked. | Recovery audit |
| Clear of a STOP/21610-origin entry is attempted with `LOCAL_ONLY` | `SMS_STOP_CLEAR_REQUIRES_PROVIDER_EVIDENCE`; no state change. | Refusal audit |
| Suppression ledger full with nothing prunable | Tenant flag and audit still written; `DEGRADED_SUPPRESSION_LEDGER`; LIVE blocked. | Audit |
| Replay journal unresolved or dedupe scan fails | Sync `FAILED`; LIVE blocked; replay retried on the next run. | Replay audit |
| Number held by more than one tenant at clear time | `SMS_SHARED_HANDSET_CLEAR_REFUSED`; no clear. | Refusal audit |
| Duplicate/conflicting tenant rows for one normalized number | Shared-handset flag; STOP fans out; no automatic merge. | Audit per tenant |
| Inbound event has no usable timestamp | Queued for review as `SMS_INBOUND_UNDATED`; not applied; watermark unchanged. | Review audit |
| Inbound event is future-dated beyond clock skew | Treated as undated; review only, not applied. | Review audit |
| STOP and START share one timestamp for a number | STOP applied; START queued; order never inferred to avoid suppression. | Review audit |
| Owner clear is later than the inbound event | Event superseded; not re-applied. | Superseded audit |
| Audit or property write fails | Watermark unchanged; journal replayable; sync not `OK`; retry safe. | Partial evidence only |
| Any uncertainty not listed | Suppress and report; never guess. | Reason-code audit |

The consent gate returns a specific reason code for every suppression, so the planner and UI never collapse "unknown" into "allowed". `polling=OK` is never one of the reasons a tenant is allowed.

---

## 10. Proposed modules, functions and tests

### 10.1 New and modified files

| File | Change | Notes |
|---|---|---|
| `src/notifications/SmsConsent.gs` | **New, pure** | State model, boolean parsing, strict evidence verification, evidence builders, consent gate, contact normalization, number-hash derivation, keyword classification, inbound normalization/planning, journal operation builders, shared-handset grouping, owner-clear floor, suppression-ledger planning, capacity math, sync/health classification. No Sheet writes, no network, no locks. |
| `src/notifications/SmsConsentService.gs` | **New, orchestration** | Locked apply functions, owner RPC implementation, state-store adapter, bounded property writes, consent/clear writes (tenant + ledger), inbound plan application, journal write/replay, watermark/processed-SID/state persistence, structured status aggregation. The only Step 2 module that writes consent fields or runtime properties. |
| `src/Code.gs` | Extended | Public owner-gated wrappers: `getSmsConsentStatus`, `recordSmsConsent`, `clearSmsOptOut`, `recoverSmsSuppressionLedger`, `syncSmsConsentEvents`, `backfillSmsConsentEvents`. **No page-accepting RPC.** Recovery is accepted only while the ledger is `UNAVAILABLE`/integrity-failed. In Step 2 the sync/backfill RPCs return `SMS_PROVIDER_READ_NOT_AUTHORIZED`. Health `smsConsentSync` exposes the structured `polling`/`backfill`/`evidence`/`ledger`/`providerAuthority`/`liveEligible` object (§8.9). |
| `src/services/TenantLease.gs` | Extended guard | `saveTenant_` refuses a direct `sms_consent`/`sms_opt_out` change and forces new tenants to `false`/`false`. Existing phone validation unchanged. |
| `src/services/Import.gs` | Extended guard | Imported tenants default both flags to `false`; an import that supplies `true` without the controlled path is rejected or coerced with a warning, per owner decision. |
| `src/ui/Index.html` | Extended | Remove consent/opt-out toggles from the tenant form; show read-only consent state; add the consent panel with masked phones, evidence fields, review queue and confirmation-gated record/clear/sync/backfill controls. No send control. |
| `src/notifications/SmsSettings.gs` | Small additive change | Use normalized phone comparison for TEST-recipient/tenant overlap; parse and bound `SMS_CONSENT_TEXT_VERSIONS` (required in LIVE). No new mode or default. |
| `tests/sms-consent.test.mjs` | **New** | State model, transitions, sticky opt-out, re-consent, redaction. |
| `tests/sms-evidence.test.mjs` | **New** | Every evidence level; actor, version, phone-binding, contradiction and tie-break checks; missing/unreadable audit; no implicit evidence; no auto-repair. |
| `tests/sms-inbound.test.mjs` | **New** | Classification, filtering, pagination, caps, watermark, dedupe, ordering, shared/unmatched, owner-clear floor, body-never-stored, ledger-aware matching. |
| `tests/sms-consent-service.test.mjs` | **New** | Locked apply, expected-state/idempotency, audit rows, watermark-after-writes, RPC confirmations, tenant + ledger pair writes, no `SendLog`, no network. |
| `tests/sms-replay.test.mjs` | **New** | Crash injected at every journal/operation/property step; replay converges; audit dedupe; missing-audit recovery; state conflict; tenant missing; bounded scan failure. |
| `tests/sms-capacity.test.mjs` | **New** | 8 KB guard, shard boundaries, actual-size capacity preflight, SID pruning safety, ledger pruning refusal, ledger-full degradation, total budget. |
| `tests/sms-ledger.test.mjs` | **New** | Hash stability; integrity metadata; corrupt/missing shard; count/checksum mismatch; stale-restore detection against the audit checkpoint; recovery rebuild and incomplete-coverage refusal; no hash or raw number in audit. |
| `tests/sms-health.test.mjs` | **New** | Polling vs provider authority; evidence/ledger components; `liveEligible` derivation; no "verified" claim from a successful poll; synthetic health isolation. |
| `tests/sms-contacts.test.mjs` | **New** | E.164 normalization, country codes, shared grouping, TEST overlap, hash derivation stability. |
| `tests/helpers/sms-inbound-fixtures.mjs` | **New** | Synthetic page fixtures and expected-state builders. No provider call. |
| `tests/helpers/sms-state-store.mjs` | **New** | In-memory `stateStore`/`auditSink` with fault injection; asserts production keys are never touched. |
| `tests/helpers/apps-script.mjs` | Additive | Add `SmsConsent.gs` and `SmsConsentService.gs` to the source list; provide a deterministic HMAC/`Utilities` double; keep the fail-closed proxy. |
| `tests/tenants.test.mjs`, `tests/ui.test.mjs`, `tests/foundation.test.mjs`, `tests/tooling.test.mjs` | Additive assertion updates | Tenant-form guard/defaults, consent panel masking/confirmations, structured health, static boundary (`UrlFetchApp`, provider host, `doPost` and page-accepting RPCs remain absent). |
| `docs/CONFIGURATION.md`, `docs/READINESS-CHECKLIST.md`, `docs/INC-08-STEP2-REPORT.md` | Documentation | Runtime state, consent procedure, open gates and the implementation report. |

**No change:** `src/services/Schema.gs`, `src/appsscript.json`, `src/notifications/Email*.gs`, `src/notifications/Idempotency.gs`, `src/notifications/Dispatcher.gs`, `src/notifications/TriggerInstaller.gs`, financial modules.

### 10.2 Proposed functions

**Pure — `SmsConsent.gs`**

| Function | Contract |
|---|---|
| `parseSmsBooleanField_(value)` | `{ok, value}`; accepts boolean and `True/False/true/false`; blank → `{ok:true,value:false}`; anything else `{ok:false,reasonCode:'SMS_FIELD_MALFORMED'}`. |
| `resolveSmsConsentState_(tenant, evidence, numberLedger)` | Returns the §2.2 derived state, sendable flag and reason code. |
| `verifySmsConsentEvidence_(auditRows, tenant, options)` | Returns the §2.4 level and failing check. Pure; no repair. |
| `deriveSmsSuppressionKey_(rawKey)` | Validates the ledger key and returns the HMAC key material; refuses a missing/short key. |
| `hashSmsNumber_(normalizedE164, key)` | Base64url HMAC-SHA-256 of the normalized number; never returns the raw number. |
| `checkSmsNumberLedger_(normalizedE164, ledger, key)` | `{suppressed, entryAt, reasonCode}`; unreadable/invalid ledger is `UNAVAILABLE`, never "not suppressed". |
| `verifySmsSuppressionLedger_(ledgerShards, meta, key, auditCheckpoint)` | Checks shard shape, count, checksum, `kfp` and generation against the audit checkpoint; returns `OK` or `_CORRUPT`/`_MISMATCH`/`_STALE_RESTORE`; never returns "not suppressed" for an unreadable ledger. |
| `parseSmsInboundTimestamp_(record, now)` | Returns the §7.3.1 event time and source from `date_created`/`date_sent`, or a specific undated/future/ambiguous reason. |
| `evaluateSmsConsentGate_(tenant, config, syncHealth, evidence, ledger, options)` | Applies mode, kill switch, polling freshness, active/phone/consent/opt-out/evidence/ledger; returns `{allow, reasonCode, state}`. No writes. |
| `planSmsConsentChange_(tenant, change, now)` | Returns before/after, `recipient_hash` and the audit action for record/revoke/correct. Validates source, version and current phone. |
| `planSmsOptOutChange_(tenant, source, evidence, now)` | Returns before/after and the ledger add for an opt-out set. |
| `planSmsOptOutClear_(tenant, evidence, now, sharedHandset)` | Refuses while consent is false/unverifiable, evidence is START-only or the number is shared; returns before/after and the ledger removal. |
| `normalizeSmsPhoneForMatch_(value)` | Canonical E.164 string or `''`; never guesses. |
| `parseSmsContactForMode_(value, config)` | Country allowlist and NANP shape; reserved fictional `555-01xx` rejected in LIVE. |
| `classifySmsInboundKeyword_(body)` | `STOP`/`START`/`HELP`/`OTHER`; body never returned. |
| `normalizeSmsInboundRecord_(record, config)` | Drops body, filters direction/own number, returns normalized event or a reason code. |
| `groupTenantsByNormalizedSmsPhone_(tenantRows)` | Deterministic map number → tenant ids; flags shared. |
| `latestSmsOwnerConsentActionAt_(auditRows, tenantId)` | Owner-clear floor timestamp from `SMS_OPT_OUT_CLEARED`/`SMS_CONSENT_RECORDED`. |
| `computeSmsInboundWindow_(watermark, now, config, backfill)` | Window start/end and overlap. |
| `pruneProcessedSmsSids_(sids, now, max, windowHours)` | Bounded, ordered, deduped list; 100 entries / 8 KB / 30 days. |
| `planSmsLedgerPrune_(entries, tenantNumbers, now, retentionMonths, max)` | Returns entries safe to prune (not in use, past retention) and a refusal when nothing is prunable. |
| `serializeBoundedSmsProperty_(value, maxBytes)` | Serializes and enforces the 8 KB per-value guard; returns `{ok, json, bytes}`. |
| `smsPropertyCapacity_(state)` | Projected bytes per key family and the §8.8 budget check. |
| `isApprovedProviderPageUri_(uri)` | Pure host check for `next_page_uri`; rejects anything unexpected. |
| `planSmsInboundConsentReconciliation_(pages, tenantRows, ledger, options)` | The §7.3 plan object, including expected-state and ledger operations; no writes. |
| `buildSmsJournalOperations_(plan, runId)` | Compact, bounded operations for the replay journal; refuses over 500. |
| `classifySmsSyncState_(properties, config, now)` | The §8.4 polling states, including `SKIPPED_NO_PROVIDER_ADAPTER`. |
| `buildSmsConsentHealth_(pollingState, backfill, evidence, ledger, journal, config)` | The §8.9 structured health object and `liveEligible`. |
| `smsSyncBlocksLive_(health, config)` | True unless polling is `OK`, backfill complete, evidence/ledger healthy and no journal is unresolved. |
| `buildSmsConsentAuditPayload_(...)` | Redacted before/after JSON and bounded reason text. |

**Orchestration — `SmsConsentService.gs`**

| Function | Contract |
|---|---|
| `applySmsConsentChangeUnderLock_(payload, deps)` | One locked tenant update (plus the number-ledger update for an opt-out/clear) and one audit row; re-verifies evidence under the lock; refuses malformed/missing/contradictory evidence; never touches `SendLog`. |
| `applySmsInboundConsentPlanUnderLock_(plan, deps)` | Applies §8.2 and §8.7; journals first, idempotent, ordered, partial-safe; watermark and journal commit last. |
| `applySmsConsentOperation_(op, deps)` | One operation: audit dedupe, expected-state check, tenant flag, ledger entry, audit append. Reused by normal apply and replay. |
| `writeSmsInboundJournalUnderLock_(meta, operations)` | Writes the bounded journal before any tenant write; refuses over-budget or partial journal writes. |
| `replaySmsInboundJournalUnderLock_(deps)` | Replays `APPLYING` operations, verifies audit presence, then completes runtime state; never discards suppression. |
| `readSmsInboundRuntimeState_()` | Reads and bounds runtime properties and the journal; never returns a raw contact or hash. |
| `writeSmsInboundRuntimeStateUnderLock_(state)` | Persists watermark/SIDs/last-success/error through `putBoundedProperty_`; no-op on invalid input. |
| `readSmsSuppressionLedger_()` / `writeSmsSuppressionLedgerUnderLock_(ledger)` | Sharded ledger read/write with capacity, integrity (`count`/`checksum`/`generation`) and key validation; any inconsistency is `UNAVAILABLE`. |
| `recoverSmsSuppressionLedgerUnderLock_(deps, evidence)` | Owner-only, audited rebuild from `sms_opt_out=true` tenants and tied audit evidence; advances generation, writes a fresh checksum, refuses while integrity is `OK`, and reports unrecoverable coverage `INCOMPLETE`. |
| `buildSmsConsentStatus_()` | Read-only aggregation for the RPC: tenants, masked phones, states, evidence levels, shared flags, review queue, structured health. |
| `syncSmsConsentEventsInternal_(options)` | Real provider sync entry. In Step 2 it has no adapter and returns `SMS_PROVIDER_READ_NOT_AUTHORIZED`; no fixture fallback. |
| `backfillSmsConsentEventsInternal_(fromDate, options)` | Wider provider window; sets the backfill marker only after a complete provider pass. In Step 2 it refuses for the same reason. |
| `reconcileSmsConsentFixturesInternal_(pages, deps)` | **Test-only**, not exported through `Code.gs`; uses an injected in-memory store and never touches production keys (§7.6). |

**Public RPC wrappers — `Code.gs`**

| RPC | Mode | Writes |
|---|---|---|
| `getSmsConsentStatus()` | Any owner | Nothing |
| `recordSmsConsent(tenantId, source, evidenceRef, consentTextVersion, confirmation)` | Any owner | `Tenants` + `AuditLog` (with `recipient_hash`) |
| `clearSmsOptOut(tenantId, evidenceRef, reason, providerState, confirmation)` | Any owner | `Tenants` + number ledger + `AuditLog` |
| `recoverSmsSuppressionLedger(evidenceRef, confirmation)` | Any owner, only while the ledger is `UNAVAILABLE` | number ledger + `AuditLog` (recovery evidence; no hash or raw number) |
| `syncSmsConsentEvents(confirmation)` | TEST/LIVE owner | Step 2: refusal audit only (`SMS_PROVIDER_READ_NOT_AUTHORIZED`); no fixture path |
| `backfillSmsConsentEvents(fromDate, confirmation)` | LIVE owner | Step 2: refusal audit only; no fixture path |

There is no RPC that sends an SMS, accepts provider pages, writes `SendLog`, changes a template, installs a trigger or deploys. Synthetic reconciliation is reachable only from the test harness.

### 10.3 Test matrix (target 190–260 local tests)

| Area | File | Coverage |
|---|---|---|
| A. State model | `sms-consent.test.mjs` | Every derived state; blank vs malformed; number suppression precedence; opt-out precedence; inactive/missing phone; evidence gap; no inferred consent. |
| B. Transitions | `sms-consent.test.mjs` | Record/revoke/opt-out/clear/START/HELP/correct; each refusal; before/after payload; sticky rules; two-step re-consent; tenant + ledger pair. |
| C. Evidence verification | `sms-evidence.test.mjs` | Every level; actor; version allowlist; phone binding; timeline ordering/tie-break; contradiction; unreadable audit; no implicit evidence; no auto-repair. |
| D. Evidence and redaction | `sms-consent.test.mjs`, `sms-evidence.test.mjs` | Required fields; source allowlist; bounded text; no raw phone/body/hash/secret; one row per tenant. |
| E. Contacts and ledger | `sms-contacts.test.mjs`, `sms-ledger.test.mjs` | E.164 normalization; country allowlist; NANP shape; fictional `555-01xx`; shared grouping; TEST overlap; hash stability; phone change; number reuse; integrity checksum/count; corrupt shard; stale restore; recovery rebuild and incomplete coverage. |
| F. Classification | `sms-inbound.test.mjs` | Exact keywords; case/whitespace; punctuation/`STOP please`/`STOPPED`/`YES`; over-length; class only. |
| G. Inbound planning | `sms-inbound.test.mjs` | Direction/own-number filters; null `date_sent`; missing/malformed/future timestamps; same-timestamp STOP/START conservatism; pagination/host; caps/incomplete; chronological ordering; dedupe; unmatched; shared fan-out; owner-clear floor; ledger-aware matching; body never stored. |
| H. Locked apply | `sms-consent-service.test.mjs` | Idempotent re-apply; expected-state conflict; partial failure; watermark only after writes; duplicate skip; audit rows; tenant + ledger pair; no `SendLog`. |
| I. Replay | `sms-replay.test.mjs` | Fault injection at J0/J1/O1/O2/O3/O4/P1/P2; audit dedupe; missing-audit recovery; missing tenant; superseded; state conflict; unbounded scan failure; stale journal replay. |
| J. Capacity | `sms-capacity.test.mjs` | 8 KB guard; shard limits; preflight; SID prune safety; ledger prune refusal; ledger-full degradation; total budget; quota-write failure. |
| K. Sync/health state | `sms-health.test.mjs` | Every polling state; backfill; evidence/ledger components; authority values; `liveEligible`; TEST continue; kill switch; no "verified" claim. |
| L. Synthetic/real separation | `sms-replay.test.mjs`, `sms-health.test.mjs` | No page-accepting RPC; sync RPC refuses in Step 2; fixtures use the in-memory store; production keys byte-identical after every scenario; no synthetic health in production. |
| M. RPCs | `sms-consent-service.test.mjs` | Owner gate; exact confirmation phrases; missing evidence; shared-handset clear refusal; `LOCAL_ONLY` refused for STOP/21610-origin entries; recovery only while integrity failed; mode restrictions; no batch send; masked responses. |
| N. UI/tenant form | `tenants.test.mjs`, `ui.test.mjs` | New tenant defaults false; direct save refused; phone-change suppression warning; panel controls; confirmation; masked data; no send control. |
| O. Health/static | `foundation.test.mjs`, `tooling.test.mjs` | Structured `smsConsentSync`; `UrlFetchApp`/provider host/`doPost`/page RPC absent; no scope; no new tab. |
| P. Regression | Existing suite | 300/300 decisions, 3/3 run rows, 194/194 balances, email tests, security scan, data validation. |

### 10.4 Required regression assertions

- The 300-decision oracle is byte-for-byte unchanged in every mode.
- No Step 2 path writes `SendLog`, `RunLog`, `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds`, `FeePolicies`, `Templates` or `Settings`.
- `SendLog` row count is unchanged after every consent/sync RPC and every test.
- No raw phone number, inbound body, suppression key, number hash, secret, SID credential or EIN appears in `AuditLog`, the status response or logs.
- A STOP applies to every matching shared-handset tenant and to no unmatched tenant, and writes exactly one number-ledger entry.
- A phone change preserves the old number's suppression, and a tenant holding a suppressed number is never sendable.
- A corrupt, count/checksum-mismatched or stale-restored ledger reports `UNAVAILABLE` and blocks every SMS; recovery never loses a known suppression and never silently unblocks an unknown number.
- An undated, future-dated or same-timestamp-conflicting inbound event is never applied in an order that could re-enable a suppressed number.
- START/UNSTOP changes no consent/opt-out value.
- `sms_consent=true` with missing, unverifiable or unreadable evidence is never sendable and never auto-repaired.
- A failed/incomplete/stale sync, unreadable evidence, degraded ledger or unresolved journal blocks LIVE planning and sends nothing.
- A successful synthetic fixture run leaves every production property and audit row byte-identical.
- A successful poll never sets `liveEligible=true` on its own and never reports "consent verified".
- Replay after an injected crash at every step converges to one audit row per operation and no lost suppression.
- Every Script Property written by Step 2 is ≤ 8 KB and the total Step 2 runtime budget is < 80 KB.
- The static boundary fails if `UrlFetchApp`, the provider host, `doPost` or a page-accepting RPC appears in `src/`.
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
| S2-AC-05 | `clearSmsOptOut` requires evidence, reason, provider-state confirmation and an exact phrase; it refuses while consent is false, refuses START-only evidence, refuses `LOCAL_ONLY` for STOP/`21610`-origin suppression, and never sets consent. |
| S2-AC-06 | An exact STOP or `21610` sets `sms_opt_out=true`; repeated signals are idempotent; START/UNSTOP only queues review; `YES` is not START; HELP changes nothing. |
| S2-AC-07 | A STOP from a shared number sets opt-out on every matching tenant, writes one number-level entry and audits each tenant with the same SID; an unmatched STOP writes only the number-level entry and a review item, changing no tenant. |
| S2-AC-08 | Classification is exact whole-body, trimmed and case-insensitive; `STOP please`, `STOP.` and `STOPPED` are `OTHER`; the body is never stored, returned or audited. |
| S2-AC-09 | The inbound planner filters `direction=inbound`, excludes our own sender, validates `next_page_uri` host, enforces page/record caps, dedupes by SID, orders events by usable time, and queues undated, future-dated or ambiguous events instead of guessing. |
| S2-AC-10 | The watermark and processed-SID set advance only after every tenant write and audit row commits; a failure leaves the watermark unchanged and the sync not `OK`. |
| S2-AC-11 | LIVE planning is blocked on a failed, incomplete, stale or never-run sync or a missing backfill marker; TEST records the failure and continues; the kill switch permits reconciliation and blocks outbound. |
| S2-AC-12 | An owner clear later than an inbound event supersedes that event within the overlap; the event is audited as superseded and does not re-apply. |
| S2-AC-13 | Malformed consent/opt-out values produce `SMS_CONSENT_UNKNOWN` and suppression; no tenant is sent on an uncertain value. |
| S2-AC-14 | `sms_consent=true` is sendable only when evidence verifies under §2.4 (owner actor, allowlisted source and version, current-phone binding, unambiguous timeline); missing or unverifiable evidence suppresses in every mode for a tenant destination and is never auto-repaired. |
| S2-AC-15 | No new tab or column is added; `Schema.gs` and `EVENT_KEY_PATTERN_` are unchanged in Step 2. |
| S2-AC-16 | No `UrlFetchApp`, provider host, `doPost`, page-accepting RPC, manifest scope, trigger, deployment, credential or SMS is added; static and security tests pass. |
| S2-AC-17 | The UI shows masked phones and evidence levels, warns on suppressed-number phone changes, requires confirmations, exposes no batch send and removes the consent/opt-out toggles from the generic tenant form. |
| S2-AC-18 | The 300/300 decisions, 3/3 run rows, 194/194 balances, existing email behavior and all existing Node/Python tests remain green; `npm run check` exits 0 with the documented additive assertion updates. |
| S2-AC-19 | Every opt-out signal writes a number-level ledger entry; when a tenant matches, it also writes the tenant flag. A phone change, tenant-row replacement or number reuse cannot re-enable the number; clear removes both only for a non-shared number with verified evidence. |
| S2-AC-20 | A missing or changed suppression key, a corrupt/missing shard, a count/checksum mismatch or a restore older than the audit checkpoint reports `SMS_SUPPRESSION_LEDGER_UNAVAILABLE` and blocks every SMS send; recovery is audited, never loses a known suppression and never silently unblocks an unknown number. |
| S2-AC-21 | Crash injection after each journal, tenant, ledger, audit and property write converges on replay to one audit row per operation, no lost suppression and no advanced watermark before all operations commit. |
| S2-AC-22 | Every Step 2 property value is ≤ 8 KB, the runtime total is < 80 KB, the capacity preflight compares actual serialized byte lengths before the first write, and a full ledger degrades and blocks LIVE instead of dropping entries. |
| S2-AC-23 | Synthetic reconciliation is reachable only from the test harness, uses an injected in-memory store, never sets backfill or last-success and leaves production state byte-identical. |
| S2-AC-24 | Health separates `polling`, `backfill`, `evidence`, `ledger` and `providerAuthority`; a successful poll alone never sets `liveEligible` and is never described as verified provider consent. |
| S2-AC-25 | An unreadable `AuditLog` or an unbounded audit-dedupe scan blocks LIVE and applies no tenant write. |
| S2-AC-26 | The decision table S2-D1–S2-D12 is recorded by the owner before the corresponding sub-step begins; no unresolved decision is implemented as an assumption. |
| S2-AC-27 | Architectural approval is recorded separately from legal consent-evidence approval and provider registration/opt-out-state decisions; architectural approval alone enables no LIVE path or provider call. |

---

## 12. Schema impact assessment

### 12.1 Default: no schema change

Step 2 needs **no tab and no column**. It reuses:

| Existing storage | Use |
|---|---|
| `Tenants.sms_consent`, `sms_opt_out`, `phone_e164`, `active`, `updated_at` | Current state and matching. |
| `AuditLog` | Append-only evidence for every consent/opt-out/sync/review event, including `recipient_hash` for consent records. |
| Script Properties | Watermark, processed SIDs, backfill marker, last success/error, sync state, replay journal, keyed suppression ledger and the local hash key. |
| `RunLog` | **Unchanged in Step 2**; the later dispatcher will add sync counters. |

The number-level ledger deliberately uses a keyed hash in Script Properties rather than a new tab: it persists across tenant phone changes, contains no readable contact data, and stays within the capacity budget in §8.8. This is still the PD-43 "no new tab" approach; it does not add a schema object.

### 12.2 Why no new consent tab

The approved PD-43 default is "no new tab; `AuditLog` evidence + required source on toggle; runtime state in Script Properties". Step 2 follows it. A dedicated `SmsConsent` or `SmsEvents` tab remains a separate decision, with migration, import/export and backup implications that Step 2 does not assume.

### 12.3 Unavoidable changes

There are **no unavoidable schema changes** for Step 2.

The only schema-layer change in the whole INC-08 plan is the additive `SMS_ENROLLMENT` alternative in `EVENT_KEY_PATTERN_`, and that belongs to Step 3. Step 2 does not touch `Schema.gs`.

### 12.4 When a schema change would become necessary

| Trigger | Then |
|---|---|
| More than 100 unpruned keyword SIDs must be retained, or the processed-SID value approaches the 8 KB per-value guard. | Propose a `SmsInboundEvents` tab or an external store; separate decision. |
| More than 256 suppressed numbers are needed, or sharded values approach the 8 KB guard with nothing safely prunable. | Propose a `SmsSuppression`/`SmsInboundEvents` tab (hashed numbers only) or an external store; separate decision and migration. |
| A batch needs more than 500 operations, or the journal exceeds five shards. | Split the batch; a larger batch needs a schema/queue decision, not a bigger property. |
| Consent evidence must be queried by field rather than parsed from `AuditLog` JSON. | Propose a `SmsConsent` tab; separate decision and migration. |
| Per-tenant owner-clear floors cannot be derived from `AuditLog` within the accepted row budget. | Propose a consent-state tab or a bounded property index; separate decision. |
| AuditLog growth threatens the workbook. | Owner retention/archival decision; not a Step 2 code change. |

### 12.5 Behavioural changes that are not schema changes

- The tenant form no longer writes consent/opt-out directly.
- New tenants default both flags to false.
- Import defaults both flags to false.
- A tenant phone change keeps the old number suppressed and warns if the new number is suppressed.
- The UI adds a consent panel, evidence status, suppression explanation and review queue.
- `getHealth().smsConsentSync` becomes the structured object in §8.9 instead of `NOT_CONFIGURED`.

These are documented in `CONFIGURATION.md` and the implementation report.

---

## 13. Risks and outstanding owner decisions

**Approval layers — architectural, legal and provider.** These are separate decisions and none substitutes for another:

1. **Architectural approval (this document).** The owner accepts the Step 2 design and records the applicable S2-D1–S2-D12 choices. It authorizes implementation of the approved sub-step only. It does not authorize a provider call, a send, a deployment or a manifest scope.
2. **Legal approval (outstanding).** Whether the evidence model satisfies applicable consent law is outside this document: the acceptability of `RECORDED_VERBAL`/`OWNER_REPORT` as sole evidence, the canonical consent wording behind each `consent_text_version`, the retention floor and the current-phone-binding rule. Legal review may reject a design choice that is architecturally sound; the architecture cannot declare consent legally sufficient.
3. **Provider approval and provider state (outstanding).** Twilio account, A2P brand/campaign registration, Messaging Service, number provisioning and Advanced Opt-Out configuration must be ready before any real send or read. Separately, Twilio exposes no opt-out-list read, so provider opt-out state stays `UNOBSERVED` unless a `21610` or inbound STOP is observed (§8.9). No architectural decision changes that limitation.
4. **Owner operational decisions (outstanding).** Suppression-key custody and backup, the retention floor, and acknowledgement of any unrecoverable ledger coverage after recovery (§4.4).

Architectural approval may proceed while legal and provider items remain open; implementation of each sub-step may begin only when its own decisions are recorded. LIVE remains blocked on every layer regardless of the others. The risks and residual ratings below describe the design under the recommended defaults, not a claim that the legal or provider questions are resolved.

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
| R-S2-13 | Consent evidence is forged, edited or bound to an old phone number. | Medium | High | Owner-actor check, version allowlist, `recipient_hash` phone binding, timeline integrity, no auto-repair; legal review. | Medium until owner procedure is audited. |
| R-S2-14 | A suppressed number is reassigned or a tenant changes phone and becomes sendable. | Medium | High | Number-level keyed ledger checked at plan and apply; phone-change warning; clear only for a non-shared number. | Low–Medium; key or ledger loss is `UNAVAILABLE` and blocks. |
| R-S2-15 | A crash leaves partial tenant/audit/property state. | Low | High | Write-ahead journal, idempotent operations, audit dedupe, replay before planning, watermark last. | Low. |
| R-S2-16 | Script Properties quota or per-value limit is reached. | Low | Medium–High | 8 KB guard, sharding, preflight, conservative pruning, degraded state blocks LIVE. | Low. |
| R-S2-17 | Synthetic fixtures leak into production state or health. | Low | High | No page-accepting RPC, injected in-memory store, separate namespace, byte-identical production assertion. | Very low. |
| R-S2-18 | Health overstates consent confidence after a successful poll. | Medium | Medium–High | Separate `polling`, `providerAuthority`, `evidence` and `ledger`; `liveEligible` requires all; explicit UI copy. | Low. |
| R-S2-19 | Suppression hash key is lost or rotated incorrectly. | Low | High | Key is created once and backed up with the project; missing/changed key fails closed and blocks sends; rotation unsupported. | Low; recovery requires owner re-establishment. |
| R-S2-20 | Suppression ledger is corrupted, partially lost or restored from an older snapshot. | Low | High | `count`/`checksum`/`generation` verification on every read and against the `AuditLog` checkpoint; `UNAVAILABLE` blocks all SMS; audited recovery refuses to lose a known suppression and reports unrecoverable coverage. | Low–Medium; unmatched history may be unrecoverable. |
| R-S2-21 | Missing or ambiguous inbound timestamps misorder STOP/START. | Medium | Medium | Fixed §7.3.1 policy: missing/future events queue for review; same-timestamp conflict applies STOP; order is never inferred to avoid suppression. | Low. |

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

The table is complete: **S2-D1 through S2-D12 only**. Each row states the recommended default and the residual owner choice that materially affects implementation. A decision is recorded when the owner accepts the default or supplies an alternative; an unresolved row blocks only the sub-step that needs it.

| ID | Decision | Recommended default | Unresolved owner choice (material) | Needed by |
|---|---|---|---|---|
| S2-D1 | Consent-evidence record: sources, required fields, actor, version allowlist, phone binding. | §3.1 and §2.4 exactly: owner actor, allowlisted source, approved `consent_text_version`, `recipient_hash` equal to the current number, unambiguous timeline. | Legal acceptance of `RECORDED_VERBAL` or `OWNER_REPORT` as sole evidence; the actual version tokens and canonical wording. | Step 2A |
| S2-D2 | Number-level opt-out persistence: keyed ledger, integrity, recovery, shared-handset clear, retention. | Keyed HMAC ledger in sharded Script Properties; every opt-out writes an entry and, when a tenant matches, the tenant flag; `count`/`checksum`/`generation` verified against an `AuditLog` checkpoint on every read; corrupt, mismatched or stale-restored ledgers are `UNAVAILABLE` and block all SMS; recovery is owner-only, audited and never loses a known suppression or silently unblocks an unknown number; clear only when exactly one tenant holds the number; entries pruned only when unused and past retention; provider block remains authoritative. | Retention floor (recommend 24 months, subject to legal review); whether any bulk/shared-handset clear is ever allowed (recommend no); key custody and backup procedure; what owner evidence, if any, may accept incomplete coverage after total loss (recommend none for unproven numbers). | Step 2A/2B |
| S2-D3 | Owner-clear floor and clear semantics. | Skip an inbound event older than the latest owner clear/consent action; clear tenant flag + ledger entry atomically; audit `SMS_INBOUND_SUPERSEDED`; a replayed STOP never undoes a later clear. | Whether a `LOCAL_ONLY` clear may remove a ledger entry that originated from an inbound STOP (recommend no: inbound STOP/`21610` requires provider evidence; only owner-reported opt-outs may be `LOCAL_ONLY`). | Step 2B |
| S2-D4 | Runtime state, capacity and crash-safe replay. | 100 SIDs / 8 KB / 30 days; suppression ledger 4 × 64 entries; 500-operation journal in ≤ 5 shards; 8 KB per-value guard; preflight compares actual serialized byte lengths before the first write; SID pruning safe, ledger pruning conservative; capacity failure degrades and blocks LIVE. | Whether a 500-operation cap is acceptable for a worst-case shared-handset batch (recommend yes: exceed → `INCOMPLETE`, apply nothing); SID retention beyond 30 days. | Step 2B |
| S2-D5 | Inbound content and timestamp handling. | Classify only; never store, return or audit the body; keep class, SID, timestamp and masked sender; use `date_created` then `date_sent`; queue missing, malformed, future-dated and ambiguous events for review; on a same-timestamp STOP/START, apply STOP and queue the START. | Clock-skew allowance (recommend a fixed 15 minutes); `OTHER` counting location only. | Step 2B |
| S2-D6 | Offline Step 2 and synthetic/real separation. | Offline pure planner + injected pages and an injected state store; provider read adapter moves to Step 4; no page-accepting RPC; synthetic runs never touch production keys or health. | Whether a DEV-only fixture RPC is wanted for sandbox demonstrations (recommend no; if yes, separate authorization, namespace and tests). | Step 2B |
| S2-D7 | Evidence enforcement and missing-audit behaviour. | Require `VERIFIED` for every tenant-directed SMS in every mode; `MISSING`/`UNVERIFIABLE` suppress and queue review; unreadable audit blocks LIVE; no auto-repair. | Whether TEST tenant simulation may proceed with a warning instead of suppression (recommend no: keep parity so tests cannot normalize a missing-evidence send). | Step 2A |
| S2-D8 | Re-consent and clear workflow. | Two explicit steps: record new consent bound to the current phone, then clear opt-out (tenant + ledger) with separate evidence; refuse while shared. | Whether a re-consent recorded while opt-out is set requires an owner review note (recommend yes) and whether the note is free text or a coded reason. | Step 2A |
| S2-D9 | Review-queue storage. | `AuditLog` only in Step 2; the replay journal is runtime state, not a queue; no new tab. | Whether the review queue may be derived by bounded `AuditLog` scan in the UI or should wait for a tab (recommend bounded scan; tab only if measured cost is unacceptable). | Step 2B |
| S2-D10 | Malformed `sms_consent`/`sms_opt_out` values. | Fail closed as `SMS_CONSENT_UNKNOWN`; owner correction with audit; no coercion or guessing. | None material. | Step 2A |
| S2-D11 | `SmsConsentService.gs` orchestration, state store and journal. | Yes: keep `SmsConsent.gs` pure; add a locked service with an injectable `stateStore`/`auditSink`, bounded property writes and replay. | Module naming only. | Step 2A |
| S2-D12 | Provider-state confirmation when clearing opt-out. | Require `VERIFIED_UNBLOCKED` with evidence for any entry that originated from a STOP or `21610`; allow `LOCAL_ONLY` only for an owner-reported opt-out with no known provider block; warn that a provider block still rejects the next send; never claim provider consent is readable. | Whether `LOCAL_ONLY` may clear an entry created by `21610` (recommend no) and what evidence the owner may use for `VERIFIED_UNBLOCKED` (reviewed START vs provider-console check). | Step 2A |

If a decision is unresolved when its sub-step begins, stop and record it rather than implementing an assumption. No additional decision ID is proposed in revision 3; the refinement areas, including ledger recovery and timestamp ambiguity, are folded into these twelve rows.

---

## 14. Estimate, exit criteria and stop point

### 14.1 Estimate

| Work | Size |
|---|---|
| `SmsConsent.gs` (pure, including evidence, ledger integrity and capacity helpers) | ~900–1,150 lines |
| `SmsConsentService.gs` (locked orchestration, state store, replay and ledger recovery) | ~500–700 lines |
| `Code.gs` RPC wrappers and structured health | ~100–150 lines |
| Tenant/import guards | ~40–80 lines |
| `SmsSettings.gs` version-list parsing | ~20–40 lines |
| UI consent panel, evidence status and phone-change warning | ~300–400 lines |
| Tests and fixtures (including replay fault injection and capacity) | ~1,800–2,600 lines, 190–260 tests |
| Documentation and report | `CONFIGURATION.md`, `READINESS-CHECKLIST.md`, `docs/INC-08-STEP2-REPORT.md` |

No external dependency, credential, provider account or manifest change is required. The added size is concentrated in evidence verification, the number-level ledger, journal replay and capacity guards; it does not add a provider path.

### 14.2 Exit criteria

- `npm run check` exits 0.
- Every S2-AC in §11 passes, except criteria that explicitly require a later step.
- The 300/300 decision oracle, 3/3 run rows and 194/194 balances are unchanged.
- Only the files listed in §10.1 change.
- `src/services/Schema.gs` and `src/appsscript.json` are unchanged.
- No `UrlFetchApp`, provider host, `doPost`, page-accepting RPC, trigger, deployment, credential, SMS or `SendLog` write exists.
- Every Step 2 property is ≤ 8 KB and the runtime total is < 80 KB; the capacity and ledger-full tests pass.
- Ledger integrity tests pass for a corrupt shard, count/checksum mismatch, stale restore and recovery; no recovery path loses a known suppression or silently unblocks an unknown number.
- Timestamp tests pass for missing, malformed, future-dated and same-timestamp STOP/START events.
- Crash-injection replay passes at every journal and operation step.
- No synthetic run changes a production property, audit row or health value.
- Health reports polling, evidence, ledger and provider authority separately; no test asserts "verified" from a poll.
- The security scan passes with only synthetic contacts and no secret, raw number, hash or PII.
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
- Google Apps Script `Utilities.computeHmacSha256Signature`: <https://developers.google.com/apps-script/reference/utilities/utilities#computeHmacSha256Signature(String,String)>
- Google Apps Script quotas and Script Properties limits: <https://developers.google.com/apps-script/guides/services/quotas>

---

**End of proposal. No implementation, provider call, credential, SMS, trigger, deployment or production configuration change has been performed.**
