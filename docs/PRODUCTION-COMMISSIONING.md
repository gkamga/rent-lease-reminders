# Production Commissioning

**Status:** STAGE 1 COMPLETE · STAGE 2 ACCEPTED 2026-12-03 · **Effective:** 2026-12-03 · **Production:** **NO-GO**
**Accepted engineering baseline:** `8914423` · **Tag:** `commissioning-safety-accepted` (pushed) · **DEV:** v30, schema 1.3 · **Accepted tests:** 990 (975 Node + 15 Python)
**Stage 1 reference:** `8c2e94a` · **Tag:** `inc-13-accepted` (pushed, immutable) · **DEV:** v29

This document is the commissioning control record. It does not authorize deployment, cloud changes, provider activation, delivery, trigger installation or protected-fixture modification. Every production action remains subject to a new, named owner authorization in the task that performs it.

Stage 2 is merged on `main` at `33cf10a` (PR #33) and was accepted by the owner on 2026-12-03 after DEV deployment v30 passed **11/11** read-only manual acceptance checks. Its accepted source baseline is `8914423`, annotated tag `commissioning-safety-accepted`. The Stage 1 reference `8c2e94a` and tag `inc-13-accepted` remain immutable and were not moved. The Stage 1 findings in §5 remain the historical verification against `8c2e94a`; both are now resolved and accepted against Stage 2.

---

## 1. Accepted baseline

| Item | Value | Evidence |
|---|---|---|
| Stage 1 acceptance | INC-13 accepted by the owner on 2026-12-03 | Owner commissioning instruction, Stage 1 |
| Stage 1 commit and tag | `8c2e94a`, annotated `inc-13-accepted` (immutable) | `git log`; remote tag → `8c2e94a` |
| Stage 1 DEV deployment | Version 29 | Owner-confirmed |
| Stage 2 acceptance | INC-14 accepted by the owner on 2026-12-03; **11/11** DEV manual acceptance checks passed | Owner Stage 2 acceptance instruction |
| Accepted commit | `8914423` (`main`) | `git log` |
| Annotated tag | `commissioning-safety-accepted` (created 2026-12-03) | Pushed; remote tag → `8914423` |
| DEV deployment | Version 30 | Owner-confirmed |
| Workbook schema | 1.3 (unchanged by Stage 2) | `src/services/Schema.gs`; `docs/INC-14-STAGE2-REPORT.md` §1 |
| Local gate result at acceptance | 975 Node + 15 Python = 990 passing | `docs/INC-14-STAGE2-REPORT.md` §5 |
| Oracles | Notifications 300/300; aggregate runs 3/3; balances 194/194; protected fixtures 24/24 | `docs/INC-14-STAGE2-REPORT.md` §5 |
| Delivery state | Email and SMS `DISABLED`; kill switches safe; no production trigger or deployment | `README.md`; `docs/CONFIGURATION.md` |

Acceptance is engineering acceptance only. It is not production approval, a provider approval, a legal/consent approval or a migration approval.

## 2. Feature freeze

The feature freeze is **in effect from 2026-12-03** on the accepted baseline.

| Frozen | Rule |
|---|---|
| Application behavior | No new feature, workflow, notice type, dashboard metric, schema column, RPC or UI capability. |
| Schema | Schema 1.3 is frozen. Any schema change restarts migration, rollback and acceptance review. |
| Manifest and scopes | `src/appsscript.json` is frozen. No scope is added during commissioning without a separate written authorization. |
| Delivery configuration | Email/SMS modes, kill switches, live flags and `FEE_AUTO_POST_ENABLED` remain in their disabled state. |
| Dependencies and tooling | No new dependency, test framework, MCP server, plugin or duplicate test infrastructure. |
| Protected fixtures | `test-data/` and pinned hashes remain unchanged. A baseline change requires the D4 review and separate authorization. |
| Accepted artifacts | `8914423` and tag `commissioning-safety-accepted` are the current accepted reference points. `8c2e94a` and tag `inc-13-accepted` remain the immutable Stage 1 reference. Later commits do not silently become the accepted baseline. |

**Permitted during the freeze:** documentation and evidence records; read-only verification; and explicitly authorized safety corrections that are bounded, separately reviewed, fully gated and re-accepted. A behavior change invalidates the accepted baseline until the owner re-accepts it and a new tag is created.

**Change control:** every permitted code change uses a branch and pull request, cites the authorized increment, keeps the protected-fixture and oracle gates green, and records the resulting DEV version. Direct-to-`main` behavior changes are not permitted during commissioning.

## 3. Commissioning stages

| Stage | Scope | Status |
|---|---|---|
| 1 | Engineering acceptance record, annotated tag, feature freeze, commissioning register, verification of the two remaining safety requirements, PRE-01 requirements | **Complete (this document)** |
| 2 | Owner-authorized correction of any insufficient safety requirement, with tests and re-acceptance | **Confirmed and accepted 2026-12-03** — merged at `33cf10a` (PR #33); DEV v30 passed 11/11 manual checks; accepted source baseline `8914423`, tag `commissioning-safety-accepted` |
| 3 | PRE-01 template intake, mapping and dry-run migration into a disposable workbook | **Mapping defined** in `docs/ONBOARDING-DATA-MAPPING.md`; completed template still required |
| 4 | PRE-02/03/04/05/08/09 owner approvals and production configuration | Pending |
| 5 | PRE-06/07 account, registration and consent evidence | Pending external parties |
| 6 | PRE-10 backup folder, production project preparation and controlled activation | Pending; requires a separate activation authorization |

## 4. PRE-01–PRE-10 commissioning register

Definitions are taken from `docs/READINESS-CHECKLIST.md` and are not redefined here.

| Gate | Required input/approval | Current evidence (2026-12-03) | Status | Exit evidence required |
|---|---|---|---|---|
| PRE-01 | Completed `Rental_Information_Template_v4.xlsx` and signed mapping worksheet | Template reviewed; field mapping, transformations, validations, gaps and template corrections defined in `docs/ONBOARDING-DATA-MAPPING.md`; completed template not yet supplied | **Partial / blocked on owner data** | Completed template, signed worksheet, disposable-workbook validation and owner sign-off |
| PRE-02 | Actual roster, units, contacts, permissions, active status | Synthetic roster only | **Pending** | Owner-supplied roster imported into a disposable workbook and reconciled |
| PRE-03 | Signed lease dates, due days, monthly rent | Synthetic terms only | **Pending** | Owner-approved lease extract and reconciliation of every active lease |
| PRE-04 | Lease/jurisdiction fee policy and approved wording | Fixed $150, due 1st, grace through the 5th, eligibility 6th (`America/New_York`) confirmed; per-lease authorization not verified | **Partial** | Per-lease authorized `late_fee_cents` and approved wording; `FEE_AUTO_POST_ENABLED` stays false |
| PRE-05 | Cleared-payment/reconciliation procedure | `OPEN/READY` gate and INC-13 operation suppression implemented; formal landlord sign-off pending | **Implementation complete; sign-off pending** | Written owner sign-off of the reconciliation and verifiable-state procedure |
| PRE-06 | Sending account, display name, reply/contact details | Owner consumer account approved only for the single 2026-11-23 TEST message; no LIVE approval | **Partial** | LIVE account, display name, reply-to and capacity decision approved |
| PRE-07 | Twilio account, registered sender/campaign, opt-in/out process | Adapter, planner, dispatcher, status sync, opt-out suppression and STOP reconciliation implemented; no credentials, registration, attestations or balance evidence | **Implementation complete; external approvals pending** | Twilio credentials, Messaging Service, 10DLC/A2P, consent attestations and balance evidence |
| PRE-08 | Approved property timezone/sending-hour window | `America/New_York` matches fixtures; no production window approved | **Pending** | Owner-approved timezone and sending window |
| PRE-09 | Approved templates, test destinations, escalation/retry policy | Fixture copy and one TEST destination accepted for the single TEST; no production copy or retry policy | **Partial** | Approved production templates, LIVE destinations and retry/escalation policy |
| PRE-10 | Restricted backup folder, ownership/access/retention | Backup/verify/restore and missing-audit recovery implemented; folder ID not configured | **Implementation complete; configuration pending** | Private Drive folder ID, access review and retention decision |

No external prerequisite is claimed as satisfied. Full detail remains in `docs/READINESS-CHECKLIST.md` and `docs/OPERATIONS.md`.

## 5. Stage 1 safeguard verification

Two safety requirements were examined against `8c2e94a`. **Both were insufficient for production as specified.** The owner subsequently authorized the bounded Stage 2 correction. Both residual safety defects are now **RESOLVED and ACCEPTED** (2026-12-03; DEV v30; 11/11 manual acceptance checks). The historical finding and the final correction status are recorded after each finding. Production remains NO-GO until the remaining PRE gates close.

### 5.1 Requirement: detect a missed first scheduled execution using an explicit activation boundary

**Stage 1 verdict: INSUFFICIENT — defect confirmed. Final status: RESOLVED and ACCEPTED (2026-12-03).**

**Current behavior (Stage 1, `8c2e94a`).** The activation boundary is inferred from run evidence, not persisted when scheduling is activated:

- `schedulingActivationDate_` (`src/notifications/Dispatcher.gs:303`) returns the earliest recorded **non-preview** `RunLog` date, or an empty string when no scheduled run exists.
- `getNotificationScheduleStatus` only assesses missed dates when that inferred date exists (`src/notifications/Dispatcher.gs:580-604`).
- `getMissedRunReview_` returns `BEFORE_SCHEDULING_ACTIVATION` when the inferred date is empty (`src/notifications/Dispatcher.gs:681-692`).
- `installDailyScheduler_` installs the trigger and records nothing durable (`src/notifications/TriggerInstaller.gs:124-180`); `removeDailyScheduler_` likewise records nothing.
- The existing test `the missed assessment excludes dates before scheduling activation` (`tests/inc13.test.mjs:956-967`) asserts that with no recorded scheduled execution, `missed` is empty and `missed_assessment_active` is false.

**Exact defect.** If the scheduler is installed and its **first** scheduled execution is missed — the trigger does not fire, or the dispatcher dies before writing `RunLog` — there is no non-preview run row, so `activationDate` is empty and the missed execution is **never reported**. A later successful run moves the inferred boundary forward to that later date, so the first missed date is permanently outside the assessment. The requirement asks for an explicit activation boundary precisely because inferred run evidence cannot observe the absence of the first run.

**Smallest proposed correction.** Persist an explicit activation boundary at the authorized install/removal action, then use it as the assessment lower bound:

1. On successful install, append one durable `SCHEDULER_ACTIVATED` audit row under the lock (activation date/time, property time zone, trigger identifier) and, on removal, a `SCHEDULER_DEACTIVATED` row. This adds no Script Property, schema column or scope. It requires amending the `TriggerInstaller.gs` charter that currently says the module writes no workbook evidence. A Script Property such as `SCHEDULER_ACTIVATED_AT` is the alternative, but it adds runtime configuration and was explicitly outside INC-13.
2. `schedulingActivationDate_` / the missed-run assessment use the explicit boundary; `RunLog` rows remain completion evidence, never the boundary.
3. A compatible trigger that is installed but has no activation boundary fails closed: report `ACTIVATION_UNKNOWN` with `review_required`, rather than reporting nothing.
4. Removal defines an intentional-disabled interval so the gap is not reported as an operational fault.

**Required tests.**

1. A successful install records exactly one activation boundary; a repeated idempotent install records none.
2. With an explicit boundary and no `RunLog` row, the first expected scheduled date is reported missed (`review_required` with a live channel, `intentionally_disabled` when delivery is disabled).
3. A preview-only row still does not establish scheduled completion.
4. Dates before the explicit boundary are not assessed.
5. Removal records deactivation and excludes the deactivated interval under a defined rule.
6. An installed trigger with no activation boundary reports `ACTIVATION_UNKNOWN` / review required.
7. Status and review remain read-only; no replay occurs.
8. Reinstallation after removal establishes a new boundary while retaining the prior evidence.

**Correction status — RESOLVED and ACCEPTED (2026-12-03; DEV v30; PR #33 `33cf10a`; accepted source baseline `8914423`; tag `commissioning-safety-accepted`).** Implemented. The installer appends one `SCHEDULER_ACTIVATED` audit row on a successful install and one `SCHEDULER_DEACTIVATED` row when an open interval is closed; trigger creation/deletion and the audit append are compensated and retried safely. The read side resolves `ACTIVE`, `DEACTIVATED`, `NOT_ACTIVATED`, `ACTIVATION_UNKNOWN`, `EVIDENCE_MISMATCH`, `SCHEDULER_CONFLICT`, `INCONSISTENT` and `ACTIVATION_UNVERIFIABLE` from the trigger state and the explicit evidence. RunLog rows are completion evidence only. The owner status and missed-run review remain read-only, no replay path exists, and the live dispatch guard refuses LIVE email/SMS unless the state is `ACTIVE`. Tests cover activation/idempotence/date boundary, first-execution detection, preview non-completion, pre-activation exclusion, deactivation intervals, unknown/mismatched/duplicate evidence, install/removal failures and retry, reinstallation, and the live-dispatch block.

### 5.2 Requirement: require actual cross-record consistency before evidence-based reconciliation restores notification eligibility

**Stage 1 verdict: INSUFFICIENT for multi-record operations — defect confirmed. Final status: RESOLVED and ACCEPTED (2026-12-03).**

**Current behavior (Stage 1, `8c2e94a`).** The recovery classifier verifies each recorded write independently:

- `classifyTrackedOperation_` compares each write's live digest with its own before- or after-state, then labels a mixture of `PRESENT` and `NOT_APPLIED` as `PARTIAL` (`src/services/Operations.gs:349-455`).
- `reconcileOperationByEvidence_` accepts `PARTIAL` (and `FAILED_REVIEW`) with an owner-supplied note and clears suppression (`src/services/Operations.gs:904-997`). For `PARTIAL` it performs no consistency check across the operation's records.
- It reads only the tabs named in the intent (`operationRecoveryData_(operationIntentTabs_(...))`, `src/services/Operations.gs:936-938`), so related records in other tabs are not even loaded.
- The existing test `an acknowledged operation stays blocking until evidence establishes its records` (`tests/inc13.test.mjs:791-835`) codifies that a mixed two-record `PARTIAL` is reconcilable with a note.

Multi-record operations exist:

- `TENANT_SAVE` writes `Tenants` and, when rent changes, `Leases` in one operation (`src/services/TenantLease.gs:1381-1402`).
- A data import replaces several tabs in one operation (`src/services/Import.gs:516-526`).

**Exact defect.** A mixed `PARTIAL` proves that each record matches *some* recorded state; it does not prove the records are consistent with each other. Two concrete failures:

- **Tenant/lease split:** the `Tenants` write lands and the `Leases` rent write does not. The operation is `PARTIAL`; evidence reconciliation succeeds and clears suppression. Notifications then use the stale lease rent while the tenant record reflects the new state — a half-applied change treated as eligible.
- **Import split:** the `Tenants` tab is replaced and the `Leases` tab is not (or vice versa). The operation is `PARTIAL`; evidence reconciliation clears the whole-run suppression while lease-to-tenant references may now be dangling. Eligibility is restored over a workbook that the existing relationship validators (`validateLeaseTenantRefs_`, `validateChargeLeaseRefs_`, `validatePaymentTenantRefs_`, `validateAllocationTotals_`, `validateAllocationChargeRefs_`) would reject.

Acknowledgement is correctly non-trustworthy, and `CONFLICT`/`UNREADABLE` are correctly refused. The remaining gap is the accepted mixed `PARTIAL`.

**Smallest proposed correction.** Refuse evidence-only reconciliation for a mixed `PARTIAL` whose writes cross related record groups or tabs:

1. In `classifyTrackedOperation_`, classify writes into consistency groups (all writes of one operation by default; independent per-tenant rows may remain separate groups if the owner prefers to preserve bulk-row reconciliation). Mark a group `SPLIT` when it contains both `PRESENT` and `NOT_APPLIED`.
2. In `reconcileOperationByEvidence_`, refuse when any group is `SPLIT`; instruct the owner to complete or undo the missing writes. Completing them produces `COMPLETE_AUDIT_PENDING`; undoing them produces `NOT_APPLIED`; both then use the existing safe reconcile path.
3. Optionally strengthen with the existing relationship validators over the affected tabs before clearing, and record the result in the `OPERATION_RECONCILED` row.
4. Keep `CONFLICT` and `UNREADABLE` behavior unchanged. `COMPLETE_AUDIT_PENDING` still uses the safe reconcile, now gated by cross-record and financial-invariant validation before it clears suppression.

**Required tests.**

1. `TENANT_SAVE`: `Tenants` `PRESENT` + `Leases` `NOT_APPLIED` → evidence reconciliation refused; suppression remains; completing the lease write → `COMPLETE_AUDIT_PENDING` → safe reconcile clears.
2. Import: one replaced tab `PRESENT`, another `NOT_APPLIED` → refused; completing or undoing the missing replacement → the existing safe path clears.
3. All-before and all-after uniform states behave as today.
4. The chosen rule for independent same-tab multi-row operations (bulk SMS authorization) is explicit and tested.
5. A refused reconciliation leaves the affected tenant's preview decision at `UNRESOLVED_FINANCIAL_OPERATION`.
6. Reconciliation never writes business tabs and records the verification detail.
7. Existing `CONFLICT`/`UNREADABLE` refusals and the no-fabricated-audit rule stay green.

**Correction status — RESOLVED and ACCEPTED (2026-12-03; DEV v30; PR #33 `33cf10a`; accepted source baseline `8914423`; tag `commissioning-safety-accepted`).** Implemented. One operation is one consistency group; a group containing both `PRESENT` and `NOT_APPLIED` writes is `SPLIT`. Evidence-only reconciliation refuses a split operation, and every clearing path now requires a cross-record and financial-invariant report over the affected tabs (tenant→property, lease→tenant, charge→lease/tenant, payment→tenant, allocation→payment/charge, tenant agreement, charge capacity, `POSTED`/`ADJUSTMENT` rules and Tenant Rent ≤ Total Rent). The report is recorded with the recovery evidence. An acknowledgement remains review-only; a split operation can be completed or undone through the normal action and then closed by the existing safe path. A previously acknowledged operation is reclassified so completion/undo can still restore eligibility, and the UI exposes the safe reconcile control for it. On a `FAILED_REVIEW`, evidence reconciliation completes the operation's recorded missing business audits (deduplicated against existing audits) so a landed write does not lose its Ledger event; it refuses if the audit payload was not embedded. No business audit is fabricated, no business tab is rewritten, and an unresolved or inconsistent operation stays suppressed at preview and dispatch. Tests cover tenant/lease split, import split, bulk same-tab rows (explicitly one group), completion and undo recovery, acknowledged silent completion, header/schema mismatch, relationship failure, financial-invariant failure, suppression and no-fabricated-audit behavior.

### 5.3 Effect on production

Either defect was sufficient to keep production NO-GO. Both corrections are implemented, merged at `33cf10a`, DEV-verified at v30 (11/11 manual checks) and owner-accepted on 2026-12-03 as the accepted baseline `8914423` / tag `commissioning-safety-accepted`. **Both residual safety defects are therefore resolved and accepted and no longer block production.** Production remains NO-GO on the remaining PRE gates and disabled delivery (§4, §7).

## 6. PRE-01 data mapping

PRE-01 now uses the landlord-facing `Rental_Information_Template_v4.xlsx` instead of a redacted source sample. The field-by-field mapping, deterministic transformations, required information, validation gates, remaining gaps and necessary template corrections are defined in `docs/ONBOARDING-DATA-MAPPING.md`; `docs/PRE-01-DATA-MAPPING.md` is the control record. The completed template and signed worksheet are still required; no mapping is claimed as migrated and no source layout is invented.

## 7. Readiness decision

**Production: NO-GO.** Reasons, in order:

1. The two Stage 1 safety corrections are accepted (§5) and no longer block production.
2. PRE-01 through PRE-10 external evidence and owner decisions remain open (§4); the onboarding template has no completed landlord data yet.
3. Delivery is disabled end-to-end; no trigger, deployment, provider registration, consent attestation or activation authorization exists.
4. Feature freeze is in effect on the accepted baseline `8914423`; no production activation authorization exists.

## 8. Exact next owner actions

| # | Action | Owner decision/evidence | Blocks |
|---|---|---|---|
| 1 | Complete `Rental_Information_Template_v4.xlsx` and sign the mapping worksheet in `docs/ONBOARDING-DATA-MAPPING.md` | Signed mapping worksheet | PRE-01, PRE-02, PRE-03 |
| 2 | Decide whether legacy ledger history (`Charges`, `Payments`, `Allocations`, `FeePolicies`, `Holds`, `Reconciliation`) is migrated or started fresh | Explicit Tier B decision | Migration scope |
| 3 | Approve the reconciliation procedure and verifiable-state rule (PRE-05) | Written sign-off | PRE-05 |
| 4 | Supply PRE-02/03/04/08/09 roster, lease, per-lease fee, timezone/window, production templates and retry policy | Owner-approved configuration | Production scheduling |
| 5 | Supply PRE-06 LIVE email and PRE-07 Twilio account, registration, consent and balance evidence | Account/provider evidence | LIVE delivery |
| 6 | Supply the PRE-10 restricted backup folder ID and retention decision | Private folder ID (never committed) | Automated/manual backup in PROD |
| 7 | After all PRE gates close, authorize a separate production activation increment | New named authorization | Any deployment or delivery |

Stage 2 acceptance and the tag are complete; they are no longer owner actions. The DEV v30 deployment and the 11 Stage 2 manual checks are recorded in §1 and §5, and the Stage 1 reference tag remains intact.

## 9. Evidence log

| Date | Event | Reference |
|---|---|---|
| 2026-12-03 | INC-13 owner engineering acceptance; DEV v29 / schema 1.3 confirmed | This document §1 |
| 2026-12-03 | Annotated tag `inc-13-accepted` created at `8c2e94a` | Local Git tag |
| 2026-12-03 | Feature freeze effective | This document §2 |
| 2026-12-03 | Stage 1 safeguard verification: both requirements insufficient | This document §5 |
| 2026-12-03 | PRE-01 mapping requirements issued | `docs/PRE-01-DATA-MAPPING.md` |
| 2026-12-03 | Stage 1 documentation committed (`8c4da32`) and annotated tag `inc-13-accepted` pushed (target `8c2e94a`) | Git remote |
| 2026-12-03 | Owner authorized Stage 2 safety corrections on `fix/production-commissioning-safety` | Owner Stage 2 instruction |
| 2026-12-03 | Scheduler activation boundary and split-operation reconciliation implemented with focused tests; independent review findings resolved; PR #33 opened at `0a63e96`; remote CI passed | `docs/INC-14-STAGE2-REPORT.md` |
| 2026-12-03 | PRE-01 intake replaced with `Rental_Information_Template_v4.xlsx`; field mapping and gaps recorded | `docs/ONBOARDING-DATA-MAPPING.md` |
| 2026-12-03 | PR #33 merged with a normal merge commit as `33cf10a`; local `main` synchronized | Git remote |
| 2026-12-03 | Post-merge gates: 990 tests (975 Node + 15 Python), 300/300 decisions, 3/3 runs, 194/194 balances, 24/24 fixtures, security scan 168 files, audit 0 vulnerabilities | Local run on `33cf10a` |
| 2026-12-03 | Post-merge CI `Foundation validation` run 47226792400 succeeded on `33cf10a` | GitHub Actions |
| 2026-12-03 | Stage 2 owner acceptance: 11/11 DEV manual checks passed on DEV v30; 990 tests; schema 1.3 unchanged; both residual safety defects resolved and accepted | Owner Stage 2 acceptance instruction; `docs/INC-14-STAGE2-REPORT.md` §7–§8 |
| 2026-12-03 | Annotated tag `commissioning-safety-accepted` created and pushed at `8914423`; `inc-13-accepted` remains unchanged at `8c2e94a` | Git remote |
| 2026-12-03 | Stage 2 acceptance documentation finalized (README, this record, readiness checklist, INC-14 report) | Git remote |
