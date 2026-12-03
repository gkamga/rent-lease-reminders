/**
 * INC-06 pure eligibility engine.
 *
 * Composes the accepted ledger, reconciliation, hold, fee, tenant/lease and
 * template services into one deterministic per-recipient decision set. It
 * performs no writes and contacts no provider. Every candidate receives exactly
 * one decision and one reason code in stable tenant/lease/channel order.
 *
 * Policy amendments approved for INC-06 (2026-11-22):
 *  - PD-01: financial dispute holds do not automatically suppress ordinary
 *    upcoming-rent or renewal reminders. Overdue notices remain subject to the
 *    existing period READY gate and the applicable holds.
 *  - PD-07: unreconciled money never reduces a rent balance; an unreconciled
 *    payment allocated to the period prevents overdue eligibility through the
 *    existing READY requirement.
 *  - PD-12: a corrected lease end date creates a new event key, but a prior
 *    delivery under a different end date holds the repeat for owner review.
 *
 * Simplified MVP 1.2 amendments (2026-11-26):
 *  - The landlord enters only unpaid rent. A tenant with no current-month
 *    outstanding-rent entry is not reported late and receives no overdue
 *    reminder. Missing is neither evidence of payment nor a data-quality
 *    warning; it is simply not a positive reported balance. A positive but
 *    stale or invalid entry still holds for review.
 *  - An upcoming-rent reminder is decided from active tenant/lease data and
 *    the monthly rent recorded on the covering lease. It never requires,
 *    generates, posts or reconciles a RENT charge; a lease with no valid rent
 *    amount is suppressed as INVALID_LEASE_RENT rather than guessed.
 */

var NOTIFICATION_WORKFLOW_HOLD_REASONS_ = [
  'PERIOD_NOT_READY', 'PERIOD_REVIEW_REQUIRED', 'STALE_READINESS', 'PENDING_FEE_REVIEW',
  'OUTSTANDING_BALANCE_STALE', 'OUTSTANDING_BALANCE_INVALID',
];

var NOTIFICATION_ERROR_REASONS_ = [
  'CONFIG_CONFLICT', 'TIME_ZONE_UNAVAILABLE', 'SCHEMA_MISMATCH', 'EVALUATION_ERROR',
];

var NOTIFICATION_HOLD_REASONS_ = [
  'TENANT_HOLD', 'PRIOR_FAILED_OWNER_RETRY_REQUIRED', 'CORRECTED_END_DATE_OWNER_REVIEW',
];

function notificationBool_(value) {
  return value === true || value === 'True' || value === 'true';
}

/** Group leases by tenant in deterministic lease-id order. */
function leasesByTenant_(leases) {
  var map = {};
  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    if (!lease || !lease.tenant_id) {continue;}
    if (!map[lease.tenant_id]) {map[lease.tenant_id] = [];}
    map[lease.tenant_id].push(lease);
  }
  for (var tenantId in map) {
    if (!Object.prototype.hasOwnProperty.call(map, tenantId)) {continue;}
    map[tenantId].sort(function (left, right) {
      if (left.lease_id < right.lease_id) {return -1;}
      if (left.lease_id > right.lease_id) {return 1;}
      return 0;
    });
  }
  return map;
}

/** The lease used to describe a tenant when no period-eligible lease exists. */
function primaryLeaseForTenant_(tenantLeases) {
  var active = [];
  var future = [];
  for (var i = 0; i < (tenantLeases || []).length; i++) {
    var lease = tenantLeases[i];
    if (lease.status === 'ACTIVE') {active.push(lease);}
    else if (lease.status === 'FUTURE') {future.push(lease);}
  }
  if (active.length > 0) {return active[0];}
  if (future.length > 0) {return future[0];}
  return (tenantLeases || []).length > 0 ? tenantLeases[0] : null;
}

/** Per-channel contact/consent eligibility. Channels are independent. */
function tenantChannelEligibility_(tenant, channel) {
  if (channel === 'EMAIL') {
    var email = tenant && tenant.email !== undefined && tenant.email !== null
      ? String(tenant.email).trim() : '';
    if (!email) {
      return {
        ok: false, reasonCode: 'EMAIL_UNAVAILABLE_OR_DISABLED',
        detail: 'Missing email address.', recipient: '',
      };
    }
    if (!isValidEmail_(email)) {
      return {
        ok: false, reasonCode: 'EMAIL_UNAVAILABLE_OR_DISABLED',
        detail: 'Invalid email address.', recipient: '',
      };
    }
    if (!notificationBool_(tenant.email_allowed)) {
      return {
        ok: false, reasonCode: 'EMAIL_UNAVAILABLE_OR_DISABLED',
        detail: 'Email reminders are turned off for this tenant.', recipient: '',
      };
    }
    return { ok: true, reasonCode: '', detail: '', recipient: email };
  }

  var phone = tenant && tenant.phone_e164 !== undefined && tenant.phone_e164 !== null
    ? String(tenant.phone_e164).trim() : '';
  if (!phone) {
    return {
      ok: false, reasonCode: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
      detail: 'Missing phone number.', recipient: '',
    };
  }
  if (!isValidE164_(phone)) {
    return {
      ok: false, reasonCode: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
      detail: 'Invalid phone number.', recipient: '',
    };
  }
  if (notificationBool_(tenant.sms_opt_out)) {
    return {
      ok: false, reasonCode: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
      detail: 'Tenant opted out of SMS.', recipient: '',
    };
  }
  if (!notificationBool_(tenant.sms_consent)) {
    return {
      ok: false, reasonCode: 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER',
      detail: 'SMS permission not confirmed.', recipient: '',
    };
  }
  return { ok: true, reasonCode: '', detail: '', recipient: phone };
}

/**
 * INC-13: a deliberate tenant-level reminder pause suppresses every workflow
 * and both channels. A pause never clears consent/opt-out or an independent
 * financial hold; those remain separate guards.
 */
function tenantPauseSuppression_(tenant, runDate) {
  var state = tenantReminderPauseState_(tenant, runDate);
  if (!state.paused) {return null;}
  var detail = state.until
    ? 'Reminders are paused for this tenant until ' + state.until + '.'
    : 'Reminders are paused indefinitely for this tenant.';
  if (state.reason) {detail += ' Reason: ' + state.reason;}
  return { reasonCode: 'TENANT_REMINDERS_PAUSED', detail: detail };
}

/**
 * INC-13: notifications are suppressed while a financial, consent or
 * business-record operation is unresolved. When the affected records can be
 * identified, only those tenants are held; when the scope cannot be established
 * the whole run fails closed.
 */
function operationScopeSuppression_(context, tenant) {
  var scope = context && context.operationScope;
  if (!scope || !scope.blocking) {return null;}
  if (scope.global) {
    return {
      reasonCode: 'UNRESOLVED_OPERATION_SCOPE_UNKNOWN',
      detail: 'An unresolved operation cannot have its affected records identified; ' +
        'notifications are held until it is reconciled with evidence.',
    };
  }
  var tenantId = String(tenant && tenant.tenant_id || '');
  var propertyId = String(tenant && tenant.property_id || '');
  if (scope.tenantIds && scope.tenantIds[tenantId]) {
    return {
      reasonCode: 'UNRESOLVED_FINANCIAL_OPERATION',
      detail: 'An unresolved operation affects this tenant record; notifications are held ' +
        'until it is reconciled with evidence.',
    };
  }
  var tenantLeases = (context.leasesByTenant && context.leasesByTenant[tenantId]) || [];
  for (var i = 0; i < tenantLeases.length; i++) {
    if (scope.leaseIds && scope.leaseIds[tenantLeases[i].lease_id]) {
      return {
        reasonCode: 'UNRESOLVED_FINANCIAL_OPERATION',
        detail: 'An unresolved operation affects lease ' + tenantLeases[i].lease_id +
          '; notifications are held until it is reconciled with evidence.',
      };
    }
  }
  if (propertyId && scope.propertyIds && scope.propertyIds[propertyId]) {
    return {
      reasonCode: 'UNRESOLVED_FINANCIAL_OPERATION',
      detail: 'An unresolved operation affects this property; notifications are held until ' +
        'it is reconciled with evidence.',
    };
  }
  return null;
}

/** Business suppression shared by every workflow, in deterministic order. */
function businessSuppressionForCandidate_(context, tenant, runDate) {
  return tenantPauseSuppression_(tenant, runDate) ||
    operationScopeSuppression_(context, tenant);
}

function decisionForReason_(reasonCode) {
  if (reasonCode === 'ELIGIBLE') {return 'SEND_IN_DRY_RUN';}
  if (NOTIFICATION_WORKFLOW_HOLD_REASONS_.indexOf(reasonCode) !== -1) {return 'HOLD';}
  if (NOTIFICATION_HOLD_REASONS_.indexOf(reasonCode) !== -1) {return 'HOLD';}
  if (NOTIFICATION_ERROR_REASONS_.indexOf(reasonCode) !== -1) {return 'ERROR';}
  return 'SUPPRESS';
}

/** The single reconciliation row for a period, or null. */
function reconciliationRowForPeriod_(reconRows, period) {
  for (var i = 0; i < (reconRows || []).length; i++) {
    if (reconRows[i].rent_period === period) {return reconRows[i];}
  }
  return null;
}

/**
 * Every creation/reconciliation timestamp for money touching a period.
 * Used only to refuse a preview when the stored READY marker predates a
 * financial change the application did not invalidate (PD-04).
 */
function financialTimestampsForPeriod_(data, period) {
  var timestamps = [];
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var periodChargeIds = {};
  var periodPaymentIds = {};

  for (var c = 0; c < charges.length; c++) {
    var charge = charges[c];
    if (charge.rent_period !== period) {continue;}
    if (charge.status === CHARGE_STATUS_POSTED_) {
      periodChargeIds[charge.charge_id] = true;
      timestamps.push(charge.created_at);
    }
  }

  for (var a = 0; a < allocations.length; a++) {
    var allocation = allocations[a];
    if (allocation.status !== 'ACTIVE') {continue;}
    if (!periodChargeIds[allocation.charge_id]) {continue;}
    periodPaymentIds[allocation.payment_id] = true;
    timestamps.push(allocation.created_at);
  }

  for (var p = 0; p < payments.length; p++) {
    var payment = payments[p];
    if (payment.status !== PAYMENT_STATUS_RECONCILED_) {continue;}
    if (!periodPaymentIds[payment.payment_id]) {continue;}
    timestamps.push(payment.reconciled_at);
    timestamps.push(payment.created_at);
  }

  return timestamps.filter(function (value) {
    return value !== undefined && value !== null && value !== '';
  });
}

/**
 * Effective READY gate for the overdue workflow. Never treats a stored READY
 * row as sufficient when current blockers or a later financial change exist.
 */
function buildOverdueReadinessGate_(data, period) {
  var storedStatus = reconciliationStatusForPeriod_(data.Reconciliation || [], period);
  var assessment = computeReconciliationBlockers_(data, period);
  var reconRow = reconciliationRowForPeriod_(data.Reconciliation || [], period);
  var markedReadyAt = reconRow ? normalizeTimestampValue_(reconRow.marked_ready_at) : '';

  var result = {
    storedStatus: storedStatus,
    effectiveReady: false,
    reasonCode: '',
    blockers: assessment.blockers,
    excludedAccounts: assessment.excludedAccounts,
    markedReadyAt: markedReadyAt,
    stale: false,
  };

  if (storedStatus !== 'READY') {
    result.reasonCode = 'PERIOD_NOT_READY';
    return result;
  }

  if ((assessment.blockers || []).length > 0) {
    var pendingFee = false;
    for (var i = 0; i < assessment.blockers.length; i++) {
      if (assessment.blockers[i].type === 'PENDING_FEE_REVIEW') {pendingFee = true;}
    }
    result.reasonCode = pendingFee ? 'PENDING_FEE_REVIEW' : 'PERIOD_REVIEW_REQUIRED';
    return result;
  }

  var stale = hasTimestampAfter_(financialTimestampsForPeriod_(data, period), markedReadyAt);
  if (stale === null || stale === true) {
    result.reasonCode = 'STALE_READINESS';
    result.stale = true;
    return result;
  }

  result.effectiveReady = true;
  return result;
}

/** Lease-scoped or period-scoped active holds covering a scope. */
function activeHoldIdsFor_(holds, leases, tenantId, period, leaseId) {
  var ids = [];
  for (var i = 0; i < (holds || []).length; i++) {
    var hold = holds[i];
    if (!isActiveHold_(hold) || hold.tenant_id !== tenantId) {continue;}
    var matches = false;
    if (period && holdCoversPeriod_(hold, period, leases)) {matches = true;}
    if (!matches && leaseId && normalizeHoldScopeValue_(hold.rent_period_or_lease_id) === leaseId) {
      matches = true;
    }
    if (matches) {ids.push(hold.hold_id);}
  }
  ids.sort();
  return ids;
}

function notificationMoney_(cents) {
  return formatCents_(parseInt(cents, 10) || 0);
}

function templateValuesForDecision_(context, candidate, tenant) {
  var landlord = (context.data.Landlords || [])[0] || {};
  var contactDetails = [];
  if (landlord.email) {contactDetails.push(String(landlord.email));}
  if (landlord.phone_e164) {contactDetails.push(String(landlord.phone_e164));}
  var breakdown = candidate.amountBreakdown || {};
  var amountCents = parseInt(candidate.amountCents, 10) || 0;
  var total = (breakdown.unpaid_rent_cents || 0) + (breakdown.unpaid_fee_cents || 0) +
    (breakdown.prior_balance_cents || 0);

  return {
    tenant_name: tenant && tenant.name ? String(tenant.name) : '',
    property_unit: tenant
      ? [tenant.property || '', tenant.unit || ''].filter(Boolean).join(' · ')
      : '',
    rent_period: candidate.reference || '',
    due_date: candidate.dueDate || '',
    monthly_rent: notificationMoney_(amountCents),
    unpaid_rent: notificationMoney_(breakdown.unpaid_rent_cents),
    unpaid_fee: notificationMoney_(breakdown.unpaid_fee_cents),
    late_fee: notificationMoney_(breakdown.unpaid_fee_cents),
    period_balance: notificationMoney_((breakdown.unpaid_rent_cents || 0) +
      (breakdown.unpaid_fee_cents || 0)),
    prior_balance: notificationMoney_(breakdown.prior_balance_cents),
    total_due: notificationMoney_(total),
    as_of_date: candidate.asOfDate || context.runDate,
    lease_end_date: candidate.leaseEndDate || '',
    lease_end: candidate.leaseEndDate || '',
    contact_details: contactDetails.join(' · '),
    business_name: landlord.business_name ? String(landlord.business_name) : '',
  };
}

/**
 * Build one decision row. The template is rendered only when the candidate
 * reaches ELIGIBLE; suppressed rows still carry the amount and event key so the
 * preview and audit evidence are complete.
 */
function buildNotificationDecision_(context, candidate) {
  var tenant = candidate.tenant;
  var lease = candidate.lease;
  var channel = candidate.channel;
  var reasonCode = candidate.reasonCode;
  var warnings = (candidate.warnings || []).slice();
  var recipient = candidate.recipient || '';
  var template = null;
  var subject = '';
  var body = '';
  var templateId = '';
  var templateVersion = '';
  var duplicateStatus = candidate.duplicateStatus || 'NONE';

  if (reasonCode === 'ELIGIBLE') {
    var selected = selectNotificationTemplate_(
      context.data.Templates || [], candidate.noticeType, channel
    );
    if (!selected.ok) {
      reasonCode = selected.reasonCode;
    } else {
      template = selected.template;
      templateId = String(template.template_id || '');
      templateVersion = String(template.version || '');
      var rendered = renderNotificationTemplate_(
        template, templateValuesForDecision_(context, candidate, tenant)
      );
      if (!rendered.ok) {
        reasonCode = rendered.reasonCode;
        warnings.push({ type: rendered.reasonCode, detail: rendered.detail });
      } else {
        subject = rendered.subject;
        body = rendered.body;
        for (var w = 0; w < (rendered.warnings || []).length; w++) {
          warnings.push(rendered.warnings[w]);
        }
      }
    }
  }

  var decision = decisionForReason_(reasonCode);
  return {
    event_key: candidate.eventKey,
    notice_type: candidate.noticeType,
    tenant_id: tenant ? String(tenant.tenant_id || '') : '',
    tenant_name: tenant && tenant.name ? String(tenant.name) : '',
    property_unit: tenant
      ? [tenant.property || '', tenant.unit || ''].filter(Boolean).join(' · ')
      : '',
    lease_id: lease ? String(lease.lease_id || '') : '',
    rent_period_or_lease_end: candidate.reference,
    lease_end_date: candidate.leaseEndDate || '',
    due_date: candidate.dueDate || '',
    as_of_date: candidate.asOfDate || context.runDate,
    channel: channel,
    decision: decision,
    reason_code: reasonCode,
    reason_detail: candidate.reasonDetail || '',
    recipient: recipient,
    recipient_masked: maskNotificationRecipient_(channel, recipient),
    amount_snapshot_cents: parseInt(candidate.amountCents, 10) || 0,
    amount_breakdown: candidate.amountBreakdown || {
      unpaid_rent_cents: 0, unpaid_fee_cents: 0, prior_balance_cents: 0,
    },
    template_id: templateId,
    template_version: templateVersion,
    subject_preview: subject,
    body_preview: body,
    duplicate_status: duplicateStatus,
    hold_ids: candidate.holdIds || [],
    hold_applied: !!candidate.holdApplied,
    warnings: warnings,
  };
}

function emptyWorkflowCounts_() {
  return {
    eligible_tenants: 0,
    email_sendable: 0,
    sms_sendable: 0,
    total_sendable: 0,
    suppressed_channel_rows: 0,
    held_channel_rows: 0,
    failed_channel_rows: 0,
  };
}

function countsForDecisions_(decisions) {
  var counts = emptyWorkflowCounts_();
  var entities = {};
  for (var i = 0; i < decisions.length; i++) {
    var decision = decisions[i];
    if (decision.decision === 'SEND_IN_DRY_RUN') {
      counts.total_sendable++;
      if (decision.channel === 'EMAIL') {counts.email_sendable++;}
      if (decision.channel === 'SMS') {counts.sms_sendable++;}
      entities[decision.notice_type === 'LEASE_RENEWAL'
        ? decision.lease_id : decision.tenant_id] = true;
    } else {
      counts.suppressed_channel_rows++;
      if (decision.decision === 'HOLD') {counts.held_channel_rows++;}
      if (decision.decision === 'ERROR') {counts.failed_channel_rows++;}
    }
  }
  counts.eligible_tenants = Object.keys(entities).length;
  return counts;
}

/** Deduplicated warnings from every decision in a workflow. */
function collectDecisionWarnings_(decisions) {
  var warnings = [];
  var seen = {};
  for (var i = 0; i < (decisions || []).length; i++) {
    var list = decisions[i].warnings || [];
    for (var w = 0; w < list.length; w++) {
      var warning = list[w];
      var key = JSON.stringify(warning);
      if (seen[key]) {continue;}
      seen[key] = true;
      warnings.push(warning);
    }
  }
  return warnings;
}

function reasonCountsForDecisions_(decisions) {
  var counts = {};
  for (var i = 0; i < decisions.length; i++) {
    var code = decisions[i].reason_code || 'UNKNOWN';
    counts[code] = (counts[code] || 0) + 1;
  }
  return counts;
}

/** Channel-level decision records for one candidate tenant/lease. */
function emitCandidateChannels_(context, base) {
  var decisions = [];
  for (var c = 0; c < NOTICE_CHANNELS_.length; c++) {
    var channel = NOTICE_CHANNELS_[c];
    var reasonCode = base.reasonCode;
    var recipient = base.recipient || '';
    var duplicateStatus = base.duplicateStatus || 'NONE';
    var warnings = (base.warnings || []).slice();
    var eventKey = buildNotificationEventKey_(
      base.noticeType, base.eventKeyId, base.reference, channel
    );

    var reasonDetail = base.reasonDetail;
    if (reasonCode === 'ELIGIBLE') {
      var channelEligibility = tenantChannelEligibility_(base.tenant, channel);
      if (!channelEligibility.ok) {
        reasonCode = channelEligibility.reasonCode;
        reasonDetail = channelEligibility.detail || '';
        recipient = '';
      } else {
        recipient = channelEligibility.recipient;
        var sendLog = classifyEventKeySendLog_(context.data.SendLog || [], eventKey);
        if (sendLog.reasonCode) {
          reasonCode = sendLog.reasonCode;
          duplicateStatus = sendLog.duplicate ? 'DUPLICATE_SENDLOG_KEY'
            : (sendLog.reasonCode === 'ALREADY_SUBMITTED' ? 'ALREADY_SUBMITTED'
              : (sendLog.reasonCode === 'PRIOR_FAILED_OWNER_RETRY_REQUIRED' ? 'FAILED'
                : 'UNKNOWN'));
        }
      }
    }

    if (reasonCode === 'ELIGIBLE' && base.noticeType === 'LEASE_RENEWAL') {
      var leaseId = base.lease ? String(base.lease.lease_id || '') : '';
      var prior = priorRenewalDelivery_(context.data.SendLog || [], leaseId,
        channel, base.leaseEndDate);
      if (prior) {
        reasonCode = 'CORRECTED_END_DATE_OWNER_REVIEW';
        warnings.push({
          type: 'CORRECTED_END_DATE_OWNER_REVIEW',
          detail: 'A prior renewal reminder was recorded for ' + base.leaseId +
            ' with a different end date (' + prior.endDate + '). A new event key is ' +
            'allowed, but repeated delivery requires owner review.',
        });
      }
    }

    decisions.push(buildNotificationDecision_(context, {
      noticeType: base.noticeType,
      tenant: base.tenant,
      lease: base.lease,
      channel: channel,
      eventKey: eventKey,
      eventKeyId: base.eventKeyId,
      reference: base.reference,
      leaseEndDate: base.leaseEndDate,
      dueDate: base.dueDate,
      asOfDate: base.asOfDate,
      reasonCode: reasonCode,
      reasonDetail: reasonDetail,
      recipient: recipient,
      amountCents: base.amountCents,
      amountBreakdown: base.amountBreakdown,
      duplicateStatus: duplicateStatus,
      holdIds: base.holdIds,
      holdApplied: base.holdApplied,
      warnings: warnings,
    }));
  }
  return decisions;
}

/**
 * A prior renewal send for the same lease/channel with a different end date.
 * Only blocking statuses count: a suppressed/held earlier attempt is not a
 * delivery that needs review.
 */
function priorRenewalDelivery_(sendLogRows, leaseId, channel, currentEndDate) {
  for (var i = 0; i < (sendLogRows || []).length; i++) {
    var row = sendLogRows[i];
    if (String(row.notice_type || '') !== 'LEASE_RENEWAL') {continue;}
    if (String(row.lease_id || '') !== String(leaseId || '')) {continue;}
    if (String(row.channel || '').toUpperCase() !== channel) {continue;}
    var key = String(row.event_key || '');
    var parts = key.split('|');
    if (parts.length !== 4) {continue;}
    if (parts[2] === String(currentEndDate || '')) {continue;}
    var classification = classifySendLogStatus_(row.status);
    if (classification.blocking) {
      return { endDate: parts[2], status: row.status, event_key: key };
    }
  }
  return null;
}

function workflowResult_(noticeType, due, targetPeriod, decisions, extra) {
  var counts = countsForDecisions_(decisions);
  var result = {
    due: due,
    target_period: targetPeriod || null,
    run_log_id: null,
    already_recorded: false,
    stored_readiness: '',
    effective_ready: false,
    blockers: [],
    excluded_accounts: [],
    counts: counts,
    reason_counts: reasonCountsForDecisions_(decisions),
    decisions: decisions,
  };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) {result[key] = extra[key];}
  }
  return result;
}

// ---------------------------------------------------------------------------
// Upcoming rent
// ---------------------------------------------------------------------------

function buildUpcomingRentWorkflow_(context, runDate) {
  var period = upcomingRentTargetPeriod_(runDate);
  var decisions = [];
  var tenants = context.tenants;
  var eligibleByTenant = {};
  var eligible = eligibleLeasesForPeriod_(
    context.data.Leases || [], tenants, period
  );
  for (var e = 0; e < eligible.length; e++) {
    var tid = eligible[e].tenant_id;
    if (!eligibleByTenant[tid]) {eligibleByTenant[tid] = [];}
    eligibleByTenant[tid].push(eligible[e]);
  }

  for (var i = 0; i < tenants.length; i++) {
    var tenant = tenants[i];
    var tenantLeases = context.leasesByTenant[tenant.tenant_id] || [];
    var primaryLease = primaryLeaseForTenant_(tenantLeases);
    var candidates = eligibleByTenant[tenant.tenant_id] || [];
    var lease = null;
    var reasonCode = 'ELIGIBLE';
    var reasonDetail = '';
    var warningsForTenant = [];
    var suppression = businessSuppressionForCandidate_(context, tenant, runDate);

    if (tenantIsVacant_(tenant)) {
      reasonCode = 'UNIT_VACANT';
      reasonDetail = 'The unit is marked Vacant; no upcoming-rent reminder is sent.';
      lease = primaryLease;
    } else if (!notificationBool_(tenant.active)) {
      reasonCode = 'INACTIVE';
      reasonDetail = 'Tenant is not active.';
      lease = primaryLease;
    } else if (suppression) {
      reasonCode = suppression.reasonCode;
      reasonDetail = suppression.detail;
      lease = candidates.length === 1 ? candidates[0] : primaryLease;
    } else if (candidates.length > 1) {
      reasonCode = 'CONFLICTING_ACTIVE_LEASE';
      reasonDetail = 'More than one eligible lease covers ' + period + '.';
      lease = candidates[0];
      warningsForTenant.push({
        type: 'CONFLICTING_ACTIVE_LEASE',
        tenant_id: tenant.tenant_id,
        lease_ids: candidates.map(function (item) { return item.lease_id; }),
      });
    } else if (candidates.length === 1) {
      lease = candidates[0];
    } else if (!primaryLease) {
      reasonCode = 'NO_ELIGIBLE_LEASE';
      reasonDetail = 'No lease covers ' + period + '.';
    } else if (primaryLease.status !== 'ACTIVE' && primaryLease.status !== 'FUTURE') {
      reasonCode = 'INACTIVE';
      reasonDetail = 'Lease ' + primaryLease.lease_id + ' is not active.';
      lease = primaryLease;
    } else {
      reasonCode = 'NO_ELIGIBLE_LEASE';
      reasonDetail = 'No lease covers ' + period + '.';
      lease = primaryLease;
    }

    var amountCents = 0;
    var dueDate = '';

    // INC-10 (FR-03): the upcoming-rent amount is the Tenant Rent recorded on
    // the covering lease, never the full contractual Total Rent. A zero Tenant
    // Rent (fully subsidized) produces no payment demand; an unrecorded Tenant
    // Rent suppresses the reminder for landlord verification rather than
    // guessing. The Charges tab is never consulted.
    if (reasonCode === 'ELIGIBLE') {
      var tenantRentCents = parseNonNegativeCents_(lease ? lease.tenant_rent_cents : null);
      if (tenantRentCents === null) {
        reasonCode = 'TENANT_RENT_UNKNOWN';
        reasonDetail = 'Lease ' + (lease && lease.lease_id ? lease.lease_id : '') +
          ' has no recorded Tenant Rent for ' + period + '; verify it before reminders use it.';
      } else if (tenantRentCents === 0) {
        reasonCode = 'NO_TENANT_RENT';
        reasonDetail = 'Lease ' + (lease && lease.lease_id ? lease.lease_id : '') +
          ' has a zero Tenant Rent (fully subsidized); no payment demand is sent.';
      } else {
        amountCents = tenantRentCents;
        dueDate = dueDateForPeriod_(period, lease.due_day) || '';
      }
    } else if (lease) {
      // Suppressed rows still carry the Tenant Rent as preview evidence (with a
      // Total Rent fallback for a legacy row that predates the column).
      var previewTenantRent = parseNonNegativeCents_(lease.tenant_rent_cents);
      amountCents = previewTenantRent === null
        ? (parsePositiveCents_(lease.rent_cents) || 0) : previewTenantRent;
      dueDate = dueDateForPeriod_(period, lease.due_day) || '';
    }

    var holdIds = [];
    if (lease) {
      holdIds = activeHoldIdsFor_(context.data.Holds || [], context.data.Leases || [],
        tenant.tenant_id, period, lease.lease_id);
    }
    if (holdIds.length > 0) {
      warningsForTenant.push({
        type: 'FINANCIAL_HOLD_NOT_APPLIED_TO_UPCOMING_REMINDER',
        detail: 'Active hold(s) ' + holdIds.join(', ') + ' cover ' + period +
          '. Under PD-01 an ordinary upcoming-rent reminder is not automatically ' +
          'suppressed by a financial dispute hold.',
      });
    }

    decisions = decisions.concat(emitCandidateChannels_(context, {
      noticeType: 'UPCOMING_RENT',
      tenant: tenant,
      lease: lease,
      eventKeyId: tenant.tenant_id,
      reference: period,
      leaseEndDate: lease ? normalizeDateOnlyValue_(lease.end_date) : '',
      dueDate: dueDate,
      reasonCode: reasonCode,
      reasonDetail: reasonDetail,
      amountCents: amountCents,
      amountBreakdown: { unpaid_rent_cents: 0, unpaid_fee_cents: 0, prior_balance_cents: 0 },
      holdIds: holdIds,
      holdApplied: false,
      warnings: warningsForTenant,
    }));
  }

  return workflowResult_('UPCOMING_RENT', true, period, decisions, {
    warnings: collectDecisionWarnings_(decisions),
  });
}

// ---------------------------------------------------------------------------
// Overdue rent
// ---------------------------------------------------------------------------

function buildOverdueRentWorkflow_(context, runDate) {
  var period = overdueTargetPeriod_(runDate);
  var decisions = [];
  var tenants = context.tenants;
  var leases = context.data.Leases || [];
  // Simplified MVP 1.2: the overdue amount is the landlord-entered
  // outstanding-rent snapshot, never the ledger. Reconciliation readiness no
  // longer gates an ordinary overdue reminder.
  var outstanding = latestOutstandingRentByTenant_(context.data.OutstandingRent || [], period);

  var eligibleByTenant = {};
  var eligible = eligibleLeasesForPeriod_(leases, tenants, period);
  for (var e = 0; e < eligible.length; e++) {
    var tid = eligible[e].tenant_id;
    if (!eligibleByTenant[tid]) {eligibleByTenant[tid] = [];}
    eligibleByTenant[tid].push(eligible[e]);
  }

  for (var i = 0; i < tenants.length; i++) {
    var tenant = tenants[i];
    var tenantLeases = context.leasesByTenant[tenant.tenant_id] || [];
    var primaryLease = primaryLeaseForTenant_(tenantLeases);
    var candidates = eligibleByTenant[tenant.tenant_id] || [];
    var lease = null;
    var reasonCode = 'ELIGIBLE';
    var reasonDetail = '';
    var warningsForTenant = [];
    var suppression = businessSuppressionForCandidate_(context, tenant, runDate);

    if (tenantIsVacant_(tenant)) {
      reasonCode = 'UNIT_VACANT';
      reasonDetail = 'The unit is marked Vacant; no overdue reminder is sent.';
      lease = candidates.length > 0 ? candidates[0] : primaryLease;
    } else if (!notificationBool_(tenant.active)) {
      reasonCode = 'INACTIVE';
      reasonDetail = 'Tenant is not active.';
      lease = primaryLease;
    } else if (suppression) {
      reasonCode = suppression.reasonCode;
      reasonDetail = suppression.detail;
      lease = candidates.length === 1 ? candidates[0] : primaryLease;
    } else if (candidates.length > 1) {
      reasonCode = 'CONFLICTING_ACTIVE_LEASE';
      reasonDetail = 'More than one eligible lease covers ' + period + '.';
      lease = candidates[0];
      warningsForTenant.push({
        type: 'CONFLICTING_ACTIVE_LEASE', tenant_id: tenant.tenant_id,
        lease_ids: candidates.map(function (item) { return item.lease_id; }),
      });
    } else if (candidates.length === 1) {
      lease = candidates[0];
    } else {
      reasonCode = 'NO_ELIGIBLE_LEASE';
      reasonDetail = 'No lease covers ' + period + '.';
      lease = primaryLease;
    }

    var amountCents = 0;
    var breakdown = { unpaid_rent_cents: 0, unpaid_fee_cents: 0, prior_balance_cents: 0 };
    var dueDate = '';
    var asOfDate = '';
    var assessment = outstandingSnapshotAssessment_(outstanding[tenant.tenant_id], period, runDate);

    if (reasonCode === 'ELIGIBLE') {
      if (!lease) {
        reasonCode = 'NO_ELIGIBLE_LEASE';
        reasonDetail = 'No lease covers ' + period + '.';
      } else if (assessment.status === OUTSTANDING_STATUS_MISSING_) {
        // Not reported as unpaid for this month: no reminder and no warning.
        reasonCode = 'NO_OUTSTANDING_BALANCE';
        reasonDetail = 'No outstanding rent was entered for ' + period +
          '; no overdue reminder is sent.';
      } else if (assessment.status === OUTSTANDING_STATUS_INVALID_) {
        reasonCode = 'OUTSTANDING_BALANCE_INVALID';
        reasonDetail = 'The outstanding-rent entry for ' + period +
          ' has an invalid amount; review it before reminders can use it.';
      } else if (assessment.status === OUTSTANDING_STATUS_STALE_) {
        reasonCode = 'OUTSTANDING_BALANCE_STALE';
        reasonDetail = 'The outstanding-rent entry for ' + period + ' is stale (as-of ' +
          (assessment.as_of_date || 'unknown') + ').';
      } else if (assessment.status === OUTSTANDING_STATUS_PAID_) {
        reasonCode = 'OUTSTANDING_PAID';
        reasonDetail = 'Outstanding rent is recorded as paid in full for ' + period + '.';
      } else {
        // CURRENT: positive, fresh snapshot. Add the applicable configured fee.
        var fee = overdueFeeForLease_(lease, context.data.Charges || [], period);
        breakdown.unpaid_rent_cents = assessment.amount_cents;
        breakdown.unpaid_fee_cents = fee.fee_cents;
        amountCents = assessment.amount_cents + fee.fee_cents;
        asOfDate = assessment.as_of_date;
        if (!fee.authorized) {
          if (fee.requiresAuthorization) {
            warningsForTenant.push({
              type: 'LATE_FEE_REQUIRES_AUTHORIZATION',
              detail: 'Lease ' + lease.lease_id + ' does not record a positive Tenant Rent ' +
                'equal to Total Rent (partially subsidized, fully subsidized or ' +
                'unrecorded); its Late Fee Amount is not applied automatically. Verify the ' +
                'tenant\'s own contribution is unpaid and approve the fee before it is included.',
            });
          } else {
            var feeDetail = 'Lease ' + lease.lease_id +
              ' has no configured Late Fee Amount; the overdue reminder is rent-only.';
            warningsForTenant.push({ type: 'LATE_FEE_NOT_CONFIGURED', detail: feeDetail });
          }
        }
      }
    }

    if (reasonCode === 'ELIGIBLE' && lease) {
      var holdIds = activeHoldIdsFor_(context.data.Holds || [], leases,
        tenant.tenant_id, period, lease.lease_id);
      if (holdIds.length > 0) {
        reasonCode = 'TENANT_HOLD';
        reasonDetail = 'Active hold(s) cover this tenant/period: ' + holdIds.join(', ') + '.';
        warningsForTenant.push({ type: 'TENANT_HOLD', hold_ids: holdIds });
      }
    }

    if (lease) {
      dueDate = dueDateForPeriod_(period, lease.due_day) || '';
    }

    var holdIdsForDecision = lease ? activeHoldIdsFor_(
      context.data.Holds || [], leases, tenant.tenant_id, period, lease.lease_id
    ) : [];

    decisions = decisions.concat(emitCandidateChannels_(context, {
      noticeType: 'OVERDUE_RENT',
      tenant: tenant,
      lease: lease,
      eventKeyId: tenant.tenant_id,
      reference: period,
      leaseEndDate: lease ? normalizeDateOnlyValue_(lease.end_date) : '',
      dueDate: dueDate,
      asOfDate: asOfDate,
      reasonCode: reasonCode,
      reasonDetail: reasonDetail,
      amountCents: amountCents,
      amountBreakdown: breakdown,
      holdIds: holdIdsForDecision,
      holdApplied: reasonCode === 'TENANT_HOLD',
      warnings: warningsForTenant,
    }));
  }

  return workflowResult_('OVERDUE_RENT', true, period, decisions, {
    stored_readiness: '',
    effective_ready: false,
    blockers: [],
    excluded_accounts: [],
    marked_ready_at: '',
    stale_readiness: false,
    warnings: collectDecisionWarnings_(decisions),
  });
}

// ---------------------------------------------------------------------------
// Lease renewal
// ---------------------------------------------------------------------------

function buildLeaseRenewalWorkflow_(context, runDate) {
  var decisions = [];
  var tenants = context.tenants;

  for (var i = 0; i < tenants.length; i++) {
    var tenant = tenants[i];
    var tenantLeases = context.leasesByTenant[tenant.tenant_id] || [];
    var activeLeases = [];
    for (var l = 0; l < tenantLeases.length; l++) {
      if (tenantLeases[l].status === 'ACTIVE') {activeLeases.push(tenantLeases[l]);}
    }
    var candidates = activeLeases.length > 0
      ? activeLeases
      : (primaryLeaseForTenant_(tenantLeases) ? [primaryLeaseForTenant_(tenantLeases)] : []);
    var suppression = businessSuppressionForCandidate_(context, tenant, runDate);

    for (var c = 0; c < candidates.length; c++) {
      var lease = candidates[c];
      var endDate = lease ? normalizeDateOnlyValue_(lease.end_date) : '';
      var reasonCode = 'ELIGIBLE';
      var reasonDetail = '';
      var warningsForTenant = [];

      if (!notificationBool_(tenant.active) || !lease || lease.status !== 'ACTIVE') {
        reasonCode = 'INACTIVE';
        reasonDetail = !notificationBool_(tenant.active)
          ? 'Tenant is not active.'
          : 'Lease ' + (lease ? lease.lease_id : '') + ' is not active.';
      } else if (suppression) {
        reasonCode = suppression.reasonCode;
        reasonDetail = suppression.detail;
      } else if (!isValidDateOnly_(endDate)) {
        reasonCode = 'INVALID_LEASE_END_DATE';
        reasonDetail = 'Lease end date is not a valid calendar date.';
      } else if (compareDateOnly_(endDate, runDate) <= 0) {
        reasonCode = 'INVALID_LEASE_END_DATE';
        reasonDetail = 'Lease end date is not in the future relative to the run date.';
      } else if (renewalReminderDate_(endDate) !== runDate) {
        reasonCode = 'NOT_RENEWAL_DATE';
        reasonDetail = 'The renewal reminder date for this lease is ' +
          renewalReminderDate_(endDate) + '.';
      } else {
        var renewalStatus = String(lease.renewal_status || '').trim().toUpperCase();
        var superseded = String(lease.superseded_by_lease_id || '').trim();
        if (renewalStatus === 'RENEWED' || renewalStatus === 'DECLINED' ||
            renewalStatus === 'TERMINATED' || renewalStatus === 'SIGNED' || superseded) {
          reasonCode = 'RENEWAL_CLOSED';
          reasonDetail = 'The renewal is already closed or superseded.';
        }
      }

      var holdIds = activeHoldIdsFor_(context.data.Holds || [], context.data.Leases || [],
        tenant.tenant_id, '', lease ? lease.lease_id : '');
      if (holdIds.length > 0) {
        warningsForTenant.push({
          type: 'FINANCIAL_HOLD_NOT_APPLIED_TO_RENEWAL_REMINDER',
          detail: 'Active hold(s) ' + holdIds.join(', ') + ' reference this lease. Under ' +
            'PD-01 an ordinary renewal reminder is not automatically suppressed by a ' +
            'financial dispute hold.',
        });
      }

      decisions = decisions.concat(emitCandidateChannels_(context, {
        noticeType: 'LEASE_RENEWAL',
        tenant: tenant,
        lease: lease,
        eventKeyId: lease ? lease.lease_id : '',
        reference: endDate,
        leaseEndDate: endDate,
        dueDate: '',
        reasonCode: reasonCode,
        reasonDetail: reasonDetail,
        amountCents: 0,
        amountBreakdown: { unpaid_rent_cents: 0, unpaid_fee_cents: 0, prior_balance_cents: 0 },
        holdIds: holdIds,
        holdApplied: false,
        warnings: warningsForTenant,
      }));
    }
  }

  return workflowResult_('LEASE_RENEWAL', true, null, decisions, { warnings: [] });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Build a complete dry-run preview from an already-read snapshot.
 *
 * @param {Object} data Tab-name -> row-array snapshot.
 * @param {string} runDate YYYY-MM-DD injected run date.
 * @param {Object=} options {timeZone, types, scriptProperties, force, nowIso}
 */
function buildNotificationPreview_(data, runDate, options) {
  options = options || {};
  data = data || {};
  var generatedAt = options.nowIso || new Date().toISOString();

  if (!isValidDateOnly_(runDate)) {
    return {
      success: false, mode: 'DRY_RUN', run_date: runDate || null,
      errors: ['runDate must be a valid YYYY-MM-DD date.'], warnings: [],
      workflows: {}, due_types: [],
    };
  }

  var settingsNow = options.nowIso ? new Date(options.nowIso) : new Date();
  if (!isFinite(settingsNow.getTime())) { settingsNow = new Date(); }
  var settings = buildNotificationSettingsForMode_(
    data.Settings || [], options.scriptProperties || {}, data.Tenants || [], settingsNow
  );
  if (!settings.ok) {
    return {
      success: false, mode: 'DRY_RUN', run_date: runDate,
      property_time_zone: options.timeZone || '',
      generated_at: generatedAt,
      error_code: 'CONFIG_CONFLICT',
      errors: settings.conflicts.map(function (conflict) {
        return 'Configuration conflict: ' + conflict.key + ' is ' + conflict.value + '.';
      }),
      config_conflicts: settings.conflicts,
      warnings: [], workflows: {}, due_types: [],
    };
  }

  var timeZone = options.timeZone || settings.timeZone;
  if (!isValidTimeZone_(timeZone)) {
    return {
      success: false, mode: 'DRY_RUN', run_date: runDate,
      property_time_zone: '',
      generated_at: generatedAt,
      error_code: 'TIME_ZONE_UNAVAILABLE',
      errors: ['No valid property time zone is available; no workflow is treated as due.'],
      warnings: [], workflows: {}, due_types: [],
    };
  }

  var required = ['Tenants', 'Leases', 'Charges'];
  for (var r = 0; r < required.length; r++) {
    if (!Array.isArray(data[required[r]])) {
      return {
        success: false, mode: 'DRY_RUN', run_date: runDate,
        property_time_zone: timeZone, generated_at: generatedAt,
        error_code: 'SCHEMA_MISMATCH',
        errors: ['Workbook snapshot is missing the ' + required[r] + ' tab.'],
        warnings: [], workflows: {}, due_types: [],
      };
    }
  }

  var tenants = data.Tenants.slice().sort(function (left, right) {
    if (left.tenant_id < right.tenant_id) {return -1;}
    if (left.tenant_id > right.tenant_id) {return 1;}
    return 0;
  });
  var context = {
    data: {
      Tenants: tenants,
      Leases: data.Leases || [],
      Charges: data.Charges || [],
      Payments: data.Payments || [],
      Allocations: data.Allocations || [],
      FeePolicies: data.FeePolicies || [],
      OutstandingRent: data.OutstandingRent || [],
      Reconciliation: data.Reconciliation || [],
      Holds: data.Holds || [],
      Templates: data.Templates || [],
      SendLog: data.SendLog || [],
      RunLog: data.RunLog || [],
      Landlords: data.Landlords || [],
      Settings: data.Settings || [],
    },
    tenants: tenants,
    leasesByTenant: leasesByTenant_(data.Leases || []),
    runDate: runDate,
    settings: settings,
    nowIso: generatedAt,
    // INC-13: unresolved financial/consent/business operations suppress the
    // affected tenants, or the whole run when their scope cannot be resolved.
    operationScope: computeUnresolvedOperationScope_(data.AuditLog || [], data),
  };

  var dueTypes = determineDueNoticeTypes_(runDate, data.Leases || []);
  if (options.types !== undefined && options.types !== null) {
    if (!Array.isArray(options.types)) {
      return {
        success: false, mode: 'DRY_RUN', run_date: runDate,
        property_time_zone: timeZone, generated_at: generatedAt,
        error_code: 'INVALIDTYPE',
        errors: ['types must be an array of notice-type constants.'],
        warnings: [], workflows: {}, due_types: [],
      };
    }
    for (var t = 0; t < options.types.length; t++) {
      if (NOTICE_TYPES_.indexOf(options.types[t]) === -1) {
        return {
          success: false, mode: 'DRY_RUN', run_date: runDate,
          property_time_zone: timeZone, generated_at: generatedAt,
          error_code: 'INVALIDTYPE',
          errors: ['Unknown notice type: ' + options.types[t]],
          warnings: [], workflows: {}, due_types: [],
        };
      }
    }
    dueTypes = dueTypes.filter(function (type) {
      return options.types.indexOf(type) !== -1;
    });
  }

  var workflows = {};
  var warnings = [];
  for (var d = 0; d < dueTypes.length; d++) {
    var type = dueTypes[d];
    var workflow;
    if (type === 'UPCOMING_RENT') {
      workflow = buildUpcomingRentWorkflow_(context, runDate);
    } else if (type === 'OVERDUE_RENT') {
      workflow = buildOverdueRentWorkflow_(context, runDate);
    } else {
      workflow = buildLeaseRenewalWorkflow_(context, runDate);
    }
    workflows[type] = workflow;
    for (var w = 0; w < (workflow.warnings || []).length; w++) {
      warnings.push(workflow.warnings[w]);
    }
  }

  return {
    success: true,
    mode: 'DRY_RUN',
    run_date: runDate,
    property_time_zone: timeZone,
    generated_at: generatedAt,
    settings: {
      require_ready: settings.requireReconciliationReady,
      fee_only_enabled: settings.overdueFeeOnlyEnabled,
      run_window_local: settings.runWindowLocal,
      dry_run_default: settings.dryRunDefault,
      currency: settings.currency,
    },
    due_types: dueTypes.slice(),
    workflows: workflows,
    warnings: warnings,
    errors: [],
  };
}
