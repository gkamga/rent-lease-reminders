# INC-14 Stage 2 Report — Production Commissioning Safety Corrections

**Status:** ACCEPTED — owner acceptance 2026-12-03 (DEV deployment v30; 11/11 manual acceptance checks PASS); PR #33 merge `33cf10a`
**Date:** 2026-12-03
**Branch:** `fix/production-commissioning-safety`
**Base:** `8c4da32` (Stage 1 documentation on `main`, after Stage 1 accepted baseline `8c2e94a`)
**Accepted baseline:** `8914423` (source baseline), annotated tag `commissioning-safety-accepted`
**Stage 1 reference:** `8c2e94a`, annotated tag `inc-13-accepted` (unchanged and immutable)
**Production:** **NO-GO**; delivery, triggers, Script Properties and cloud resources remain unchanged

This report records the Stage 2 safety corrections authorized by the owner on 2026-12-03 and the owner's formal acceptance on the same date. The implementation evidence is synthetic/local. The owner performed the DEV deployment (version 30) and all eleven read-only manual acceptance checks outside this repository task; no cloud, Script Property, trigger, provider, email, SMS, workbook or automatic-fee change was made here.

## 1. Scope

| Correction | Requirement | Files |
|---|---|---|
| A. Scheduler activation boundary | Persist `SCHEDULER_ACTIVATED`/`SCHEDULER_DEACTIVATED` evidence, record the first expected execution date, detect missed first executions, exclude pre-activation and disabled intervals, ignore previews as completion, fail closed on unknown/duplicate/inconsistent trigger-evidence state, block live dispatch, keep review read-only, no replay | `src/notifications/TriggerInstaller.gs`, `src/notifications/Dispatcher.gs`, `src/notifications/SmsDispatcher.gs`, `src/ui/Index.html` |
| B. Financial reconciliation | One operation is one consistency group; refuse evidence-only closure of a split state; require cross-record relationship and financial-invariant validation before clearing suppression; provide safe complete/undo recovery; keep unresolved states suppressed | `src/services/Operations.gs`, `src/ui/Index.html` |
| C. PRE-01 | Replace redacted-source-sample collection with the landlord-facing template; map fields, transformations, validations and gaps | `docs/ONBOARDING-DATA-MAPPING.md`, `docs/PRE-01-DATA-MAPPING.md`, commissioning/readiness/README docs |

No schema, manifest scope, dependency, Script Property, protected fixture or delivery-mode change.

## 2. Scheduler activation boundary (Correction A)

- A successful install appends exactly one `SCHEDULER_ACTIVATED` row (handler, trigger id, approved time zone, hour, first expected date, activation instant, environment) under the script lock. A repeated idempotent install appends none.
- Removal appends exactly one `SCHEDULER_DEACTIVATED` row with an effective date and removed-trigger count when an open interval exists. A repeated removal appends none.
- The first expected date is computed from the approved `America/New_York` zone and the 09:00 execution window; an install before the window expects today, otherwise tomorrow. Removal uses the same rule to define the effective end of the disabled interval.
- Trigger creation/deletion and the AuditLog append are not atomic. If the activation append fails after trigger creation, the new trigger is removed (compensated) and the install throws; if compensation also fails, the install throws and the read side reports a review-required unknown state. If removal deletes the trigger but the deactivation append fails, the removal throws and a retry closes the interval even with no trigger remaining.
- The read side resolves `ACTIVE`, `DEACTIVATED`, `NOT_ACTIVATED`, `ACTIVATION_UNKNOWN`, `EVIDENCE_MISMATCH`, `SCHEDULER_CONFLICT`, `INCONSISTENT` and `ACTIVATION_UNVERIFIABLE`. `RunLog` rows are completion evidence only.
- Missed-run assessment is bounded by active intervals: a missed first execution is reported even with no `RunLog`; dates before activation and dates in a deactivated interval are excluded; preview rows never count as completion.
- A live email or SMS dispatch is refused unless the activation state is `ACTIVE`; dry runs and TEST are unaffected. `getNotificationScheduleStatus` and `getMissedRunReview_` remain read-only and never replay.
- The installer-charter comment is amended only for the two authorized AuditLog evidence actions.

## 3. Financial reconciliation (Correction B)

- `classifyTrackedOperation_` classifies the whole operation as one consistency group. A group with both `PRESENT` and `NOT_APPLIED` writes is `SPLIT`, even when every record matches one of its own recorded states.
- `reconcileOperationByEvidence_` refuses a split operation; acknowledgement and an arbitrary evidence reference cannot clear it. Only a non-split, fully present `FAILED_REVIEW` may be closed with evidence.
- Every clearing path (`COMPLETE_AUDIT_PENDING`, `NOT_APPLIED`/`FAILED_NOT_APPLIED`, `FAILED_REVIEW`) first runs `operationConsistencyReport_` over the affected tabs and their relationship closure; a missing affected tab, unreadable tab or header/schema mismatch fails closed. It checks:
  - tenant→property, lease→tenant, charge→lease, charge→tenant, payment→tenant, allocation→payment/charge, hold→tenant, outstanding→tenant/lease;
  - allocation totals, charge capacity, payment/charge tenant agreement, `POSTED`/`ADJUSTMENT` rules and Tenant Rent ≤ Total Rent.
- A failed validation writes no recovery evidence and leaves the operation notification-blocking. The validation checks and any issues are recorded with the recovery/reconciliation audit row.
- Safe completion: complete the missing writes through the normal UI action (`COMPLETE_AUDIT_PENDING`, or `FAILED_REVIEW` when an earlier failure marker exists), then use the safe or evidence reconcile. On `FAILED_REVIEW`, evidence reconciliation first completes the operation's recorded missing business audits (deduplicated against existing audits) and refuses if the audit payload was not embedded, so a landed write never loses its Ledger event. Safe undo: restore the written rows to their before-state through the normal action (`NOT_APPLIED`), then mark not applied.
- A recorded `NOT_APPLIED`/`FAILED_NOT_APPLIED` class cannot override a live split state; the operation is refused until the writes converge.
- A previously acknowledged operation is reclassified, so completion or undo can still restore eligibility. Acknowledgement remains review-only. No path rewrites a business tab, fabricates a business audit or sends/replays a notification.
- Same-tab multi-row operations (for example bulk SMS authorization) use the same single-group rule; a mixed state is split and must converge before clearing.

## 4. PRE-01 onboarding template

- `docs/ONBOARDING-DATA-MAPPING.md` maps every `Rental_Information_Template_v4.xlsx` sheet/column to schema 1.3, with deterministic transformations, validation gates, required owner information, gaps and necessary template corrections.
- Recommended template corrections are limited to: fee assessment date, renewal status values, month-to-month end-date guidance, Tenant Rent requiredness, and opening-fee authorization; two optional evidence fields are listed separately.
- Initial onboarding prefers a fresh start; it preserves verified unpaid rent, verified pre-existing unpaid fees as `POSTED LATE_FEE` opening obligations, consent/opt-out flags and pause/restriction evidence. Historical `Charges`/`Payments`/`Allocations`/`FeePolicies`/`Reconciliation` are not migrated by default.
- No importer, schema or template change is made.

## 5. Local validation

| Gate | Result |
|---|---|
| Node tests | **975 pass, 0 fail** (949 accepted baseline + 26 Stage 2 regression tests) |
| Python tests | **15 pass, 0 fail** |
| Total | **990 pass, 0 fail** |
| Notification oracle | **300/300** |
| Aggregate run rows | **3/3** |
| Financial balances | **194/194** |
| Protected fixtures | **24/24 unchanged** |
| `npm run check` | **PASS** (lint, Node + Python, fixture validation, security scan) |
| Security scan | **PASS** (168 files; protected fixtures unchanged) |
| `npm audit --audit-level=high` | **0 vulnerabilities** |

Focused Stage 2 tests cover: activation evidence/idempotence/date boundary, first-execution detection, preview non-completion, pre-activation exclusion, deactivation intervals, unknown/mismatched/duplicate/malformed evidence, unreadable trigger identity, malformed evidence timestamps, overlapping intervals, trigger-inspection failure, install/removal failure and retry, removal with inconsistent evidence, reinstallation, live-dispatch blocking (email, SMS and unknown-mode guard), tenant/lease split, import split, bulk same-tab single-group behavior, completion and undo recovery, acknowledged silent completion, header/schema mismatch, relationship failure, financial-invariant failure (including an ADJUSTMENT credit not being treated as a capacity bound), suppression and no-fabricated-audit behavior.

Intentional test updates (behavior change authorized by Stage 2): the prior acknowledged-`PARTIAL` evidence test now expects refusal and exercises complete/undo recovery; the missed-run tests seed explicit activation evidence and a trigger; the duplicate-trigger install test expects a review-required result instead of silent adoption; the import audit-recovery test keeps a valid property reference so it tests the audit path rather than an unrelated orphan; the notification-status test seeds activation evidence. No test was skipped or removed.

## 6. Independent review and resolution

| Reviewer | Verdict | Resolution |
|---|---|---|
| Financial integrity | **ISSUES FOUND** — 2 major, 1 minor | All resolved: `FAILED_REVIEW` evidence reconciliation now completes the operation's recorded missing business audits (deduplicated; refuses if the payload was not embedded); acknowledged operations expose a safe reconcile control in the UI; a recorded `NOT_APPLIED` class cannot clear a live split state. Tests added. |
| Scheduler activation | **ISSUES FOUND** — 3 material, 1 minor | All resolved: missing/unreadable trigger identity now fails closed (`MISSING_TRIGGER_ID`/`UNREADABLE_TRIGGER_ID`); malformed evidence timestamps are review-required (`INVALID_EVIDENCE_TIMESTAMP`); removal re-resolves the persisted state and reports `INCONSISTENT` instead of implying a settled deactivation; `dispatch_blocked` is true for every non-`ACTIVE` state. Tests added. |
| Recovery/security | **No confirmed material defect** — 1 low-severity conditional guard gap | Resolved: an unresolved/`INVALID` channel mode no longer skips the live-dispatch guard; activation is evaluated and `ACTIVE` is required. Test added. |

The reviewers also noted no new public RPC, webhook, anonymous path, OAuth scope, dependency, provider call, Script Property or business-tab write; evidence is append-only and contains no contact PII; and the full gates passed on the reviewed snapshot.

**Residual risk (not a defect):** `operationConsistencyTabs_` does not load the `Reconciliation` tab because readiness is recomputed from live blockers at eligibility time. A stale stored readiness row is therefore not repaired by reconciliation; the effective overdue gate and data-readiness check remain the controls.

## 7. Remote CI, PR, acceptance and final commit

| Item | Value |
|---|---|
| PR | **#33** — https://github.com/gkamga/rent-lease-reminders/pull/33 → `main` (**MERGED** as `33cf10a`) |
| Implementation commit | **`0a63e96`**; final branch HEAD `f621455` |
| Pre-merge remote CI | **PASS** — `validate` run 47222136189 (55s) and run 47222162889 (41s) both succeeded on `0a63e96`; both checks succeeded on `f621455` |
| Post-merge CI | **PASS** — Foundation validation run 47226792400 succeeded on `main` at `33cf10a` |
| Post-merge local gates | **PASS** — 990 tests (975 Node + 15 Python), 300/300 notification decisions, 3/3 aggregate runs, 194/194 balances, 24/24 protected fixtures, security scan 168 files, `npm audit --audit-level=high` 0 vulnerabilities |
| Owner Stage 2 acceptance | **ACCEPTED 2026-12-03** — 11/11 DEV manual acceptance checks passed; DEV deployment **v30**; schema 1.3 unchanged |
| Accepted source baseline | **`8914423`** — annotated tag `commissioning-safety-accepted` (pushed; retargetable only by owner decision) |
| Stage 1 reference preserved | **`8c2e94a`** — annotated tag `inc-13-accepted` unchanged and immutable |

## 8. Defect resolution and remaining blockers

1. Both Stage 1 residual safety defects are **RESOLVED and ACCEPTED**:
   - **Scheduler activation boundary** — explicit `SCHEDULER_ACTIVATED`/`SCHEDULER_DEACTIVATED` evidence, fail-closed state resolution, preview non-completion and live-dispatch blocking. Resolved, reviewed, tested, merged, DEV-verified (v30, checks 3–5) and owner-accepted.
   - **Cross-record reconciliation consistency** — one operation is one consistency group, split operations are refused, and cross-record/financial-invariant validation gates every clearing path. Resolved, reviewed, tested, merged, DEV-verified (v30, check 6, with checks 7 and 10 confirming no business writes) and owner-accepted.
2. Stage 2 is the accepted baseline at `8914423` with annotated tag `commissioning-safety-accepted`. The Stage 1 tag `inc-13-accepted` remains the immutable `8c2e94a` reference and was not moved.
3. PRE-01 remains blocked on the completed landlord template and signed mapping worksheet.
4. PRE-02–PRE-10 external evidence and approvals remain open.
5. Production activation requires a separate named authorization. No deployment, trigger installation, Script Property change, provider activation or delivery is authorized by Stage 2 acceptance.

Production remains **NO-GO**.
