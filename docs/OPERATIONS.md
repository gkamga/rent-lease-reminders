# Operator procedures

**Audience:** the landlord/owner operating this application. **Status:** INC-13 procedures. Delivery remains `DISABLED`; no procedure here authorizes a live send, trigger installation, deployment, scope change or automatic fee posting.

The application is owner-only. Every action below is performed while signed in as `ADMIN_EMAIL` in the correct DEV or PROD project. Use the existing pages (Dashboard, Tenants & Properties, Outstanding Rent, Reminders, Ledger, Notifications, Settings); there is no separate management console.

## 1. Tenant onboarding and monthly operations

1. **Property and tenant.** Create/edit the property and tenant on **Tenants & Properties**. The tenant must reference an active property.
2. **Lease amounts.** On the lease (or through the tenant's rent entry), record **Total Rent**, **Tenant Rent** and the single **Late Fee Amount**:
   - Tenant Rent must not exceed Total Rent.
   - Tenant Rent `0` means a fully subsidized tenant: no upcoming payment demand.
   - Late Fee Amount `0` means no late fee applies. There is no policy fallback.
3. **Contact and consent.** Email requires a valid address and `email_allowed`. SMS requires a valid E.164 number, recorded consent through the SMS authorization control, and no opt-out.
4. **Reminder pause** (optional). Open the tenant detail view → **Pause reminders**. A reason is required; a resume date is optional (empty = indefinite). A pause suppresses email and SMS for all three workflows. Consent, opt-out and financial holds are unchanged. Use **Resume reminders** to resume early.
5. **Monthly outstanding rent.** On **Outstanding Rent**, enter each tenant's unpaid rent for the month (excluding late fees). `$0` records paid in full. A missing entry is not a payment and produces no overdue reminder.
6. **Review.** On **Dashboard → Needs attention**, resolve outstanding balances, proposed fees, holds and any unresolved operation. On **Settings → Data readiness**, run the read-only check and resolve high-severity findings.
7. **Preview.** On **Reminders**, preview the scheduled notice and use **Record preview evidence** when an auditable preview is wanted. Previewing writes nothing except the optional recorded run/audit evidence.

## 2. Scheduler monitoring and missed-run review

- **Health.** The Reminders page and `getSchedulerHealth` report whether the daily scheduler is installed and classify recorded runs as completed, failed, partial, unknown, running or intentionally disabled. A partial/unknown/running run needs owner attention.
- **Missed runs.** The Reminders page scans a bounded window (31 days) for scheduled dates without run evidence. The assessment starts at the earliest recorded scheduled (non-preview) run; earlier dates, and the whole assessment when no scheduled run has ever been recorded, are not reported. A recorded preview (dry run) never counts as scheduled completion. Entries are marked `intentionally_disabled` when delivery is disabled (informational, excluded from the actionable assessment) and `review_required` when a live channel is configured. **Known limitation (Stage 1 commissioning, 2026-12-03):** because the boundary is inferred from run evidence, a missed **first** scheduled execution cannot be detected until some scheduled run is recorded. The proposed explicit activation boundary is recorded in `docs/PRODUCTION-COMMISSIONING.md` §5.1 and is not implemented.
- **Review without replay.** Select **Review latest missed run**. It recomputes current eligibility from current financial data, pauses, consent, lease eligibility and prior submission evidence. It is read-only: it never sends, retries or replays. If a send is still appropriate, use the ordinary preview/dispatch path; the duplicate guard prevents a repeat of an already submitted event.
- **No automatic retry.** `UNKNOWN_REVIEW` delivery outcomes require an explicit owner decision; the scheduler never retries them.

## 3. Backup, verification, reconciliation and rollback

### Backup verification (executable, owner-operated)

1. On the owner dashboard (or through the Apps Script editor from the owner account), run `createBackup` (RPC). It creates a private backup workbook and appends a `BACKUP_CREATED` audit row. If the audit row cannot be written, the response sets `audit_recorded:false` and includes `audit_warning`.
2. Run `verifyBackup('<backupFileId>')`. It checks that every expected tab is present and readable and appends `BACKUP_VERIFIED` or `BACKUP_FAILED`.
3. If a backup exists without a `BACKUP_CREATED` row, run `recordBackupAudit('<backupFileId>', {reason:'...'})`. It verifies the file and records the missing evidence exactly once.
4. Record the backup name, time and tab/row counts in the private operating log. Do not export workbooks or credentials into the repository.

### Restore and rollback

- Restore is an owner-gated, explicitly confirmed action: `restoreBackup('<backupFileId>', {confirmation:'RESTORE BACKUP'})`.
- A restore **never** replaces `AuditLog`, `SendLog` or `RunLog`; that evidence (including duplicate-prevention history) is preserved. `Unpaid Rent` is skipped as protected legacy data.
- Current business rows newer than the backup are kept (by row timestamp), and rows created after the backup are retained. A backup-only row is restored. The restore appends `BACKUP_RESTORED` or `BACKUP_RESTORE_FAILED`.
- Rollback of a code change is a deployment-version change, not a workbook restore. Re-deploy the version that was actually serving the environment before the change (read it from `list-deployments`; do not hardcode it) and re-check health, delivery modes and counts. Do not use `initializeTabs()` to "reset" a workbook.
- **Schema 1.3 and rollback.** The INC-13 `Tenants` pause columns sit before `updated_at`, and the application writes rows in canonical schema order. A pre-1.3 build must not write a migrated `Tenants` tab. Prefer a forward-fix; otherwise restore the pre-migration backup or remove the three `reminders_paused*` columns from the header and every row before redeploying. Keep delivery `DISABLED` and suspend tenant/lease mutations until a save round-trip and `verifyTabs()` are clean. See `docs/INC-13-REPORT.md` §3.

### Reconciliation

- The Ledger recovery banner lists unresolved operations. Safe outcomes can be completed automatically: a present business change with a missing audit uses the safe reconcile, and a no-op uses **Mark not applied**.
- **Acknowledgement is review only.** It does not restore notification eligibility.
- **Evidence reconciliation.** `reconcileOperationByEvidence('<OP-#####>', {confirmed:true, evidence_ref:'...', reason:'...'})` restores eligibility only when every affected record is verifiable (it matches its before- or after-state). A `CONFLICT` (a record matches neither) or `UNREADABLE` operation is refused — repair or complete the affected record first. A business change whose audit is missing must use the safe reconcile, not evidence. The Ledger records the verified per-write states with the evidence. **Known limitation (Stage 1 commissioning, 2026-12-03):** a mixed multi-record `PARTIAL` can currently be cleared with evidence even though the affected records may not agree with each other (for example a tenant save whose lease rent write did not land, or an import that replaced one tab but not another). The proposed cross-record consistency gate is recorded in `docs/PRODUCTION-COMMISSIONING.md` §5.2 and is not implemented.
- Notifications for the affected tenant(s) remain suppressed until a trustworthy outcome is recorded; if the affected scope cannot be identified, the whole run fails closed.

## 4. Emergency delivery disablement

1. **Email:** set `EMAIL_KILL_SWITCH=true` in Script Properties. The next run records `BLOCKED_KILL_SWITCH`, submits nothing (including owner alerts) and shows a persistent banner. No redeploy is needed.
2. **SMS:** `SMS_KILL_SWITCH` defaults ON. Set/keep it `true` to stop SMS. `SMS_SEND_MODE=DISABLED` also stops SMS without a kill-switch change.
3. **Both channels:** set `EMAIL_SEND_MODE=DISABLED` and `SMS_SEND_MODE=DISABLED`, and confirm the mode matrices are consistent (`*_ENABLED=false`, `*_LIVE_SEND_ENABLED=false`, `*_DRY_RUN_DEFAULT=true`).
4. **Trigger:** the owner may remove only the application's own trigger with the private, owner-gated scheduler removal action. Deployment or a page load never installs or removes a trigger.
5. Confirm on the health/Reminders view that delivery modes are disabled and no trigger is installed. Do not delete financial history or the audit evidence.

## 5. Controlled production activation (separate authorization required)

Nothing in INC-13 authorizes activation. A production activation is a new, explicit owner authorization that must complete, in order:

1. **Environment proof.** PROD project and private PROD workbook are distinct from DEV; `APP_ENV=PROD`; `SHEET_ID`/container binding resolves to the PROD workbook; owner-only access and execution.
2. **Data proof.** Settings → Data readiness is clean (no high-severity issues): Tenant Rent verified per lease, Late Fee Amount verified, relationships valid, no unresolved operations. PRE-01 source mapping is complete.
3. **External approvals.** The prerequisites below carry evidence. Missing evidence keeps the channel `DISABLED`.
4. **Delivery gate.** The exact mode/flag matrix for the channel is configured, the kill switch is operable, the send window and caps are set, and a small pilot is selected.
5. **Review.** Install the scheduler only after the above, under a separate explicitly authorized action. Monitor the first run, the Notifications history and the Ledger.

## 6. External prerequisites (evidence required; pending unless shown)

| Prerequisite | Applies to | Status | Evidence required before activation |
|---|---|---|---|
| Sending account and daily quota decision | Email | **Pending** | Approved account/capacity, including the PD-34 quota decision |
| Sender display name and reply-to | Email | **Pending** (only the one 2026-11-23 TEST message was approved) | Owner approval for the production sender/reply-to |
| Approved production templates and copy | Email + SMS | **Pending** | Owner-approved copy per notice type/channel and an active template |
| Test destinations and retry/escalation policy | Email + SMS | **Pending** | Approved LIVE destination policy and escalation/retry policy |
| Twilio account and API credentials | SMS | **Pending** | Non-empty `TWILIO_*` properties in PROD (never committed) |
| Twilio Messaging Service / approved sender | SMS | **Pending** | Approved Messaging Service SID or sender |
| A2P/10DLC brand and campaign registration | SMS | **Pending** | Registration approval reference and date |
| Provider funding / verified balance | SMS | **Pending** | Fresh `SMS_ACCOUNT_BALANCE_USD` at or above `SMS_MIN_BALANCE_USD` |
| Tenant consent/enrollment attestation | SMS | **Pending** | Per-tenant affirmative consent recorded through the authorizing control |
| Approved property time zone and sending window | Email + SMS | **Pending** | Owner-confirmed time zone and window |
| OAuth scopes | Both | **No change** | `script.send_mail` and `script.scriptapp` only; **no URL Fetch/SMS transport scope** and no Gmail scope. Adding a scope requires separate owner consent |
| Restricted backup folder | Backup | **Pending** | `BACKUP_FOLDER_ID` configured in Script Properties |

No external call, provider activation, scope change or production workbook access is performed by these procedures.
