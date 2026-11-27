/**
 * INC-06 dry-run orchestration and evidence.
 *
 * Reads one workbook snapshot, composes the pure preview, and (only when the
 * owner explicitly requests a recorded run) appends RunLog/AuditLog evidence.
 * It never writes SendLog, financial tabs, holds, templates or reconciliation,
 * never installs a trigger and never contacts a provider.
 */

var NOTIFICATION_EVIDENCE_MAX_CELL_ = 45000;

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
  for (var back = 1; back <= 31; back++) {
    var day = addDaysToDateOnly_(resolved.date, -back);
    if (!day) {continue;}
    var dayTypes = determineDueNoticeTypes_(day, leases);
    for (var d = 0; d < dayTypes.length; d++) {
      var missedType = dayTypes[d];
      if (findRunRowByJobDate_(runRows, missedType, day)) {continue;}
      missed.push({ notice_type: missedType, scheduled_for: day, status: 'MISSED' });
    }
  }

  var scheduler = schedulerInstallationState_();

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
    scheduler_configured: scheduler.installed,
    scheduler_handler: scheduler.handler,
    scheduler_note: scheduler.installed
      ? 'Daily dual-channel scheduler is installed.'
      : 'Scheduler not installed; dry run only.',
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
