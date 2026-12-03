/**
 * INC-07 email orchestration.
 *
 * The dispatcher owns the run marker, stale-attempt recovery, pre-send guard,
 * the per-event reservation/submission/finalization loop, owner alerts and run
 * evidence. No provider call ever holds the script lock; every submission is
 * separated from locked Sheet writes by EmailAdapter.
 *
 * This module does not define a public RPC. Email sends are reachable only from
 * the scheduled trigger (LIVE) and the explicit owner TEST/retry/resolve RPCs.
 */

function applyEmailGate_(gateName) {
  return gateName === 'SCHEDULED' ? requireScheduledOwner_() : requireOwner_();
}

function readEmailScriptProperties_() {
  try {
    return PropertiesService.getScriptProperties().getProperties() || {};
  } catch (_e) {
    return {};
  }
}

function emailNowDate_(options) {
  if (options && isEmailDateLike_(options.now)) {
    return new Date(options.now.getTime());
  }
  if (options && typeof options.now === 'number' && isFinite(options.now)) {
    return new Date(options.now);
  }
  return new Date();
}

function emailClock_(options) {
  if (options && typeof options.clock === 'function') { return options.clock; }
  if (options && typeof options.now === 'number' && isFinite(options.now)) {
    return function () { return options.now; };
  }
  return function () { return Date.now(); };
}

function emailDispatchResult_(status, reasonCode, extra) {
  var result = {
    success: status === 'COMPLETE',
    mode: EMAIL_MODE_LIVE_,
    status: status,
    reasonCode: reasonCode || '',
    run_ids: [],
    counts: {
      planned: 0, accepted: 0, failed: 0, unknown: 0,
      held: 0, suppressed: 0, attempted: 0,
    },
    exceptions: [],
    accepted_keys: [],
    failed_keys: [],
    unknown_keys: [],
    stopped_reason: '',
    run_date: '',
  };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) { result[key] = extra[key]; }
  }
  return result;
}

/**
 * Create RUNNING rows for every due workflow, or refuse when another run owns
 * the same date. A stale RUNNING row is interrupted, not silently reused.
 */
function beginEmailRunUnderLock_(runDate, dueTypes, mode, nowIso, options) {
  options = options || {};
  var types = (dueTypes && dueTypes.length > 0) ? dueTypes.slice() : ['NONE'];
  return withLock_(function () {
    recordExpiredPauseResumptionsUnderLock_(runDate);
    var runRows = getRows_('RunLog') || [];
    var nowMs = timestampToEpochMs_(nowIso);
    var threshold = options.staleAttemptMs || EMAIL_STALE_ATTEMPT_MS_;
    var runIds = {};
    var newRows = [];
    var auditEntries = [];

    for (var i = 0; i < types.length; i++) {
      var type = types[i];
      var baseId = buildEmailRunId_(runDate, type, mode, 1);
      var existing = existingRunRow_(runRows, baseId);
      var runId = baseId;
      if (existing) {
        var status = String(existing.status || '').toUpperCase();
        if (status === 'RUNNING') {
          var startedMs = timestampToEpochMs_(existing.started_at);
          var age = isFinite(startedMs) ? nowMs - startedMs : Infinity;
          if (isFinite(age) && age <= threshold) {
            return {
              proceed: false, reasonCode: 'RUN_IN_PROGRESS', runIds: {},
              detail: 'A fresh email run already owns this date.',
            };
          }
          existing.status = 'INTERRUPTED';
          existing.ended_at = nowIso;
          existing.error_summary = 'INTERRUPTED_STALE_RUN';
          updateRowByKey_('RunLog', 'run_id', String(existing.run_id), existing);
          auditEntries.push(buildAuditEntry_(
            'EMAIL_RUN_INTERRUPTED', 'EMAIL_RUN', String(existing.run_id), null,
            JSON.stringify({ status: 'INTERRUPTED', reason: 'STALE_RUNNING' }),
            'Stale RUNNING row interrupted before a new run'
          ));
        } else if (status === 'COMPLETE') {
          return {
            proceed: false, reasonCode: 'ALREADY_COMPLETE', runIds: {},
            detail: 'The email run for this date already completed.',
          };
        }
      }
      if (existingRunRow_(runRows, runId)) {
        runId = buildEmailRunId_(runDate, type, mode,
          nextEmailRunSequence_(runRows, runDate, type, mode));
      }
      var row = {
        run_id: runId,
        job_name: type,
        scheduled_for: runDate,
        started_at: nowIso,
        ended_at: '',
        status: 'RUNNING',
        eligible_count: 0,
        sent_count: 0,
        held_count: 0,
        failed_count: 0,
        error_summary: '',
      };
      newRows.push(row);
      runRows.push(row);
      runIds[type] = runId;
    }

    if (newRows.length > 0) {
      appendRows_('RunLog', newRows);
      appendAuditEntriesUnderLock_(auditEntries);
    }
    return {
      proceed: true, reasonCode: '', runIds: runIds,
      dueTypes: types,
      startedAt: nowIso,
      runRows: newRows,
    };
  });
}

/** Recover crashed attempts before planning. Never sends anything. */
function sweepStaleEmailAttemptsUnderLock_(nowMs, options) {
  options = options || {};
  var threshold = options.staleAttemptMs || EMAIL_STALE_ATTEMPT_MS_;
  return withLock_(function () {
    var swept = [];
    var sendRows = getRows_('SendLog') || [];
    var auditEntries = [];
    for (var i = 0; i < sendRows.length; i++) {
      var row = sendRows[i];
      var classified = classifyStaleEmailAttempt_(row, nowMs, threshold);
      if (!classified.stale) { continue; }
      var before = redactSendLogRowForEvidence_(row);
      row.status = classified.targetStatus;
      row.error_code = classified.reasonCode;
      row.updated_at = new Date(nowMs).toISOString();
      updateRowByKey_('SendLog', 'event_key', String(row.event_key), row);
      swept.push({ event_key: String(row.event_key), from: classified.status, to: classified.targetStatus });
      auditEntries.push(buildAuditEntry_(
        'EMAIL_STALE_RESERVATION_SWEPT', 'SEND_EVENT', String(row.event_key),
        JSON.stringify(before), JSON.stringify(redactSendLogRowForEvidence_(row)),
        'Stale ' + classified.status + ' classified as ' + classified.targetStatus
      ));
    }

    var runRows = getRows_('RunLog') || [];
    for (var r = 0; r < runRows.length; r++) {
      var run = runRows[r];
      if (String(run.status || '').toUpperCase() !== 'RUNNING') { continue; }
      var startedMs = timestampToEpochMs_(run.started_at);
      var age = isFinite(startedMs) ? nowMs - startedMs : Infinity;
      if (isFinite(age) && age <= threshold) { continue; }
      var runBefore = JSON.stringify({ run_id: run.run_id, status: run.status, started_at: run.started_at });
      run.status = 'INTERRUPTED';
      run.ended_at = new Date(nowMs).toISOString();
      run.error_summary = 'INTERRUPTED_STALE_RUN';
      updateRowByKey_('RunLog', 'run_id', String(run.run_id), run);
      swept.push({ run_id: String(run.run_id), from: 'RUNNING', to: 'INTERRUPTED' });
      auditEntries.push(buildAuditEntry_(
        'EMAIL_RUN_INTERRUPTED', 'EMAIL_RUN', String(run.run_id), runBefore,
        JSON.stringify({ run_id: run.run_id, status: 'INTERRUPTED' }),
        'Stale RUNNING row interrupted during recovery sweep'
      ));
    }

    if (auditEntries.length > 0) { appendAuditEntriesUnderLock_(auditEntries); }
    return { swept: swept };
  });
}

function emailDecisionForEventKey_(preview, noticeType, eventKey) {
  var workflow = preview && preview.workflows ? preview.workflows[noticeType] : null;
  if (!workflow || !workflow.decisions) { return null; }
  for (var i = 0; i < workflow.decisions.length; i++) {
    if (String(workflow.decisions[i].event_key) === String(eventKey)) {
      return workflow.decisions[i];
    }
  }
  return null;
}

function activeEmailHoldReason_(holds, tenantId, rentPeriod, leaseId) {
  for (var i = 0; i < (holds || []).length; i++) {
    var hold = holds[i];
    if (String(hold.tenant_id || '') !== String(tenantId || '')) { continue; }
    if (!notificationBool_(hold.active)) { continue; }
    var scope = String(hold.rent_period_or_lease_id || '');
    if (scope === String(rentPeriod || '') || scope === String(leaseId || '')) {
      return 'TENANT_HOLD';
    }
  }
  return '';
}

/**
 * Revalidate one event from a fresh snapshot immediately before reservation.
 * On any mismatch the event is blocked, no SendLog row is written and the run
 * continues. This is an additional safety check, not a change to READY rules.
 */
function validateEmailEventBeforeSend_(item, config, guardData, guardPreview, nowMs, guardAtMs) {
  var flags = readEmailSafetyFlags_();
  if (flags.killSwitch) { return { ok: false, reasonCode: 'EMAIL_KILL_SWITCH' }; }
  if (flags.killSwitchInvalid) { return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID' }; }
  if (flags.mode !== config.mode) { return { ok: false, reasonCode: 'EMAIL_MODE_CHANGED' }; }
  if (emailSnapshotStale_(guardAtMs, nowMs, config.snapshotFreshnessMs)) {
    return { ok: false, reasonCode: 'SNAPSHOT_STALE' };
  }

  var tenants = emailTenantsById_((guardData && guardData.Tenants) || []);
  var tenant = tenants[String(item.tenant_id)];
  if (!tenant || !notificationBool_(tenant.active) || !notificationBool_(tenant.email_allowed)) {
    return { ok: false, reasonCode: 'EMAIL_UNAVAILABLE_OR_DISABLED' };
  }
  // INC-13: a pause or an unresolved operation recorded after the preview must
  // block the submission even when the earlier decision was eligible.
  var guardRunDate = guardPreview && guardPreview.run_date ? guardPreview.run_date : '';
  if (tenantReminderPauseState_(tenant, guardRunDate).paused) {
    return { ok: false, reasonCode: 'TENANT_REMINDERS_PAUSED' };
  }
  var operationSuppression = operationScopeSuppression_({
    operationScope: computeUnresolvedOperationScope_(
      (guardData && guardData.AuditLog) || [], guardData || {}
    ),
    leasesByTenant: leasesByTenant_((guardData && guardData.Leases) || []),
  }, tenant);
  if (operationSuppression) {
    return { ok: false, reasonCode: operationSuppression.reasonCode };
  }
  var parsed = parseStrictEmailAddress_(tenant.email);
  if (!parsed.ok) { return { ok: false, reasonCode: 'EMAIL_INVALID_CONTACT' }; }
  if (parsed.normalized !== item.recipient_normalized &&
      !(config.mode === EMAIL_MODE_TEST_ && config.testRecipients.length > 0)) {
    return { ok: false, reasonCode: 'EMAIL_RECIPIENT_CHANGED' };
  }

  var templates = (guardData && guardData.Templates) || [];
  var templateSelection = selectEmailTemplateForMode_(templates, item.notice_type, config.mode);
  if (!templateSelection.ok) {
    return { ok: false, reasonCode: templateSelection.reasonCode };
  }
  if (String(templateSelection.template.template_id || '') !== String(item.template_id || '')) {
    return { ok: false, reasonCode: 'EMAIL_TEMPLATE_CHANGED' };
  }

  var prior = classifyEventKeySendLog_((guardData && guardData.SendLog) || [], item.event_key);
  if (prior.found) {
    return { ok: false, reasonCode: prior.reasonCode || 'ALREADY_SUBMITTED' };
  }

  var decision = emailDecisionForEventKey_(guardPreview, item.notice_type, item.event_key);
  if (!decision || decision.decision !== 'SEND_IN_DRY_RUN') {
    return { ok: false, reasonCode: decision ? decision.reason_code : 'EMAIL_EVENT_NO_LONGER_ELIGIBLE' };
  }
  if ((parseInt(decision.amount_snapshot_cents, 10) || 0) !== (parseInt(item.amount_cents, 10) || 0)) {
    return { ok: false, reasonCode: 'EMAIL_AMOUNT_CHANGED' };
  }
  if (normalizeEmailForComparison_(decision.recipient) !==
      normalizeEmailForComparison_(config.mode === EMAIL_MODE_TEST_ ? item.original_recipient_masked : item.recipient_raw)) {
    // The original recipient must still be the same tenant address even when a
    // TEST envelope redirects the actual delivery.
    if (config.mode !== EMAIL_MODE_TEST_) {
      return { ok: false, reasonCode: 'EMAIL_RECIPIENT_CHANGED' };
    }
  }

  if (item.notice_type === 'OVERDUE_RENT') {
    // Simplified MVP 1.2: the overdue amount is the landlord-entered
    // snapshot, not the reconciliation ledger. The fresh guardPreview above
    // re-assessed the snapshot (missing/stale/invalid/paid/fee) and the amount
    // equality check above rejects a changed amount. Only the tenant hold is
    // re-checked here.
    var holdReason = activeEmailHoldReason_((guardData && guardData.Holds) || [],
      item.tenant_id, item.rent_period, item.lease_id);
    if (holdReason) { return { ok: false, reasonCode: holdReason }; }
  }

  return { ok: true, reasonCode: '' };
}

function emailReservationPayload_(item, runId, actor) {
  return {
    event_key: item.event_key,
    run_id: runId,
    notice_type: item.notice_type,
    tenant_id: item.tenant_id,
    lease_id: item.lease_id,
    rent_period: item.rent_period,
    channel: 'EMAIL',
    recipient_masked: item.recipient_masked,
    amount_snapshot_cents: item.amount_cents,
    template_version: item.template_version,
    actor: actor,
  };
}

function emailRunIdForItem_(marker, item) {
  if (marker && marker.runIds) {
    if (marker.runIds[item.notice_type]) { return marker.runIds[item.notice_type]; }
    if (marker.runIds.NONE) { return marker.runIds.NONE; }
  }
  return '';
}

function emailAuditBlockedAtSend_(item, reasonCode) {
  try {
    withLock_(function () {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        'EMAIL_EVENT_BLOCKED_AT_SEND', 'SEND_EVENT', item.event_key, null,
        JSON.stringify({
          reason_code: reasonCode,
          recipient_masked: item.recipient_masked,
          amount_snapshot_cents: item.amount_cents,
          template_id: item.template_id,
          template_version: item.template_version,
          payload_digest: item.payload_digest,
        }),
        'Pre-send guard blocked the event; no SendLog row written'
      )]);
    });
  } catch (_auditError) {
    // Evidence is best effort; the run must still continue safely.
  }
}

/**
 * Execute a LIVE plan. One submission attempt per event, no retry loop.
 */
function executeEmailPlan_(plan, config, marker, options) {
  options = options || {};
  var clock = emailClock_(options);
  var runStartMs = isFinite(options.runStartMs) ? options.runStartMs : clock();
  var guardAtMs = isFinite(options.guardAtMs) ? options.guardAtMs : runStartMs;
  var adapter = typeof options.adapter === 'function' ? options.adapter : submitEmail_;
  var guardData = options.guardData || null;
  var guardPreview = options.guardPreview || null;
  var actor = options.actor || 'scheduled';

  var counts = {
    planned: plan.recipients, accepted: 0, failed: 0, unknown: 0,
    held: plan.held.length, suppressed: plan.suppressed.length, attempted: 0,
  };
  var exceptions = [];
  var acceptedKeys = [];
  var failedKeys = [];
  var unknownKeys = [];
  var stoppedReason = '';
  var quotaRemaining = null;

  for (var i = 0; i < plan.items.length; i++) {
    var item = plan.items[i];

    var flags = readEmailSafetyFlags_();
    if (flags.killSwitch) { stoppedReason = 'BLOCKED_KILL_SWITCH'; break; }
    if (flags.killSwitchInvalid) { stoppedReason = 'EMAIL_CONFIG_INVALID'; break; }
    if (flags.mode !== config.mode) { stoppedReason = 'EMAIL_MODE_CHANGED'; break; }

    var nowMs = clock();
    if (emailTimeBudgetExhausted_(runStartMs, nowMs, config.timeBudgetMs)) {
      stoppedReason = 'TIME_BUDGET_EXHAUSTED';
      break;
    }
    if (emailSnapshotStale_(guardAtMs, nowMs, config.snapshotFreshnessMs)) {
      stoppedReason = 'SNAPSHOT_STALE';
      break;
    }

    if (counts.attempted % 10 === 0) {
      var quota = readRemainingDailyQuota_();
      if (!quota.ok) { stoppedReason = 'EMAIL_QUOTA_UNAVAILABLE'; break; }
      quotaRemaining = quota.remaining;
      if (quota.remaining < config.quotaReserve + 1) {
        stoppedReason = 'QUOTA_EXHAUSTED';
        break;
      }
    }

    var guard = validateEmailEventBeforeSend_(item, config, guardData, guardPreview, nowMs, guardAtMs);
    if (!guard.ok) {
      emailAuditBlockedAtSend_(item, guard.reasonCode);
      counts.held++;
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: guard.reasonCode, status: 'BLOCKED_AT_SEND',
      });
      continue;
    }

    var reservation;
    try {
      reservation = reserveNotificationEventInternal_(
        emailReservationPayload_(item, emailRunIdForItem_(marker, item), actor)
      );
    } catch (_reserveError) {
      // The reservation lock/Sheet write failed before any provider call.
      stoppedReason = 'ABORTED_LOCK_TIMEOUT';
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: 'ABORTED_LOCK_TIMEOUT', status: 'ABORTED',
      });
      break;
    }
    if (!reservation.success) {
      var reserveReason = reservation.reasonCode || (reservation.errors || ['RESERVATION_FAILED'])[0];
      counts.held++;
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: reserveReason, status: 'RESERVATION_REFUSED',
      });
      continue;
    }

    var begun;
    try {
      begun = beginNotificationSubmissionInternal_(item.event_key);
    } catch (_beginError) {
      // The row stays RESERVED; the next recovery sweep closes it out.
      stoppedReason = 'ABORTED_LOCK_TIMEOUT';
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: 'ABORTED_LOCK_TIMEOUT', status: 'ABORTED',
      });
      break;
    }
    if (!begun.success) {
      // A reservation exists but submission never began. Record it as failed so
      // the owner can review; no provider call happened.
      applySendLogOwnerTransition_(item.event_key, 'RESERVED', 'FAILED',
        'EMAIL_EVENT_SUBMIT_TRANSITION_FAILED', 'Submission transition refused', 'SUBMIT_TRANSITION_FAILED');
      counts.failed++;
      failedKeys.push(item.event_key);
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: 'SUBMIT_TRANSITION_FAILED', status: 'FAILED',
      });
      continue;
    }

    // Final safety recheck immediately before the provider call. A kill switch
    // or mode change between reservation and submission aborts without sending.
    var submitFlags = readEmailSafetyFlags_();
    if (submitFlags.killSwitch || submitFlags.killSwitchInvalid || submitFlags.mode !== config.mode) {
      var abortCode = submitFlags.killSwitch ? 'BLOCKED_KILL_SWITCH' : 'EMAIL_MODE_CHANGED';
      try {
        finalizeNotificationEventInternal_(item.event_key, 'FAILED', '', abortCode);
      } catch (_abortError) {
        // The row stays SUBMITTING; the next sweep classifies it for review.
      }
      counts.failed++;
      failedKeys.push(item.event_key);
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: abortCode, status: 'FAILED',
      });
      stoppedReason = abortCode;
      break;
    }

    counts.attempted++;
    var submissionError = null;
    try {
      adapter({
        to: item.recipient_raw,
        subject: item.subject,
        body: item.body,
        name: config.senderName,
        replyTo: config.replyTo,
      });
    } catch (error) {
      submissionError = error;
    }

    if (!submissionError) {
      var finalized;
      try {
        finalized = finalizeNotificationEventInternal_(item.event_key, 'ACCEPTED', '', '');
      } catch (_finalizeError) {
        finalized = { success: false };
      }
      if (!finalized.success) {
        counts.unknown++;
        unknownKeys.push(item.event_key);
        exceptions.push({
          event_key: item.event_key, notice_type: item.notice_type,
          reason_code: 'FINALIZE_ACCEPTED_REFUSED', status: 'UNKNOWN_REVIEW',
        });
      } else {
        counts.accepted++;
        acceptedKeys.push(item.event_key);
      }
    } else {
      var classification = submissionError.emailClassification === 'FAILED'
        ? 'FAILED' : 'UNKNOWN_REVIEW';
      var code = submissionError.emailErrorCode
        ? submissionError.emailErrorCode : 'EMAIL_PROVIDER_OUTCOME_UNKNOWN';
      try {
        finalizeNotificationEventInternal_(item.event_key, classification, '', code);
      } catch (_finalizeError2) {
        // Leave SUBMITTING for the recovery sweep; never claim a known outcome.
        classification = 'UNKNOWN_REVIEW';
        code = 'FINALIZE_UNKNOWN_REVIEW_REQUIRED';
      }
      if (classification === 'FAILED') {
        counts.failed++;
        failedKeys.push(item.event_key);
      } else {
        counts.unknown++;
        unknownKeys.push(item.event_key);
      }
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: code, status: classification,
      });
    }
  }

  var status;
  if (stoppedReason === 'BLOCKED_KILL_SWITCH' && counts.accepted === 0) {
    status = 'BLOCKED_KILL_SWITCH';
  } else if (counts.accepted === plan.recipients && exceptions.length === 0 && !stoppedReason) {
    status = 'COMPLETE';
  } else if (counts.accepted === 0 && counts.attempted === 0 && stoppedReason) {
    status = 'BLOCKED_' + stoppedReason.replace(/^BLOCKED_/, '');
  } else {
    status = 'PARTIAL';
  }

  return {
    success: status === 'COMPLETE',
    mode: config.mode,
    status: status,
    reasonCode: stoppedReason,
    run_ids: marker && marker.runIds ? Object.keys(marker.runIds).map(function (key) {
      return marker.runIds[key];
    }) : [],
    counts: counts,
    exceptions: exceptions,
    accepted_keys: acceptedKeys,
    failed_keys: failedKeys,
    unknown_keys: unknownKeys,
    stopped_reason: stoppedReason,
    quota_remaining: quotaRemaining,
    duration_ms: clock() - runStartMs,
  };
}

function rewriteEmailRunLogsUnderLock_(marker, result, config, nowIso) {
  return withLock_(function () {
    var rows = getRows_('RunLog') || [];
    var updated = 0;
    var counts = result.counts || {};
    var runIds = marker && marker.runIds ? marker.runIds : {};
    for (var type in runIds) {
      if (!Object.prototype.hasOwnProperty.call(runIds, type)) { continue; }
      var runId = runIds[type];
      var row = existingRunRow_(rows, runId);
      if (!row) { continue; }
      row.status = result.status;
      row.ended_at = nowIso;
      row.eligible_count = counts.planned || 0;
      row.sent_count = counts.accepted || 0;
      row.held_count = counts.held || 0;
      row.failed_count = counts.failed || 0;
      row.error_summary = [
        'reasons: ' + (summarizeReasonCounts_(emailReasonCountsFromExceptions_(result.exceptions)) || 'none'),
        'unknown=' + (counts.unknown || 0),
        'suppressed=' + (counts.suppressed || 0),
        result.stopped_reason ? 'stopped=' + result.stopped_reason : '',
        result.quota_remaining !== null && result.quota_remaining !== undefined
          ? 'quota_remaining=' + result.quota_remaining : '',
        'mode=' + config.mode,
      ].filter(Boolean).join('; ');
      updateRowByKey_('RunLog', 'run_id', runId, row);
      updated++;
    }
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      result.status === 'COMPLETE' ? 'EMAIL_DISPATCH_COMPLETED' : 'EMAIL_DISPATCH_ABORTED',
      'EMAIL_RUN', Object.keys(runIds).map(function (k) { return runIds[k]; }).join(','),
      null,
      JSON.stringify({
        status: result.status,
        mode: config.mode,
        counts: counts,
        stopped_reason: result.stopped_reason || '',
        duration_ms: result.duration_ms || 0,
      }),
      'Email dispatch finished with status ' + result.status
    )]);
    return { updated: updated };
  });
}

function emailReasonCountsFromExceptions_(exceptions) {
  var counts = {};
  for (var i = 0; i < (exceptions || []).length; i++) {
    var code = exceptions[i].reason_code || 'UNKNOWN';
    counts[code] = (counts[code] || 0) + 1;
  }
  return counts;
}

/** Record a blocked run without ever reserving or sending. */
function recordBlockedEmailRun_(runDate, mode, reasonCode, detail) {
  var runId = buildEmailRunId_(runDate || '', 'NONE', mode, 1);
  return withLock_(function () {
    var runRows = getRows_('RunLog') || [];
    var existing = existingRunRow_(runRows, runId);
    if (existing) {
      runId = buildEmailRunId_(runDate || '', 'NONE', mode,
        nextEmailRunSequence_(runRows, runDate || '', 'NONE', mode));
    }
    appendRows_('RunLog', [{
      run_id: runId,
      job_name: 'NONE',
      scheduled_for: runDate || '',
      started_at: ledgerNowIso_(),
      ended_at: ledgerNowIso_(),
      status: reasonCode,
      eligible_count: 0,
      sent_count: 0,
      held_count: 0,
      failed_count: 0,
      error_summary: detail || reasonCode,
    }]);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'EMAIL_CONFIG_REFUSED', 'EMAIL_RUN', runId, null,
      JSON.stringify({ mode: mode, reason_code: reasonCode }),
      detail || 'Email configuration refused'
    )]);
    return { run_id: runId, status: reasonCode };
  });
}

/** One aggregated, redacted alert. Best effort; never throws to the caller. */
function maybeSendEmailOwnerAlert_(result, config, options) {
  options = options || {};
  var counts = result.counts || {};
  var needsAlert = result.status !== 'COMPLETE' ||
    (counts.failed || 0) > 0 || (counts.unknown || 0) > 0 ||
    !!result.stopped_reason;
  if (!needsAlert) { return { sent: false, reasonCode: 'NOT_REQUIRED' }; }
  // The kill switch is effective immediately before every email submission,
  // including an operational alert.
  if (readEmailSafetyFlags_().killSwitch) {
    try {
      withLock_(function () {
        appendAuditEntriesUnderLock_([buildAuditEntry_(
          'EMAIL_OWNER_ALERT_FAILED', 'EMAIL_RUN', 'EMAIL', null,
          JSON.stringify({ reason_code: 'BLOCKED_KILL_SWITCH' }),
          'Owner alert suppressed by the email kill switch; use the delivery panel'
        )]);
      });
    } catch (_auditError) {
      // Best effort.
    }
    return { sent: false, reasonCode: 'BLOCKED_KILL_SWITCH' };
  }
  if (!config || !isStrictEmailAddress_(config.alertRecipient)) {
    return { sent: false, reasonCode: 'EMAIL_ALERT_RECIPIENT_INVALID' };
  }

  var runLabel = Array.isArray(result.run_ids) && result.run_ids.length > 0
    ? result.run_ids[0] : 'UNKNOWN';
  var keys = [];
  var allKeys = (result.failed_keys || []).concat(result.unknown_keys || []);
  for (var i = 0; i < allKeys.length && i < 20; i++) { keys.push(allKeys[i]); }
  var reasonCounts = emailReasonCountsFromExceptions_(result.exceptions);
  var body = [
    'Mode: ' + config.mode,
    'Status: ' + result.status,
    'Planned: ' + (counts.planned || 0),
    'Accepted: ' + (counts.accepted || 0),
    'Failed: ' + (counts.failed || 0),
    'Unknown review: ' + (counts.unknown || 0),
    'Held: ' + (counts.held || 0),
    'Suppressed: ' + (counts.suppressed || 0),
    'Stopped: ' + (result.stopped_reason || 'none'),
    'Reasons: ' + (summarizeReasonCounts_(reasonCounts) || 'none'),
    keys.length > 0 ? 'Event keys: ' + keys.join(', ') : '',
    'Open the Notifications page to review exceptions.',
  ].filter(Boolean).join('\n');

  var adapter = typeof options.adapter === 'function' ? options.adapter : submitEmail_;
  try {
    adapter({
      to: config.alertRecipient,
      subject: '[Rent Manager] Email run ' + runLabel + ' requires review',
      body: body,
      name: config.senderName,
      replyTo: config.replyTo,
    });
    withLock_(function () {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        'EMAIL_OWNER_ALERT_SENT', 'EMAIL_RUN', runLabel, null,
        JSON.stringify({ status: result.status, counts: counts }),
        'Aggregated owner alert sent'
      )]);
    });
    return { sent: true, reasonCode: '' };
  } catch (_error) {
    try {
      withLock_(function () {
        appendAuditEntriesUnderLock_([buildAuditEntry_(
          'EMAIL_OWNER_ALERT_FAILED', 'EMAIL_RUN', runLabel, null,
          JSON.stringify({ status: result.status }),
          'Owner alert could not be sent; use the delivery panel'
        )]);
      });
    } catch (_auditError) {
      // The UI/audit fallback is best effort; never mask the run outcome.
    }
    return { sent: false, reasonCode: 'EMAIL_OWNER_ALERT_FAILED' };
  }
}

/**
 * LIVE dispatch entry point. The caller must choose the gate; this function
 * never broadens it. Trigger: 'SCHEDULED'; explicit RPC: 'OWNER'.
 */
function runEmailDispatchForDate_(runDateArg, gateName, options) {
  options = options || {};
  applyEmailGate_(gateName);

  var data = options.snapshot || readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDateArg, sources.timeZone);
  if (!resolved.ok) {
    return emailDispatchResult_('BLOCKED_CONFIG', 'INVALID_RUN_DATE', {
      errors: [resolved.error],
    });
  }

  var now = emailNowDate_(options);
  var config = buildEmailDeliverySettings_(data.Settings || [], sources.properties, now, {
    tenantRows: data.Tenants || [],
  });
  if (!config.ok) {
    var blockedStatus = config.reasonCode === 'BLOCKED_KILL_SWITCH'
      ? 'BLOCKED_KILL_SWITCH' : 'BLOCKED_CONFIG';
    recordBlockedEmailRun_(resolved.date, resolveEmailMode_(sources.properties),
      blockedStatus, config.reasonCode + (config.detail ? ': ' + config.detail : ''));
    return emailDispatchResult_(blockedStatus, config.reasonCode, {
      mode: config.mode || EMAIL_MODE_DISABLED_,
      run_date: resolved.date,
      errors: [config.detail || config.reasonCode],
    });
  }

  // The scheduled path never sends in TEST or DISABLED; those modes are
  // dry-run only. TEST sends are explicit owner RPCs.
  if (config.mode !== EMAIL_MODE_LIVE_) {
    return emailDispatchResult_('MODE_NOT_LIVE', 'EMAIL_MODE_NOT_LIVE', {
      mode: config.mode,
      run_date: resolved.date,
    });
  }

  var nowIso = new Date(now.getTime()).toISOString();
  var dueTypes = determineDueNoticeTypes_(resolved.date, data.Leases || []);
  var marker = beginEmailRunUnderLock_(resolved.date, dueTypes, config.mode, nowIso, {
    staleAttemptMs: config.staleAttemptMs,
  });
  if (!marker.proceed) {
    return emailDispatchResult_(marker.reasonCode, marker.reasonCode, {
      mode: config.mode,
      run_date: resolved.date,
      errors: [marker.detail || marker.reasonCode],
    });
  }

  sweepStaleEmailAttemptsUnderLock_(now.getTime(), { staleAttemptMs: config.staleAttemptMs });

  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: EMAIL_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: nowIso,
  });
  if (!preview.success) {
    var previewResult = emailDispatchResult_('FAILED', preview.error_code || 'EMAIL_PREVIEW_FAILED', {
      mode: config.mode,
      run_date: resolved.date,
      run_ids: Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; }),
      errors: preview.errors || [],
    });
    rewriteEmailRunLogsUnderLock_(marker, previewResult, config, nowIso);
    maybeSendEmailOwnerAlert_(previewResult, config, options);
    return previewResult;
  }

  var plan = buildEmailWorkPlan_(preview, {
    config: config,
    tenantRows: data.Tenants || [],
    sendLogRows: data.SendLog || [],
    templates: data.Templates || [],
    reconciliationRows: data.Reconciliation || [],
    snapshottedAtMs: now.getTime(),
  });
  if (!plan.ok) {
    var planResult = emailDispatchResult_(plan.reasonCode, plan.reasonCode, {
      mode: config.mode,
      run_date: resolved.date,
      run_ids: Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; }),
      errors: plan.errors || [],
    });
    rewriteEmailRunLogsUnderLock_(marker, planResult, config, nowIso);
    maybeSendEmailOwnerAlert_(planResult, config, options);
    return planResult;
  }

  var quota = options.quota || readRemainingDailyQuota_();
  var preflight = quota.ok
    ? applyEmailQuotaPreflight_(plan, quota.remaining, config.quotaReserve)
    : { ok: false, reasonCode: quota.reasonCode || 'EMAIL_QUOTA_UNAVAILABLE' };
  if (!preflight.ok) {
    withLock_(function () {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        'EMAIL_QUOTA_BLOCKED', 'EMAIL_RUN', 'EMAIL', null,
        JSON.stringify({
          remaining: quota.ok ? quota.remaining : null,
          planned: plan.recipients,
          reserve: config.quotaReserve,
          reason_code: preflight.reasonCode,
        }),
        'Whole-batch quota preflight refused the run'
      )]);
    });
    var quotaResult = emailDispatchResult_('BLOCKED_QUOTA', preflight.reasonCode, {
      mode: config.mode,
      run_date: resolved.date,
      run_ids: Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; }),
      counts: {
        planned: plan.recipients, accepted: 0, failed: 0, unknown: 0,
        held: plan.held.length, suppressed: plan.suppressed.length, attempted: 0,
      },
      quota_remaining: quota.ok ? quota.remaining : null,
    });
    rewriteEmailRunLogsUnderLock_(marker, quotaResult, config, nowIso);
    maybeSendEmailOwnerAlert_(quotaResult, config, options);
    return quotaResult;
  }

  // Fresh guard snapshot taken immediately before the loop. The 120-second
  // freshness budget bounds the race with an owner editing the workbook.
  var guardData = options.guardData || readLedgerSnapshot_();
  var guardAtMs = emailClock_(options)();
  var guardPreview = buildNotificationPreview_(guardData, resolved.date, {
    timeZone: sources.timeZone,
    types: EMAIL_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: new Date(guardAtMs).toISOString(),
  });

  var result = executeEmailPlan_(plan, config, marker, {
    guardData: guardData,
    guardPreview: guardPreview,
    runStartMs: now.getTime(),
    guardAtMs: guardAtMs,
    clock: options.clock,
    adapter: options.adapter,
    actor: gateName === 'SCHEDULED' ? 'scheduled' : 'owner',
  });
  result.run_date = resolved.date;
  result.run_ids = Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; });
  result.suppressed_by_plan = plan.suppressed;
  result.held_by_plan = plan.held;

  rewriteEmailRunLogsUnderLock_(marker, result, config, new Date(emailClock_(options)()).toISOString());
  maybeSendEmailOwnerAlert_(result, config, options);
  return result;
}
