/**
 * INC-07 owner-only email RPCs: delivery status, preview, TEST sends, retry and
 * unknown-outcome resolution.
 *
 * There is no RPC that sends a live batch. TEST sends never write SendLog and
 * never use a production event key. Every entry point rechecks the owner gate,
 * mode, kill switch and event state; a stale browser is never authorization.
 */

var EMAIL_CONFIRM_SEND_TEST_ = 'SEND TEST EMAIL';
var EMAIL_CONFIRM_RUN_TEST_ = 'RUN TEST DISPATCH';
var EMAIL_CONFIRM_RETRY_ = 'RETRY FAILED EMAIL';
var EMAIL_CONFIRM_RESOLVE_ = 'RESOLVE UNKNOWN EMAIL';

/** Bound owner free text before it reaches an AuditLog cell. */
function boundedEmailOwnerText_(value, maximum) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  var limit = maximum || 500;
  return text.length > limit ? text.slice(0, limit) : text;
}

function emailStatusRunRow_(row) {  return {
    run_id: String(row.run_id || ''),
    job_name: String(row.job_name || ''),
    scheduled_for: String(row.scheduled_for || ''),
    started_at: String(row.started_at || ''),
    ended_at: String(row.ended_at || ''),
    status: String(row.status || ''),
    eligible_count: parseInt(row.eligible_count, 10) || 0,
    sent_count: parseInt(row.sent_count, 10) || 0,
    held_count: parseInt(row.held_count, 10) || 0,
    failed_count: parseInt(row.failed_count, 10) || 0,
    error_summary: String(row.error_summary || ''),
  };
}

function emailExceptionRow_(row) {
  return {
    event_key: String(row.event_key || ''),
    notice_type: String(row.notice_type || ''),
    recipient_masked: String(row.recipient_masked || ''),
    amount_snapshot_cents: row.amount_snapshot_cents === undefined ? '' : row.amount_snapshot_cents,
    template_version: String(row.template_version || ''),
    status: String(row.status || ''),
    error_code: String(row.error_code || ''),
    attempted_at: String(row.attempted_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

/** Read-only delivery panel. Masked evidence only; never a raw address. */
function getEmailDeliveryStatus(runDate) {
  requireOwner_();
  var data = readLedgerSnapshot_();
  var properties = readEmailScriptProperties_();
  var mode = resolveEmailMode_(properties);
  var killSwitch = emailProperty_(properties, 'EMAIL_KILL_SWITCH') === 'true';

  var runs = (data.RunLog || []).filter(function (row) {
    var job = String(row.job_name || '');
    return job === 'TEST_SEND' || job === 'NONE' || EMAIL_NOTICE_ORDER_.indexOf(job) !== -1;
  }).map(emailStatusRunRow_);
  runs.sort(function (left, right) {
    if (left.started_at === right.started_at) { return left.run_id < right.run_id ? 1 : -1; }
    return left.started_at < right.started_at ? 1 : -1;
  });

  var exceptions = (data.SendLog || []).filter(function (row) {
    var status = String(row.status || '').toUpperCase();
    return status === 'FAILED' || status === 'UNKNOWN_REVIEW' || status === 'SUBMITTING';
  }).map(emailExceptionRow_);

  var quota = { ok: false, remaining: null };
  if (mode !== EMAIL_MODE_DISABLED_) {
    var reading = readRemainingDailyQuota_();
    quota = { ok: reading.ok, remaining: reading.remaining };
  }

  var config = buildEmailDeliverySettings_(data.Settings || [], properties, new Date(), {
    tenantRows: data.Tenants || [],
  });
  var scheduler = schedulerInstallationState_();

  return {
    success: true,
    mode: mode,
    environment: String(properties.APP_ENV || ''),
    kill_switch: killSwitch,
    configuration_ok: config.ok,
    configuration_reason: config.ok ? '' : config.reasonCode,
    configuration_detail: config.ok ? '' : (config.detail || ''),
    sender_name: config.ok ? config.senderName : '',
    reply_to_masked: config.ok ? maskNotificationRecipient_('EMAIL', config.replyTo) : '',
    alert_recipient_masked: config.ok ? maskNotificationRecipient_('EMAIL', config.alertRecipient) : '',
    test_recipients_masked: config.ok ? config.testRecipients.map(function (value) {
      return maskNotificationRecipient_('EMAIL', value);
    }) : [],
    quota_configured_reserve: config.ok ? config.quotaReserve : null,
    quota: quota,
    runs: runs.slice(0, 10),
    exceptions: exceptions.slice(0, 100),
    scheduler_installed: scheduler.installed,
    scheduler_handler: scheduler.handler,
    scheduler_note: scheduler.installed
      ? 'Daily dual-channel scheduler is installed.'
      : 'No production trigger is installed.',
    run_date: runDate || '',
  };
}

function emailConfigFromWorkbook_(data, now) {
  return buildEmailDeliverySettings_(data.Settings || [], readEmailScriptProperties_(), now || new Date(), {
    tenantRows: data.Tenants || [],
  });
}

/**
 * Pure read-only preview of the email work plan. Writes nothing and sends
 * nothing, in every mode.
 */
function previewEmailDispatch(runDate) {
  requireOwner_();
  var data = readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDate, sources.timeZone);
  if (!resolved.ok) {
    return { success: false, error_code: 'INVALID_RUN_DATE', errors: [resolved.error], items: [] };
  }
  var now = new Date();
  var config = emailConfigFromWorkbook_(data, now);
  if (!config.ok) {
    return {
      success: false,
      mode: config.mode || resolveEmailMode_(sources.properties),
      error_code: config.reasonCode,
      errors: [config.detail || config.reasonCode],
      items: [],
    };
  }
  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: EMAIL_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: now.toISOString(),
  });
  if (!preview.success) {
    return {
      success: false, mode: config.mode,
      error_code: preview.error_code || 'EMAIL_PREVIEW_FAILED',
      errors: preview.errors || [], items: [],
    };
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
    return {
      success: false, mode: config.mode,
      error_code: plan.reasonCode, errors: plan.errors || [], items: [],
    };
  }
  return {
    success: true,
    mode: config.mode,
    run_date: resolved.date,
    recipients: plan.recipients,
    items: plan.items.map(function (item) {
      return {
        event_key: item.event_key,
        notice_type: item.notice_type,
        tenant_id: item.tenant_id,
        recipient_masked: item.recipient_masked,
        amount_snapshot_cents: item.amount_cents,
        template_id: item.template_id,
        template_version: item.template_version,
        payload_digest: item.payload_digest,
        is_test: item.is_test,
      };
    }),
    held: plan.held,
    suppressed: plan.suppressed,
    reason_counts: plan.reasonCounts,
  };
}

function emailTodayLocal_(config) {
  return localDateString_(new Date(), config.timeZone);
}

function emailTestRunId_(today, runRows) {
  var sequence = 1;
  var runId = buildEmailRunId_(today, 'TEST_SEND', EMAIL_MODE_TEST_, sequence);
  while (existingRunRow_(runRows, runId)) {
    sequence++;
    runId = buildEmailRunId_(today, 'TEST_SEND', EMAIL_MODE_TEST_, sequence);
  }
  return runId;
}

function countEmailTestSendsToday_(runRows, today) {
  var count = 0;
  for (var i = 0; i < (runRows || []).length; i++) {
    if (String(runRows[i].job_name || '') !== 'TEST_SEND') { continue; }
    if (normalizeDateOnlyValue_(runRows[i].scheduled_for) !== today) { continue; }
    var status = String(runRows[i].status || '');
    if (status.indexOf('TEST_SEND') !== 0) { continue; }
    count += parseInt(runRows[i].sent_count, 10) || 0;
  }
  return count;
}

function appendTestEmailEvidence_(action, entityId, detail) {
  return withLock_(function () {
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      action, 'TEST_SEND', entityId, null, JSON.stringify(detail),
      action === 'TEST_EMAIL_SENT' ? 'Test email accepted by the provider' : 'Test email did not complete'
    )]);
  });
}

function recordTestEmailRun_(today, status, counts, summary) {
  return withLock_(function () {
    var runRows = getRows_('RunLog') || [];
    var runId = emailTestRunId_(today, runRows);
    appendRows_('RunLog', [{
      run_id: runId,
      job_name: 'TEST_SEND',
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

function emailTestConfigOrRefusal_(confirmation, expectedPhrase) {
  var config = emailConfigFromWorkbook_(readLedgerSnapshot_(), new Date());
  if (String(confirmation || '').trim() !== expectedPhrase) {
    return { ok: false, reasonCode: 'CONFIRMATION_REQUIRED', detail: 'Exact confirmation phrase is required.' };
  }
  if (!config.ok) {
    return { ok: false, reasonCode: config.reasonCode, detail: config.detail || config.reasonCode };
  }
  if (config.mode !== EMAIL_MODE_TEST_ || config.environment !== 'DEV') {
    return { ok: false, reasonCode: 'EMAIL_MODE_NOT_TEST', detail: 'TEST sends require DEV with EMAIL_SEND_MODE=TEST.' };
  }
  return { ok: true, config: config };
}

/**
 * One-off approved-template test to the allowlist. Never writes SendLog.
 */
function sendTestEmail(noticeType, confirmation) {
  requireOwner_();
  var prepared = emailTestConfigOrRefusal_(confirmation, EMAIL_CONFIRM_SEND_TEST_);
  if (!prepared.ok) { return { success: false, error_code: prepared.reasonCode, errors: [prepared.detail] }; }
  var config = prepared.config;
  if (EMAIL_NOTICE_ORDER_.indexOf(String(noticeType)) === -1) {
    return { success: false, error_code: 'INVALID_NOTICE_TYPE', errors: ['Unknown notice type.'] };
  }

  var data = readLedgerSnapshot_();
  var selection = selectEmailTemplateForMode_(data.Templates || [], noticeType, EMAIL_MODE_TEST_);
  if (!selection.ok) {
    return { success: false, error_code: selection.reasonCode, errors: [selection.detail] };
  }
  var rendered = renderNotificationTemplate_(selection.template, buildTestTemplateValues_(noticeType));
  if (!rendered.ok) {
    return { success: false, error_code: rendered.reasonCode, errors: [rendered.detail] };
  }
  var envelope = buildTestEmailEnvelope_(rendered.subject, rendered.body);
  var recipient = config.testRecipients[0];

  var quota = readRemainingDailyQuota_();
  if (!quota.ok || quota.remaining < 1 + config.quotaReserve) {
    return {
      success: false, error_code: quota.ok ? 'EMAIL_QUOTA_INSUFFICIENT' : quota.reasonCode,
      errors: ['Quota is insufficient for a test send plus the alert reserve.'],
    };
  }
  var today = emailTodayLocal_(config);
  var runRows = getRows_('RunLog') || [];
  if (countEmailTestSendsToday_(runRows, today) >= config.testMaxPerDay) {
    return { success: false, error_code: 'EMAIL_TEST_LIMIT_REACHED', errors: ['Daily test send cap reached.'] };
  }

  var digest = computeEmailPayloadDigest_(canonicalEmailPayloadText_(
    { to: recipient, subject: envelope.subject, body: envelope.body },
    selection.template.template_id, selection.template.version
  ));
  var evidence = {
    notice_type: noticeType,
    template_id: String(selection.template.template_id || ''),
    template_version: String(selection.template.version || ''),
    tester_masked: maskNotificationRecipient_('EMAIL', recipient),
    payload_digest: digest,
  };

  try {
    submitEmail_({
      to: recipient,
      subject: envelope.subject,
      body: envelope.body,
      name: config.senderName,
      replyTo: config.replyTo,
    });
  } catch (error) {
    var code = error && error.emailErrorCode ? error.emailErrorCode : 'EMAIL_PROVIDER_OUTCOME_UNKNOWN';
    appendTestEmailEvidence_('TEST_EMAIL_FAILED', noticeType, {
      notice_type: noticeType, template_id: evidence.template_id,
      template_version: evidence.template_version, tester_masked: evidence.tester_masked,
      payload_digest: digest, error_code: code,
    });
    var failedRunId = recordTestEmailRun_(today, 'TEST_SEND_FAILED',
      { planned: 1, sent: 0, held: 0, failed: 1 }, code);
    return {
      success: false, run_id: failedRunId, error_code: code,
      tester_masked: evidence.tester_masked,
      errors: ['The test email did not complete.'],
    };
  }

  var audit = Object.assign({}, evidence, { outcome: 'ACCEPTED_BY_GOOGLE' });
  appendTestEmailEvidence_('TEST_EMAIL_SENT', noticeType, audit);
  var runId = recordTestEmailRun_(today, 'TEST_SEND_COMPLETE',
    { planned: 1, sent: 1, held: 0, failed: 0 }, 'test_emails=1');
  return {
    success: true,
    run_id: runId,
    outcome: 'ACCEPTED_BY_GOOGLE',
    delivery_note: 'Accepted by Google; delivery is not confirmed.',
    tester_masked: evidence.tester_masked,
    payload_digest: digest,
  };
}

/**
 * At most three representative sends, one per due workflow. Never writes
 * SendLog and never contacts a tenant address.
 */
function runTestEmailDispatch(runDate, maxSends, confirmation) {
  requireOwner_();
  var prepared = emailTestConfigOrRefusal_(confirmation, EMAIL_CONFIRM_RUN_TEST_);
  if (!prepared.ok) { return { success: false, error_code: prepared.reasonCode, errors: [prepared.detail] }; }
  var config = prepared.config;

  var limit = parseInt(maxSends, 10);
  if (isNaN(limit) || limit < 1) { limit = 1; }
  if (limit > 3) { limit = 3; }

  var data = readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var resolved = resolveNotificationRunDate_(runDate, sources.timeZone);
  if (!resolved.ok) {
    return { success: false, error_code: 'INVALID_RUN_DATE', errors: [resolved.error] };
  }
  var preview = buildNotificationPreview_(data, resolved.date, {
    timeZone: sources.timeZone,
    types: EMAIL_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: new Date().toISOString(),
  });
  if (!preview.success) {
    return { success: false, error_code: preview.error_code || 'EMAIL_PREVIEW_FAILED', errors: preview.errors || [] };
  }
  var plan = buildEmailWorkPlan_(preview, {
    config: config,
    tenantRows: data.Tenants || [],
    sendLogRows: data.SendLog || [],
    templates: data.Templates || [],
    reconciliationRows: data.Reconciliation || [],
    snapshottedAtMs: Date.now(),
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
    return { success: false, error_code: 'NO_ELIGIBLE_TEST_DECISIONS', errors: ['No eligible email decision exists for this date.'] };
  }

  var quota = readRemainingDailyQuota_();
  var preflight = applyEmailQuotaPreflight_(
    { ok: true, recipients: selected.length }, quota.ok ? quota.remaining : null, config.quotaReserve
  );
  if (!preflight.ok) {
    return { success: false, error_code: preflight.reasonCode, errors: ['Quota is insufficient for the test dispatch plus reserve.'] };
  }

  var today = emailTodayLocal_(config);
  var runRows = getRows_('RunLog') || [];
  if (countEmailTestSendsToday_(runRows, today) + selected.length > config.testMaxPerDay) {
    return { success: false, error_code: 'EMAIL_TEST_LIMIT_REACHED', errors: ['Daily test send cap reached.'] };
  }

  var results = [];
  var counts = { planned: selected.length, sent: 0, held: 0, failed: 0 };
  for (var s = 0; s < selected.length; s++) {
    var testItem = selected[s];
    try {
      submitEmail_({
        to: testItem.recipient_raw,
        subject: testItem.subject,
        body: testItem.body,
        name: config.senderName,
        replyTo: config.replyTo,
      });
      counts.sent++;
      results.push({
        event_key: testItem.event_key, notice_type: testItem.notice_type,
        tester_masked: testItem.recipient_masked, outcome: 'ACCEPTED_BY_GOOGLE',
        payload_digest: testItem.payload_digest,
      });
      appendTestEmailEvidence_('TEST_EMAIL_SENT', testItem.event_key, {
        notice_type: testItem.notice_type,
        template_id: testItem.template_id,
        template_version: testItem.template_version,
        tester_masked: testItem.recipient_masked,
        payload_digest: testItem.payload_digest,
        outcome: 'ACCEPTED_BY_GOOGLE',
      });
    } catch (error) {
      counts.failed++;
      var code = error && error.emailErrorCode ? error.emailErrorCode : 'EMAIL_PROVIDER_OUTCOME_UNKNOWN';
      results.push({
        event_key: testItem.event_key, notice_type: testItem.notice_type,
        tester_masked: testItem.recipient_masked, outcome: 'FAILED', error_code: code,
      });
      appendTestEmailEvidence_('TEST_EMAIL_FAILED', testItem.event_key, {
        notice_type: testItem.notice_type, tester_masked: testItem.recipient_masked,
        error_code: code,
      });
    }
  }

  var status = counts.failed === 0 ? 'TEST_SEND_COMPLETE' : 'TEST_SEND_PARTIAL';
  var runId = recordTestEmailRun_(today, status, counts,
    'test_emails=' + counts.sent + '; failed=' + counts.failed);
  return {
    success: counts.failed === 0,
    run_id: runId,
    results: results,
    counts: counts,
    delivery_note: 'ACCEPTED means accepted by Google, not delivered.',
  };
}

/** Candidate run date that makes one stored event key testable again. */
function emailRetryRunDate_(row) {
  var noticeType = String(row.notice_type || '');
  var reference = String(row.rent_period || '');
  if (noticeType === 'OVERDUE_RENT' && /^\d{4}-\d{2}$/.test(reference)) {
    return reference + '-' + (OVERDUE_RENT_DAY_ < 10 ? '0' : '') + OVERDUE_RENT_DAY_;
  }
  if (noticeType === 'UPCOMING_RENT' && /^\d{4}-\d{2}$/.test(reference)) {
    var upcoming = upcomingRentDateForMonth_(reference);
    if (upcoming) { return upcoming; }
  }
  if (noticeType === 'LEASE_RENEWAL' && /^\d{4}-\d{2}-\d{2}$/.test(reference)) {
    var renewal = renewalReminderDate_(reference);
    if (renewal) { return renewal; }
  }
  return '';
}

function emailPreviewForRunDate_(data, runDate, sources) {
  return buildNotificationPreview_(data, runDate, {
    timeZone: sources.timeZone,
    types: EMAIL_NOTICE_ORDER_,
    scriptProperties: sources.properties,
    nowIso: new Date().toISOString(),
  });
}

/**
 * Explicit owner retry of one FAILED event. Revalidates eligibility and refuses
 * on payload drift. Never automatic.
 */
function retryFailedEmailEvent(eventKey, expectedPayloadDigest, reason, confirmation) {
  requireOwner_();
  if (String(confirmation || '').trim() !== EMAIL_CONFIRM_RETRY_) {
    return { success: false, error_code: 'CONFIRMATION_REQUIRED', errors: ['Exact confirmation phrase is required.'] };
  }
  if (!String(reason || '').trim()) {
    return { success: false, error_code: 'REASON_REQUIRED', errors: ['A retry reason is required.'] };
  }
  if (!isValidEventKey_(eventKey)) {
    return { success: false, error_code: 'INVALID_EVENT_KEY', errors: ['A canonical event key is required.'] };
  }

  var data = readLedgerSnapshot_();
  var sources = notificationTimezoneSources_(data);
  var config = emailConfigFromWorkbook_(data, new Date());
  if (!config.ok) {
    return { success: false, error_code: config.reasonCode, errors: [config.detail || config.reasonCode] };
  }
  var verificationMode = config.mode === EMAIL_MODE_TEST_ && config.environment === 'DEV';
  if (config.mode !== EMAIL_MODE_LIVE_ && !verificationMode) {
    return { success: false, error_code: 'EMAIL_MODE_NOT_LIVE', errors: ['Retry requires LIVE or authorized DEV verification.'] };
  }

  var row = findSendLogRow_(eventKey);
  if (!row) { return { success: false, error_code: 'EVENT_NOT_FOUND', errors: ['The event key is not in SendLog.'] }; }
  if (String(row.status || '').toUpperCase() !== 'FAILED') {
    return { success: false, error_code: 'EVENT_NOT_FAILED', errors: ['Only a FAILED event can be retried.'] };
  }
  var matchingRows = (data.SendLog || []).filter(function (entry) {
    return String(entry.event_key || '') === eventKey;
  });
  if (matchingRows.length !== 1) {
    return { success: false, error_code: 'DUPLICATE_SENDLOG_KEY', errors: ['The event key has conflicting delivery rows.'] };
  }

  var runDate = emailRetryRunDate_(row);
  if (!runDate) {
    return { success: false, error_code: 'RETRY_NOT_ELIGIBLE', errors: ['The event reference cannot be revalidated.'] };
  }
  // Revalidate from a snapshot that omits this owner-authorized FAILED row.
  // READY, holds, fees, amount and contact gates are still applied in full;
  // only the known row is excluded so a retry is not blocked by itself.
  var retryData = {};
  for (var key in data) {
    if (Object.prototype.hasOwnProperty.call(data, key)) { retryData[key] = data[key]; }
  }
  retryData.SendLog = (data.SendLog || []).filter(function (entry) {
    return String(entry.event_key || '') !== eventKey;
  });
  var preview = emailPreviewForRunDate_(retryData, runDate, sources);
  var decision = preview && preview.success
    ? emailDecisionForEventKey_(preview, String(row.notice_type || ''), eventKey) : null;
  if (!decision || decision.decision !== 'SEND_IN_DRY_RUN') {
    return { success: false, error_code: 'RETRY_NOT_ELIGIBLE', errors: ['The event is no longer eligible.'] };
  }
  var selection = selectEmailTemplateForMode_(data.Templates || [], String(row.notice_type), config.mode);
  if (!selection.ok) {
    return { success: false, error_code: selection.reasonCode, errors: [selection.detail] };
  }

  var to = decision.recipient;
  var subject = String(decision.subject_preview || '');
  var body = String(decision.body_preview || '');
  if (verificationMode) {
    to = config.testRecipients[0];
    var envelope = buildTestEmailEnvelope_(subject, body);
    subject = envelope.subject;
    body = envelope.body;
  }
  var digest = computeEmailPayloadDigest_(canonicalEmailPayloadText_(
    { to: to, subject: subject, body: body }, selection.template.template_id, selection.template.version
  ));
  if (String(expectedPayloadDigest || '') !== digest) {
    return {
      success: false, error_code: 'RETRY_PAYLOAD_CHANGED',
      errors: ['The payload changed since the owner previewed it; preview again before retrying.'],
    };
  }

  var quota = readRemainingDailyQuota_();
  if (!quota.ok || quota.remaining < 1 + config.quotaReserve) {
    return { success: false, error_code: quota.ok ? 'EMAIL_QUOTA_INSUFFICIENT' : quota.reasonCode, errors: ['Quota is insufficient for the retry plus reserve.'] };
  }

  var transition = applySendLogOwnerTransition_(eventKey, 'FAILED', 'RESERVED',
    'EMAIL_EVENT_RETRY_AUTHORIZED',
    'Owner retry authorized: ' + redactContactText_(boundedEmailOwnerText_(reason)), '');
  if (!transition.success) {
    return { success: false, error_code: 'RETRY_TRANSITION_REFUSED', errors: transition.errors || [] };
  }
  var begun = beginNotificationSubmissionInternal_(eventKey);
  if (!begun.success) {
    applySendLogOwnerTransition_(eventKey, 'RESERVED', 'FAILED',
      'EMAIL_EVENT_RETRY_TRANSITION_FAILED', 'Submission transition refused', 'SUBMIT_TRANSITION_FAILED');
    return { success: false, error_code: 'RETRY_TRANSITION_REFUSED', errors: begun.errors || [] };
  }

  try {
    submitEmail_({
      to: to, subject: subject, body: body,
      name: config.senderName, replyTo: config.replyTo,
    });
  } catch (error) {
    var classification = error && error.emailClassification === 'FAILED' ? 'FAILED' : 'UNKNOWN_REVIEW';
    var code = error && error.emailErrorCode ? error.emailErrorCode : 'EMAIL_PROVIDER_OUTCOME_UNKNOWN';
    finalizeNotificationEventInternal_(eventKey, classification, '', code);
    return {
      success: false,
      error_code: code,
      outcome: classification,
      errors: ['The retry did not complete.'],
    };
  }

  var finalized = finalizeNotificationEventInternal_(eventKey, 'ACCEPTED', '', '');
  if (!finalized.success) {
    return { success: false, error_code: 'RETRY_FINALIZE_REFUSED', errors: finalized.errors || [] };
  }
  return {
    success: true,
    event_key: eventKey,
    outcome: 'ACCEPTED_BY_GOOGLE',
    verification_mode: verificationMode,
    delivery_note: 'Accepted by Google; delivery is not confirmed.',
  };
}

/**
 * Resolve one UNKNOWN_REVIEW event from owner evidence. There is no
 * duplicate-risk resend path.
 */
function resolveUnknownEmailEvent(eventKey, resolution, evidence, reason, confirmation) {
  requireOwner_();
  if (String(confirmation || '').trim() !== EMAIL_CONFIRM_RESOLVE_) {
    return { success: false, error_code: 'CONFIRMATION_REQUIRED', errors: ['Exact confirmation phrase is required.'] };
  }
  if (!String(evidence || '').trim() || !String(reason || '').trim()) {
    return { success: false, error_code: 'EVIDENCE_REQUIRED', errors: ['Evidence and a reason are required.'] };
  }
  var normalized = String(resolution || '').trim().toUpperCase();
  if (normalized !== 'CONFIRMED_SENT' && normalized !== 'CONFIRMED_NOT_SENT') {
    return { success: false, error_code: 'INVALID_RESOLUTION', errors: ['Resolution must be CONFIRMED_SENT or CONFIRMED_NOT_SENT.'] };
  }
  if (!isValidEventKey_(eventKey)) {
    return { success: false, error_code: 'INVALID_EVENT_KEY', errors: ['A canonical event key is required.'] };
  }
  var config = emailConfigFromWorkbook_(readLedgerSnapshot_(), new Date());
  if (!config.ok) {
    return { success: false, error_code: config.reasonCode, errors: [config.detail || config.reasonCode] };
  }
  var verificationMode = config.mode === EMAIL_MODE_TEST_ && config.environment === 'DEV';
  if (config.mode !== EMAIL_MODE_LIVE_ && !verificationMode) {
    return { success: false, error_code: 'EMAIL_MODE_NOT_LIVE', errors: ['Resolution requires LIVE or authorized DEV verification.'] };
  }

  var target = normalized === 'CONFIRMED_SENT' ? 'ACCEPTED' : 'FAILED';
  var transition = applySendLogOwnerTransition_(eventKey, 'UNKNOWN_REVIEW', target,
    'EMAIL_UNKNOWN_RESOLVED',
    'Owner resolution: ' + normalized + '; evidence: ' +
      redactContactText_(boundedEmailOwnerText_(evidence, 500)) +
      '; reason: ' + redactContactText_(boundedEmailOwnerText_(reason, 300)),
    normalized === 'CONFIRMED_NOT_SENT' ? 'OWNER_CONFIRMED_NOT_SENT' : '');
  if (!transition.success) {
    return { success: false, error_code: 'RESOLUTION_REFUSED', errors: transition.errors || [] };
  }
  return {
    success: true,
    event_key: eventKey,
    resolution: normalized,
    status: transition.status,
    verification_mode: verificationMode,
  };
}
