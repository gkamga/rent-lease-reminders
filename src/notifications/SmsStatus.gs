/**
 * INC-08 PR-C: bounded SMS provider status tracking and delivery evidence.
 *
 * Reads the SendLog rows this channel already writes, asks the adapter for one
 * status resource per message SID, and applies only the transitions the send
 * state machine permits (ACCEPTED -> DELIVERED/UNDELIVERED). A provider
 * confirmation that the recipient opted out is applied under the same lock as
 * the status update: the opt-out is sticky and consent is never changed.
 *
 * No webhook. No retry of a failed poll. No network call while the script lock
 * is held: the adapter request is made between locked reads/writes. The
 * provider name and transport stay inside the adapter module.
 */

var SMS_STATUS_SYNC_ROW_LIMIT_ = 50;
var SMS_STATUS_RUN_LIMIT_ = 10;
var SMS_STATUS_EXCEPTION_LIMIT_ = 10;

function smsStatusBounds_(properties) {
  var max = smsIntSetting_(properties, 'SMS_STATUS_SYNC_MAX',
    SMS_DEFAULT_STATUS_SYNC_MAX_, 1, 200, 'SMS_STATUS_SYNC_MAX');
  if (!max.ok) { return { ok: false, reasonCode: max.reasonCode, detail: max.detail }; }
  var days = smsIntSetting_(properties, 'SMS_STATUS_SYNC_DAYS',
    SMS_DEFAULT_STATUS_SYNC_DAYS_, 1, 30, 'SMS_STATUS_SYNC_DAYS');
  if (!days.ok) { return { ok: false, reasonCode: days.reasonCode, detail: days.detail }; }
  return { ok: true, max: max.value, days: days.value };
}

/** SendLog rows that may still change terminal delivery status. */
function smsStatusCandidateRows_(sendLogRows, nowMs, days) {
  var rows = [];
  var windowMs = (isFinite(days) ? days : SMS_DEFAULT_STATUS_SYNC_DAYS_) * 24 * 60 * 60 * 1000;
  for (var i = 0; i < (sendLogRows || []).length; i++) {
    var row = sendLogRows[i];
    if (String(row.channel || '').toUpperCase() !== 'SMS') { continue; }
    if (String(row.status || '').toUpperCase() !== 'ACCEPTED') { continue; }
    if (!/^SM[0-9a-fA-F]{32}$/.test(String(row.provider_id || ''))) { continue; }
    var attemptedMs = timestampToEpochMs_(row.attempted_at);
    if (attemptedMs === null || !isFinite(attemptedMs)) { continue; }
    if (isFinite(nowMs) && nowMs - attemptedMs > windowMs) { continue; }
    rows.push(row);
  }
  return rows;
}

function smsStatusSortKey_(row) {
  var epoch = timestampToEpochMs_(row && (row.attempted_at || row.updated_at));
  return epoch === null || !isFinite(epoch) ? 0 : epoch;
}

/**
 * Apply one provider-confirmed status under the script lock.
 * The SendLog row must still be ACCEPTED; a terminal row is never reopened.
 */
function applySmsProviderStatusUnderLock_(eventKey, classified) {
  var key = String(eventKey || '');
  if (!key) { return { success: false, updated: false, errors: ['event_key is required'] }; }
  return withLock_(function () {
    var row = findSendLogRow_(key);
    if (!row) {
      return { success: false, updated: false, reasonCode: 'SENDLOG_NOT_FOUND', errors: [] };
    }
    if (String(row.status || '').toUpperCase() !== 'ACCEPTED') {
      return { success: true, updated: false, reasonCode: 'NOT_ACCEPTED', errors: [] };
    }
    var target = String(classified && classified.application_status
      ? classified.application_status : '').toUpperCase();
    if (target !== 'DELIVERED' && target !== 'UNDELIVERED') {
      return { success: true, updated: false, reasonCode: 'NO_TRANSITION', errors: [] };
    }
    var transition = evaluateSendStateTransition_('ACCEPTED', target);
    if (!transition.allowed) {
      return { success: false, updated: false, reasonCode: 'TRANSITION_REFUSED', errors: [] };
    }
    var before = redactSendLogRowForEvidence_(row);
    row.status = target;
    row.error_code = classified.suppression ? 'TWILIO_21610'
      : (target === 'UNDELIVERED'
        ? String(classified.error_code || classified.reason_code || 'PROVIDER_UNDELIVERED')
        : '');
    row.updated_at = ledgerNowIso_();
    updateRowByKey_('SendLog', 'event_key', key, row);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'SMS_DELIVERY_STATUS_UPDATED', 'SEND_EVENT', key, JSON.stringify(before),
      JSON.stringify(redactSendLogRowForEvidence_(row)),
      'Provider status ' + String(classified.provider_status || '') +
        ' mapped to ' + target +
        (classified.suppression ? ' with confirmed opt-out' : '')
    )]);

    if (classified.suppression) {
      var tenantId = String(row.tenant_id || '');
      var tenants = getRows_('Tenants') || [];
      var indexes = tenantRowIndexes_(tenants, tenantId);
      if (indexes.length > 1) {
        // A duplicate tenant_id is a data conflict. Applying the opt-out to
        // only the first row would leave the duplicate unsuppressed, so record
        // the conflict for owner review and change neither row.
        appendAuditEntriesUnderLock_([buildAuditEntry_(
          'TENANT_SMS_OPT_OUT_CONFLICT', 'TENANT', tenantId, null,
          JSON.stringify({ status: 'DUPLICATE_TENANT_ID' }),
          'Provider-confirmed opt-out could not be applied: tenant_id appears more than once'
        )]);
      } else if (indexes.length === 1) {
        var tenant = tenants[indexes[0]];
        if (!consentFlagIsTrue_(tenant.sms_opt_out)) {
          var tenantBefore = smsAuthorizationAuditSnapshot_(tenant);
          tenant.sms_opt_out = 'True';
          tenant.updated_at = ledgerNowIso_();
          updateRowByKey_('Tenants', 'tenant_id', tenantId, tenant);
          appendAuditEntriesUnderLock_([buildAuditEntry_(
            'TENANT_SMS_OPT_OUT_PROVIDER_SUPPRESSION', 'TENANT', tenantId,
            JSON.stringify(tenantBefore), JSON.stringify(smsAuthorizationAuditSnapshot_(tenant)),
            'Provider-confirmed opt-out detected during status sync'
          )]);
          recordSmsOwnerAlertUnderLock_('TENANT_OPT_OUT:' + tenantId, {
            classes: ['OPT_OUT'], tenant_id: tenantId, source: 'status_sync',
          }, 'Provider-confirmed SMS opt-out requires owner awareness');
        }
      }
    }

    return {
      success: true, updated: true, event_key: key, status: target,
      suppression: !!classified.suppression, errors: [],
    };
  });
}

/** One fail-closed status-poll refusal. Every refusal is read-only: no
 * provider request, no SendLog or consent mutation. */
function smsStatusPollRefusal_(reasonCode, detail, mode) {
  return {
    success: false,
    error_code: String(reasonCode || 'SMS_CONFIG_INVALID'),
    mode: String(mode === undefined || mode === null ? '' : mode),
    errors: [detail || reasonCode || 'SMS status polling was refused.'],
    checked: 0, updated: 0, suppressed: 0, unchanged: 0, results: [],
  };
}

/**
 * Poll one bounded batch of ACCEPTED SMS events. One request per event, no
 * retry, no lock held during the request. Owner gate is applied by the caller.
 *
 * The complete validated SMS matrix is applied before any candidate is read:
 * environment/mode pairing, flag consistency, LIVE approvals and the send
 * window. A refused poll makes no provider request and writes nothing.
 */
function pollSmsDeliveryStatusInternal_(limit, options) {
  options = options || {};
  var properties = options.properties || readSmsScriptProperties_();
  var settingsRows = options.settingsRows;
  if (!settingsRows && typeof getRows_ === 'function') {
    settingsRows = getRows_('Settings') || [];
  }
  var tenantRows = options.tenantRows;
  if (!tenantRows && typeof getRows_ === 'function') {
    tenantRows = getRows_('Tenants') || [];
  }
  var now = isSmsDateLike_(options.now) ? new Date(options.now.getTime())
    : (typeof options.nowMs === 'number' && isFinite(options.nowMs)
      ? new Date(options.nowMs) : new Date());
  // Status polling only reads provider state and reconciles local evidence; it
  // sends nothing. Send-path evidence gates (registration, balance) must not
  // stop it, or a stale balance would hide provider opt-outs and undelivered
  // confirmations until the owner refreshes the balance.
  var config = buildSmsDeliverySettings_(settingsRows || [], properties, now, {
    tenantRows: tenantRows || [],
    skipLiveSendGates: true,
  });
  if (!config.ok) {
    return smsStatusPollRefusal_(config.reasonCode, config.detail, config.mode);
  }
  if (config.mode === SMS_MODE_DISABLED_) {
    return smsStatusPollRefusal_('SMS_MODE_DISABLED',
      'Status polling requires SMS_SEND_MODE TEST or LIVE.', config.mode);
  }
  var adapter = options.adapterConfig
    ? { ok: true, config: options.adapterConfig }
    : smsAdapterConfigOrRefusal_();
  if (!adapter.ok) {
    return { success: false, error_code: adapter.reasonCode, errors: [adapter.detail],
      checked: 0, updated: 0, suppressed: 0, unchanged: 0, results: [] };
  }
  var bounds = smsStatusBounds_(properties);
  if (!bounds.ok) {
    return { success: false, error_code: bounds.reasonCode, errors: [bounds.detail],
      checked: 0, updated: 0, suppressed: 0, unchanged: 0, results: [] };
  }
  var requested = parseInt(limit, 10);
  if (isNaN(requested) || requested < 1) { requested = bounds.max; }
  var effectiveLimit = Math.min(requested, bounds.max);
  var nowMs = options.nowMs === undefined ? Date.now() : options.nowMs;
  var transport = typeof options.transport === 'function'
    ? options.transport : smsHttpTransport_;

  var candidates = smsStatusCandidateRows_(getRows_('SendLog') || [], nowMs, bounds.days);
  candidates.sort(function (left, right) {
    return smsStatusSortKey_(left) - smsStatusSortKey_(right);
  });
  candidates = candidates.slice(0, effectiveLimit);

  var results = [];
  var updated = 0;
  var unchanged = 0;
  var suppressed = 0;
  for (var i = 0; i < candidates.length; i++) {
    var row = candidates[i];
    var built = buildSmsStatusRequest_(adapter.config, row.provider_id);
    if (!built.ok) {
      results.push({
        event_key: String(row.event_key || ''),
        provider_id: smsAdapterMaskSid_(row.provider_id),
        checked: false, reason_code: 'STATUS_REQUEST_INVALID',
      });
      continue;
    }
    var response = null;
    try {
      response = transport(built.request);
    } catch (_error) {
      results.push({
        event_key: String(row.event_key || ''),
        provider_id: smsAdapterMaskSid_(row.provider_id),
        checked: false, reason_code: 'STATUS_REQUEST_FAILED',
      });
      continue;
    }
    if (!response || typeof response.status !== 'number') {
      results.push({
        event_key: String(row.event_key || ''),
        provider_id: smsAdapterMaskSid_(row.provider_id),
        checked: false, reason_code: 'STATUS_RESPONSE_MALFORMED',
      });
      continue;
    }

    var classified = classifySmsStatusResponse_(response.status, response.bodyText);
    if (!classified.ok) {
      results.push({
        event_key: String(row.event_key || ''),
        provider_id: smsAdapterMaskSid_(row.provider_id),
        checked: true, reason_code: classified.reason_code || 'STATUS_UNCHANGED',
        provider_status: classified.provider_status || '',
      });
      continue;
    }
    if (classified.application_status === 'ACCEPTED' && !classified.suppression) {
      unchanged++;
      results.push({
        event_key: String(row.event_key || ''),
        provider_id: smsAdapterMaskSid_(row.provider_id),
        checked: true, reason_code: '',
        provider_status: classified.provider_status || '',
        status: 'ACCEPTED',
      });
      continue;
    }

    var applied = applySmsProviderStatusUnderLock_(row.event_key, classified);
    if (applied.updated) {
      updated++;
      if (applied.suppression) { suppressed++; }
    } else {
      unchanged++;
    }
    results.push({
      event_key: String(row.event_key || ''),
      provider_id: smsAdapterMaskSid_(row.provider_id),
      checked: true,
      provider_status: classified.provider_status || '',
      status: applied.status || '',
      reason_code: applied.reasonCode || classified.reason_code || '',
      suppression: !!applied.suppression,
    });
  }

  return {
    success: true,
    checked: candidates.length,
    updated: updated,
    suppressed: suppressed,
    unchanged: unchanged,
    bounds: { max: bounds.max, days: bounds.days },
    results: results,
  };
}

/** Owner-only bounded status poll. */
function pollSmsDeliveryStatus_(limit, options) {
  requireOwner_();
  return pollSmsDeliveryStatusInternal_(limit, options || {});
}

function smsStatusCounts_(rows) {
  var counts = {};
  for (var i = 0; i < (rows || []).length; i++) {
    var status = String(rows[i].status || 'UNKNOWN').toUpperCase();
    counts[status] = (counts[status] || 0) + 1;
  }
  return counts;
}

function smsDeliveryStatusRow_(row) {
  return {
    event_key: String(row.event_key || ''),
    run_id: String(row.run_id || ''),
    notice_type: String(row.notice_type || ''),
    tenant_id: String(row.tenant_id || ''),
    lease_id: String(row.lease_id || ''),
    rent_period: String(row.rent_period || ''),
    recipient_masked: String(row.recipient_masked || ''),
    amount_snapshot_cents: row.amount_snapshot_cents,
    template_version: String(row.template_version || ''),
    status: String(row.status || ''),
    provider_id: smsAdapterMaskSid_(row.provider_id),
    error_code: String(row.error_code || ''),
    attempted_at: String(row.attempted_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function smsDeliveryStatusRun_(row) {
  return {
    run_id: String(row.run_id || ''),
    job_name: String(row.job_name || ''),
    scheduled_for: String(row.scheduled_for || ''),
    status: String(row.status || ''),
    eligible_count: row.eligible_count,
    sent_count: row.sent_count,
    held_count: row.held_count,
    failed_count: row.failed_count,
    error_summary: redactContactText_(row.error_summary || ''),
  };
}

/**
 * Owner-facing SMS health and delivery-status panel data. Redacted only: no
 * raw phone number, provider SID, secret or message body is returned.
 */
function getSmsDeliveryStatus_(runDate) {
  requireOwner_();
  var properties = readSmsScriptProperties_();
  var health = buildSmsHealth_(properties);
  var bounds = smsStatusBounds_(properties);
  var rows = (getRows_('SendLog') || []).filter(function (row) {
    return String(row.channel || '').toUpperCase() === 'SMS';
  });
  var dateFilter = normalizeDateOnlyValue_(runDate);
  if (dateFilter) {
    rows = rows.filter(function (row) {
      return smsLocalDateOfTimestamp_(row.attempted_at,
        smsProperty_(properties, 'APP_TIME_ZONE')) === dateFilter;
    });
  }
  rows.sort(function (left, right) { return smsStatusSortKey_(right) - smsStatusSortKey_(left); });
  var mapped = rows.slice(0, SMS_STATUS_SYNC_ROW_LIMIT_).map(smsDeliveryStatusRow_);

  var runRows = (getRows_('RunLog') || []).filter(isSmsRunLogRow_);
  runRows.sort(function (left, right) {
    var leftMs = timestampToEpochMs_(left.started_at || left.scheduled_for);
    var rightMs = timestampToEpochMs_(right.started_at || right.scheduled_for);
    var l = leftMs === null || !isFinite(leftMs) ? 0 : leftMs;
    var r = rightMs === null || !isFinite(rightMs) ? 0 : rightMs;
    return r - l;
  });

  var exceptions = mapped.filter(function (row) {
    return ['FAILED', 'UNKNOWN_REVIEW', 'UNDELIVERED'].indexOf(String(row.status).toUpperCase()) !== -1;
  }).slice(0, SMS_STATUS_EXCEPTION_LIMIT_);
  var scheduler = schedulerInstallationState_();

  return {
    success: true,
    mode: health.mode,
    health: health,
    status_sync: bounds.ok
      ? { ok: true, max: bounds.max, days: bounds.days }
      : { ok: false, reason: bounds.reasonCode },
    counts: smsStatusCounts_(mapped),
    rows: mapped,
    runs: runRows.slice(0, SMS_STATUS_RUN_LIMIT_).map(smsDeliveryStatusRun_),
    exceptions: exceptions,
    scheduler_installed: scheduler.installed,
    scheduler_handler: scheduler.handler,
    generated_at: ledgerNowIso_(),
  };
}
