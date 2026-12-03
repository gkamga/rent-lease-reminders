/**
 * INC-08 PR-B: SMS orchestration.
 *
 * The dispatcher owns the SMS run marker, stale-attempt recovery, the
 * pre-send guard, reservation/submission/finalization, provider-outcome
 * evidence, provider-confirmed opt-out suppression and run summaries. No
 * network call ever holds the script lock: the SMS adapter is the only
 * provider boundary and it is called between the locked reservation and the
 * locked finalization.
 *
 * Email remains independent. This module never calls the email provider, does not
 * alter the email dispatcher and never blocks the email channel when an SMS
 * request fails. There is no retry loop and no retry of an ambiguous outcome.
 */

var SMS_STALE_ATTEMPT_MS_ = 15 * 60 * 1000;
var SMS_SNAPSHOT_FRESHNESS_MS_ = 120 * 1000;
var SMS_CONFIRM_RUN_TEST_ = 'RUN SMS TEST';

function readSmsScriptProperties_() {
  try {
    return PropertiesService.getScriptProperties().getProperties() || {};
  } catch (_e) {
    return {};
  }
}

function applySmsGate_(gateName) {
  return gateName === 'SCHEDULED' ? requireScheduledOwner_() : requireOwner_();
}

function smsNowDate_(options) {
  if (options && isSmsDateLike_(options.now)) {
    return new Date(options.now.getTime());
  }
  if (options && typeof options.now === 'number' && isFinite(options.now)) {
    return new Date(options.now);
  }
  return new Date();
}

function smsClock_(options) {
  if (options && typeof options.clock === 'function') { return options.clock; }
  if (options && typeof options.now === 'number' && isFinite(options.now)) {
    return function () { return options.now; };
  }
  return function () { return Date.now(); };
}

/** Fresh safety flags. The SMS kill switch defaults to ON. */
function readSmsSafetyFlags_() {
  var properties = readSmsScriptProperties_();
  var killRaw = smsProperty_(properties, 'SMS_KILL_SWITCH');
  return {
    mode: resolveSmsMode_(properties),
    killSwitch: killRaw !== 'false',
    killSwitchInvalid: killRaw !== '' && killRaw !== 'false' && killRaw !== 'true',
    environment: String(properties.APP_ENV || ''),
  };
}

function smsDispatchResult_(status, reasonCode, extra) {
  var result = {
    success: status === 'COMPLETE',
    mode: SMS_MODE_DISABLED_,
    status: status,
    reasonCode: reasonCode || '',
    run_ids: [],
    counts: {
      planned: 0, accepted: 0, failed: 0, unknown: 0,
      held: 0, suppressed: 0, attempted: 0, suppressed_opt_out: 0,
    },
    exceptions: [],
    accepted_keys: [],
    failed_keys: [],
    unknown_keys: [],
    stopped_reason: '',
    run_date: '',
    segments: 0,
    estimated_cost_cents: 0,
  };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) { result[key] = extra[key]; }
  }
  return result;
}

function buildSmsRunId_(runDate, noticeType, mode, sequence) {
  var compact = String(runDate || '').replace(/-/g, '');
  var seq = parseInt(sequence, 10);
  if (isNaN(seq) || seq < 1) { seq = 1; }
  var suffix = mode === SMS_MODE_TEST_ ? 'SMSTEST' : 'SMSLIVE';
  return 'RUN-' + compact + '-' + String(noticeType || 'NONE') + '-' + suffix +
    (seq > 1 ? '-R' + seq : '');
}

function nextSmsRunSequence_(runRows, runDate, noticeType, mode) {
  var sequence = 2;
  while (existingRunRow_(runRows, buildSmsRunId_(runDate, noticeType, mode, sequence))) {
    sequence++;
  }
  return sequence;
}

/** Create RUNNING SMS rows, or refuse when a fresh run owns the same date. */
function beginSmsRunUnderLock_(runDate, dueTypes, mode, nowIso, options) {
  options = options || {};
  var types = (dueTypes && dueTypes.length > 0) ? dueTypes.slice() : ['NONE'];
  return withLock_(function () {
    recordExpiredPauseResumptionsUnderLock_(runDate);
    var runRows = getRows_('RunLog') || [];
    var nowMs = timestampToEpochMs_(nowIso);
    var threshold = options.staleAttemptMs || SMS_STALE_ATTEMPT_MS_;
    var runIds = {};
    var newRows = [];
    var auditEntries = [];

    for (var i = 0; i < types.length; i++) {
      var type = types[i];
      var baseId = buildSmsRunId_(runDate, type, mode, 1);
      var existing = existingRunRow_(runRows, baseId);
      var runId = baseId;
      if (existing) {
        var status = String(existing.status || '').toUpperCase();
        if (status === 'RUNNING') {
          var startedMs = timestampToEpochMs_(existing.started_at);
          var age = startedMs !== null && isFinite(startedMs) && nowMs !== null
            ? nowMs - startedMs : Infinity;
          if (isFinite(age) && age <= threshold) {
            return {
              proceed: false, reasonCode: 'RUN_IN_PROGRESS', runIds: {},
              detail: 'A fresh SMS run already owns this date.',
            };
          }
          existing.status = 'INTERRUPTED';
          existing.ended_at = nowIso;
          existing.error_summary = 'INTERRUPTED_STALE_RUN';
          updateRowByKey_('RunLog', 'run_id', String(existing.run_id), existing);
          auditEntries.push(buildAuditEntry_(
            'SMS_RUN_INTERRUPTED', 'SMS_RUN', String(existing.run_id), null,
            JSON.stringify({ status: 'INTERRUPTED', reason: 'STALE_RUNNING' }),
            'Stale RUNNING SMS row interrupted before a new run'
          ));
        } else if (status === 'COMPLETE') {
          return {
            proceed: false, reasonCode: 'ALREADY_COMPLETE', runIds: {},
            detail: 'The SMS run for this date already completed.',
          };
        }
      }
      if (existingRunRow_(runRows, runId)) {
        runId = buildSmsRunId_(runDate, type, mode,
          nextSmsRunSequence_(runRows, runDate, type, mode));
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
      dueTypes: types, startedAt: nowIso, runRows: newRows,
    };
  });
}

/** Recover crashed SMS attempts before planning. Never sends anything. */
function sweepStaleSmsAttemptsUnderLock_(nowMs, options) {
  options = options || {};
  var threshold = options.staleAttemptMs || SMS_STALE_ATTEMPT_MS_;
  return withLock_(function () {
    var swept = [];
    var sendRows = getRows_('SendLog') || [];
    var auditEntries = [];
    for (var i = 0; i < sendRows.length; i++) {
      var row = sendRows[i];
      if (String(row.channel || '').toUpperCase() !== 'SMS') { continue; }
      var classified = classifyStaleEmailAttempt_(row, nowMs, threshold);
      if (!classified.stale) { continue; }
      var before = redactSendLogRowForEvidence_(row);
      row.status = classified.targetStatus;
      row.error_code = classified.reasonCode;
      row.updated_at = new Date(nowMs).toISOString();
      updateRowByKey_('SendLog', 'event_key', String(row.event_key), row);
      swept.push({ event_key: String(row.event_key), from: classified.status, to: classified.targetStatus });
      auditEntries.push(buildAuditEntry_(
        'SMS_STALE_RESERVATION_SWEPT', 'SEND_EVENT', String(row.event_key),
        JSON.stringify(before), JSON.stringify(redactSendLogRowForEvidence_(row)),
        'Stale ' + classified.status + ' classified as ' + classified.targetStatus
      ));
    }

    var runRows = getRows_('RunLog') || [];
    for (var r = 0; r < runRows.length; r++) {
      var run = runRows[r];
      if (!isSmsRunLogRow_(run)) { continue; }
      if (String(run.status || '').toUpperCase() !== 'RUNNING') { continue; }
      var startedMs = timestampToEpochMs_(run.started_at);
      var age = startedMs !== null && isFinite(startedMs) && nowMs !== null
        ? nowMs - startedMs : Infinity;
      if (isFinite(age) && age <= threshold) { continue; }
      var runBefore = JSON.stringify({ run_id: run.run_id, status: run.status, started_at: run.started_at });
      run.status = 'INTERRUPTED';
      run.ended_at = new Date(nowMs).toISOString();
      run.error_summary = 'INTERRUPTED_STALE_RUN';
      updateRowByKey_('RunLog', 'run_id', String(run.run_id), run);
      swept.push({ run_id: String(run.run_id), from: 'RUNNING', to: 'INTERRUPTED' });
      auditEntries.push(buildAuditEntry_(
        'SMS_RUN_INTERRUPTED', 'SMS_RUN', String(run.run_id), runBefore,
        JSON.stringify({ run_id: run.run_id, status: 'INTERRUPTED' }),
        'Stale RUNNING SMS row interrupted during recovery sweep'
      ));
    }

    if (auditEntries.length > 0) { appendAuditEntriesUnderLock_(auditEntries); }
    return { swept: swept };
  });
}

/** Revalidate one event from a fresh snapshot immediately before reservation. */
function validateSmsEventBeforeSend_(item, config, guardData, guardPreview, nowMs, guardAtMs, options) {
  options = options || {};
  var isTest = options.isTest === true;
  var flags = readSmsSafetyFlags_();
  if (flags.killSwitch) { return { ok: false, reasonCode: 'BLOCKED_KILL_SWITCH' }; }
  if (flags.killSwitchInvalid) { return { ok: false, reasonCode: 'SMS_CONFIG_INVALID' }; }
  if (flags.mode !== config.mode) { return { ok: false, reasonCode: 'SMS_MODE_CHANGED' }; }
  if (emailSnapshotStale_(guardAtMs, nowMs, SMS_SNAPSHOT_FRESHNESS_MS_)) {
    return { ok: false, reasonCode: 'SNAPSHOT_STALE' };
  }

  var tenants = smsTenantsById_((guardData && guardData.Tenants) || []);
  var tenant = tenants[String(item.tenant_id)];
  if (!tenant || !notificationBool_(tenant.active)) {
    return { ok: false, reasonCode: 'SMS_INACTIVE_TENANT' };
  }
  // INC-13: dispatch-time revalidation of a pause and of unresolved operations.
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
  if (!notificationBool_(tenant.sms_consent) || notificationBool_(tenant.sms_opt_out)) {
    return { ok: false, reasonCode: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER' };
  }
  var phone = String(tenant.phone_e164 === undefined || tenant.phone_e164 === null
    ? '' : tenant.phone_e164).trim();
  if (!isValidE164_(phone)) {
    return { ok: false, reasonCode: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER' };
  }
  if (isTest) {
    if (String(item.original_recipient_raw || '') !== phone) {
      return { ok: false, reasonCode: 'SMS_RECIPIENT_CHANGED' };
    }
    if ((config.testRecipients || []).indexOf(String(item.recipient_raw)) === -1) {
      return { ok: false, reasonCode: 'SMS_TEST_RECIPIENT_NOT_ALLOWED' };
    }
  } else if (String(item.recipient_raw || '') !== phone) {
    return { ok: false, reasonCode: 'SMS_RECIPIENT_CHANGED' };
  }
  if (!smsCountryAllowed_(phone, config.allowedCountryCodes)) {
    return { ok: false, reasonCode: 'SMS_COUNTRY_NOT_ALLOWED' };
  }

  var templates = (guardData && guardData.Templates) || [];
  var templateSelection = selectSmsTemplateForMode_(templates, item.notice_type, config.mode);
  if (!templateSelection.ok) {
    return { ok: false, reasonCode: templateSelection.reasonCode };
  }
  if (String(templateSelection.template.template_id || '') !== String(item.template_id || '')) {
    return { ok: false, reasonCode: 'SMS_TEMPLATE_CHANGED' };
  }

  if (!isTest) {
    var prior = classifyEventKeySendLog_((guardData && guardData.SendLog) || [], item.event_key);
    if (prior.found) {
      return { ok: false, reasonCode: prior.reasonCode || 'ALREADY_SUBMITTED' };
    }
  }

  var decision = emailDecisionForEventKey_(guardPreview, item.notice_type, item.event_key);
  if (!decision || decision.decision !== 'SEND_IN_DRY_RUN') {
    return { ok: false, reasonCode: decision ? decision.reason_code : 'SMS_EVENT_NO_LONGER_ELIGIBLE' };
  }
  if ((parseInt(decision.amount_snapshot_cents, 10) || 0) !== (parseInt(item.amount_cents, 10) || 0)) {
    return { ok: false, reasonCode: 'SMS_AMOUNT_CHANGED' };
  }

  if (item.notice_type === 'OVERDUE_RENT') {
    // Simplified MVP 1.2: the overdue amount is the landlord-entered
    // snapshot, not the reconciliation ledger. The fresh guardPreview above
    // re-assessed the snapshot and the amount equality check rejects a changed
    // amount. Only the tenant hold is re-checked here.
    var holdReason = activeEmailHoldReason_((guardData && guardData.Holds) || [],
      item.tenant_id, item.rent_period, item.lease_id);
    if (holdReason) { return { ok: false, reasonCode: holdReason }; }
  }

  return { ok: true, reasonCode: '' };
}

/** Fresh daily/monthly cap check just before a submission. */
function smsGuardCapReason_(config, item, usage) {
  var caps = config && config.caps ? config.caps : {};
  if (usage.dayRecipients + 1 > (caps.maxRecipientsPerDay || 0)) {
    return 'SMS_DAILY_RECIPIENT_CAP';
  }
  if (usage.daySegments + item.segments > (caps.maxSegmentsPerDay || 0)) {
    return 'SMS_DAILY_SEGMENT_CAP';
  }
  if (usage.monthSegments + item.segments > (caps.maxSegmentsPerMonth || 0)) {
    return 'SMS_MONTHLY_SEGMENT_CAP';
  }
  var costPerSegment = smsCostPerSegmentCents_(config);
  var budgetCents = smsBudgetCents_(config);
  if (budgetCents > 0 && costPerSegment > 0 &&
      usage.monthCostCents + (item.segments * costPerSegment) > budgetCents) {
    return 'SMS_MONTHLY_BUDGET_CAP';
  }
  return '';
}

/** Respect the configured inter-message pacing between attempts. */
function smsPace_(config) {
  var delay = config && isFinite(config.interMessageDelayMs)
    ? config.interMessageDelayMs : 0;
  if (delay <= 0) { return; }
  try {
    if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.sleep === 'function') {
      Utilities.sleep(delay);
    }
  } catch (_e) {
    // Pacing is best effort; it never changes an outcome.
  }
}

/** LIVE send-window recheck. TEST has no window and always passes. */
function smsWithinSendWindow_(config, nowDate) {
  if (!config || !config.window) { return true; }
  var minutes = smsLocalClockMinutes_(nowDate, config.timeZone);
  if (minutes === null) { return false; }
  return minutes >= config.window.startMinutes && minutes < config.window.endMinutes;
}

function smsUsageAddAttempt_(usage, item, costPerSegmentCents) {
  var cost = isFinite(costPerSegmentCents) ? costPerSegmentCents : 0;
  usage.dayRecipients += 1;
  usage.daySegments += item.segments;
  usage.monthSegments += item.segments;
  usage.monthCostCents += item.segments * cost;
}

function smsReservationPayload_(item, runId, actor) {
  return {
    event_key: item.event_key,
    run_id: runId,
    notice_type: item.notice_type,
    tenant_id: item.tenant_id,
    lease_id: item.lease_id,
    rent_period: item.rent_period,
    channel: 'SMS',
    recipient_masked: item.recipient_masked,
    amount_snapshot_cents: item.amount_cents,
    template_version: item.template_version,
    actor: actor,
  };
}

function smsRunIdForItem_(marker, item) {
  if (marker && marker.runIds) {
    if (marker.runIds[item.notice_type]) { return marker.runIds[item.notice_type]; }
    if (marker.runIds.NONE) { return marker.runIds.NONE; }
  }
  return '';
}

/**
 * Record a provider-confirmed STOP suppression. The opt-out is sticky and
 * never clears consent or changes the phone number. Locked and audited.
 */
function applySmsOptOutUnderLock_(tenantId, providerIdMasked, reason) {
  var id = String(tenantId || '').trim();
  if (!id) { return { success: false, updated: false, errors: ['tenant_id is required'] }; }
  return withLock_(function () {
    var tenants = getRows_('Tenants') || [];
    var indexes = tenantRowIndexes_(tenants, id);
    if (indexes.length > 1) {
      // The dispatched number and the stored row are ambiguous. Suppressing an
      // arbitrary row would leave the number that stopped still eligible, so
      // record the conflict for owner review and change neither row.
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        'TENANT_SMS_OPT_OUT_CONFLICT', 'TENANT', id, null,
        JSON.stringify({ status: 'DUPLICATE_TENANT_ID', source: 'provider' }),
        'Provider-confirmed opt-out could not be applied: tenant_id appears more than once'
      )]);
      recordSmsOwnerAlertUnderLock_('TENANT_OPT_OUT_CONFLICT:' + id, {
        classes: ['OPT_OUT_CONFLICT'], tenant_id: id, source: 'provider',
      }, 'Provider-confirmed SMS opt-out could not be applied to a duplicated tenant');
      return {
        success: false, updated: false, conflict: true,
        errors: ['Tenant ' + id + ' appears more than once; opt-out not applied.'],
      };
    }
    if (indexes.length === 0) {
      return { success: false, updated: false, errors: ['Tenant not found.'] };
    }
    var tenant = tenants[indexes[0]];
    if (consentFlagIsTrue_(tenant.sms_opt_out)) {
      return { success: true, updated: false, already_opted_out: true, errors: [] };
    }
    var before = smsAuthorizationAuditSnapshot_(tenant);
    tenant.sms_opt_out = 'True';
    tenant.updated_at = ledgerNowIso_();
    updateRowByKey_('Tenants', 'tenant_id', id, tenant);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'TENANT_SMS_OPT_OUT_PROVIDER_SUPPRESSION', 'TENANT', id,
      JSON.stringify(before), JSON.stringify(smsAuthorizationAuditSnapshot_(tenant)),
      'Provider-confirmed opt-out (' + (providerIdMasked || 'provider') + '): ' + (reason || 'STOP')
    )]);
    recordSmsOwnerAlertUnderLock_('TENANT_OPT_OUT:' + id, {
      classes: ['OPT_OUT'], tenant_id: id, source: 'provider',
    }, 'Provider-confirmed SMS opt-out requires owner awareness');
    return { success: true, updated: true, errors: [] };
  });
}

function smsAuditProviderOutcome_(eventKey, result, action) {
  try {
    withLock_(function () {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        action || 'SMS_PROVIDER_OUTCOME', 'SEND_EVENT', eventKey, null,
        JSON.stringify({
          classification: result.classification || '',
          reason_code: result.reason_code || '',
          provider_id: smsAdapterMaskSid_(result.provider_id || ''),
          provider_status: result.provider_status || '',
          http_status: result.http_status,
          num_segments: result.num_segments,
          segments_estimate: result.segments_estimate,
          error_code: result.error_code || '',
        }),
        'Provider outcome recorded; no retry is performed'
      )]);
    });
  } catch (_auditError) {
    // Evidence is best effort; the run must still continue safely.
  }
}

function smsAuditBlockedAtSend_(item, reasonCode) {
  try {
    withLock_(function () {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        'SMS_EVENT_BLOCKED_AT_SEND', 'SEND_EVENT', item.event_key, null,
        JSON.stringify({
          reason_code: reasonCode,
          recipient_masked: item.recipient_masked,
          amount_snapshot_cents: item.amount_cents,
          template_id: item.template_id,
          template_version: item.template_version,
        }),
        'Pre-send guard blocked the event; no SendLog row written'
      )]);
    });
  } catch (_auditError) {
    // Best effort.
  }
}

function smsTestAudit_(action, eventKey, detail) {
  try {
    withLock_(function () {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        action, 'TEST_SEND', eventKey, null, JSON.stringify(detail),
        action === 'TEST_SMS_SENT'
          ? 'Test SMS accepted by the provider'
          : 'Test SMS did not complete'
      )]);
    });
  } catch (_auditError) {
    // Best effort.
  }
}

function smsAdapterConfigOrRefusal_() {
  var resolved = readSmsProviderConfig_(readSmsScriptProperties_());
  if (!resolved.ok) {
    return { ok: false, reasonCode: resolved.reasonCode || 'SMS_PROVIDER_CONFIG_INVALID',
      detail: resolved.detail || 'Provider configuration is invalid.' };
  }
  if (resolved.config.sender.type !== 'MESSAGING_SERVICE') {
    // Direct TWILIO_FROM is reserved for the isolated POC only.
    return { ok: false, reasonCode: 'SMS_SENDER_MODEL_INVALID',
      detail: 'TEST and LIVE require a Messaging Service SID.' };
  }
  return { ok: true, config: resolved.config };
}

function smsAdapterSubmit_(adapterConfig, item, config, options) {
  return submitSms_(adapterConfig, {
    to: item.recipient_raw,
    body: item.body,
    validityPeriodSeconds: config.validityPeriodSeconds,
  }, { transport: options && options.transport ? options.transport : undefined });
}

/**
 * Execute a plan. LIVE reserves and finalizes SendLog; TEST never writes
 * SendLog and never consumes a production event key. One attempt per item.
 */
function executeSmsPlan_(plan, config, marker, options) {
  options = options || {};
  var clock = smsClock_(options);
  var runStartMs = isFinite(options.runStartMs) ? options.runStartMs : clock();
  var guardAtMs = isFinite(options.guardAtMs) ? options.guardAtMs : runStartMs;
  var guardData = options.guardData || null;
  var guardPreview = options.guardPreview || null;
  var actor = options.actor || 'scheduled';
  var adapter = smsAdapterConfigOrRefusal_();

  var counts = {
    planned: plan.recipients, accepted: 0, failed: 0, unknown: 0,
    held: plan.held.length, suppressed: plan.suppressed.length, attempted: 0,
    suppressed_opt_out: 0,
  };
  var exceptions = [];
  var acceptedKeys = [];
  var failedKeys = [];
  var unknownKeys = [];
  var stoppedReason = '';
  var segmentsAccepted = 0;
  var isTest = config.mode === SMS_MODE_TEST_;
  var usage = computeSmsUsage_({
    day: plan.run_date,
    timeZone: config.timeZone,
    sendLogRows: guardData ? (guardData.SendLog || []) : [],
    runRows: guardData ? (guardData.RunLog || []) : [],
  });

  if (!adapter.ok) {
    return {
      success: false, mode: config.mode, status: 'BLOCKED_CONFIG',
      reasonCode: adapter.reasonCode, run_ids: [],
      counts: counts, exceptions: [{ reason_code: adapter.reasonCode, status: 'BLOCKED_CONFIG' }],
      accepted_keys: [], failed_keys: [], unknown_keys: [],
      stopped_reason: adapter.reasonCode, segments: 0, estimated_cost_cents: 0,
      duration_ms: clock() - runStartMs,
    };
  }

  for (var i = 0; i < plan.items.length; i++) {
    var item = plan.items[i];

    var flags = readSmsSafetyFlags_();
    if (flags.killSwitch) { stoppedReason = 'BLOCKED_KILL_SWITCH'; break; }
    if (flags.killSwitchInvalid) { stoppedReason = 'SMS_CONFIG_INVALID'; break; }
    if (flags.mode !== config.mode) { stoppedReason = 'SMS_MODE_CHANGED'; break; }

    var nowMs = clock();
    if (!smsWithinSendWindow_(config, new Date(nowMs))) {
      stoppedReason = 'SMS_OUTSIDE_SEND_WINDOW';
      break;
    }
    if (emailTimeBudgetExhausted_(runStartMs, nowMs, config.timeBudgetMs)) {
      stoppedReason = 'TIME_BUDGET_EXHAUSTED';
      break;
    }

    var capReason = smsGuardCapReason_(config, item, usage);
    if (capReason) {
      counts.held++;
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: capReason, status: 'HELD_AT_SEND',
      });
      continue;
    }

    var guard = validateSmsEventBeforeSend_(item, config, guardData, guardPreview,
      nowMs, guardAtMs, { isTest: isTest });
    if (!guard.ok) {
      smsAuditBlockedAtSend_(item, guard.reasonCode);
      counts.held++;
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: guard.reasonCode, status: 'BLOCKED_AT_SEND',
      });
      continue;
    }

    if (!isTest) {
      var reservation;
      try {
        reservation = reserveNotificationEventInternal_(
          smsReservationPayload_(item, smsRunIdForItem_(marker, item), actor)
        );
      } catch (_reserveError) {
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
        stoppedReason = 'ABORTED_LOCK_TIMEOUT';
        exceptions.push({
          event_key: item.event_key, notice_type: item.notice_type,
          reason_code: 'ABORTED_LOCK_TIMEOUT', status: 'ABORTED',
        });
        break;
      }
      if (!begun.success) {
        applySendLogOwnerTransition_(item.event_key, 'RESERVED', 'FAILED',
          'SMS_EVENT_SUBMIT_TRANSITION_FAILED', 'Submission transition refused',
          'SUBMIT_TRANSITION_FAILED');
        counts.failed++;
        failedKeys.push(item.event_key);
        exceptions.push({
          event_key: item.event_key, notice_type: item.notice_type,
          reason_code: 'SUBMIT_TRANSITION_FAILED', status: 'FAILED',
        });
        continue;
      }

      var submitFlags = readSmsSafetyFlags_();
      if (submitFlags.killSwitch || submitFlags.killSwitchInvalid ||
          submitFlags.mode !== config.mode) {
        var abortCode = submitFlags.killSwitch ? 'BLOCKED_KILL_SWITCH'
          : (submitFlags.killSwitchInvalid ? 'SMS_CONFIG_INVALID' : 'SMS_MODE_CHANGED');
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
    }

    counts.attempted++;
    var result = smsAdapterSubmit_(adapter.config, item, config, options);
    smsAuditProviderOutcome_(item.event_key, result,
      isTest ? 'TEST_SMS_PROVIDER_OUTCOME' : 'SMS_PROVIDER_OUTCOME');
    smsUsageAddAttempt_(usage, item, smsCostPerSegmentCents_(config));
    if (i < plan.items.length - 1) { smsPace_(config); }

    if (result.classification === 'OPT_OUT_BLOCKED' && !isTest) {
      var optOut = applySmsOptOutUnderLock_(item.tenant_id,
        smsAdapterMaskSid_(result.provider_id || ''), result.reason_code || 'TWILIO_21610');
      if (optOut.success && optOut.updated) { counts.suppressed_opt_out++; }
    }

    if (isTest) {
      if (result.classification === 'ACCEPTED') {
        counts.accepted++;
        acceptedKeys.push(item.event_key);
        segmentsAccepted += item.segments;
        smsTestAudit_('TEST_SMS_SENT', item.event_key, {
          notice_type: item.notice_type,
          template_id: item.template_id,
          template_version: item.template_version,
          tester_masked: item.recipient_masked,
          provider_id: smsAdapterMaskSid_(result.provider_id || ''),
          provider_status: result.provider_status || '',
          segments: item.segments,
        });
      } else {
        var testClassification = (result.classification === 'FAILED' ||
          result.classification === 'OPT_OUT_BLOCKED') ? 'FAILED' : 'UNKNOWN_REVIEW';
        if (testClassification === 'FAILED') {
          counts.failed++;
          failedKeys.push(item.event_key);
        } else {
          counts.unknown++;
          unknownKeys.push(item.event_key);
        }
        smsTestAudit_('TEST_SMS_FAILED', item.event_key, {
          notice_type: item.notice_type,
          tester_masked: item.recipient_masked,
          reason_code: result.reason_code || '',
          classification: result.classification || '',
        });
      }
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: result.reason_code || '',
        status: result.classification === 'ACCEPTED' ? 'ACCEPTED' : result.classification,
      });
      continue;
    }

    var outcome = 'UNKNOWN_REVIEW';
    var errorCode = result.reason_code || '';
    if (result.classification === 'ACCEPTED') {
      outcome = 'ACCEPTED';
      errorCode = '';
    } else if (result.classification === 'FAILED' || result.classification === 'OPT_OUT_BLOCKED') {
      outcome = 'FAILED';
    }

    var finalized;
    try {
      finalized = finalizeNotificationEventInternal_(item.event_key, outcome,
        result.provider_id || '', errorCode);
    } catch (_finalizeError) {
      finalized = { success: false };
    }
    if (!finalized.success) {
      counts.unknown++;
      unknownKeys.push(item.event_key);
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: 'FINALIZE_' + outcome + '_REFUSED', status: 'UNKNOWN_REVIEW',
      });
      continue;
    }

    if (outcome === 'ACCEPTED') {
      counts.accepted++;
      acceptedKeys.push(item.event_key);
      segmentsAccepted += (result.num_segments !== null && result.num_segments !== undefined &&
        isFinite(Number(result.num_segments)))
        ? Number(result.num_segments) : item.segments;
    } else if (outcome === 'FAILED') {
      counts.failed++;
      failedKeys.push(item.event_key);
    } else {
      counts.unknown++;
      unknownKeys.push(item.event_key);
    }
    if (outcome !== 'ACCEPTED') {
      exceptions.push({
        event_key: item.event_key, notice_type: item.notice_type,
        reason_code: errorCode || result.reason_code || '',
        status: outcome,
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
    segments: segmentsAccepted,
    estimated_cost_cents: segmentsAccepted * smsCostPerSegmentCents_(config),
    duration_ms: clock() - runStartMs,
  };
}

/**
 * Alert classes that require owner attention for one SMS run. Pure and
 * provider-free so the decision can be tested directly.
 */
function smsOwnerAlertClasses_(result) {
  var counts = (result && result.counts) || {};
  var classes = [];
  if ((counts.failed || 0) > 0) { classes.push('FAILED'); }
  if ((counts.unknown || 0) > 0) { classes.push('UNKNOWN_REVIEW'); }
  if ((counts.suppressed_opt_out || 0) > 0) { classes.push('OPT_OUT'); }
  if (result && result.status && result.status !== 'COMPLETE') {
    classes.push('STATUS_' + result.status);
  }
  return classes;
}

/**
 * Write one deduplicated SMS owner-alert evidence row. The caller must hold
 * the lock. This records evidence for the owner dashboard; it never sends a
 * message.
 */
function recordSmsOwnerAlertUnderLock_(entityId, payload, reason) {
  var id = String(entityId || '');
  if (!id) { return { recorded: false, already_recorded: false }; }
  var audits = getRows_('AuditLog') || [];
  for (var i = 0; i < audits.length; i++) {
    if (String(audits[i].action || '') === 'SMS_OWNER_ALERT' &&
        String(audits[i].entity_id || '') === id) {
      return { recorded: false, already_recorded: true };
    }
  }
  appendAuditEntriesUnderLock_([buildAuditEntry_(
    'SMS_OWNER_ALERT', 'SMS_ALERT', id, null, JSON.stringify(payload || {}),
    reason || 'SMS owner alert'
  )]);
  return { recorded: true, already_recorded: false };
}

function rewriteSmsRunLogsUnderLock_(marker, result, config, nowIso) {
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
        'reasons: ' + (summarizeReasonCounts_(smsReasonCountsFromExceptions_(result.exceptions)) || 'none'),
        'unknown=' + (counts.unknown || 0),
        'suppressed=' + (counts.suppressed || 0),
        result.stopped_reason ? 'stopped=' + result.stopped_reason : '',
        'mode=' + config.mode,
        'attempted=' + (counts.attempted || 0),
        'segments=' + (result.segments || 0),
        'cost_cents=' + (result.estimated_cost_cents || 0),
      ].filter(Boolean).join('; ');
      updateRowByKey_('RunLog', 'run_id', runId, row);
      updated++;
    }
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      result.status === 'COMPLETE' ? 'SMS_DISPATCH_COMPLETED' : 'SMS_DISPATCH_ABORTED',
      'SMS_RUN', Object.keys(runIds).map(function (k) { return runIds[k]; }).join(','),
      null,
      JSON.stringify({
        status: result.status,
        mode: config.mode,
        counts: counts,
        stopped_reason: result.stopped_reason || '',
        segments: result.segments || 0,
        estimated_cost_cents: result.estimated_cost_cents || 0,
      }),
      'SMS dispatch finished with status ' + result.status
    )]);

    var alertClasses = smsOwnerAlertClasses_(result);
    if (alertClasses.length > 0) {
      var runKey = Object.keys(runIds).map(function (k) { return runIds[k]; }).join(',');
      if (!runKey) {
        runKey = 'SMS_RUN|' + String(result.run_date || '') + '|' + String(result.status || '');
      }
      recordSmsOwnerAlertUnderLock_(runKey, {
        status: result.status,
        classes: alertClasses,
        counts: counts,
        stopped_reason: result.stopped_reason || '',
      }, 'SMS owner alert: ' + alertClasses.join(', '));
    }
    return { updated: updated };
  });
}

function smsReasonCountsFromExceptions_(exceptions) {
  var counts = {};
  for (var i = 0; i < (exceptions || []).length; i++) {
    var code = exceptions[i].reason_code || 'UNKNOWN';
    counts[code] = (counts[code] || 0) + 1;
  }
  return counts;
}

function recordBlockedSmsRun_(runDate, mode, reasonCode, detail) {
  var runId = buildSmsRunId_(runDate || '', 'NONE', mode, 1);
  return withLock_(function () {
    var runRows = getRows_('RunLog') || [];
    var existing = existingRunRow_(runRows, runId);
    if (existing) {
      runId = buildSmsRunId_(runDate || '', 'NONE', mode,
        nextSmsRunSequence_(runRows, runDate || '', 'NONE', mode));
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
      'SMS_CONFIG_REFUSED', 'SMS_RUN', runId, null,
      JSON.stringify({ mode: mode, reason_code: reasonCode }),
      detail || 'SMS configuration refused'
    )]);
    // A configuration refusal blocks an intended run, so it needs the same
    // owner-attention evidence as any other non-complete run, deduplicated by
    // run id.
    recordSmsOwnerAlertUnderLock_(runId, {
      status: reasonCode, classes: ['STATUS_' + reasonCode], counts: {},
    }, 'SMS owner alert: configuration refused (' + reasonCode + ')');
    return { run_id: runId, status: reasonCode };
  });
}

/**
 * LIVE SMS dispatch entry point. The caller chooses the gate; this function
 * never broadens it. Trigger: 'SCHEDULED'; an explicit owner path would pass
 * 'OWNER'. TEST uses runTestSmsDispatchInternal_ instead.
 */
function runSmsDispatchForDate_(runDateArg, gateName, options) {
  options = options || {};
  applySmsGate_(gateName);

  var data = options.snapshot || readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDateArg, sources.timeZone);
  if (!resolved.ok) {
    return smsDispatchResult_('BLOCKED_CONFIG', 'INVALID_RUN_DATE', {
      errors: [resolved.error], run_date: runDateArg || '',
    });
  }

  var now = smsNowDate_(options);
  var config = buildSmsDeliverySettings_(data.Settings || [], sources.properties, now, {
    tenantRows: data.Tenants || [],
  });
  if (!config.ok) {
    var blockedStatus = config.reasonCode === 'BLOCKED_KILL_SWITCH'
      ? 'BLOCKED_KILL_SWITCH' : 'BLOCKED_CONFIG';
    recordBlockedSmsRun_(resolved.date, resolveSmsMode_(sources.properties),
      blockedStatus, config.reasonCode + (config.detail ? ': ' + config.detail : ''));
    return smsDispatchResult_(blockedStatus, config.reasonCode, {
      mode: config.mode || SMS_MODE_DISABLED_,
      run_date: resolved.date,
      errors: [config.detail || config.reasonCode],
    });
  }

  if (config.mode !== SMS_MODE_LIVE_) {
    return smsDispatchResult_('MODE_NOT_LIVE', 'SMS_MODE_NOT_LIVE', {
      mode: config.mode, run_date: resolved.date,
    });
  }

  var nowIso = new Date(now.getTime()).toISOString();
  var dueTypes = determineDueNoticeTypes_(resolved.date, data.Leases || []);
  var marker = beginSmsRunUnderLock_(resolved.date, dueTypes, config.mode, nowIso, {
    staleAttemptMs: SMS_STALE_ATTEMPT_MS_,
  });
  if (!marker.proceed) {
    return smsDispatchResult_(marker.reasonCode, marker.reasonCode, {
      mode: config.mode, run_date: resolved.date,
      errors: [marker.detail || marker.reasonCode],
    });
  }

  sweepStaleSmsAttemptsUnderLock_(now.getTime(), { staleAttemptMs: SMS_STALE_ATTEMPT_MS_ });

  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: SMS_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: nowIso,
  });
  if (!preview.success) {
    var previewResult = smsDispatchResult_('FAILED', preview.error_code || 'SMS_PREVIEW_FAILED', {
      mode: config.mode, run_date: resolved.date,
      run_ids: Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; }),
      errors: preview.errors || [],
    });
    rewriteSmsRunLogsUnderLock_(marker, previewResult, config, nowIso);
    return previewResult;
  }

  var plan = buildSmsWorkPlan_(preview, {
    config: config,
    tenantRows: data.Tenants || [],
    sendLogRows: data.SendLog || [],
    runRows: data.RunLog || [],
    templates: data.Templates || [],
    landlordRows: data.Landlords || [],
    reconciliationRows: data.Reconciliation || [],
    timeZone: sources.timeZone,
    snapshottedAtMs: now.getTime(),
  });
  if (!plan.ok) {
    var planResult = smsDispatchResult_(plan.reasonCode, plan.reasonCode, {
      mode: config.mode, run_date: resolved.date,
      run_ids: Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; }),
      errors: plan.errors || [],
    });
    rewriteSmsRunLogsUnderLock_(marker, planResult, config, nowIso);
    return planResult;
  }

  var guardData = options.guardData || readLedgerSnapshot_();
  var guardAtMs = smsClock_(options)();
  var guardPreview = buildNotificationPreview_(guardData, resolved.date, {
    timeZone: sources.timeZone,
    types: SMS_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: new Date(guardAtMs).toISOString(),
  });

  var result = executeSmsPlan_(plan, config, marker, {
    guardData: guardData,
    guardPreview: guardPreview,
    runStartMs: now.getTime(),
    guardAtMs: guardAtMs,
    clock: options.clock,
    transport: options.transport,
    actor: gateName === 'SCHEDULED' ? 'scheduled' : 'owner',
  });
  result.run_date = resolved.date;
  result.run_ids = Object.keys(marker.runIds).map(function (k) { return marker.runIds[k]; });
  result.suppressed_by_plan = plan.suppressed;
  result.held_by_plan = plan.held;

  rewriteSmsRunLogsUnderLock_(marker, result, config,
    new Date(smsClock_(options)()).toISOString());
  return result;
}

/** Record one TEST run row. TEST never writes SendLog. */
function recordSmsTestRun_(today, status, counts, summary) {
  return withLock_(function () {
    var runRows = getRows_('RunLog') || [];
    var runId = buildSmsRunId_(today, 'TEST_SEND', SMS_MODE_TEST_, 1);
    var sequence = 2;
    while (existingRunRow_(runRows, runId)) {
      runId = buildSmsRunId_(today, 'TEST_SEND', SMS_MODE_TEST_, sequence);
      sequence++;
    }
    appendRows_('RunLog', [{
      run_id: runId,
      job_name: 'SMS_TEST_SEND',
      scheduled_for: today,
      started_at: ledgerNowIso_(),
      ended_at: ledgerNowIso_(),
      status: status,
      eligible_count: counts.planned || 0,
      sent_count: counts.sent || 0,
      held_count: counts.held || 0,
      failed_count: counts.failed || 0,
      error_summary: summary || '',
    }]);
    return runId;
  });
}

/**
 * At most three representative TEST sends, one per due workflow, to the
 * allowlisted test recipients. Never writes SendLog. Owner-gated; the
 * Internal variant exists only so tests can inject a fake transport.
 */
function runTestSmsDispatch_(runDate, maxSends, confirmation, options) {
  requireOwner_();
  return runTestSmsDispatchInternal_(runDate, maxSends, confirmation, options);
}

function runTestSmsDispatchInternal_(runDate, maxSends, confirmation, options) {
  options = options || {};
  if (String(confirmation || '').trim() !== SMS_CONFIRM_RUN_TEST_) {
    return { success: false, error_code: 'CONFIRMATION_REQUIRED',
      errors: ['Exact confirmation phrase is required.'] };
  }
  var data = options.snapshot || readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var now = smsNowDate_(options);
  var config = buildSmsDeliverySettings_(data.Settings || [], sources.properties, now, {
    tenantRows: data.Tenants || [],
  });
  if (!config.ok) {
    return { success: false, error_code: config.reasonCode,
      errors: [config.detail || config.reasonCode] };
  }
  if (config.mode !== SMS_MODE_TEST_ || config.environment !== 'DEV') {
    return { success: false, error_code: 'SMS_MODE_NOT_TEST',
      errors: ['TEST sends require DEV with SMS_SEND_MODE=TEST.'] };
  }
  var adapter = smsAdapterConfigOrRefusal_();
  if (!adapter.ok) {
    return { success: false, error_code: adapter.reasonCode, errors: [adapter.detail] };
  }

  var resolved = resolveNotificationRunDate_(runDate, sources.timeZone);
  if (!resolved.ok) {
    return { success: false, error_code: 'INVALID_RUN_DATE', errors: [resolved.error] };
  }
  var limit = parseInt(maxSends, 10);
  if (isNaN(limit) || limit < 1) { limit = 1; }
  if (limit > 3) { limit = 3; }

  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: SMS_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: new Date(now.getTime()).toISOString(),
  });
  if (!preview.success) {
    return { success: false, error_code: preview.error_code || 'SMS_PREVIEW_FAILED',
      errors: preview.errors || [] };
  }
  var plan = buildSmsWorkPlan_(preview, {
    config: config,
    tenantRows: data.Tenants || [],
    sendLogRows: data.SendLog || [],
    runRows: data.RunLog || [],
    templates: data.Templates || [],
    landlordRows: data.Landlords || [],
    reconciliationRows: data.Reconciliation || [],
    timeZone: sources.timeZone,
    snapshottedAtMs: now.getTime(),
  });
  if (!plan.ok) {
    return { success: false, error_code: plan.reasonCode, errors: plan.errors || [] };
  }

  var selected = [];
  var seenTypes = {};
  for (var i = 0; i < plan.items.length && selected.length < limit; i++) {
    var item = plan.items[i];
    if (seenTypes[item.notice_type]) { continue; }
    seenTypes[item.notice_type] = true;
    selected.push(item);
  }
  if (selected.length === 0) {
    return { success: false, error_code: 'NO_ELIGIBLE_TEST_DECISIONS',
      errors: ['No eligible SMS decision exists for this date within the caps.'] };
  }

  var testPlan = {
    ok: true, mode: config.mode, run_date: resolved.date,
    items: selected, held: [], suppressed: [],
    recipients: selected.length,
    segments: selected.reduce(function (sum, entry) { return sum + entry.segments; }, 0),
  };
  var guardData = options.guardData || data;
  var guardPreview = buildNotificationPreview_(guardData, resolved.date, {
    timeZone: sources.timeZone,
    types: SMS_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: new Date(now.getTime()).toISOString(),
  });
  var result = executeSmsPlan_(testPlan, config, null, {
    guardData: guardData,
    guardPreview: guardPreview,
    runStartMs: now.getTime(),
    guardAtMs: now.getTime(),
    clock: function () { return now.getTime(); },
    transport: options.transport,
    actor: 'owner',
  });

  if (String(result.status || '').indexOf('BLOCKED_') === 0) {
    return {
      success: false,
      error_code: result.reasonCode || result.stopped_reason || 'SMS_TEST_BLOCKED',
      errors: ['The TEST dispatch was blocked before any message was accepted.'],
      counts: result.counts,
      results: result.exceptions,
    };
  }

  var testComplete = result.counts.planned > 0 &&
    result.counts.accepted === result.counts.planned &&
    result.counts.failed === 0 && result.counts.unknown === 0 &&
    result.counts.held === 0;
  var runId = recordSmsTestRun_(resolved.date,
    testComplete ? 'TEST_SEND_COMPLETE' : 'TEST_SEND_PARTIAL',
    { planned: result.counts.planned, sent: result.counts.accepted,
      held: result.counts.held, failed: result.counts.failed },
    'test_sms=' + result.counts.accepted + '; failed=' + result.counts.failed +
      '; unknown=' + result.counts.unknown + '; segments=' + result.segments +
      '; cost_cents=' + (result.estimated_cost_cents || 0));

  return {
    success: testComplete,
    run_id: runId,
    results: result.exceptions,
    counts: {
      planned: result.counts.planned, sent: result.counts.accepted,
      held: result.counts.held, failed: result.counts.failed,
      unknown: result.counts.unknown,
    },
    segments: result.segments,
    delivery_note: 'ACCEPTED means accepted by the provider, not delivered.',
  };
}

/**
 * Trigger-safe SMS entry. Not installed by this change. It refuses every
 * non-LIVE mode and never installs a trigger.
 */
function dailySmsDispatcher_() {
  requireScheduledOwner_();
  var mode = resolveSmsMode_(readSmsScriptProperties_());
  if (mode !== SMS_MODE_LIVE_) {
    return smsDispatchResult_('MODE_NOT_LIVE', 'SMS_MODE_NOT_LIVE', { mode: mode });
  }
  var dispatchGuard = schedulerLiveDispatchGuard_();
  if (!dispatchGuard.allowed) {
    return smsDispatchResult_('BLOCKED', dispatchGuard.error_code, {
      mode: mode,
      activation_state: dispatchGuard.state,
      errors: [dispatchGuard.message],
    });
  }
  return runSmsDispatchForDate_('', 'SCHEDULED');
}

/**
 * Optional dual-channel orchestrator. Email and SMS are executed in isolated
 * try/catch blocks: a failure in one channel cannot suppress the other.
 */
function dispatchScheduledChannels_() {
  requireScheduledOwner_();
  // A live channel requires a verified ACTIVE activation boundary. Check once
  // before either channel runs; each entry point re-checks independently too.
  var dispatchGuard = schedulerLiveDispatchGuard_();
  if (!dispatchGuard.allowed) {
    var blockedModes = notificationChannelModes_();
    return {
      success: false,
      activation_state: dispatchGuard.state,
      email: schedulerBlockedDispatchResult_(dispatchGuard),
      sms: smsDispatchResult_('BLOCKED', dispatchGuard.error_code, {
        mode: blockedModes.sms,
        activation_state: dispatchGuard.state,
        errors: [dispatchGuard.message],
      }),
    };
  }
  var emailResult;
  try {
    emailResult = dailyDispatcher_();
  } catch (error) {
    emailResult = { success: false, error_code: 'EMAIL_DISPATCH_THREW',
      errors: [String(error && error.message ? error.message : error)] };
  }
  var smsResult;
  try {
    smsResult = dailySmsDispatcher_();
  } catch (error2) {
    smsResult = { success: false, error_code: 'SMS_DISPATCH_THREW',
      errors: [String(error2 && error2.message ? error2.message : error2)] };
  }
  return {
    success: !!(emailResult && emailResult.success !== false) &&
      !!(smsResult && smsResult.success !== false),
    email: emailResult,
    sms: smsResult,
  };
}
