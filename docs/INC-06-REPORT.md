# INC-06 Implementation Report — Scheduled Reminder Decision Engine (Dry Run)

**Baseline:** accepted `main` at `893e905` (INC-00 through INC-05 technically accepted)  
**Status:** **IMPLEMENTED AND TECHNICALLY VERIFIED — DRY RUN ONLY** (2026-11-22)  
**Plan:** [`INC-06-PLAN.md`](INC-06-PLAN.md)  
**Authorization:** owner approved PD-01 through PD-17 on 2026-11-22, with amendments to PD-01, PD-07 and PD-12; independent 300-decision oracle validation and isolated DEV scheduling verification approved; implementation authorized in DRY_RUN mode only.  
**Not authorized or performed:** actual email, SMS, provider calls, production scheduling, automatic fee posting, or production deployment.

---

## 1. Outcome

INC-06 builds the deterministic, read-only decision engine that answers, for a property-local date, which upcoming-rent, overdue-rent and lease-renewal notices would be sent, to which tenant/lease and channel, with which amount and rendered message, and with which evidence — without sending anything.

The primary functional gate passed:

| Simulated run date | Workflow | Eligible tenants | Email | SMS | Total | Suppressed rows |
|---|---|---:|---:|---:|---:|---:|
| 2026-11-20 | `LEASE_RENEWAL` | 3 | 3 | 2 | 5 | 95 |
| 2026-11-25 | `UPCOMING_RENT` | 47 | 43 | 42 | 85 | 15 |
| 2026-12-06 | `OVERDUE_RENT` | 32 | 28 | 29 | 57 | 43 |

- **300/300** channel-level decisions match `test-data/csv/ExpectedNotifications.csv` on `should_send`, `reason_code`, `event_key`, `amount_snapshot_cents` and `rent_period_or_lease_end`.
- **3/3** aggregate rows match `test-data/csv/ExpectedRuns.csv`.
- `npm run check` exits 0: **398 Node tests + 15 Python tests**, ESLint, independent fixture validation and the security scan all pass.
- The fixture is read only; no `test-data/` file changed.
- Isolated DEV verification passed **63/63 read-only checks** on a temporary versioned deployment. All workbook tab row counts were unchanged before and after the previews. The temporary deployment was deleted and the DEV project content was restored from `main`.

---

## 2. Approved policy decisions

All PD-01–PD-17 were implemented with the recommended defaults except these owner amendments:

| Decision | Owner amendment | Implementation |
|---|---|---|
| PD-01 | Ordinary upcoming-rent and renewal reminders are **not** automatically suppressed by financial dispute holds. Overdue notices remain subject to the applicable holds and reconciliation gate. | Upcoming/renewal attach the covering hold ids informationally and emit `FINANCIAL_HOLD_NOT_APPLIED_TO_UPCOMING_REMINDER` / `FINANCIAL_HOLD_NOT_APPLIED_TO_RENEWAL_REMINDER`; eligibility is unchanged. Overdue keeps the INC-04 period-level gate and `TENANT_HOLD` per-candidate check. |
| PD-07 | Unreconciled payments must prevent overdue eligibility through the existing period READY requirement. Unreconciled money does not reduce rent balances. | `computeReconciliationBlockers_` remains authoritative: an unreconciled payment allocated to the period blocks the workflow as `PERIOD_REVIEW_REQUIRED`. An unallocated unreconciled payment produces a warning only and changes no amount. |
| PD-12 | A corrected lease-end date may create a new reminder event, but any repeated delivery requires owner review. | A new `LEASE_RENEWAL|<lease>|<new end>|<channel>` key is produced. If a blocking prior send exists for the same lease/channel under a different end date, the decision is `HOLD` with reason `CORRECTED_END_DATE_OWNER_REVIEW`. |

Other implemented defaults: PD-02 whole-period overdue hold block preserved; PD-03 no automatic charge generation; PD-04 `STALE_READINESS` check; PD-05 separate prior balance; PD-06 no invented zero-fee wording; PD-08 consent/contact only; PD-09 template conflict fails closed; PD-10 existing schema only; PD-11 missed dates reported only; PD-13 only `ACTIVE` renewal leases; PD-14 documented count semantics; PD-15 no baseline DEV evidence write; PD-16 per-lease fee authorization only; PD-17 POSTED charge amount with mismatch warning.

---

## 3. Delivered files

### New application modules

| File | Responsibility |
|---|---|
| `src/notifications/Calendar.gs` | Pure date-only upcoming/overdue/renewal arithmetic, month-end/leap clamps, due-workflow detection, time-zone resolution and timestamp comparison. |
| `src/notifications/Settings.gs` | Read-only Settings/Script Property normalization; refuses live-delivery, auto-post, malformed dry-run and unsafe fee-only flags. |
| `src/notifications/Templates.gs` | Fail-closed template selection, allowlisted placeholder rendering, SMS segmentation warning, recipient masking. |
| `src/notifications/Idempotency.gs` | Event keys, SendLog status classification, state machine, deterministic run ids, digest, locked reservation/finalization primitives (never called by a dry run). |
| `src/notifications/Eligibility.gs` | Deterministic per-tenant/lease/channel decision engine, reason taxonomy, readiness gate, stale-readiness check, amount breakdown, template preview. |
| `src/notifications/Dispatcher.gs` | Owner-gated preview/record/schedule RPCs, idempotent `RunLog`/`AuditLog` evidence, redaction, trigger-safe private entry point. |

### Modified application files

- `src/security/Auth.gs` — added private `requireScheduledOwner_()` (effective-user gate for a future trigger; never used by web RPCs).
- `src/services/Dashboard.gs` — latest-run `mode`, dry-run presentation, notification exceptions (`NOTIFICATION_PREVIEW_DUE`, `NOTIFICATION_MISSED`, `NOTIFICATION_TEMPLATE_MISSING`, `NOTIFICATION_TEMPLATE_CONFLICT`, `NOTIFICATION_DATA_CONFLICT`, `NOTIFICATION_PERIOD_BLOCKED`).
- `src/ui/Index.html` — Notifications page with date/type selection, preview, recorded dry run, summary cards, decision filters, masked recipients, per-decision amount breakdown/template/duplicate/hold details, workflow readiness and a permanent `DRY RUN — NO MESSAGE SENT` badge on the page and every workflow; dashboard latest-run mode display.
- `src/Code.gs`, `package.json` — version `0.0.0-inc06`.
- `eslint.config.mjs`, `tests/helpers/apps-script.mjs`, `tests/tooling.test.mjs` — new globals/files/push list.

### New tests

- `tests/notification-calendar.test.mjs` — calendar, leap/year-boundary/clamp, DST, time-zone and timestamp matrix.
- `tests/notifications.test.mjs` — 300-decision oracle, per-tenant anchors, upcoming/overdue/renewal edge cases, PD amendments, templates, idempotency/state machine, dry-run evidence, redaction, owner gating and provider absence.

### Documentation

- `docs/INC-06-PLAN.md` — approval record and implementation status.
- `docs/INC-06-REPORT.md` — this report.
- `README.md`, `docs/READINESS-CHECKLIST.md`, `docs/CONFIGURATION.md` — status, gates and Settings description.

---

## 4. Acceptance criteria evidence

| ID | Result |
|---|---|
| AC-01 / CAL-01–20 | Pass: 28/29/30/31-day months, leap February, year boundaries, end-of-month clamps, DST local dates, multiple due workflows, invalid dates, missing timezone. |
| AC-02 | Pass: APP_TIME_ZONE → Settings.timezone → script timezone; no valid zone returns `TIME_ZONE_UNAVAILABLE` and no due workflow. |
| AC-03 | Pass: upcoming 47 / 43 / 42 / 85; 15 suppressed. |
| AC-04 | Pass: overdue 32 / 28 / 29 / 57; 43 suppressed. |
| AC-05 | Pass: renewal 3 / 3 / 2 / 5; 95 suppressed. |
| AC-06 | Pass: `OPEN` → `PERIOD_NOT_READY`; stored `READY` with blockers → `PERIOD_REVIEW_REQUIRED`; stale marker → `STALE_READINESS`; zero eligible overdue sends in each case. |
| AC-07 | Pass: period/lease holds are reported with ids; PD-01 keeps upcoming/renewal unsuppressed; cleared and unrelated holds do not suppress. |
| AC-08 | Pass: unreconciled allocated money and proposed fees block overdue; unreconciled money never reduces a balance. |
| AC-09 | Pass: only POSTED, per-lease-authorized fees appear; no fee is generated or posted; `$150` is policy data, not code. |
| AC-10 | Pass: prior-period balances are separate; T-026 and the prior-debt test cannot create a false current-month claim. |
| AC-11 | Pass: email and SMS are independent; `"False"` strings are not consent. |
| AC-12 | Pass: event keys deterministic; repeated preview byte-identical; repeated dry run idempotent; forced run creates a sequence id only. |
| AC-13 | Pass: template selection fails closed; unknown/malformed placeholders rejected; no executable text. |
| AC-14 | Pass: previews are JSON-safe, owner-only and write nothing. |
| AC-15 | Pass: `RunLog`/`AuditLog` are accurate, redacted, append-only and idempotent; raw contacts never appear. |
| AC-16 | Pass: no email, SMS, provider API or trigger; delivery flags remain disabled and are re-checked from Settings. |
| AC-17 | Pass: Notifications page and dashboard integration render dry-run status, decisions, counts and exceptions; no send control. |
| AC-18 | Pass: missing/conflicting/malformed data produces explicit reason codes and fail-closed decisions. |
| AC-19 | Pass: all three RPCs reject anonymous, non-owner and effective-only identities. |
| AC-20 | Pass: existing INC-00–INC-05 tests, 194-balance oracle, fixture integrity and security scan remain green. |
| AC-21 | Pass for read-only live verification; see §5. |
| AC-22 | Pass locally: 50 tenants × 3 workflows × 2 channels in one snapshot read; JSON-safe response. |
| AC-23 | This report records files, tests, evidence, defects and gates; INC-07 was not started. |
| AC-24 | PRE-01, PRE-04, PRE-05 and D2 remain open and are not silently resolved. |
| AC-25 | PD-01–PD-17 are recorded as approved with the three amendments. |

### Reason-code and anchor checks

The fixture anchors pass locally and live: T-001 overdue `45,000` cents (40,000 rent + 5,000 fee); T-010/T-026 `PAID_CURRENT_RENT` with prior balance separate; T-018 `FEE_ONLY_DISABLED`; T-009 fee balance zero; T-007 SMS `ALREADY_SUBMITTED` while email remains eligible; T-003/T-004 `RENEWAL_CLOSED`; T-006 `NOT_RENEWAL_DATE`; T-015/T-019 email suppressed with SMS eligible; T-016/T-044 SMS suppressed with email eligible; T-048–T-050 `INACTIVE` in all workflows.

---

## 5. Isolated DEV verification

**Method:** temporary versioned deployment on the existing owner-authorized DEV project, driven with the owner bearer token and headless Chrome (`puppeteer-core`, system Chrome), calling only read-only RPCs. The approved method is recorded in the project memory and prior INC-04/INC-05 reports.

**Results (63/63 checks):**

- Anonymous `/exec` returned HTTP 302 to `accounts.google.com` (LIVE-01).
- `/exec` with the owner token returned 200; health reported `0.0.0-inc06`, `DEV`, dry run, live send/email/SMS disabled (LIVE-02).
- Preview 2026-11-20: 3 / 3 / 2 / 5 (LIVE-03).
- Preview 2026-11-25: 47 / 43 / 42 / 85 (LIVE-04).
- Preview 2026-12-06: 32 / 28 / 29 / 57 (LIVE-05).
- All per-tenant anchors above passed (LIVE-06).
- `getNotificationScheduleStatus('2026-12-06')` reported `OVERDUE_RENT` due, `NOT_RECORDED` dry-run evidence, two missed fixture dates (upcoming 2026-11-25 and renewal 2026-11-30, neither with a recorded run) and `scheduler_configured: false`.
- `getDashboard('2026-12')` reported stored/effective `READY` and the notification exception surface.
- `exportAllData` row counts for every tab were identical before and after all previews: **no write occurred**.
- Source scan: no `MailApp`, `GmailApp`, `UrlFetchApp` or `ScriptApp`; no trigger installed (LIVE-09).
- **Cleanup:** the temporary deployment was deleted through the Apps Script API; `list-deployments` shows only the pre-existing HEAD and versions 9 and 10; `projects.getContent` shows 17 files and no notification modules, confirming DEV content was restored from `main`.

**Not performed live:** LIVE-07/LIVE-08 (record a dry run and repeat it). PD-15 forbids writing evidence to the baseline DEV workbook and no disposable workbook was prepared for this run. The write path is covered locally against a mock workbook: one `RunLog`/`AuditLog` row, `sent_count = 0`, no `SendLog` or financial write, idempotent repeat, forced `-R2`, `DRY_RUN_NO_WORKFLOW`, `DRY_RUN_FAILED`, and redaction. Recording on a disposable synthetic workbook remains a gate if the owner wants that live evidence before INC-07.

**Residual cleanup:** creating versioned deployments created immutable project versions 15 and 16 (`INC-06 read-only verification`). Apps Script does not expose per-version deletion through the API. They contain no data, no deployment points to them, and no workbook/ledger row was changed. Removing them, if desired, is an owner-UI project-history action. The DEV workbook and all pre-existing deployments are unchanged.

**Evidence:** sanitized JSON was written outside Git (`/tmp/inc06-live-evidence-final/inc06-live.json`) and contains counts, reason codes and check results only — no token, `/exec` URL, project/workbook id, raw email or raw phone. A first run on version 15 preceded the final schedule-status evidence-count refinement; the final run on version 16 is authoritative and reproduced the same 63/63 checks and all preview counts. A post-live UI detail/redaction refinement (per-decision breakdown/template/hold details and free-text force-reason redaction) changes no RPC decision, amount or eligibility rule and is covered by the local test suite.

---

## 6. Safety and configuration

- No `MailApp`, `GmailApp`, `UrlFetchApp`, Twilio or `ScriptApp` reference exists in application source.
- No trigger is installed; `dailyDispatcher_()` is defined but dormant.
- The trigger-safe entry point is deliberately **private** (trailing underscore) so it is not exposed through `google.script.run`. This is a small deviation from the plan's `dailyDispatcher()` name; it preserves the foundation invariant that every public endpoint uses the strict active-and-effective owner gate. A future installer must reference the private global after INC-07 confirms trigger support, or promote it only after a separate security review.
- `LIVE_SEND_ENABLED`, `EMAIL_ENABLED`, `SMS_ENABLED` and `FEE_AUTO_POST_ENABLED` must be absent or exactly `false` in both Script Properties and Settings. A true/malformed value refuses the run.
- `DRY_RUN_DEFAULT` must be absent or `true`; `REQUIRE_RECONCILIATION_READY` must be absent or `true`; `OVERDUE_FEE_ONLY_ENABLED` must be absent or `false`.
- Dry-run evidence writes `RunLog` and `AuditLog` only. No `SendLog`, `Charges`, `Payments`, `Allocations`, `Reconciliation`, `Holds` or `Templates` row is written.
- `AuditLog` evidence contains masked recipients only; free-text force reasons are contact-redacted, and a compact digest/key summary is stored if a cell would exceed the safe size.

---

## 7. Defects, deviations and observations

| ID | Item | Status |
|---|---|---|
| I6-01 | The plan named the trigger entry point `dailyDispatcher()`. Implemented as `dailyDispatcher_()` to keep it off the web RPC surface and preserve the public-endpoint owner-gate invariant. | Accepted deviation, documented in the plan §4.3. |
| I6-02 | Live recording (LIVE-07/08) was not performed against the baseline DEV workbook under PD-15. | Open verification item; local mock-workbook tests cover the write path. |
| I6-03 | Immutable Apps Script versions 15 and 16 remain after the temporary deployments were deleted. | Owner-UI cleanup only; no deployment points to them and no data is stored. |
| I6-04 | The fixture's dashboard shows `NOTIFICATION_MISSED` because no dry-run evidence is recorded for historical schedule dates. | Intended behavior; it proves the exception surface and never backfills or sends. |
| I6-05 | The `ExpectedRuns` suppression count includes every non-send channel row (inactive, channel, balance and duplicate reasons). | Implemented consistently with the oracle; documented in the report. |

No functional defect remains in INC-06 behavior; no fixture, balance oracle or prior-increment assertion was changed. Test files were extended only by adding the notification source files to the dashboard runtime and appending new UI/notification cases.

---

## 8. Outstanding gates

| Gate | Status after INC-06 |
|---|---|
| PRE-01 — actual source workbook sample | **Open:** synthetic data only. |
| PRE-02 — actual roster | **Open:** fictional tenants only. |
| PRE-03 — signed lease terms | **Open:** synthetic terms only. |
| PRE-04 — fee policy/legal authorization | **Partially open:** $150 amount/timing confirmed; per-lease authorization and legal review still open. INC-06 previews only POSTED, authorized fees and never posts. |
| PRE-05 — reconciliation procedure | **Implemented; formal sign-off pending.** INC-06 honors the existing READY gate. |
| PRE-06 — sender identity/reply details | **Open:** no send path. |
| PRE-07 — Twilio/consent | **Open:** no SMS path. |
| PRE-08 — timezone/sending window | **Open:** dry-run uses the property-local date; live scheduling still needs approval. |
| PRE-09 — template approval/test destinations/retry policy | **Open:** test-only templates; no send or retry. |
| PRE-10 — backup folder | **Implementation present; folder not configured.** |
| D2 — no $150 policy in DEV | **Open** from INC-04; INC-06 does not create one or post fees. |
| PD-15 — disposable workbook evidence write | **Open for live evidence;** local evidence path verified. |

**Stop point:** INC-07 (email adapter) has not been started. No production deployment, live send, trigger or fee posting exists.
