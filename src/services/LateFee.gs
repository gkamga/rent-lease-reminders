/**
 * Late-fee policy, candidate review, approval, waiver and adjustment (INC-04).
 *
 * Confirmed landlord policy (PRE-04): rent due the 1st, grace through the 5th,
 * eligibility begins the 6th, fixed $150 (15,000 cents). The application never
 * infers a legal fee; it applies only the policy a lease explicitly authorizes
 * through `late_fee_policy_id`, and actual posting stays disabled for leases
 * that authorize no active policy.
 *
 * Fee candidates are Charges rows in `PROPOSED` status. Approving posts them;
 * waiving and adjusting are separate audited mutations. A `unique_key` of
 * `lease_id|YYYY-MM|policy_id|LATE_FEE` prevents duplicate postings.
 */

var CHARGE_STATUS_PROPOSED_ = 'PROPOSED';
var CHARGE_STATUS_WAIVED_ = 'WAIVED';
var FEE_CATEGORY_LATE_FEE_ = 'LATE_FEE';

// ---------------------------------------------------------------------------
// Fee policy listing and lease verification
// ---------------------------------------------------------------------------

function decorateFeePolicy_(policy) {
  return {
    policy_id: policy.policy_id,
    lease_id_or_scope: policy.lease_id_or_scope || '',
    type: String(policy.type || '').toUpperCase(),
    amount_or_rate: policy.amount_or_rate,
    base: policy.base || '',
    effective_from: normalizeDateOnlyValue_(policy.effective_from),
    grace_rule: policy.grace_rule || '',
    approved_by: policy.approved_by || '',
    active: policy.active === true || policy.active === 'True',
    notes: policy.notes || '',
  };
}

function listFeePolicies_() {
  requireOwner_();
  var data = readLedgerSnapshot_();
  return (data.FeePolicies || []).map(decorateFeePolicy_);
}

/**
 * A lease is verified to authorize a late fee only when it links to an active
 * policy by `late_fee_policy_id`. Unverified leases must never post a fee.
 */
function leaseFeeVerification_(lease, policies) {
  var link = String((lease && lease.late_fee_policy_id) || '').trim();
  if (!link) {
    return { verified: false, policy: null, reason: 'LEASE_HAS_NO_FEE_POLICY' };
  }
  for (var i = 0; i < (policies || []).length; i++) {
    var policy = policies[i];
    if (policy.policy_id === link && (policy.active === true || policy.active === 'True')) {
      return { verified: true, policy: policy, reason: '' };
    }
  }
  return { verified: false, policy: null, reason: 'LEASE_FEE_POLICY_INACTIVE_OR_MISSING' };
}

// ---------------------------------------------------------------------------
// Candidate listing
// ---------------------------------------------------------------------------

function decorateFeeCharge_(charge, allocatedCents, tenantName, lease, unpaidAtDeadline) {
  return {
    charge_id: charge.charge_id,
    lease_id: charge.lease_id,
    tenant_id: charge.tenant_id,
    tenant_name: tenantName || '',
    rent_period: charge.rent_period,
    category: charge.category,
    amount_cents: parseInt(charge.amount_cents, 10) || 0,
    allocated_cents: allocatedCents || 0,
    unpaid_cents: Math.max(0, (parseInt(charge.amount_cents, 10) || 0) - (allocatedCents || 0)),
    due_date: normalizeDateOnlyValue_(charge.due_date),
    policy_id: charge.policy_id || '',
    status: charge.status,
    created_at: normalizeTimestampValue_(charge.created_at),
    created_by: charge.created_by || '',
    unique_key: charge.unique_key || '',
    note: charge.note || '',
    lease_verified: !!lease,
    unpaid_rent_at_deadline_cents: unpaidAtDeadline,
  };
}

/**
 * Build LATE_FEE candidate rows from an already-read snapshot. Callers that
 * need several derived views (for example the dashboard) use this so the
 * workbook is read once; the public RPC below remains the owner-gated entry.
 */
function buildLateFeeCandidates_(data, filters) {
  filters = filters || {};
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var tenants = data.Tenants || [];
  var leases = data.Leases || [];
  var tenantMap = ledgerIndex_(tenants, 'tenant_id');
  var leaseMap = ledgerIndex_(leases, 'lease_id');
  var allocatedByCharge = allocationTotalsByCharge_(allocations, payments);

  var rows = [];
  for (var i = 0; i < charges.length; i++) {
    var charge = charges[i];
    if (charge.category !== FEE_CATEGORY_LATE_FEE_) {continue;}
    if (filters.period && charge.rent_period !== filters.period) {continue;}
    if (filters.status && charge.status !== filters.status) {continue;}
    if (filters.tenantId && charge.tenant_id !== filters.tenantId) {continue;}

    var deadline = lateFeeGraceDeadline_(charge.rent_period);
    var unpaidAtDeadline = computeUnpaidRentAtDeadline_(
      charges, payments, allocations, charge.lease_id, charge.rent_period, deadline
    );
    var tenant = tenantMap[charge.tenant_id];
    var lease = leaseMap[charge.lease_id] || null;
    rows.push(decorateFeeCharge_(
      charge, allocatedByCharge[charge.charge_id] || 0,
      tenant ? tenant.name : '', lease, unpaidAtDeadline
    ));
  }

  rows.sort(function (a, b) {
    if (a.rent_period < b.rent_period) {return 1;}
    if (a.rent_period > b.rent_period) {return -1;}
    if (a.charge_id < b.charge_id) {return -1;}
    if (a.charge_id > b.charge_id) {return 1;}
    return 0;
  });

  return { candidates: rows, totalCount: rows.length, filters: filters };
}

/** List LATE_FEE charges (proposed, posted, and waived) for review. */
function listLateFeeCandidates_(filters) {
  requireOwner_();
  return buildLateFeeCandidates_(readLedgerSnapshot_(), filters);
}

// ---------------------------------------------------------------------------
// Candidate generation
// ---------------------------------------------------------------------------

function buildFeeChargeRow_(chargeId, lease, period, policy, feeAmount, unpaidAtDeadline, actor, now) {
  var row = {};
  var cols = TAB_SCHEMAS_.Charges.columns;
  for (var i = 0; i < cols.length; i++) {row[cols[i]] = '';}
  row.charge_id = chargeId;
  row.lease_id = lease.lease_id;
  row.tenant_id = lease.tenant_id;
  row.rent_period = period;
  row.category = FEE_CATEGORY_LATE_FEE_;
  row.amount_cents = String(feeAmount);
  row.due_date = lateFeeEligibilityDate_(period);
  row.policy_id = policy.policy_id;
  row.status = CHARGE_STATUS_PROPOSED_;
  row.created_at = now;
  row.created_by = actor;
  row.unique_key = buildLateFeeUniqueKey_(lease.lease_id, period, policy.policy_id);
  row.note = 'Proposed late fee: ' + unpaidAtDeadline +
    ' cents rent unpaid as of ' + lateFeeGraceDeadline_(period);
  return row;
}

/**
 * Generate PROPOSED late-fee candidates for eligible leases in a period.
 *
 * Eligibility is evaluated as of the confirmed grace deadline. A candidate is
 * produced only when the lease authorizes an active fee policy, the policy is
 * effective for the period, the eligibility date (the 6th) has been reached,
 * rent was not paid in full by the deadline, and no fee already exists for the
 * same lease/period/policy key. Unverified and ineligible leases are reported
 * with reasons rather than silently dropped.
 */
function generateLateFeeCandidates_(period, options) {
  requireOwner_();
  options = options || {};
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['Rent period must be YYYY-MM.'], period: period || null };
  }

  var asOfDate = (options.asOfDate !== undefined && options.asOfDate !== null && options.asOfDate !== '')
    ? normalizeDateOnlyValue_(options.asOfDate)
    : localDateString_(new Date(), getConfiguredTimeZone_());
  if (!isValidDate_(asOfDate)) {
    return { success: false, errors: ['asOfDate must be a valid YYYY-MM-DD date.'], period: period, asOfDate: asOfDate };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var leases = data.Leases || [];
    var tenants = data.Tenants || [];
    var charges = data.Charges || [];
    var payments = data.Payments || [];
    var allocations = data.Allocations || [];
    var policies = data.FeePolicies || [];
    var actor = currentActor_();
    var now = ledgerNowIso_();

    var deadline = lateFeeGraceDeadline_(period);
    var eligibilityDate = lateFeeEligibilityDate_(period);

    if (asOfDate < eligibilityDate) {
      return {
        success: true, dryRun: !!options.dryRun, period: period,
        eligibilityNotYetBegun: true, eligibilityDate: eligibilityDate,
        candidates: [], created: 0, skipped: 0, excluded: [], errors: [],
      };
    }

    // Existing LATE_FEE charges for the period, keyed by unique_key (and by
    // lease|period|policy fallback) so re-generation is idempotent.
    var existingKeys = {};
    for (var c = 0; c < charges.length; c++) {
      if (charges[c].category === FEE_CATEGORY_LATE_FEE_) {
        if (charges[c].unique_key) {existingKeys[charges[c].unique_key] = true;}
        existingKeys[charges[c].lease_id + '|' + charges[c].rent_period + '|' +
          (charges[c].policy_id || '')] = true;
      }
    }

    var eligibleLeases = eligibleLeasesForPeriod_(leases, tenants, period);
    var existingChargeIds = [];
    for (var i = 0; i < charges.length; i++) {existingChargeIds.push(charges[i].charge_id);}

    var candidates = [];
    var excluded = [];
    var newRows = [];

    for (var l = 0; l < eligibleLeases.length; l++) {
      var lease = eligibleLeases[l];
      var verification = leaseFeeVerification_(lease, policies);
      if (!verification.verified) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: verification.reason, reasonLabel: verification.reason,
        });
        continue;
      }

      // The policy must be effective on or before the eligibility date (the
      // 6th). A policy effective later does not authorize a fee this month.
      var effectiveFrom = normalizeDateOnlyValue_(verification.policy.effective_from);
      if (effectiveFrom && effectiveFrom > eligibilityDate) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'POLICY_NOT_EFFECTIVE', reasonLabel: 'POLICY_NOT_EFFECTIVE',
        });
        continue;
      }

      var uniqueKey = buildLateFeeUniqueKey_(lease.lease_id, period, verification.policy.policy_id);
      if (existingKeys[uniqueKey] ||
          existingKeys[lease.lease_id + '|' + period + '|' + verification.policy.policy_id]) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'FEE_ALREADY_EXISTS', reasonLabel: 'FEE_ALREADY_EXISTS',
        });
        continue;
      }

      var unpaidAtDeadline = computeUnpaidRentAtDeadline_(
        charges, payments, allocations, lease.lease_id, period, deadline
      );
      if (unpaidAtDeadline <= 0) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'PAID_BY_DEADLINE', reasonLabel: 'PAID_BY_DEADLINE',
        });
        continue;
      }

      var rentCharged = computeRentChargedForPeriod_(charges, lease.lease_id, period);
      var feeAmount = resolveLateFeeAmount_(verification.policy, rentCharged);
      if (feeAmount === null) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'INVALID_POLICY_AMOUNT', reasonLabel: 'INVALID_POLICY_AMOUNT',
        });
        continue;
      }

      var candidate = {
        lease_id: lease.lease_id,
        tenant_id: lease.tenant_id,
        rent_period: period,
        policy_id: verification.policy.policy_id,
        unpaid_rent_at_deadline_cents: unpaidAtDeadline,
        fee_amount_cents: feeAmount,
        grace_deadline: deadline,
        charge_id: null,
      };

      if (!options.dryRun) {
        var chargeId = nextLedgerId_('C-', 5, existingChargeIds);
        existingChargeIds.push(chargeId);
        var row = buildFeeChargeRow_(
          chargeId, lease, period, verification.policy, feeAmount,
          unpaidAtDeadline, actor, now
        );
        newRows.push(row);
        candidate.charge_id = chargeId;
        existingKeys[uniqueKey] = true;
        existingKeys[lease.lease_id + '|' + period + '|' + verification.policy.policy_id] = true;
      }

      candidates.push(candidate);
    }

    if (options.dryRun) {
      return {
        success: true, dryRun: true, period: period, asOfDate: asOfDate,
        graceDeadline: deadline, eligibilityDate: eligibilityDate,
        candidates: candidates, excluded: excluded,
        created: candidates.length, errors: [],
      };
    }

    if (newRows.length > 0) {
      appendRows_('Charges', newRows);
    }

    var invalidation = invalidateReconciliationUnderLock_(
      newRows.length > 0 ? [period] : [],
      'Late-fee candidates generated for ' + period
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'LATE_FEE_CANDIDATES_GENERATED', 'RENT_PERIOD', period, null,
      JSON.stringify({ period: period, created: newRows.length, candidates: candidates }),
      'Generated ' + newRows.length + ' late-fee candidate(s) for ' + period
    )]);

    return {
      success: true, dryRun: false, period: period, asOfDate: asOfDate,
      graceDeadline: deadline, eligibilityDate: eligibilityDate,
      candidates: candidates, excluded: excluded,
      created: newRows.length, skipped: excluded.length,
      invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

// ---------------------------------------------------------------------------
// Approval, waiver and adjustment
// ---------------------------------------------------------------------------

function findFeeChargeUnderLock_(data, chargeId) {
  var charge = findChargeRow_(data.Charges || [], chargeId);
  if (!charge) {return { error: 'Charge ' + chargeId + ' does not exist.' };}
  if (charge.category !== FEE_CATEGORY_LATE_FEE_) {
    return { error: 'Charge ' + chargeId + ' is not a late fee.' };
  }
  return { charge: charge };
}

function approveLateFee_(chargeId) {
  requireOwner_();
  if (!isValidId_('charge_id', chargeId)) {
    return { success: false, errors: ['charge_id must be in C-##### format.'], charge_id: chargeId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var located = findFeeChargeUnderLock_(data, chargeId);
    if (located.error) {return { success: false, errors: [located.error], charge_id: chargeId };}
    var charge = located.charge;

    if (charge.status === CHARGE_STATUS_POSTED_) {
      return { success: true, alreadyApproved: true, charge_id: chargeId, status: charge.status, errors: [] };
    }
    if (charge.status !== CHARGE_STATUS_PROPOSED_) {
      return { success: false, errors: ['Only a PROPOSED fee can be approved.'], charge_id: chargeId };
    }

    var lease = ledgerIndex_(data.Leases || [], 'lease_id')[charge.lease_id];
    var verification = leaseFeeVerification_(lease, data.FeePolicies || []);
    if (!verification.verified) {
      return {
        success: false, charge_id: chargeId,
        errors: ['Fee posting is disabled: lease ' + (charge.lease_id || '') +
          ' does not authorize an active fee policy.'],
      };
    }

    var before = JSON.stringify(charge);
    var actor = currentActor_();
    var now = ledgerNowIso_();
    charge.status = CHARGE_STATUS_POSTED_;
    charge.note = (charge.note ? charge.note + ' | ' : '') +
      'Approved ' + now + ' by ' + actor;

    updateRowByKey_('Charges', 'charge_id', chargeId, charge);
    var invalidation = invalidateReconciliationUnderLock_(
      [charge.rent_period], 'Late fee ' + chargeId + ' approved'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'LATE_FEE_APPROVED', 'CHARGE', chargeId, before, JSON.stringify(charge),
      'Owner approved late fee ' + chargeId
    )]);

    return {
      success: true, alreadyApproved: false, charge_id: chargeId,
      status: CHARGE_STATUS_POSTED_, invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

function waiveLateFee_(chargeId, reason) {
  requireOwner_();
  if (!isValidId_('charge_id', chargeId)) {
    return { success: false, errors: ['charge_id must be in C-##### format.'], charge_id: chargeId };
  }
  var cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    return { success: false, errors: ['A reason is required to waive a fee.'], charge_id: chargeId };
  }
  if (cleanReason.length > 500) {
    return { success: false, errors: ['Waiver reason must be 500 characters or fewer.'], charge_id: chargeId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var located = findFeeChargeUnderLock_(data, chargeId);
    if (located.error) {return { success: false, errors: [located.error], charge_id: chargeId };}
    var charge = located.charge;

    if (charge.status === CHARGE_STATUS_WAIVED_) {
      return { success: true, alreadyWaived: true, charge_id: chargeId, status: charge.status, errors: [] };
    }
    if (charge.status !== CHARGE_STATUS_PROPOSED_) {
      return { success: false, errors: ['Only a PROPOSED fee can be waived.'], charge_id: chargeId };
    }

    var before = JSON.stringify(charge);
    var now = ledgerNowIso_();
    charge.status = CHARGE_STATUS_WAIVED_;
    charge.note = (charge.note ? charge.note + ' | ' : '') +
      'Waived ' + now + ': ' + cleanReason;

    updateRowByKey_('Charges', 'charge_id', chargeId, charge);
    var invalidation = invalidateReconciliationUnderLock_(
      [charge.rent_period], 'Late fee ' + chargeId + ' waived'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'LATE_FEE_WAIVED', 'CHARGE', chargeId, before, JSON.stringify(charge), cleanReason
    )]);

    return {
      success: true, alreadyWaived: false, charge_id: chargeId,
      status: CHARGE_STATUS_WAIVED_, invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

function adjustLateFee_(chargeId, amountCents, reason) {
  requireOwner_();
  if (!isValidId_('charge_id', chargeId)) {
    return { success: false, errors: ['charge_id must be in C-##### format.'], charge_id: chargeId };
  }
  var cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    return { success: false, errors: ['A reason is required to adjust a fee.'], charge_id: chargeId };
  }
  if (cleanReason.length > 500) {
    return { success: false, errors: ['Adjustment reason must be 500 characters or fewer.'], charge_id: chargeId };
  }
  var amount = parsePositiveCents_(amountCents);
  if (amount === null) {
    return { success: false, errors: ['amount_cents must be a positive integer number of cents.'], charge_id: chargeId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var located = findFeeChargeUnderLock_(data, chargeId);
    if (located.error) {return { success: false, errors: [located.error], charge_id: chargeId };}
    var charge = located.charge;

    if (charge.status !== CHARGE_STATUS_PROPOSED_) {
      return { success: false, errors: ['Only a PROPOSED fee can be adjusted.'], charge_id: chargeId };
    }

    var before = JSON.stringify(charge);
    var now = ledgerNowIso_();
    charge.amount_cents = String(amount);
    charge.note = (charge.note ? charge.note + ' | ' : '') +
      'Adjusted ' + now + ' to ' + amount + ' cents: ' + cleanReason;

    updateRowByKey_('Charges', 'charge_id', chargeId, charge);
    var invalidation = invalidateReconciliationUnderLock_(
      [charge.rent_period], 'Late fee ' + chargeId + ' adjusted'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'LATE_FEE_ADJUSTED', 'CHARGE', chargeId, before, JSON.stringify(charge), cleanReason
    )]);

    return {
      success: true, charge_id: chargeId, amount_cents: amount,
      status: charge.status, invalidated: invalidation.invalidated, errors: [],
    };
  });
}
