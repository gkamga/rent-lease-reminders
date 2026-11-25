# INC-08 Phase 2 — scheduler acceptance and MVP hardening

**Status:** PR #14 accepted and merged. PR-1, PR-2 and PR-3 are implemented, locally
validated and open for owner review. No live send, provider request, deployment,
trigger install, OAuth change or production configuration change was performed
during this phase.

**Baseline:** `main` = `781744d` (PR #14 merge). Phase 2 is three stacked branches,
in order: PR-1 financial integrity, PR-2 tenant privacy, PR-3 SMS operational safety.

## 1. PR #14 — final acceptance and merge

| Check | Result |
|---|---|
| HEAD / CI / mergeability | `5a24a1e`, both `Foundation validation` runs green, `MERGEABLE` / `CLEAN` |
| Scope | 10 files, +234/−13; no docs, manifest, schema or fixture change |
| Dual-channel dispatch | `dispatchScheduledChannels_` runs email then SMS in isolated try/catch; each channel continues when the other throws |
| Overlapping triggers | Per-channel event keys and a blocking `RESERVED` SendLog state prevent a duplicate send; a legacy `dailyDispatcher_` trigger is not detected by the installer (non-blocking migration hygiene, reported at acceptance) |
| Scheduler side effects | `newTrigger`/`deleteTrigger` exist only in the private installer/remover; the read-only health state never mutates a trigger |
| Email parity and SMS safeguards | `dailyDispatcher_` unchanged; scheduled SMS still refuses any non-`LIVE` mode |
| Merge | Normal merge commit; main CI run `45538289` completed **success**; final SHA `781744d` |

## 2. PR-1 — financial, lease and import integrity

| Named defect | Fix | Evidence |
|---|---|---|
| F1 notice suppression across superseded leases | Upcoming/overdue eligibility resolves the tenant-period POSTED charge when the eligible lease holds none; two tenant-period charges remain `DUPLICATE_RENT_CHARGE` and are never summed | `UP-13`, `UP-14`, `UP-15`, `OV-09c` |
| F2 EXPIRED lease successor | Only an ACTIVE/FUTURE successor displaces its predecessor; an existing tenant-period charge still blocks a second charge | `F2: an EXPIRED successor…`, `F2: a predecessor is never billed twice…` |
| Duplicate tenant-period RENT through import | Preview rejects two POSTED RENT rows for one tenant-period across lease IDs; `importData` refuses to execute on any preview error | `import preview rejects two POSTED rent charges…`, `importData refuses to execute…` |
| Unsafe import/restore affecting consent or records | Import merges tenants (omitted tenants retained), preserves an existing consent flag verbatim (no canonicalization into consent), aborts on a failed tenant read; restore is locked, copies before deleting and reconciles consent immediately after the Tenants sheet lands | `executeImport_ retains tenants omitted…`, `executeImport_ never promotes a malformed…`, `executeImport_ aborts instead of revoking…`, `restore never grants SMS consent…` |
| Duplicate tenant records | save/authorize/bulk/disable/deactivate fail closed on a duplicated `tenant_id`; `deactivateTenant_` reads and writes under one lock | `authorizeTenantSms_ fails closed…`, `bulk authorization and disable…`, `saveTenant_ fails closed…`, `deactivateTenant_ fails closed…`, `deactivateTenant_ reads and writes under one lock` |

A financial-integrity subagent review ran against the PR-1 diff. It found one blocker
(import/restore canonicalized a malformed `sms_consent` into effective authorization)
and three further defects (restore fail-open across unrelated sheet failures,
unflagged cross-lease duplicate when the eligible lease held its own charge, duplicate-
blind unlocked `deactivateTenant_`). All were fixed and covered by tests before the PR
was published.

## 3. PR-2 — tenant privacy and consent state integrity

| Named defect | Fix | Evidence |
|---|---|---|
| Raw tenant PII in AuditLog | `redactTenantAuditSnapshot_` records tenant/property/unit/flags plus masked email and phone; no raw name, email, phone or address for `TENANT_CREATED`, `TENANT_UPDATED`, `TENANT_DEACTIVATED` | `saveTenant_ audit evidence never contains raw tenant PII`, `deactivateTenant_ audit evidence…` |
| Consent persistence defect in status sync | A provider-confirmed opt-out resolves the tenant by row index; a duplicated `tenant_id` changes neither row and records `TENANT_SMS_OPT_OUT_CONFLICT` | `a confirmed opt-out fails closed on duplicate tenant rows` |

## 4. PR-3 — SMS operational safety

| Requirement | Implementation |
|---|---|
| `SMS_MIN_BALANCE_USD` enforcement | LIVE refuses without `SMS_ACCOUNT_BALANCE_USD` and `SMS_ACCOUNT_BALANCE_CHECKED_AT`; the balance must be ≥ `SMS_MIN_BALANCE_USD`, no older than `SMS_BALANCE_MAX_AGE_HOURS` (default 24) and not future-dated. No provider balance call is made. It is a send-path gate: the composed preview and read-only status poll skip it so SMS evidence cannot suppress email or stop opt-out reconciliation; SMS dispatch always re-validates. |
| Deduplicated owner alerts | `SMS_OWNER_ALERT` audit evidence: one row per run for failure/`UNKNOWN_REVIEW`/non-`COMPLETE`/configuration refusal, one per opted-out tenant, and one for an opt-out that cannot be applied to a duplicated tenant; a repeat is suppressed by entity id. Evidence only; no separate SMS alert is sent. |
| Owner-controlled inbound STOP | `reconcileSmsStop` RPC → `reconcileSmsStop_`: owner gate, `confirmed: true`, mandatory reason, one lock, unique tenant, sticky opt-out, masked reference, `TENANT_SMS_OPT_OUT_OWNER_RECONCILED` audit, idempotent. Never clears consent. The provider-confirmed dispatch path now also fails closed on a duplicated tenant row and records `TENANT_SMS_OPT_OUT_CONFLICT`. |
| Enrollment/registration evidence for LIVE | LIVE requires `SMS_ENROLLMENT_REQUIRED=true` (an exemption is TEST-only), `SMS_REGISTRATION_APPROVED_AT` (parseable) and `SMS_REGISTRATION_REFERENCE`. |
| Deterministic time gates | Notification settings validation now receives the run's injected clock, so send-window and balance-freshness checks are reproducible and match the dispatch clock. |
| Stale documentation | README status, `docs/CONFIGURATION.md` inventory/health and the PRE-07 readiness row corrected. |

A second financial-integrity review covered the PR-2/PR-3 cumulative diff. It found
two majors and two minors, all fixed and tested: the provider-dispatch opt-out path
still mutated the first duplicated tenant row; an SMS balance/registration refusal
suppressed email through the shared preview; the read-only status poll was blocked by
the new send-path gate; and a future-dated balance check was treated as fresh. Tests
added: duplicated-tenant provider opt-out, stale-balance dispatch refusal, blocked-run
alert evidence, preview clock threading, future balance rejection, status sync under a
stale balance, and `TENANT_CREATED` redaction.

**Owner action still required:** `CLAUDE.md` and
`.claude/skills/notification-engineering/SKILL.md` still describe the SMS
adapter/dispatcher as unimplemented and unauthorized. They are engineering-enablement
files and were intentionally not edited in this change; the owner should update them
before relying on them for future authorization decisions.

## 5. Phase 3 — offline dual-channel validation

All runs use synthetic tenants and mocked providers. No provider request was made.

| Scenario | Result | Evidence |
|---|---|---|
| Upcoming rent, email + SMS | Pass | Email: `email-planner`/`email-dispatcher` suites; SMS: `scheduled LIVE SMS dispatch covers upcoming…` |
| Overdue rent, email + SMS | Pass | `email-overdue` suite; `scheduled LIVE SMS dispatch covers … overdue …` |
| Lease renewal, email + SMS | Pass | `email-planner` suite; scheduled SMS renewal case |
| SMS consent/opt-out suppression | Pass | `21610 records a sticky opt-out…`, `a confirmed status opt-out is sticky…`, opt-out notification decisions |
| One channel fails, the other succeeds | Pass | `one channel throwing never suppresses the other scheduled channel`; `an SMS send-evidence gap does not fail the composed notification preview` |
| Independent SendLog/RunLog evidence and idempotency | Pass | Channel-scoped event keys; `ID-04/ID-05`, `ID-09`, per-channel reservation tests |
| Duplicate scheduling / manual-scheduled overlap | Pass | Blocking `RESERVED` classification and `ALREADY_SUBMITTED` retry tests |
| Financial records unchanged by delivery | Pass | `email-overdue` financial-tab assertion and `an SMS dispatch leaves financial tabs unchanged` |

Full regression on the PR-3 branch: **671 Node tests pass, 0 fail; 15 Python tests
pass**; `npm run validate:data` passes; security scan PASS (147 files, protected
fixtures unchanged). The regression oracles remain **300/300** channel decisions,
**3/3** aggregate run rows and **194/194** balances.

## 6. Owner-only POC cleanup checklist

Nothing below was performed by this work. Status is what could be verified locally on
2026-11-24; “outstanding” means the owner must confirm it.

| Item | Status |
|---|---|
| Twilio POC API-key revocation | **Outstanding.** Cannot be verified without a provider call, which the procedure forbids. Owner must confirm revocation and the Console timestamp. |
| Disposable cloud project removal | **Outstanding.** Remote deletion cannot be verified locally. |
| Local disposable-directory cleanup | **Outstanding, verified present.** `~/twilio-poc-disposable/` still contains `Runner.gs`, `.clasp.json` and an `appsscript.json` with `script.external_request`. Not deleted here because it may hold the owner's only remaining evidence. |
| Actual authorization-window evidence | **Outstanding.** The written ISO-8601 window is not in the repository; only the execution timestamp `2026-11-24 17:44:39 EST` is recorded. |
| Final attempt-state evidence | **Outstanding.** The runner's final `SMS_POC_ATTEMPT_STATE` value was not supplied. |
| Production workbook unchanged | **Outstanding.** Not inspected; code inspection only. Owner must confirm `SendLog`, `RunLog`, `AuditLog` and financial tabs are unchanged. |

Source: [INC-08 POC report](INC-08-POC-REPORT.md).

## 7. Remaining prerequisites for a controlled live pilot

1. Supply and verify the PRE-07 inputs: Twilio credentials in Script Properties,
   registered sender/campaign, and the enrollment/consent process.
2. Set `SMS_REGISTRATION_APPROVED_AT`, `SMS_REGISTRATION_REFERENCE`, and a fresh
   `SMS_ACCOUNT_BALANCE_USD` / `SMS_ACCOUNT_BALANCE_CHECKED_AT` at or above the minimum.
3. Approve sender, copy and campaign, brand class, legal status and the send window.
4. Verify tenant consent attestations; run a TEST send under a new, explicit owner
   authorization naming recipients, types, maximum count and time window.
5. Complete the POC cleanup items in §6.
6. Authorize the branch merges; PR #15 must merge before #16, and #16 before #17.
7. Update the stale engineering-enablement documents noted in §4.

## 8. Not done / limitations

- No merge of PR #15, #16 or #17; no deployment; no trigger installed; no live email
  or SMS; no Twilio request; no OAuth change; no production workbook or Script
  Property change.
- Local fake-runtime and mocked-provider tests are not Google-hosted verification.
- Live-fee logic remains lease-scoped (under-billing risk when a predecessor holds the
  charge) — pre-existing and outside the authorized PR-1 defects.
- The manual STOP `reason` is owner free text written to AuditLog. It is not
  automatically redacted; the owner should not paste a phone number or other personal
  data into that reason.
