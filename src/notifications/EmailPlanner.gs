/**
 * INC-07 pure email planner.
 *
 * Maps accepted INC-06 channel decisions to ordered email work items. It applies
 * email-only suppression, TEST redirection, LIVE pilot restriction, the batch
 * cap and a whole-batch quota disposition. It performs no writes and contacts no
 * provider; the dispatcher owns locks and state transitions.
 */

var EMAIL_NOTICE_ORDER_ = ['OVERDUE_RENT', 'UPCOMING_RENT', 'LEASE_RENEWAL'];

function emailPlanEntry_(decision, reasonCode) {
  return {
    event_key: decision.event_key,
    notice_type: decision.notice_type,
    tenant_id: decision.tenant_id,
    lease_id: decision.lease_id,
    reason_code: reasonCode,
  };
}

function emailReasonCounts_(entries) {
  var counts = {};
  for (var i = 0; i < entries.length; i++) {
    var code = entries[i].reason_code || 'UNKNOWN';
    counts[code] = (counts[code] || 0) + 1;
  }
  return counts;
}

function emailTenantsById_(tenantRows) {
  var map = {};
  for (var i = 0; i < (tenantRows || []).length; i++) {
    var tenant = tenantRows[i];
    if (tenant && tenant.tenant_id !== undefined) {
      map[String(tenant.tenant_id)] = tenant;
    }
  }
  return map;
}

function emailReconciliationRevision_(reconciliationRows, rentPeriod) {
  for (var i = 0; i < (reconciliationRows || []).length; i++) {
    var row = reconciliationRows[i];
    if (String(row.rent_period || '') === String(rentPeriod || '')) {
      return row.ledger_revision === undefined || row.ledger_revision === null
        ? '' : String(row.ledger_revision);
    }
  }
  return '';
}

/** Canonical payload text whose digest is used for retry drift detection. */
function canonicalEmailPayloadText_(payload, templateId, templateVersion) {
  return [
    normalizeEmailForComparison_(payload.to),
    String(payload.subject || ''),
    String(payload.body || ''),
    String(templateId || ''),
    String(templateVersion || ''),
  ].join('\n␞\n');
}

/** SHA-256 when the host exposes Utilities; a stable fallback for tests. */
function computeEmailPayloadDigest_(canonicalText) {
  try {
    if (typeof Utilities !== 'undefined' && Utilities.computeDigest &&
        Utilities.DigestAlgorithm && Utilities.DigestAlgorithm.SHA_256 !== undefined) {
      var bytes = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256, canonicalText,
        Utilities.Charset ? Utilities.Charset.UTF_8 : undefined
      );
      var hex = '';
      for (var i = 0; i < bytes.length; i++) {
        var part = (bytes[i] & 0xff).toString(16);
        hex += part.length === 1 ? '0' + part : part;
      }
      if (hex.length === 64) { return hex; }
    }
  } catch (_e) {
    // Fall through to the deterministic fallback.
  }
  return 'fnv1a-' + stableDigest_(canonicalText) + stableDigest_(canonicalText + '|inc07');
}

function buildEmailRunId_(runDate, noticeType, mode, sequence) {
  var compact = String(runDate || '').replace(/-/g, '');
  var seq = parseInt(sequence, 10);
  if (isNaN(seq) || seq < 1) { seq = 1; }
  var suffix = mode === EMAIL_MODE_LIVE_ ? 'LIVE'
    : (mode === EMAIL_MODE_TEST_ ? 'TEST' : 'DRY');
  return 'RUN-' + compact + '-' + String(noticeType || 'NONE') + '-' + suffix +
    (seq > 1 ? '-R' + seq : '');
}

function nextEmailRunSequence_(runRows, runDate, noticeType, mode) {
  var sequence = 2;
  while (existingRunRow_(runRows, buildEmailRunId_(runDate, noticeType, mode, sequence))) {
    sequence++;
  }
  return sequence;
}

/**
 * Pure planner. Returns a work plan or a redacted refusal.
 *
 * @param {Object} preview INC-06 preview from buildNotificationPreview_.
 * @param {Object} options {config, tenantRows, sendLogRows, templates,
 *   reconciliationRows, snapshottedAtMs}
 */
function buildEmailWorkPlan_(preview, options) {
  options = options || {};
  var config = options.config;
  if (!config || !config.ok) {
    return {
      ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', errors: ['A validated email configuration is required.'],
      items: [], held: [], suppressed: [], recipients: 0, reasonCounts: {},
    };
  }
  if (!preview || preview.success !== true) {
    return {
      ok: false,
      reasonCode: preview && preview.error_code ? preview.error_code : 'EMAIL_PREVIEW_FAILED',
      errors: preview && preview.errors ? preview.errors.slice() : ['The notification preview failed.'],
      items: [], held: [], suppressed: [], recipients: 0, reasonCounts: {},
    };
  }

  var mode = config.mode;
  var tenants = emailTenantsById_(options.tenantRows || []);
  var templates = options.templates || [];
  var sendLogRows = options.sendLogRows || [];
  var reconciliationRows = options.reconciliationRows || [];
  var items = [];
  var held = [];
  var suppressed = [];
  var testIndex = 0;

  for (var o = 0; o < EMAIL_NOTICE_ORDER_.length; o++) {
    var noticeType = EMAIL_NOTICE_ORDER_[o];
    var workflow = preview.workflows ? preview.workflows[noticeType] : null;
    if (!workflow || !workflow.decisions) { continue; }

    var templateSelection = selectEmailTemplateForMode_(templates, noticeType, mode);
    if (!templateSelection.ok) {
      return {
        ok: false,
        reasonCode: templateSelection.reasonCode,
        errors: [templateSelection.detail || templateSelection.reasonCode],
        items: [], held: held, suppressed: suppressed, recipients: 0,
        reasonCounts: emailReasonCounts_(held.concat(suppressed)),
      };
    }
    var template = templateSelection.template;

    for (var d = 0; d < workflow.decisions.length; d++) {
      var decision = workflow.decisions[d];
      if (!decision || decision.channel !== 'EMAIL') { continue; }

      if (decision.decision !== 'SEND_IN_DRY_RUN') {
        if (decision.decision === 'HOLD') {
          held.push(emailPlanEntry_(decision, decision.reason_code || 'HELD'));
        } else {
          suppressed.push(emailPlanEntry_(decision, decision.reason_code || 'SUPPRESSED'));
        }
        continue;
      }

      var tenant = tenants[String(decision.tenant_id)];
      if (!tenant || !notificationBool_(tenant.active)) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_UNAVAILABLE_OR_DISABLED'));
        continue;
      }
      if (!notificationBool_(tenant.email_allowed)) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_UNAVAILABLE_OR_DISABLED'));
        continue;
      }

      var parsedRecipient = parseStrictEmailAddress_(decision.recipient);
      if (!parsedRecipient.ok) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_INVALID_CONTACT'));
        continue;
      }
      if (mode === EMAIL_MODE_LIVE_ && isReservedTestEmailAddress_(parsedRecipient.address)) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_INVALID_CONTACT'));
        continue;
      }
      if (parsedRecipient.normalized !== normalizeEmailForComparison_(tenant.email)) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_RECIPIENT_CHANGED'));
        continue;
      }

      var existing = classifyEventKeySendLog_(sendLogRows, decision.event_key);
      if (existing.found) {
        held.push(emailPlanEntry_(decision,
          existing.reasonCode || 'ALREADY_SUBMITTED'));
        continue;
      }

      if (mode === EMAIL_MODE_LIVE_ && config.pilotTenantIds.length > 0 &&
          config.pilotTenantIds.indexOf(String(decision.tenant_id)) === -1) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_PILOT_EXCLUDED'));
        continue;
      }

      var subject = String(decision.subject_preview || '');
      var body = String(decision.body_preview || '');
      if (!subject.trim() || !body.trim()) {
        suppressed.push(emailPlanEntry_(decision, 'EMAIL_TEMPLATE_RENDER_INVALID'));
        continue;
      }

      var to = parsedRecipient.address;
      var isTest = false;
      if (mode === EMAIL_MODE_TEST_) {
        if (config.testRecipients.length === 0) {
          return {
            ok: false, reasonCode: 'EMAIL_CONFIG_INVALID',
            errors: ['TEST mode has no allowlisted test recipient.'],
            items: [], held: held, suppressed: suppressed, recipients: 0, reasonCounts: {},
          };
        }
        to = config.testRecipients[testIndex % config.testRecipients.length];
        testIndex++;
        isTest = true;
      }

      var payload = { to: to, subject: subject, body: body };
      if (isTest) {
        var envelope = buildTestEmailEnvelope_(subject, body);
        payload.subject = envelope.subject;
        payload.body = envelope.body;
      }

      var rentPeriod = decision.notice_type === 'LEASE_RENEWAL'
        ? String(decision.rent_period_or_lease_end || '')
        : String(decision.rent_period_or_lease_end || '');

      items.push({
        event_key: decision.event_key,
        notice_type: decision.notice_type,
        tenant_id: String(decision.tenant_id || ''),
        lease_id: String(decision.lease_id || ''),
        rent_period: rentPeriod,
        reference: String(decision.rent_period_or_lease_end || ''),
        recipient_raw: to,
        recipient_normalized: normalizeEmailForComparison_(to),
        recipient_masked: maskNotificationRecipient_('EMAIL', to),
        original_recipient_masked: decision.recipient_masked || '',
        amount_cents: parseInt(decision.amount_snapshot_cents, 10) || 0,
        amount_breakdown: decision.amount_breakdown || {},
        template_id: String(template.template_id || ''),
        template_version: String(decision.template_version || template.version || ''),
        subject: payload.subject,
        body: payload.body,
        is_test: isTest,
        ledger_revision: decision.notice_type === 'OVERDUE_RENT'
          ? emailReconciliationRevision_(reconciliationRows, rentPeriod) : '',
        payload_digest: computeEmailPayloadDigest_(
          canonicalEmailPayloadText_(payload, template.template_id, decision.template_version || template.version)
        ),
      });
    }
  }

  // Deterministic order within the already ordered notice types.
  items.sort(function (left, right) {
    var leftOrder = EMAIL_NOTICE_ORDER_.indexOf(left.notice_type);
    var rightOrder = EMAIL_NOTICE_ORDER_.indexOf(right.notice_type);
    if (leftOrder !== rightOrder) { return leftOrder - rightOrder; }
    if (left.tenant_id !== right.tenant_id) { return left.tenant_id < right.tenant_id ? -1 : 1; }
    if (left.event_key !== right.event_key) { return left.event_key < right.event_key ? -1 : 1; }
    return 0;
  });

  var cap = config.maxRecipientsPerRun;
  if (items.length > cap) {
    var overflow = items.slice(cap);
    items = items.slice(0, cap);
    for (var x = 0; x < overflow.length; x++) {
      held.push({
        event_key: overflow[x].event_key,
        notice_type: overflow[x].notice_type,
        tenant_id: overflow[x].tenant_id,
        lease_id: overflow[x].lease_id,
        reason_code: 'EMAIL_RUN_CAP',
      });
    }
  }

  return {
    ok: true,
    mode: mode,
    run_date: preview.run_date,
    items: items,
    held: held,
    suppressed: suppressed,
    recipients: items.length,
    reasonCounts: emailReasonCounts_(held.concat(suppressed)),
    snapshottedAtMs: options.snapshottedAtMs || null,
  };
}

/** Whole-batch quota preflight. Insufficient quota sends nothing. */
function applyEmailQuotaPreflight_(plan, remaining, reserve) {
  if (!plan || !plan.ok) {
    return { ok: false, reasonCode: plan && plan.reasonCode ? plan.reasonCode : 'EMAIL_PLAN_INVALID' };
  }
  var heldBack = parseInt(reserve, 10);
  if (isNaN(heldBack) || heldBack < 0) { heldBack = EMAIL_DEFAULT_MIN_QUOTA_RESERVE_; }
  if (typeof remaining !== 'number' || !isFinite(remaining) || remaining < 0) {
    return { ok: false, reasonCode: 'EMAIL_QUOTA_UNAVAILABLE', remaining: null, required: null };
  }
  var required = plan.recipients + heldBack;
  if (remaining < required) {
    return {
      ok: false, reasonCode: 'EMAIL_QUOTA_INSUFFICIENT',
      remaining: remaining, planned: plan.recipients, reserve: heldBack, required: required,
    };
  }
  return { ok: true, reasonCode: '', remaining: remaining, planned: plan.recipients, reserve: heldBack };
}

function emailTimeBudgetExhausted_(runStartMs, nowMs, budgetMs) {
  if (!isFinite(runStartMs) || !isFinite(nowMs) || !isFinite(budgetMs)) { return true; }
  return nowMs - runStartMs > budgetMs;
}

function emailSnapshotStale_(snapshottedAtMs, nowMs, freshnessMs) {
  if (!isFinite(snapshottedAtMs) || !isFinite(nowMs)) { return true; }
  return nowMs - snapshottedAtMs > freshnessMs;
}
