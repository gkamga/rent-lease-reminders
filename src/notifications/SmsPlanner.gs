/**
 * INC-08 PR-A: pure SMS work planner.
 *
 * Maps accepted INC-06 channel decisions to ordered SMS work items. It reuses
 * the canonical event keys, applies the accepted consent/opt-out rules, the
 * approved SMS template and disclosure checks, TEST redirection to allowlisted
 * recipients, and the per-run, daily, monthly and budget caps. It performs no
 * writes, records no evidence and contacts no provider; the dispatcher owns
 * locks, reservations and submission.
 */

var SMS_NOTICE_ORDER_ = ['OVERDUE_RENT', 'UPCOMING_RENT', 'LEASE_RENEWAL'];

var SMS_USAGE_ATTEMPTED_STATUSES_ = [
  'RESERVED', 'SUBMITTING', 'ACCEPTED', 'DELIVERED', 'UNDELIVERED',
  'FAILED', 'UNKNOWN_REVIEW',
];

function smsPlanEntry_(decision, reasonCode) {
  return {
    event_key: decision.event_key,
    notice_type: decision.notice_type,
    tenant_id: decision.tenant_id,
    lease_id: decision.lease_id,
    reason_code: reasonCode || 'SMS_SUPPRESSED',
  };
}

function smsReasonCounts_(entries) {
  var counts = {};
  for (var i = 0; i < (entries || []).length; i++) {
    var code = entries[i].reason_code || 'UNKNOWN';
    counts[code] = (counts[code] || 0) + 1;
  }
  return counts;
}

function smsTenantsById_(tenantRows) {
  var map = {};
  for (var i = 0; i < (tenantRows || []).length; i++) {
    var tenant = tenantRows[i];
    if (tenant && tenant.tenant_id !== undefined) {
      map[String(tenant.tenant_id)] = tenant;
    }
  }
  return map;
}

/** Property-local date for a stored timestamp; '' when it cannot be resolved. */
function smsLocalDateOfTimestamp_(value, timeZone) {
  var epoch = timestampToEpochMs_(value);
  if (epoch !== null && isFinite(epoch)) {
    return localDateString_(new Date(epoch), timeZone);
  }
  var text = normalizeDateOnlyValue_(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

/** True when the E.164 number's prefix is on the configured country allowlist. */
function smsCountryAllowed_(phone, allowedCountryCodes) {
  var digits = String(phone === undefined || phone === null ? '' : phone).replace(/\D/g, '');
  if (!digits) { return false; }
  var codes = allowedCountryCodes || [];
  if (codes.length === 0) { return true; }
  for (var i = 0; i < codes.length; i++) {
    var code = String(codes[i] || '').trim();
    if (code && digits.indexOf(code) === 0) { return true; }
  }
  return false;
}

/** Read one numeric field (for example segments=4) from an SMS run summary. */
function smsRunEvidenceNumber_(summary, key) {
  var pattern = new RegExp('(?:^|;\\s*)' + key + '=(\\d+)');
  var match = pattern.exec(String(summary === undefined || summary === null ? '' : summary));
  if (!match) { return 0; }
  var value = parseInt(match[1], 10);
  return isNaN(value) ? 0 : value;
}

/** RunLog rows written by an SMS dispatcher or SMS test run. */
function isSmsRunLogRow_(row) {
  var runId = String(row && row.run_id ? row.run_id : '');
  if (runId.indexOf('-SMS') !== -1) { return true; }
  return String(row && row.job_name ? row.job_name : '') === 'SMS_TEST_SEND';
}

/**
 * Compute SMS usage for one plan from SendLog attempts and SMS RunLog evidence.
 *
 * Recipient usage comes from SendLog rows that represent an actual attempt.
 * Segment and cost usage come from the `segments=` and `cost_cents=` fields
 * this channel writes into RunLog.error_summary; a legacy row without them
 * contributes zero and is never invented.
 */
function computeSmsUsage_(options) {
  options = options || {};
  var day = String(options.day || '');
  var month = day.length >= 7 ? day.slice(0, 7) : '';
  var timeZone = options.timeZone || '';
  var sendLogRows = options.sendLogRows || [];
  var runRows = options.runRows || [];

  var dayRecipients = 0;
  for (var s = 0; s < sendLogRows.length; s++) {
    var sendRow = sendLogRows[s];
    if (String(sendRow.channel || '').toUpperCase() !== 'SMS') { continue; }
    var status = String(sendRow.status || '').trim().toUpperCase();
    if (SMS_USAGE_ATTEMPTED_STATUSES_.indexOf(status) === -1) { continue; }
    var sentDay = smsLocalDateOfTimestamp_(sendRow.attempted_at, timeZone);
    if (sentDay === day) { dayRecipients++; }
  }

  var daySegments = 0;
  var dayTestSends = 0;
  var monthSegments = 0;
  var monthCostCents = 0;
  for (var r = 0; r < runRows.length; r++) {
    var runRow = runRows[r];
    if (!isSmsRunLogRow_(runRow)) { continue; }
    var runDay = normalizeDateOnlyValue_(runRow.scheduled_for);
    if (month && runDay.slice(0, 7) !== month) { continue; }
    var segments = smsRunEvidenceNumber_(runRow.error_summary, 'segments');
    var costCents = smsRunEvidenceNumber_(runRow.error_summary, 'cost_cents');
    monthSegments += segments;
    monthCostCents += costCents;
    if (runDay === day) {
      daySegments += segments;
      if (String(runRow.job_name || '') === 'SMS_TEST_SEND') {
        dayTestSends += parseInt(runRow.sent_count, 10) || 0;
      }
    }
  }

  return {
    dayRecipients: dayRecipients,
    daySegments: daySegments,
    dayTestSends: dayTestSends,
    monthSegments: monthSegments,
    monthCostCents: monthCostCents,
  };
}

function smsBudgetCents_(config) {
  var usd = config && config.caps ? Number(config.caps.monthlyBudgetUsd) : 0;
  if (!isFinite(usd) || usd < 0) { return 0; }
  return Math.round(usd * 100);
}

function smsCostPerSegmentCents_(config) {
  var usd = config && config.caps ? Number(config.caps.estimatedCostPerSegmentUsd) : 0;
  if (!isFinite(usd) || usd < 0) { return 0; }
  return Math.round(usd * 100);
}

/**
 * Apply every volume and budget cap deterministically in plan order.
 * Once a cap is reached every later item is held with the same reason.
 */
function applySmsPlanCaps_(candidates, config, usage) {
  var caps = config && config.caps ? config.caps : {};
  var accepted = [];
  var held = [];
  var runRecipients = 0;
  var runSegments = 0;
  var dayRecipients = usage ? usage.dayRecipients || 0 : 0;
  var daySegments = usage ? usage.daySegments || 0 : 0;
  var monthSegments = usage ? usage.monthSegments || 0 : 0;
  var monthCostCents = usage ? usage.monthCostCents || 0 : 0;
  var testSends = usage ? usage.dayTestSends || 0 : 0;
  var costPerSegment = smsCostPerSegmentCents_(config);
  var budgetCents = smsBudgetCents_(config);
  var isTest = config && config.mode === SMS_MODE_TEST_;

  for (var i = 0; i < (candidates || []).length; i++) {
    var item = candidates[i];
    var reason = '';
    if (runRecipients + 1 > (caps.maxRecipientsPerRun || 0)) {
      reason = 'SMS_RUN_CAP';
    } else if (runSegments + item.segments > (caps.maxSegmentsPerRun || 0)) {
      reason = 'SMS_RUN_SEGMENT_CAP';
    } else if (dayRecipients + 1 > (caps.maxRecipientsPerDay || 0)) {
      reason = 'SMS_DAILY_RECIPIENT_CAP';
    } else if (daySegments + item.segments > (caps.maxSegmentsPerDay || 0)) {
      reason = 'SMS_DAILY_SEGMENT_CAP';
    } else if (monthSegments + item.segments > (caps.maxSegmentsPerMonth || 0)) {
      reason = 'SMS_MONTHLY_SEGMENT_CAP';
    } else if (budgetCents > 0 && costPerSegment > 0 &&
               monthCostCents + (item.segments * costPerSegment) > budgetCents) {
      reason = 'SMS_MONTHLY_BUDGET_CAP';
    } else if (isTest && testSends + accepted.length + 1 > (config.testMaxPerDay || 0)) {
      reason = 'SMS_TEST_DAILY_CAP';
    }

    if (reason) {
      held.push(smsPlanEntry_(item, reason));
      continue;
    }
    accepted.push(item);
    runRecipients++;
    runSegments += item.segments;
    dayRecipients++;
    daySegments += item.segments;
    monthSegments += item.segments;
    monthCostCents += item.segments * costPerSegment;
  }

  return {
    items: accepted,
    held: held,
    segments: runSegments,
    estimatedCostCents: runSegments * costPerSegment,
  };
}

/**
 * Pure SMS planner. Returns a work plan or a redacted refusal.
 *
 * @param {Object} preview INC-06 preview from buildNotificationPreview_.
 * @param {Object} options {config, tenantRows, sendLogRows, runRows, templates,
 *   landords/landlordRow, reconciliationRows, timeZone, usage, snapshottedAtMs}
 */
function buildSmsWorkPlan_(preview, options) {
  options = options || {};
  var config = options.config;
  var refusal = function (reasonCode, detail) {
    return {
      ok: false, reasonCode: reasonCode, errors: [detail || reasonCode],
      mode: config && config.mode ? config.mode : SMS_MODE_DISABLED_,
      items: [], held: [], suppressed: [], recipients: 0, segments: 0,
      estimatedCostCents: 0, reasonCounts: {},
    };
  };

  if (!config || !config.ok) {
    return refusal('SMS_CONFIG_INVALID', 'A validated SMS configuration is required.');
  }
  if (config.mode === SMS_MODE_DISABLED_) {
    return refusal('SMS_MODE_DISABLED', 'SMS delivery is disabled.');
  }
  if (!preview || preview.success !== true) {
    return refusal(preview && preview.error_code ? preview.error_code : 'SMS_PREVIEW_FAILED',
      'The notification preview failed.');
  }

  var mode = config.mode;
  var tenants = smsTenantsById_(options.tenantRows || []);
  var templates = options.templates || [];
  var sendLogRows = options.sendLogRows || [];
  var landlords = options.landlordRows || (options.landlordRow ? [options.landlordRow] : []);
  var landlord = landlords[0] || {};
  var landlordIdentity = String(landlord.business_name || '').trim();
  var candidates = [];
  var held = [];
  var suppressed = [];
  var testIndex = 0;

  for (var o = 0; o < SMS_NOTICE_ORDER_.length; o++) {
    var noticeType = SMS_NOTICE_ORDER_[o];
    var workflow = preview.workflows ? preview.workflows[noticeType] : null;
    if (!workflow || !workflow.decisions) { continue; }

    var templateSelection = selectSmsTemplateForMode_(templates, noticeType, mode);
    if (!templateSelection.ok) {
      return refusal(templateSelection.reasonCode, templateSelection.detail);
    }
    var template = templateSelection.template;

    for (var d = 0; d < workflow.decisions.length; d++) {
      var decision = workflow.decisions[d];
      if (!decision || decision.channel !== 'SMS') { continue; }

      if (decision.decision !== 'SEND_IN_DRY_RUN') {
        if (decision.decision === 'HOLD') {
          held.push(smsPlanEntry_(decision, decision.reason_code || 'HELD'));
        } else {
          suppressed.push(smsPlanEntry_(decision, decision.reason_code || 'SUPPRESSED'));
        }
        continue;
      }

      var tenant = tenants[String(decision.tenant_id)];
      if (!tenant || !notificationBool_(tenant.active)) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_INACTIVE_TENANT'));
        continue;
      }
      if (!notificationBool_(tenant.sms_consent) || notificationBool_(tenant.sms_opt_out)) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER'));
        continue;
      }
      var phone = String(tenant.phone_e164 === undefined || tenant.phone_e164 === null
        ? '' : tenant.phone_e164).trim();
      if (!isValidE164_(phone)) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER'));
        continue;
      }
      if (String(decision.recipient || '') !== phone) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_RECIPIENT_CHANGED'));
        continue;
      }
      if (!smsCountryAllowed_(phone, config.allowedCountryCodes)) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_COUNTRY_NOT_ALLOWED'));
        continue;
      }
      if (mode === SMS_MODE_LIVE_ && config.pilotTenantIds.length > 0 &&
          config.pilotTenantIds.indexOf(String(decision.tenant_id)) === -1) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_PILOT_EXCLUDED'));
        continue;
      }

      var existing = classifyEventKeySendLog_(sendLogRows, decision.event_key);
      if (existing.found && mode !== SMS_MODE_TEST_) {
        held.push(smsPlanEntry_(decision, existing.reasonCode || 'ALREADY_SUBMITTED'));
        continue;
      }

      var body = String(decision.body_preview || '');
      var rendered = validateRenderedSmsBody_(body, mode);
      if (!rendered.ok) {
        suppressed.push(smsPlanEntry_(decision, rendered.reasonCode));
        continue;
      }
      if (mode === SMS_MODE_LIVE_ && !landlordIdentity) {
        suppressed.push(smsPlanEntry_(decision, 'SMS_TEMPLATE_IDENTITY_MISSING'));
        continue;
      }

      var to = phone;
      var isTest = false;
      if (mode === SMS_MODE_TEST_) {
        if (!config.testRecipients || config.testRecipients.length === 0) {
          return refusal('SMS_CONFIG_INVALID', 'TEST mode has no allowlisted test recipient.');
        }
        to = config.testRecipients[testIndex % config.testRecipients.length];
        testIndex++;
        isTest = true;
        body = buildTestSmsBodyEnvelope_(body);
      }

      var segmentation = smsPlanSegmentInfo_(body);
      candidates.push({
        event_key: decision.event_key,
        notice_type: decision.notice_type,
        tenant_id: String(decision.tenant_id || ''),
        lease_id: String(decision.lease_id || ''),
        rent_period: String(decision.rent_period_or_lease_end || ''),
        reference: String(decision.rent_period_or_lease_end || ''),
        recipient_raw: to,
        recipient_masked: maskNotificationRecipient_('SMS', to),
        original_recipient_raw: phone,
        original_recipient_masked: decision.recipient_masked || '',
        amount_cents: parseInt(decision.amount_snapshot_cents, 10) || 0,
        amount_breakdown: decision.amount_breakdown || {},
        template_id: String(template.template_id || ''),
        template_version: String(decision.template_version || template.version || ''),
        body: body,
        is_test: isTest,
        segments: segmentation.segments,
        encoding: segmentation.encoding,
        warnings: (templateSelection.warnings || []).slice(),
        ledger_revision: decision.notice_type === 'OVERDUE_RENT'
          ? emailReconciliationRevision_(options.reconciliationRows || [],
            decision.rent_period_or_lease_end) : '',
      });
    }
  }

  candidates.sort(function (left, right) {
    var leftOrder = SMS_NOTICE_ORDER_.indexOf(left.notice_type);
    var rightOrder = SMS_NOTICE_ORDER_.indexOf(right.notice_type);
    if (leftOrder !== rightOrder) { return leftOrder - rightOrder; }
    if (left.tenant_id !== right.tenant_id) { return left.tenant_id < right.tenant_id ? -1 : 1; }
    if (left.event_key !== right.event_key) { return left.event_key < right.event_key ? -1 : 1; }
    return 0;
  });

  var usage = options.usage || computeSmsUsage_({
    day: preview.run_date,
    timeZone: options.timeZone || config.timeZone,
    sendLogRows: sendLogRows,
    runRows: options.runRows || [],
  });
  var capped = applySmsPlanCaps_(candidates, config, usage);
  held = held.concat(capped.held);

  return {
    ok: true,
    mode: mode,
    run_date: preview.run_date,
    items: capped.items,
    held: held,
    suppressed: suppressed,
    recipients: capped.items.length,
    segments: capped.segments,
    estimatedCostCents: capped.estimatedCostCents,
    usage: usage,
    reasonCounts: smsReasonCounts_(held.concat(suppressed)),
    snapshottedAtMs: options.snapshottedAtMs || null,
  };
}
