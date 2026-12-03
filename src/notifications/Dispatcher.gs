/**
 * INC-06 dry-run orchestration and evidence.
 *
 * Reads one workbook snapshot, composes the pure preview, and (only when the
 * owner explicitly requests a recorded run) appends RunLog/AuditLog evidence.
 * It never writes SendLog, financial tabs, holds, templates or reconciliation,
 * never installs a trigger and never contacts a provider.
 */

var NOTIFICATION_EVIDENCE_MAX_CELL_ = 45000;
var MISSED_RUN_REVIEW_DAYS_ = 31;

/**
 * INC-13: one operational vocabulary for every recorded run status. A run is
 * never reported as delivered; the distinction is about the run's own
 * completeness and whether it was expected to run at all.
 */
function classifyNotificationRunState_(status) {
  var value = String(status === undefined || status === null ? '' : status).toUpperCase();
  if (!value) {return 'UNKNOWN';}
  if (value === 'MODE_NOT_LIVE' || value === 'SMS_MODE_NOT_LIVE' ||
      value === 'DISABLED' || value === 'INTENTIONALLY_DISABLED') {
    return 'DISABLED';
  }
  if (value.indexOf('PARTIAL') !== -1) {return 'PARTIAL';}
  if (value === 'COMPLETE' || value === 'DRY_RUN_COMPLETE' ||
      value === 'TEST_SEND_COMPLETE' || value === 'DRY_RUN_NO_WORKFLOW') {
    return 'COMPLETED';
  }
  if (value === 'RUNNING') {return 'RUNNING';}
  if (value === 'INTERRUPTED') {return 'UNKNOWN';}
  if (value === 'UNKNOWN_REVIEW' || value.indexOf('UNKNOWN') !== -1) {return 'UNKNOWN';}
  if (value.indexOf('FAILED') !== -1 || value.indexOf('BLOCKED') !== -1 ||
      value.indexOf('EXHAUSTED') !== -1 || value.indexOf('REFUSED') !== -1 ||
      value.indexOf('ABORTED') !== -1) {
    return 'FAILED';
  }
  return 'UNKNOWN';
}

/** Aggregate operational health from recorded run rows. Read-only. */
function buildSchedulerRunHealth_(runRows) {
  var counts = {
    COMPLETED: 0, FAILED: 0, PARTIAL: 0, UNKNOWN: 0, RUNNING: 0, DISABLED: 0,
  };
  var latest = null;
  for (var i = 0; i < (runRows || []).length; i++) {
    var run = runRows[i];
    var state = classifyNotificationRunState_(run.status);
    if (counts[state] === undefined) {counts[state] = 0;}
    counts[state]++;
    var candidate = {
      run_id: String(run.run_id || ''),
      job_name: String(run.job_name || ''),
      scheduled_for: normalizeDateOnlyValue_(run.scheduled_for),
      started_at: normalizeTimestampValue_(run.started_at),
      state: state,
      status: String(run.status || ''),
    };
    if (!latest) {latest = candidate; continue;}
    var byDate = compareDateOnly_(candidate.scheduled_for, latest.scheduled_for);
    if (byDate > 0 || (byDate === 0 && candidate.started_at > latest.started_at) ||
        (byDate === 0 && candidate.started_at === latest.started_at &&
          candidate.run_id > latest.run_id)) {
      latest = candidate;
    }
  }
  // Historical partial/failed runs are retained in the counts, but current
  // health is judged from the latest run so an old incident cannot mark the
  // scheduler unhealthy forever after a later successful run.
  var attention = !!latest &&
    ['RUNNING', 'PARTIAL', 'UNKNOWN', 'FAILED'].indexOf(latest.state) !== -1;
  return {
    latest: latest,
    state_counts: counts,
    attention_required: attention,
    healthy: !!latest && (latest.state === 'COMPLETED' || latest.state === 'DISABLED') &&
      !attention,
  };
}

/** Current email/SMS delivery modes for run expectations, without throwing. */
function notificationChannelModes_() {
  var emailMode = 'DISABLED';
  var smsMode = 'DISABLED';
  // A malformed/unreadable mode is not evidence that delivery is intentionally
  // disabled. Report it so missed-run review fails closed instead of dismissing
  // a real outage as "intentionally disabled".
  try {emailMode = resolveEmailMode_(readEmailScriptProperties_());} catch (_e) {emailMode = 'INVALID';}
  try {smsMode = resolveSmsMode_(readSmsScriptProperties_());} catch (_e2) {smsMode = 'INVALID';}
  return { email: emailMode, sms: smsMode };
}

/** Remove contact-shaped text from free-text evidence (for example force reasons). */
function redactContactText_(text) {
  var value = String(text === undefined || text === null ? '' : text);
  value = value.replace(
    /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g,
    '[redacted-email]'
  );
  value = value.replace(/\+[1-9]\d{7,14}/g, '[redacted-phone]');
  value = value.replace(/\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/g, '[redacted-phone]');
  return value;
}

function safeGetRows_(tabName) {
  try {
    if (!getSheetByName_(tabName)) {return [];}
    return getRows_(tabName) || [];
  } catch (_e) {
    return [];
  }
}

/** Resolve time zone sources without using UTC as a scheduling fallback. */
function notificationTimezoneSources_(data) {
  var properties = {};
  try {
    properties = PropertiesService.getScriptProperties().getProperties() || {};
  } catch (_e) {
    properties = {};
  }
  var settings = settingsRowsToMap_((data && data.Settings) || []);
  var scriptTimeZone = '';
  try {
    scriptTimeZone = Session.getScriptTimeZone();
  } catch (_e2) {
    scriptTimeZone = '';
  }
  var appTimeZone = properties.APP_TIME_ZONE !== undefined
    ? String(properties.APP_TIME_ZONE).trim() : '';
  var settingsTimeZone = settings.timezone || '';
  return {
    properties: properties,
    appTimeZone: appTimeZone,
    settingsTimeZone: settingsTimeZone,
    scriptTimeZone: scriptTimeZone,
    timeZone: resolveNotificationTimeZone_({
      appTimeZone: appTimeZone,
      settingsTimeZone: settingsTimeZone,
      scriptTimeZone: scriptTimeZone,
    }),
  };
}

function resolveNotificationRunDate_(runDate, timeZone) {
  if (runDate !== undefined && runDate !== null && runDate !== '') {
    var normalized = normalizeDateOnlyValue_(runDate);
    if (!isValidDateOnly_(normalized)) {
      return { ok: false, date: null, error: 'runDate must be a valid YYYY-MM-DD date.' };
    }
    return { ok: true, date: normalized };
  }
  if (!isValidTimeZone_(timeZone)) {
    return {
      ok: false, date: null,
      error: 'No valid property time zone is available to resolve today.',
    };
  }
  return { ok: true, date: localDateString_(new Date(), timeZone) };
}

function summarizeReasonCounts_(reasonCounts) {
  var parts = [];
  var keys = Object.keys(reasonCounts || {}).sort();
  for (var i = 0; i < keys.length; i++) {
    parts.push(keys[i] + '=' + reasonCounts[keys[i]]);
  }
  return parts.join(', ');
}

function buildRunLogRow_(runId, noticeType, runDate, preview, workflow, status, nowIso) {
  var counts = workflow ? workflow.counts : emptyWorkflowCounts_();
  var reasonCounts = workflow ? workflow.reason_counts : {};
  var readiness = '';
  if (workflow && noticeType === 'OVERDUE_RENT') {
    readiness = 'stored=' + workflow.stored_readiness +
      ', effective_ready=' + (workflow.effective_ready ? 'true' : 'false') +
      ', blockers=' + (workflow.blockers || []).length;
  }
  return {
    run_id: runId,
    job_name: noticeType,
    scheduled_for: runDate,
    started_at: preview.generated_at || nowIso,
    ended_at: nowIso,
    status: status,
    eligible_count: counts.eligible_tenants,
    sent_count: 0,
    held_count: counts.suppressed_channel_rows,
    failed_count: counts.failed_channel_rows,
    error_summary: [
      'reasons: ' + (summarizeReasonCounts_(reasonCounts) || 'none'),
      readiness,
    ].filter(Boolean).join('; '),
  };
}

function redactDecisionForEvidence_(decision) {
  return {
    event_key: decision.event_key,
    channel: decision.channel,
    decision: decision.decision,
    reason_code: decision.reason_code,
    amount_snapshot_cents: decision.amount_snapshot_cents,
    template_id: decision.template_id,
    template_version: decision.template_version,
    recipient_masked: decision.recipient_masked,
    hold_ids: decision.hold_ids || [],
  };
}

/**
 * Compact, redacted evidence JSON. If a single AuditLog cell would be too
 * large, store counts, event keys and a deterministic digest instead of
 * truncating silently.
 */
function buildRedactedWorkflowEvidence_(preview, noticeType, workflow, options) {
  var decisions = (workflow ? workflow.decisions : []).map(redactDecisionForEvidence_);
  var full = {
    mode: 'DRY_RUN',
    run_date: preview.run_date,
    notice_type: noticeType,
    property_time_zone: preview.property_time_zone,
    snapshot_at: preview.generated_at,
    force: !!(options && options.force),
    force_reason: options && options.reason ? redactContactText_(options.reason) : '',
    counts: workflow ? workflow.counts : emptyWorkflowCounts_(),
    reason_counts: workflow ? workflow.reason_counts : {},
    stored_readiness: workflow ? workflow.stored_readiness : '',
    effective_ready: workflow ? workflow.effective_ready : false,
    blocker_types: workflow
      ? (workflow.blockers || []).map(function (blocker) { return blocker.type; })
      : [],
    decisions: decisions,
  };
  var text = JSON.stringify(full);
  if (text.length <= NOTIFICATION_EVIDENCE_MAX_CELL_) {return text;}

  var compact = {
    mode: 'DRY_RUN',
    run_date: preview.run_date,
    notice_type: noticeType,
    property_time_zone: preview.property_time_zone,
    snapshot_at: preview.generated_at,
    force: !!(options && options.force),
    force_reason: options && options.reason ? redactContactText_(options.reason) : '',
    counts: workflow ? workflow.counts : emptyWorkflowCounts_(),
    reason_counts: workflow ? workflow.reason_counts : {},
    event_keys: decisions.map(function (decision) { return decision.event_key; }),
    digest: stableDigest_(text),
    note: 'Full decision evidence is reproducible from the same snapshot.',
  };
  return JSON.stringify(compact);
}

function existingRunRow_(runRows, runId) {
  for (var i = 0; i < (runRows || []).length; i++) {
    if (String(runRows[i].run_id || '') === runId) {return runRows[i];}
  }
  return null;
}

/** Any recorded run for a job/date, including a historical test run. */
function findRunRowByJobDate_(runRows, jobName, runDate) {
  for (var i = 0; i < (runRows || []).length; i++) {
    if (String(runRows[i].job_name || '') !== jobName) {continue;}
    if (normalizeDateOnlyValue_(runRows[i].scheduled_for) === runDate) {return runRows[i];}
  }
  return null;
}

/**
 * A preview (recorded dry run) proves the owner previewed a date; it does not
 * prove the scheduled workflow executed. Preview rows use a deterministic
 * `-DRY` run id and a `DRY_RUN_*` status. They must never make a missed
 * scheduled run look complete.
 */
function isPreviewRunRow_(row) {
  var runId = String((row && row.run_id) || '');
  if (/-DRY(-R\d+)?$/.test(runId)) {return true;}
  return String((row && row.status) || '').indexOf('DRY_RUN') === 0;
}

/** A scheduled (non-preview) run for a job/date, or null. */
function findScheduledRunRowByJobDate_(runRows, jobName, runDate) {
  for (var i = 0; i < (runRows || []).length; i++) {
    var row = runRows[i];
    if (isPreviewRunRow_(row)) {continue;}
    if (String(row.job_name || '') !== jobName) {continue;}
    if (normalizeDateOnlyValue_(row.scheduled_for) === runDate) {return row;}
  }
  return null;
}

/**
 * Live dispatch requires a verified ACTIVE scheduler activation boundary. Dry
 * runs and TEST dispatches are not blocked by activation state (they deliver
 * nothing), but a LIVE email or SMS dispatch is refused whenever the explicit
 * trigger/evidence state cannot prove that the scheduler is active.
 *
 * Read-only: it never installs, removes or repairs a trigger and never replays
 * a missed run.
 */
function schedulerLiveDispatchGuard_() {
  var modes = notificationChannelModes_();
  var liveRequested = modes.email === 'LIVE' || modes.sms === 'LIVE';
  // A mode that could not be resolved is not safe evidence that delivery is
  // off. Evaluate activation state so a transient read failure cannot skip the
  // live-dispatch boundary while the next mode read succeeds as LIVE.
  var modeUnknown = modes.email === 'INVALID' || modes.sms === 'INVALID';
  if (!liveRequested && !modeUnknown) {
    return { allowed: true, required: false, state: 'NOT_REQUIRED', activation: null };
  }
  var activation = schedulerActivationState_(
    safeGetRows_('AuditLog'), schedulerInstallationState_()
  );
  if (activation.state === SCHEDULER_STATE_ACTIVE_) {
    return { allowed: true, required: true, state: activation.state, activation: activation };
  }
  return {
    allowed: false,
    required: true,
    state: activation.state,
    activation: activation,
    error_code: 'SCHEDULER_ACTIVATION_REVIEW_REQUIRED',
    message: 'Live dispatch is blocked because the scheduler activation state is ' +
      activation.state + '. Review the activation evidence before sending.',
  };
}

/** Fail-closed scheduled-result shape used when the live dispatch guard blocks. */
function schedulerBlockedDispatchResult_(guard) {
  return {
    success: false,
    mode: 'BLOCKED',
    error_code: guard.error_code || 'SCHEDULER_ACTIVATION_REVIEW_REQUIRED',
    activation_state: guard.state,
    errors: [guard.message || 'Live dispatch is blocked by the scheduler activation state.'],
    warnings: [],
    workflows: {},
    due_types: [],
  };
}

function nextForcedSequence_(runRows, runDate, noticeType) {
  var sequence = 2;
  while (existingRunRow_(runRows, buildDryRunRunId_(runDate, noticeType, sequence))) {
    sequence++;
  }
  return sequence;
}

/**
 * Attach the deterministic run id and recorded state to every workflow. This
 * is read-only; it never implies a row was written.
 */
function attachRunEvidenceIds_(preview, runRows) {
  if (!preview.success) {return preview;}
  if (preview.due_types.length === 0) {
    var noneId = buildDryRunRunId_(preview.run_date, 'NONE', 1);
    var noneExisting = existingRunRow_(runRows, noneId);
    preview.run_log_id = noneExisting ? String(noneExisting.run_id) : noneId;
    preview.already_recorded = !!noneExisting;
    return preview;
  }
  for (var i = 0; i < preview.due_types.length; i++) {
    var type = preview.due_types[i];
    var baseId = buildDryRunRunId_(preview.run_date, type, 1);
    var existing = existingRunRow_(runRows, baseId);
    var workflow = preview.workflows[type];
    if (!workflow) {continue;}
    workflow.run_log_id = existing ? String(existing.run_id) : baseId;
    workflow.already_recorded = !!existing;
  }
  return preview;
}

/** Record dry-run evidence under the script lock. Returns a per-type map. */
function recordDryRunEvidence_(preview, options, runRows) {
  runRows = runRows || [];
  var now = ledgerNowIso_();
  var newRows = [];
  var auditEntries = [];
  var recorded = {};
  var alreadyRecorded = {};

  if (!preview.success) {
    var failedType = 'NONE';
    var failedBase = buildDryRunRunId_(preview.run_date || '00000000', failedType, 1);
    var failedExisting = existingRunRow_(runRows, failedBase);
    if (failedExisting && !options.force) {
      return { recorded: {}, already_recorded: { NONE: String(failedExisting.run_id) } };
    }
    var failedId = failedExisting
      ? buildDryRunRunId_(preview.run_date || '00000000', failedType,
        nextForcedSequence_(runRows, preview.run_date || '00000000', failedType))
      : failedBase;
    var failedRow = {
      run_id: failedId,
      job_name: 'NONE',
      scheduled_for: preview.run_date || '',
      started_at: preview.generated_at || now,
      ended_at: now,
      status: 'DRY_RUN_FAILED',
      eligible_count: 0,
      sent_count: 0,
      held_count: 0,
      failed_count: 1,
      error_summary: (preview.error_code ? preview.error_code + ': ' : '') +
        (preview.errors || []).join(' | '),
    };
    newRows.push(failedRow);
    auditEntries.push(buildAuditEntry_(
      'NOTIFICATION_DRY_RUN_FAILED', 'NOTIFICATION_RUN', failedId, null,
      JSON.stringify({ mode: 'DRY_RUN', run_date: preview.run_date,
        error_code: preview.error_code || 'ERROR', errors: preview.errors || [] }),
      'Dry run failed before any decision was produced'
    ));
    appendRows_('RunLog', newRows);
    appendAuditEntriesUnderLock_(auditEntries);
    return { recorded: { NONE: failedId }, already_recorded: {} };
  }

  // Record effective automatic pause resumption once per pause window. This is
  // a write path; previews and reads never mutate a tenant.
  recordExpiredPauseResumptionsUnderLock_(preview.run_date);

  var types = preview.due_types.length > 0 ? preview.due_types : ['NONE'];
  for (var t = 0; t < types.length; t++) {
    var type = types[t];
    var baseId = buildDryRunRunId_(preview.run_date, type, 1);
    var existing = existingRunRow_(runRows, baseId);
    if (existing && !(options && options.force)) {
      recorded[type] = String(existing.run_id);
      alreadyRecorded[type] = String(existing.run_id);
      continue;
    }
    var runId = baseId;
    if (existing && options && options.force) {
      runId = buildDryRunRunId_(preview.run_date, type,
        nextForcedSequence_(runRows, preview.run_date, type));
    }

    var workflow = type === 'NONE' ? null : preview.workflows[type];
    var status = type === 'NONE' ? 'DRY_RUN_NO_WORKFLOW' : 'DRY_RUN_COMPLETE';
    var row = buildRunLogRow_(runId, type, preview.run_date, preview, workflow, status, now);
    newRows.push(row);
    runRows.push(row);
    recorded[type] = runId;

    auditEntries.push(buildAuditEntry_(
      'NOTIFICATION_DRY_RUN', 'NOTIFICATION_RUN', runId, null,
      buildRedactedWorkflowEvidence_(preview, type, workflow, options),
      'Dry run recorded for ' + type + ' on ' + preview.run_date +
        (options && options.force ? ' (forced: ' + redactContactText_(options.reason) + ')' : '')
    ));
  }

  if (newRows.length > 0) {
    appendRows_('RunLog', newRows);
    appendAuditEntriesUnderLock_(auditEntries);
  }
  return { recorded: recorded, already_recorded: alreadyRecorded };
}

/**
 * Compute a preview from the live workbook snapshot. When `record` is true the
 * owner-authorized caller has already passed the owner gate.
 */
function buildNotificationPreviewFromWorkbook_(runDate, options, record) {
  options = options || {};
  if (options.force && !String(options.reason || '').trim()) {
    return {
      success: false, mode: 'DRY_RUN', run_date: runDate || null,
      error_code: 'FORCE_REASON_REQUIRED',
      errors: ['force requires a non-empty reason.'],
      warnings: [], workflows: {}, due_types: [],
    };
  }

  // A recorded run must read the workbook for the first time *after* it owns
  // the lock. Otherwise an execution can take its snapshot before a competing
  // run writes and then append duplicate evidence from stale rows.
  if (record) {
    return withLock_(function () {
      return computeNotificationPreview_(runDate, options, true);
    }, 120000);
  }
  return computeNotificationPreview_(runDate, options, false);
}

function computeNotificationPreview_(runDate, options, recordInsideLock) {
  var data = options.snapshot || readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDate, sources.timeZone);
  if (!resolved.ok) {
    return {
      success: false, mode: 'DRY_RUN', run_date: null,
      error_code: 'INVALID_RUN_DATE', errors: [resolved.error],
      warnings: [], workflows: {}, due_types: [],
    };
  }

  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: options.types,
    scriptProperties: sources.properties,
    nowIso: ledgerNowIso_(),
  });

  var runRows = safeGetRows_('RunLog');
  attachRunEvidenceIds_(preview, runRows);

  if (recordInsideLock) {
    var evidence = recordDryRunEvidence_(preview, options, safeGetRows_('RunLog'));
    for (var type in evidence.recorded) {
      if (!Object.prototype.hasOwnProperty.call(evidence.recorded, type)) {continue;}
      if (type !== 'NONE' && preview.workflows[type]) {
        preview.workflows[type].run_log_id = evidence.recorded[type];
        preview.workflows[type].already_recorded = !!evidence.already_recorded[type];
      }
    }
    preview.recorded = evidence.recorded;
    preview.already_recorded = evidence.already_recorded;
  }

  return preview;
}

/** Owner-only read-only preview. Writes nothing. */
function previewNotifications(runDate, options) {
  requireOwner_();
  return buildNotificationPreviewFromWorkbook_(runDate, options || {}, false);
}

/**
 * Owner-only recorded dry run. Writes RunLog and AuditLog only, idempotently.
 */
function runNotificationDryRun(runDate, options) {
  requireOwner_();
  options = options || {};
  if (options.force && !String(options.reason || '').trim()) {
    return {
      success: false, mode: 'DRY_RUN', run_date: runDate || null,
      error_code: 'FORCE_REASON_REQUIRED',
      errors: ['force requires a non-empty reason.'],
      warnings: [], workflows: {}, due_types: [],
    };
  }
  return buildNotificationPreviewFromWorkbook_(runDate, options, true);
}

/** Owner-only recent reminder activity for the Reminders page. Read-only. */
function getRecentReminders(limit) {
  return getRecentReminders_(limit);
}

/** Owner-only due/missed schedule summary. Read-only. */
function getNotificationScheduleStatus(runDate) {
  requireOwner_();
  var data = readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDate, sources.timeZone);
  if (!resolved.ok) {
    return {
      success: false, mode: 'DRY_RUN', errors: [resolved.error],
      due_types: [], workflows: [], missed: [], next_dates: {},
    };
  }

  var timeZone = sources.timeZone;
  if (!isValidTimeZone_(timeZone)) {
    return {
      success: false, mode: 'DRY_RUN', error_code: 'TIME_ZONE_UNAVAILABLE',
      errors: ['No valid property time zone is available.'],
      due_types: [], workflows: [], missed: [], next_dates: {},
    };
  }

  var leases = data.Leases || [];
  var runRows = safeGetRows_('RunLog');
  var dueTypes = determineDueNoticeTypes_(resolved.date, leases);
  var workflows = [];
  for (var i = 0; i < dueTypes.length; i++) {
    var type = dueTypes[i];
    var runId = buildDryRunRunId_(resolved.date, type, 1);
    var dryRunRow = existingRunRow_(runRows, runId);
    var anyRun = findRunRowByJobDate_(runRows, type, resolved.date);
    workflows.push({
      notice_type: type,
      due: true,
      evidence_status: anyRun ? 'RECORDED' : 'NOT_RECORDED',
      run_log_id: anyRun ? String(anyRun.run_id) : runId,
      dry_run_run_log_id: runId,
      dry_run_recorded: !!dryRunRow,
      status: anyRun ? String(anyRun.status || '') : '',
    });
  }

  var missed = [];
  var modes = notificationChannelModes_();
  var invalidModes = modes.email === 'INVALID' || modes.sms === 'INVALID';
  var deliveryExpectation = (modes.email === 'LIVE' || modes.sms === 'LIVE')
    ? 'LIVE' : (invalidModes ? 'UNKNOWN' : 'DISABLED');
  // The assessment is bounded by the explicit activation boundary persisted
  // under the AuditLog, not by RunLog evidence: a missed first execution has no
  // RunLog row, and a preview (recorded dry run) never proves a scheduled
  // workflow completed. Dates before activation and dates inside an
  // intentionally disabled interval are not assessed.
  var scheduler = schedulerInstallationState_();
  var activation = schedulerActivationState_(safeGetRows_('AuditLog'), scheduler);
  var activationDate = activation.activation_date;
  if (activation.assessment_available) {
    for (var back = 1; back <= MISSED_RUN_REVIEW_DAYS_; back++) {
      var day = addDaysToDateOnly_(resolved.date, -back);
      if (!day || !isDateInSchedulerActiveInterval_(activation.intervals, day)) {continue;}
      var dayTypes = determineDueNoticeTypes_(day, leases);
      for (var d = 0; d < dayTypes.length; d++) {
        var missedType = dayTypes[d];
        if (findScheduledRunRowByJobDate_(runRows, missedType, day)) {continue;}
        missed.push({
          notice_type: missedType,
          scheduled_for: day,
          status: 'MISSED',
          // A missed run while both channels are intentionally disabled is
          // expected, not an operational fault. It is reported for context but
          // is excluded from the actionable assessment. Nothing is ever
          // replayed automatically; the owner reviews it through the Reminders
          // page.
          intentionally_disabled: deliveryExpectation === 'DISABLED',
          review_required: deliveryExpectation !== 'DISABLED',
          config_error: invalidModes,
        });
      }
    }
  }

  return {
    success: true,
    mode: 'DRY_RUN',
    today: resolved.date,
    run_date: resolved.date,
    property_time_zone: timeZone,
    due_types: dueTypes,
    next_dates: nextScheduledDatesForNoticeTypes_(
      resolved.date, leases, NOTIFICATION_SCHEDULE_HORIZON_DAYS_
    ),
    latest_run: latestRunOutcome_(runRows),
    workflows: workflows,
    missed: missed,
    missed_review_days: MISSED_RUN_REVIEW_DAYS_,
    scheduling_activation_date: activationDate,
    scheduling_activation_state: activation.state,
    scheduling_activation_review_required: activation.review_required,
    scheduling_dispatch_blocked: activation.dispatch_blocked,
    scheduling_activation_issues: activation.issues,
    scheduling_intervals: activation.intervals.map(function (interval) {
      return { start: interval.start, end: interval.end, trigger_id: interval.trigger_id };
    }),
    scheduling_evidence_count: activation.evidence_count,
    missed_assessment_active: activation.assessment_available,
    delivery_expectation: deliveryExpectation,
    channel_modes: modes,
    run_health: buildSchedulerRunHealth_(runRows),
    scheduler_configured: scheduler.installed,
    scheduler_compatible: scheduler.compatible,
    scheduler_conflict: scheduler.conflict,
    scheduler_handler: scheduler.handler,
    scheduler_note: activation.review_required
      ? 'Scheduler activation state requires review (' + activation.state + '); live dispatch is blocked.'
      : (scheduler.installed
        ? 'Daily dual-channel scheduler is installed.'
        : 'Scheduler not installed; dry run only.'),
    errors: [],
  };
}

/**
 * Owner-only, read-only review of a missed scheduled run. It recomputes the
 * current eligibility for that date from current financial data, pauses,
 * consent, lease eligibility and prior submission evidence. It never replays,
 * retries or writes: recovery is an explicit owner action through the ordinary
 * preview/dispatch path.
 */
function getMissedRunReview_(runDate, _options) {
  requireOwner_();
  var data = readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDate, sources.timeZone);
  if (!resolved.ok) {
    return { success: false, run_date: null, errors: [resolved.error], auto_replay: false };
  }

  var today = localDateString_(new Date(), sources.timeZone);
  var earliest = isValidDateOnly_(today)
    ? addDaysToDateOnly_(today, -MISSED_RUN_REVIEW_DAYS_) : null;
  if (isValidDateOnly_(today) &&
      (compareDateOnly_(resolved.date, today) > 0 ||
        (earliest && compareDateOnly_(resolved.date, earliest) < 0))) {
    return {
      success: false, run_date: resolved.date, auto_replay: false,
      review_required: false, reason: 'OUTSIDE_REVIEW_WINDOW',
      errors: ['The requested date is outside the ' + MISSED_RUN_REVIEW_DAYS_ +
        '-day missed-run review window.'],
    };
  }

  var dueTypes = determineDueNoticeTypes_(resolved.date, data.Leases || []);
  var runRows = safeGetRows_('RunLog');
  var scheduler = schedulerInstallationState_();
  var activation = schedulerActivationState_(safeGetRows_('AuditLog'), scheduler);
  var activationDate = activation.activation_date;

  // An unverifiable or inconsistent activation state cannot establish that a
  // date was a missed scheduled run. It stays read-only and review-required;
  // live dispatch is blocked until the trigger/evidence disagreement is fixed.
  if (activation.review_required) {
    return {
      success: true, run_date: resolved.date, due_types: dueTypes,
      missed_types: [], auto_replay: false, review_required: true,
      reason: 'ACTIVATION_STATE_UNVERIFIED',
      scheduling_activation_date: activationDate,
      scheduling_activation_state: activation.state,
      scheduling_activation_issues: activation.issues,
      message: 'The scheduler activation state requires owner review (' +
        activation.state + '); no missed-run conclusion is made and nothing is replayed.',
      workflows: {}, errors: [],
    };
  }

  if (dueTypes.length === 0) {
    return {
      success: true, run_date: resolved.date, due_types: [],
      auto_replay: false, review_required: false, reason: 'NOT_DUE',
      message: 'No notification workflow was scheduled for this date.',
      workflows: {}, errors: [],
    };
  }

  // A date before the explicit activation boundary predates scheduling, so it
  // cannot be a missed scheduled run. A date inside an intentionally disabled
  // interval is an expected gap, never an outage.
  if (!activation.intervals.length ||
      compareDateOnly_(resolved.date, activation.intervals[0].start) < 0) {
    return {
      success: true, run_date: resolved.date, due_types: dueTypes,
      missed_types: [], auto_replay: false, review_required: false,
      reason: 'BEFORE_SCHEDULING_ACTIVATION',
      scheduling_activation_date: activationDate,
      scheduling_activation_state: activation.state,
      message: 'This date is before the explicit scheduler activation boundary; it is not a missed run.',
      workflows: {}, errors: [],
    };
  }
  if (!isDateInSchedulerActiveInterval_(activation.intervals, resolved.date)) {
    return {
      success: true, run_date: resolved.date, due_types: dueTypes,
      missed_types: [], auto_replay: false, review_required: false,
      intentionally_disabled: true, reason: 'SCHEDULER_DEACTIVATED_INTERVAL',
      scheduling_activation_date: activationDate,
      scheduling_activation_state: activation.state,
      message: 'The scheduler was intentionally disabled on this date; it is not a missed run.',
      workflows: {}, errors: [],
    };
  }

  // Only an actually unrecorded scheduled workflow is a missed run. A preview
  // (recorded dry run) does not establish scheduled completion.
  var missedTypes = dueTypes.filter(function (type) {
    return !findScheduledRunRowByJobDate_(runRows, type, resolved.date);
  });
  if (missedTypes.length === 0) {
    return {
      success: true, run_date: resolved.date, due_types: dueTypes,
      missed_types: [], auto_replay: false, review_required: false,
      reason: 'ALREADY_RECORDED',
      message: 'Run evidence already exists for this date; this is not a missed run.',
      workflows: {}, errors: [],
    };
  }

  var modes = notificationChannelModes_();
  var invalidModes = modes.email === 'INVALID' || modes.sms === 'INVALID';
  var deliveryExpectation = (modes.email === 'LIVE' || modes.sms === 'LIVE')
    ? 'LIVE' : (invalidModes ? 'UNKNOWN' : 'DISABLED');
  var reviewRequired = deliveryExpectation !== 'DISABLED';

  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: dueTypes,
    scriptProperties: sources.properties,
    nowIso: ledgerNowIso_(),
  });
  if (!preview.success) {
    return {
      success: false, run_date: resolved.date, due_types: dueTypes,
      auto_replay: false, review_required: true,
      errors: preview.errors || [preview.error_code || 'PREVIEW_FAILED'],
    };
  }

  var workflows = {};
  var previousSubmissionEvidence = 0;
  for (var t = 0; t < dueTypes.length; t++) {
    var type = dueTypes[t];
    var workflow = preview.workflows[type] || {};
    var compact = [];
    var decisions = workflow.decisions || [];
    for (var d = 0; d < decisions.length; d++) {
      var decision = decisions[d];
      // Count prior submission evidence independently of the current decision:
      // a tenant suppressed by a pause/operation must not hide that a prior
      // attempt already exists for the same event key.
      var priorEvidence = classifyEventKeySendLog_(data.SendLog || [], decision.event_key);
      if (priorEvidence.found) {previousSubmissionEvidence++;}
      compact.push({
        event_key: decision.event_key,
        tenant_id: decision.tenant_id,
        tenant_name: decision.tenant_name,
        channel: decision.channel,
        decision: decision.decision,
        reason_code: decision.reason_code,
        amount_snapshot_cents: decision.amount_snapshot_cents,
        duplicate_status: decision.duplicate_status,
      });
    }
    workflows[type] = {
      counts: workflow.counts || emptyWorkflowCounts_(),
      reason_counts: workflow.reason_counts || {},
      decisions: compact,
    };
  }

  return {
    success: true,
    run_date: resolved.date,
    due_types: dueTypes,
    missed_types: missedTypes,
    auto_replay: false,
    review_required: reviewRequired,
    intentionally_disabled: deliveryExpectation === 'DISABLED',
    config_error: invalidModes,
    channel_modes: modes,
    previous_submission_evidence: previousSubmissionEvidence,
    property_time_zone: preview.property_time_zone,
    workflows: workflows,
    message: reviewRequired
      ? 'Review only. Nothing is sent or replayed automatically; use the ordinary ' +
        'preview and dispatch path after confirming current eligibility.'
      : 'Delivery is intentionally disabled, so this missed date is not an outage. ' +
        'Nothing is sent or replayed automatically.',
    errors: [],
  };
}

/** Owner-only operational health: scheduler installation and run outcomes. */
function getSchedulerHealth_() {
  requireOwner_();
  var scheduler = typeof schedulerInstallationState_ === 'function'
    ? schedulerInstallationState_() : { available: false, installed: false };
  var runRows = safeGetRows_('RunLog');
  var health = buildSchedulerRunHealth_(runRows);
  var modes = notificationChannelModes_();
  var activation = schedulerActivationState_(safeGetRows_('AuditLog'), scheduler);
  return {
    success: true,
    scheduler_available: !!scheduler.available,
    scheduler_installed: !!scheduler.installed,
    scheduler_compatible: !!scheduler.compatible,
    scheduler_conflict: !!scheduler.conflict,
    scheduler_handler: scheduler.handler || 'dispatchScheduledChannels_',
    scheduler_activation_state: activation.state,
    scheduler_activation_review_required: activation.review_required,
    scheduler_dispatch_blocked: activation.dispatch_blocked,
    scheduler_activation_date: activation.activation_date,
    scheduler_activation_issues: activation.issues,
    channel_modes: modes,
    run_health: health,
    errors: [],
  };
}

var RECENT_REMINDER_EVENT_LIMIT_ = 12;
var RECENT_REMINDER_RUN_LIMIT_ = 5;
var RECENT_REMINDER_MAX_LIMIT_ = 25;

function recentReminderTimestampMs_(value) {
  var normalized = normalizeTimestampValue_(value);
  if (!normalized) {return -Infinity;}
  var ms = Date.parse(normalized);
  return isNaN(ms) ? -Infinity : ms;
}

/** Newest-first comparator for SendLog and RunLog rows. */
function compareRecentReminderRows_(left, right) {
  var leftMs = recentReminderTimestampMs_(
    (left && (left.updated_at || left.attempted_at || left.started_at)) || ''
  );
  var rightMs = recentReminderTimestampMs_(
    (right && (right.updated_at || right.attempted_at || right.started_at)) || ''
  );
  if (leftMs !== rightMs) {return rightMs > leftMs ? 1 : -1;}
  return String((left && (left.event_key || left.run_id)) || '') <
    String((right && (right.event_key || right.run_id)) || '') ? -1 : 1;
}

/**
 * Small owner-only history of recorded reminder activity. Reads SendLog and
 * RunLog only; it never sends, retries or writes. Recipient values stay masked
 * because SendLog already stores only `recipient_masked`.
 */
function getRecentReminders_(limit) {
  requireOwner_();
  var data = readLedgerSnapshot_();
  var tenantMap = ledgerIndex_(data.Tenants || [], 'tenant_id');

  var max = parseInt(limit, 10);
  if (!isFinite(max) || max <= 0) {max = RECENT_REMINDER_EVENT_LIMIT_;}
  if (max > RECENT_REMINDER_MAX_LIMIT_) {max = RECENT_REMINDER_MAX_LIMIT_;}

  var sendLog = (data.SendLog || []).slice().sort(compareRecentReminderRows_);
  var events = [];
  for (var i = 0; i < sendLog.length && events.length < max; i++) {
    var row = sendLog[i];
    var tenant = tenantMap[String(row.tenant_id || '')] || null;
    events.push({
      event_key: row.event_key || '',
      notice_type: row.notice_type || '',
      channel: String(row.channel || '').toUpperCase(),
      tenant_id: row.tenant_id || '',
      tenant_name: tenant ? tenant.name || '' : '',
      rent_period: row.rent_period || '',
      amount_cents: parseInt(row.amount_snapshot_cents, 10) || 0,
      status: String(row.status || '').toUpperCase(),
      error_code: row.error_code || '',
      at: normalizeTimestampValue_(row.updated_at || row.attempted_at),
    });
  }

  var runRows = (data.RunLog || []).slice().sort(compareRecentReminderRows_);
  var runs = [];
  for (var r = 0; r < runRows.length && runs.length < RECENT_REMINDER_RUN_LIMIT_; r++) {
    var run = runRows[r];
    runs.push({
      run_id: run.run_id || '',
      job_name: run.job_name || '',
      scheduled_for: normalizeDateOnlyValue_(run.scheduled_for),
      status: String(run.status || ''),
      eligible_count: parseInt(run.eligible_count, 10) || 0,
      sent_count: parseInt(run.sent_count, 10) || 0,
      held_count: parseInt(run.held_count, 10) || 0,
      failed_count: parseInt(run.failed_count, 10) || 0,
      at: normalizeTimestampValue_(run.started_at || run.ended_at),
    });
  }

  return { success: true, events: events, runs: runs, errors: [] };
}

/**
 * Trigger-safe entry point for the future scheduler. Not installed in INC-06.
 *
 * The trailing underscore keeps it off the google.script.run RPC surface, so a
 * web visitor can never reach the effective-user-only gate. The future trigger
 * installer must reference this global name after INC-07 resolves trigger
 * support for private functions. It refuses every live-delivery or auto-post
 * configuration.
 */
function dailyDispatcher_() {
  requireScheduledOwner_();
  // Live delivery requires a verified ACTIVE scheduler activation boundary.
  // Dry runs and TEST mode deliver nothing and keep their existing behavior.
  var dispatchGuard = schedulerLiveDispatchGuard_();
  if (!dispatchGuard.allowed) {
    return schedulerBlockedDispatchResult_(dispatchGuard);
  }
  // INC-07: LIVE is dispatched only from this scheduled entry point. TEST and
  // DISABLED keep the INC-06 dry-run behavior and never send automatically.
  if (resolveEmailMode_(readEmailScriptProperties_()) === EMAIL_MODE_LIVE_) {
    return runEmailDispatchForDate_('', 'SCHEDULED');
  }
  var data = readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_('', sources.timeZone);
  if (!resolved.ok) {
    return {
      success: false, mode: 'DRY_RUN', error_code: 'TIME_ZONE_UNAVAILABLE',
      errors: [resolved.error], warnings: [], workflows: {}, due_types: [],
    };
  }
  // Re-read inside the locked recorded path so a concurrent manual run cannot
  // make this trigger record evidence from a pre-write snapshot.
  return buildNotificationPreviewFromWorkbook_(resolved.date, {}, true);
}
