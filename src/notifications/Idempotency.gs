/**
 * INC-06 event keys, duplicate classification, send-state machine and locked
 * reservation/finalization primitives.
 *
 * The dry-run dispatcher never reserves a send. These primitives exist so the
 * state machine and duplicate safety can be tested without a provider, and so
 * INC-07/INC-08 can wire an adapter later.
 */

var SENDLOG_ALREADY_SUBMITTED_STATES_ = [
  'RESERVED', 'SUBMITTING', 'ACCEPTED', 'DELIVERED', 'UNKNOWN_REVIEW',
];
var SENDLOG_NON_BLOCKING_STATES_ = ['SUPPRESSED', 'HELD'];

/** Canonical channel-level event key. */
function buildNotificationEventKey_(noticeType, id, reference, channel) {
  return String(noticeType) + '|' + String(id) + '|' + String(reference) + '|' + String(channel);
}

/**
 * Classify a stored SendLog status.
 * Blocking statuses prevent an unattended resubmission; FAILED requires an
 * explicit owner retry; SUPPRESSED/HELD are eligibility outcomes, not sends.
 */
function classifySendLogStatus_(status) {
  var normalized = String(status === undefined || status === null ? '' : status).trim().toUpperCase();
  if (SENDLOG_ALREADY_SUBMITTED_STATES_.indexOf(normalized) !== -1) {
    return { classification: 'ALREADY_SUBMITTED', blocking: true, reviewRequired: false };
  }
  if (normalized === 'FAILED') {
    return { classification: 'PRIOR_FAILED_OWNER_RETRY_REQUIRED', blocking: true, reviewRequired: true };
  }
  if (SENDLOG_NON_BLOCKING_STATES_.indexOf(normalized) !== -1) {
    return { classification: 'NOT_BLOCKING', blocking: false, reviewRequired: false };
  }
  return { classification: 'SENDLOG_STATUS_UNKNOWN', blocking: true, reviewRequired: true };
}

/**
 * Classify every SendLog row for one event key.
 * More than one row for the same key is a data conflict, never a silent win.
 */
function classifyEventKeySendLog_(sendLogRows, eventKey) {
  var matches = [];
  for (var i = 0; i < (sendLogRows || []).length; i++) {
    if (String(sendLogRows[i].event_key || '') === eventKey) {matches.push(sendLogRows[i]);}
  }
  if (matches.length === 0) {
    return {
      found: false, duplicate: false, blocking: false,
      reasonCode: '', statuses: [], rows: [],
    };
  }
  if (matches.length > 1) {
    return {
      found: true, duplicate: true, blocking: true,
      reasonCode: 'DUPLICATE_SENDLOG_KEY',
      statuses: matches.map(function (row) { return String(row.status || ''); }),
      rows: matches,
    };
  }
  var classification = classifySendLogStatus_(matches[0].status);
  return {
    found: true,
    duplicate: false,
    blocking: classification.blocking,
    reasonCode: classification.blocking ? classification.classification : '',
    reviewRequired: classification.reviewRequired,
    statuses: [String(matches[0].status || '')],
    rows: matches,
    row: matches[0],
  };
}

/**
 * Pure send-state machine. Returns whether a transition is permitted and
 * whether it is terminal for automatic processing.
 */
function evaluateSendStateTransition_(from, to) {
  var source = String(from || '').trim().toUpperCase();
  var target = String(to || '').trim().toUpperCase();
  var allowed = false;

  if (source === '' && target === 'RESERVED') {
    allowed = true;
  } else if (source === 'RESERVED' && target === 'SUBMITTING') {
    allowed = true;
  } else if (source === 'RESERVED' && target === 'FAILED') {
    // Recovery sweep: no provider call is known to have occurred.
    allowed = true;
  } else if (source === 'SUBMITTING' &&
      (target === 'ACCEPTED' || target === 'FAILED' || target === 'UNKNOWN_REVIEW')) {
    allowed = true;
  } else if (source === 'FAILED' && target === 'RESERVED') {
    // Explicit owner-authorized retry only; never automatic.
    allowed = true;
  } else if (source === 'UNKNOWN_REVIEW' && (target === 'ACCEPTED' || target === 'FAILED')) {
    // Owner resolution with recorded evidence only.
    allowed = true;
  } else if (source === 'ACCEPTED' && (target === 'DELIVERED' || target === 'UNDELIVERED')) {
    allowed = true;
  }

  return {
    from: source,
    to: target,
    allowed: allowed,
    terminal: ['DELIVERED', 'UNDELIVERED', 'FAILED', 'UNKNOWN_REVIEW'].indexOf(target) !== -1 &&
      target !== '',
    requiresOwnerReview: target === 'UNKNOWN_REVIEW' || target === 'FAILED',
  };
}

/** Deterministic dry-run id: RUN-YYYYMMDD-<TYPE>-DRY, with a forced suffix. */
function buildDryRunRunId_(runDate, noticeType, sequence) {
  var compact = String(runDate || '').replace(/-/g, '');
  var seq = parseInt(sequence, 10);
  if (isNaN(seq) || seq < 1) {seq = 1;}
  return 'RUN-' + compact + '-' + String(noticeType || 'NONE') + '-DRY' +
    (seq > 1 ? '-R' + seq : '');
}

/** Small deterministic digest used when evidence must be compacted. */
function stableDigest_(text) {
  var hash = 2166136261;
  var source = String(text === undefined || text === null ? '' : text);
  for (var i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = (hash * 16777619) >>> 0;
  }
  return ('00000000' + hash.toString(16)).slice(-8);
}

/**
 * Plan one reservation against existing SendLog rows. Pure: no lock, no write.
 */
function planReservation_(existingRows, eventKey, runId, noticeType, tenantId, leaseId,
  rentPeriod, channel, recipientMasked, amountCents, templateVersion, actor, now) {
  var classified = classifyEventKeySendLog_(existingRows, eventKey);
  if (classified.found) {
    return {
      reserved: false,
      reasonCode: classified.reasonCode || 'ALREADY_SUBMITTED',
      duplicate: classified.duplicate,
      row: null,
    };
  }
  var row = {
    event_key: eventKey,
    run_id: runId || '',
    notice_type: noticeType || '',
    tenant_id: tenantId || '',
    lease_id: leaseId || '',
    rent_period: rentPeriod || '',
    channel: channel || '',
    recipient_masked: recipientMasked || '',
    amount_snapshot_cents: amountCents === undefined || amountCents === null ? '' : String(amountCents),
    template_version: templateVersion || '',
    status: 'RESERVED',
    provider_id: '',
    error_code: '',
    attempted_at: now || new Date().toISOString(),
    updated_at: now || new Date().toISOString(),
  };
  return { reserved: true, reasonCode: '', duplicate: false, row: row, actor: actor || '' };
}

/**
 * Locked reservation primitive. Never called by a dry run. No network call is
 * made while the lock is held.
 */
function reserveNotificationEvent_(payload) {
  requireOwner_();
  return reserveNotificationEventInternal_(payload);
}

/**
 * Gate-free reservation used by the trigger path, whose caller applies
 * requireScheduledOwner_ first. Never public.
 */
function reserveNotificationEventInternal_(payload) {
  payload = payload || {};
  if (!isValidEventKey_(payload.event_key)) {
    return { success: false, errors: ['event_key is not a canonical notification key.'] };
  }
  return withLock_(function () {
    var rows = getRows_('SendLog') || [];
    var plan = planReservation_(
      rows, payload.event_key, payload.run_id, payload.notice_type, payload.tenant_id,
      payload.lease_id, payload.rent_period, payload.channel, payload.recipient_masked,
      payload.amount_snapshot_cents, payload.template_version,
      payload.actor || currentActor_(), ledgerNowIso_()
    );
    if (!plan.reserved) {
      return {
        success: false, reserved: false, event_key: payload.event_key,
        reasonCode: plan.reasonCode, duplicate: plan.duplicate, errors: [],
      };
    }
    appendRows_('SendLog', [plan.row]);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'NOTIFICATION_EVENT_RESERVED', 'SEND_EVENT', payload.event_key,
      null, JSON.stringify(plan.row), 'Reserved delivery attempt',
      payload.actor || undefined
    )]);
    return { success: true, reserved: true, event_key: payload.event_key, row: plan.row, errors: [] };
  });
}

/** Locked RESERVED -> SUBMITTING transition. Never called by a dry run. */
function beginNotificationSubmission_(eventKey) {
  requireOwner_();
  return beginNotificationSubmissionInternal_(eventKey);
}

/** Gate-free RESERVED -> SUBMITTING transition for the scheduled path. */
function beginNotificationSubmissionInternal_(eventKey) {
  if (!isValidEventKey_(eventKey)) {
    return { success: false, errors: ['event_key is not a canonical notification key.'] };
  }
  return withLock_(function () {
    var row = findSendLogRow_(eventKey);
    if (!row) {return { success: false, errors: ['SendLog key not found.'], event_key: eventKey };}
    var transition = evaluateSendStateTransition_(row.status, 'SUBMITTING');
    if (!transition.allowed) {
      return {
        success: false, event_key: eventKey,
        errors: ['Transition ' + row.status + ' -> SUBMITTING is not permitted.'],
      };
    }
    var before = JSON.stringify(row);
    row.status = 'SUBMITTING';
    row.updated_at = ledgerNowIso_();
    updateRowByKey_('SendLog', 'event_key', eventKey, row);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'NOTIFICATION_EVENT_SUBMITTING', 'SEND_EVENT', eventKey, before,
      JSON.stringify(row), 'Provider submission begun'
    )]);
    return { success: true, event_key: eventKey, status: 'SUBMITTING', errors: [] };
  });
}

/**
 * Locked terminal transition. Verifies the row is still SUBMITTING so a stale
 * or duplicated finalization cannot overwrite a decided outcome.
 */
function finalizeNotificationEvent_(eventKey, outcome, providerId, errorCode) {
  requireOwner_();
  return finalizeNotificationEventInternal_(eventKey, outcome, providerId, errorCode);
}

/** Gate-free SUBMITTING -> terminal transition for the scheduled path. */
function finalizeNotificationEventInternal_(eventKey, outcome, providerId, errorCode) {
  if (!isValidEventKey_(eventKey)) {
    return { success: false, errors: ['event_key is not a canonical notification key.'] };
  }
  return withLock_(function () {
    var row = findSendLogRow_(eventKey);
    if (!row) {return { success: false, errors: ['SendLog key not found.'], event_key: eventKey };}
    if (row.status !== 'SUBMITTING') {
      return {
        success: false, event_key: eventKey,
        errors: ['Only a SUBMITTING event can be finalized; current status is ' + row.status + '.'],
      };
    }
    var transition = evaluateSendStateTransition_(row.status, outcome);
    if (!transition.allowed) {
      return {
        success: false, event_key: eventKey,
        errors: ['Transition SUBMITTING -> ' + outcome + ' is not permitted.'],
      };
    }
    var before = JSON.stringify(row);
    row.status = String(outcome).toUpperCase();
    row.provider_id = providerId || '';
    row.error_code = errorCode || '';
    row.updated_at = ledgerNowIso_();
    updateRowByKey_('SendLog', 'event_key', eventKey, row);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'NOTIFICATION_EVENT_FINALIZED', 'SEND_EVENT', eventKey, before,
      JSON.stringify(row), 'Provider outcome recorded'
    )]);
    return {
      success: true, event_key: eventKey, status: row.status,
      requiresOwnerReview: transition.requiresOwnerReview, errors: [],
    };
  });
}

function findSendLogRow_(eventKey) {
  var rows = getSheetByName_('SendLog') ? (getRows_('SendLog') || []) : [];
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].event_key || '') === eventKey) {return rows[i];}
  }
  return null;
}

// ---------------------------------------------------------------------------
// INC-07 owner recovery and stale-attempt classification (additive)
// ---------------------------------------------------------------------------

/**
 * One explicit owner transition under lock, with the expected source status
 * enforced. Used for FAILED -> RESERVED retry and UNKNOWN_REVIEW resolution.
 * Caller must already have applied requireOwner_.
 */
function applySendLogOwnerTransition_(eventKey, expectedFrom, targetStatus, auditAction,
  auditDetail, errorCode) {
  if (!isValidEventKey_(eventKey)) {
    return { success: false, errors: ['event_key is not a canonical notification key.'] };
  }
  return withLock_(function () {
    var row = findSendLogRow_(eventKey);
    if (!row) { return { success: false, errors: ['SendLog key not found.'], event_key: eventKey }; }
    var from = String(row.status || '').toUpperCase();
    var expected = String(expectedFrom || '').toUpperCase();
    if (from !== expected) {
      return {
        success: false, event_key: eventKey,
        errors: ['Only a ' + expected + ' event can be changed here; current status is ' + from + '.'],
      };
    }
    var transition = evaluateSendStateTransition_(from, targetStatus);
    if (!transition.allowed) {
      return {
        success: false, event_key: eventKey,
        errors: ['Transition ' + from + ' -> ' + targetStatus + ' is not permitted.'],
      };
    }
    var before = redactSendLogRowForEvidence_(row);
    row.status = String(targetStatus).toUpperCase();
    if (errorCode !== undefined) { row.error_code = errorCode || ''; }
    row.updated_at = ledgerNowIso_();
    updateRowByKey_('SendLog', 'event_key', eventKey, row);
    appendAuditEntriesUnderLock_([buildAuditEntry_(
      auditAction || 'EMAIL_OWNER_TRANSITION', 'SEND_EVENT', eventKey,
      JSON.stringify(before), JSON.stringify(redactSendLogRowForEvidence_(row)),
      auditDetail || ''
    )]);
    return { success: true, event_key: eventKey, status: row.status, errors: [] };
  });
}

/** SendLog evidence never carries an unmasked recipient. SMS provider SIDs
 * are masked here; the full SID stays in the SendLog operational row used for
 * provider correlation. */
function redactSendLogRowForEvidence_(row) {
  var isSms = String(row.channel || '').toUpperCase() === 'SMS';
  return {
    event_key: row.event_key || '',
    run_id: row.run_id || '',
    notice_type: row.notice_type || '',
    tenant_id: row.tenant_id || '',
    lease_id: row.lease_id || '',
    rent_period: row.rent_period || '',
    channel: row.channel || '',
    recipient_masked: row.recipient_masked || '',
    amount_snapshot_cents: row.amount_snapshot_cents,
    template_version: row.template_version || '',
    status: row.status || '',
    provider_id: isSms ? smsAdapterMaskSid_(row.provider_id) : (row.provider_id || ''),
    error_code: row.error_code || '',
    attempted_at: row.attempted_at || '',
    updated_at: row.updated_at || '',
  };
}

/**
 * Classify one SendLog row for the stale-attempt sweep.
 * RESERVED -> FAILED (no submission recorded); SUBMITTING -> UNKNOWN_REVIEW.
 */
function classifyStaleEmailAttempt_(row, nowMs, thresholdMs) {
  var status = String(row && row.status !== undefined ? row.status : '').trim().toUpperCase();
  if (status !== 'RESERVED' && status !== 'SUBMITTING') {
    return { stale: false, status: status, targetStatus: '', reasonCode: '' };
  }
  var stamp = row.updated_at || row.attempted_at;
  var epoch = timestampToEpochMs_(stamp);
  var age = isFinite(epoch) ? nowMs - epoch : Infinity;
  var threshold = isFinite(thresholdMs) ? thresholdMs : EMAIL_STALE_ATTEMPT_MS_;
  if (age <= threshold) {
    return { stale: false, status: status, targetStatus: '', reasonCode: '' };
  }
  if (status === 'RESERVED') {
    return {
      stale: true, status: status, targetStatus: 'FAILED',
      reasonCode: 'ABANDONED_BEFORE_SUBMISSION',
    };
  }
  return {
    stale: true, status: status, targetStatus: 'UNKNOWN_REVIEW',
    reasonCode: 'SUBMISSION_OUTCOME_UNKNOWN',
  };
}
