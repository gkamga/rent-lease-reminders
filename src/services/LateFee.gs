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

var FEE_POLICY_SCOPE_ALL_ = 'ALL_ACTIVE_LEASES';
var FEE_POLICY_DEFAULT_GRACE_RULE_ = 'Assess on the 6th, after grace through the 5th';

function feePolicyBool_(value) {
  return value === true || value === 'True' || value === 'true';
}

/**
 * Normalize a landlord-friendlier policy amount. FIXED is a positive integer
 * cents value. PERCENT is a decimal rate in (0, 1], matching
 * `resolveLateFeeAmount_`; the UI converts a percentage such as 5 into 0.05.
 */
function normalizeFeePolicyAmount_(type, value) {
  var upper = String(type || '').trim().toUpperCase();
  if (upper === 'FIXED') {
    var cents = parsePositiveCents_(value);
    if (cents === null || cents > LEDGER_MAX_AMOUNT_CENTS_) {return null;}
    return { type: 'FIXED', stored: String(cents) };
  }
  if (upper === 'PERCENT') {
    var text = String(value === undefined || value === null ? '' : value).trim();
    if (!text) {return null;}
    var rate = Number(text);
    if (!isFinite(rate) || rate <= 0 || rate > 1) {return null;}
    return { type: 'PERCENT', stored: String(rate) };
  }
  return null;
}

/**
 * Create, update and apply a landlord-approved late-fee policy.
 *
 * The policy is an ordinary FeePolicies row; the calculation engine is
 * unchanged. Applying the policy only links it to the chosen lease(s) through
 * `late_fee_policy_id` so the existing per-lease verification decides whether
 * a fee is authorized. No charge is posted, no fee is generated and
 * `FEE_AUTO_POST_ENABLED` is untouched.
 */
function saveFeePolicy_(data) {
  requireOwner_();
  if (!data || typeof data !== 'object') {
    throw new Error('Fee policy data is required.');
  }

  var policyId = String(data.policy_id === undefined || data.policy_id === null
    ? '' : data.policy_id).trim();
  if (policyId && !isValidId_('policy_id', policyId)) {
    return { success: false, errors: ['policy_id must start with FP-.'], policy_id: null };
  }

  var scope = String(data.lease_id_or_scope === undefined || data.lease_id_or_scope === null
    ? '' : data.lease_id_or_scope).trim();
  if (!scope) {
    return {
      success: false,
      errors: ['Choose all active leases or one lease for this policy.'],
      policy_id: null,
    };
  }
  if (scope !== FEE_POLICY_SCOPE_ALL_ && !isValidId_('lease_id', scope)) {
    return { success: false, errors: ['lease_id_or_scope must be a lease in L-### format.'], policy_id: null };
  }

  var amount = normalizeFeePolicyAmount_(data.type, data.amount_or_rate);
  if (!amount) {
    return {
      success: false,
      errors: ['Enter a fixed fee greater than $0 or a percentage greater than 0 and at most 100.'],
      policy_id: null,
    };
  }

  var effectiveFrom = normalizeDateOnlyValue_(data.effective_from);
  if (!effectiveFrom) {
    effectiveFrom = localDateString_(new Date(), getConfiguredTimeZone_());
  }
  if (!isValidDate_(effectiveFrom)) {
    return { success: false, errors: ['effective_from must be a valid YYYY-MM-DD date.'], policy_id: null };
  }

  var notes = String(data.notes === undefined || data.notes === null ? '' : data.notes).trim();
  if (notes.length > 500) {
    return { success: false, errors: ['Notes must be 500 characters or fewer.'], policy_id: null };
  }
  var active = data.active === undefined || data.active === null
    ? true : feePolicyBool_(data.active);

  return withLock_(function () {
    var snapshot = readLedgerSnapshot_();
    var policies = snapshot.FeePolicies || [];
    var leases = snapshot.Leases || [];
    var actor = currentActor_();
    var now = ledgerNowIso_();

    if (scope !== FEE_POLICY_SCOPE_ALL_) {
      var scopeExists = false;
      for (var s = 0; s < leases.length; s++) {
        if (leases[s].lease_id === scope) {scopeExists = true; break;}
      }
      if (!scopeExists) {
        return { success: false, errors: ['Lease ' + scope + ' not found.'], policy_id: null };
      }
    }

    var existing = null;
    var index = -1;
    if (policyId) {
      for (var p = 0; p < policies.length; p++) {
        if (String(policies[p].policy_id) === policyId) {
          existing = policies[p];
          index = p;
          break;
        }
      }
      if (!existing) {
        return { success: false, errors: ['Fee policy ' + policyId + ' not found.'], policy_id: null };
      }
    } else {
      var existingIds = [];
      for (var id = 0; id < policies.length; id++) {existingIds.push(policies[id].policy_id);}
      policyId = nextLedgerId_('FP-', 3, existingIds);
    }

    var before = existing ? JSON.stringify(existing) : null;
    var row = existing || {};
    row.policy_id = policyId;
    row.lease_id_or_scope = scope;
    row.type = amount.type;
    row.amount_or_rate = amount.stored;
    row.base = 'UNPAID_RENT';
    row.effective_from = effectiveFrom;
    row.grace_rule = FEE_POLICY_DEFAULT_GRACE_RULE_;
    row.approved_by = actor;
    row.active = active ? 'True' : 'False';
    row.notes = notes;

    if (index === -1) {policies.push(row);} else {policies[index] = row;}
    applyRowWritesUnderLock_('FeePolicies', [{
      kind: index === -1 ? 'create' : 'update', key: policyId, row: row,
    }]);

    // Apply only by linking leases to the policy. Verification remains the
    // single authority that decides whether a fee is shown in a reminder.
    // When an existing policy's scope is narrowed, a lease still linked to it
    // but no longer inside the new scope is unlinked so the policy's stated
    // scope and the leases that actually authorize it cannot diverge. Each
    // affected lease is updated in place; unrelated rows are never touched.
    var applied = [];
    var unlinked = [];
    var leaseChanges = [];
    for (var l = 0; l < leases.length; l++) {
      var lease = leases[l];
      var linked = String(lease.late_fee_policy_id || '') === policyId;
      var inScope = scope === FEE_POLICY_SCOPE_ALL_
        ? String(lease.status || '').toUpperCase() === 'ACTIVE'
        : lease.lease_id === scope;
      if (active && inScope && !linked) {
        lease.late_fee_policy_id = policyId;
        lease.updated_at = now;
        applied.push(lease.lease_id);
        leaseChanges.push({ kind: 'update', key: lease.lease_id, row: lease });
      } else if (existing && !inScope && linked) {
        lease.late_fee_policy_id = '';
        lease.updated_at = now;
        unlinked.push(lease.lease_id);
        leaseChanges.push({ kind: 'update', key: lease.lease_id, row: lease });
      }
    }
    if (leaseChanges.length > 0) {applyRowWritesUnderLock_('Leases', leaseChanges);}

    recordAuditUnderLock_(
      existing ? 'FEE_POLICY_UPDATED' : 'FEE_POLICY_CREATED',
      'FEE_POLICY', policyId, before, JSON.stringify(row),
      'Late-fee policy ' + amount.type + ' ' + amount.stored +
        ' for ' + (scope === FEE_POLICY_SCOPE_ALL_ ? 'all active leases' : scope) +
        '; applied to ' + applied.length + ' lease(s)' +
        (unlinked.length > 0 ? '; unlinked ' + unlinked.join(', ') : '')
    );

    return {
      success: true,
      policy_id: policyId,
      policy: decorateFeePolicy_(row),
      applied_lease_ids: applied,
      unlinked_lease_ids: unlinked,
      posted_fee: false,
      errors: [],
    };
  });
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

/** Recorded rent basis already stored on a generated fee, if parseable. */
function recordedLateFeeBasis_(note) {
  var match = String(note || '').match(/Proposed late fee:\s*(\d+)\s*cents/i);
  if (!match) {return null;}
  var cents = parseInt(match[1], 10);
  if (!isFinite(cents) || cents < 0 || cents > LEDGER_MAX_AMOUNT_CENTS_) {return null;}
  return cents;
}

/**
 * Explain the rent amount that actually justified a fee candidate.
 *
 * For a partially or fully subsidized lease the contractual unpaid rent
 * includes a government share and must never be shown as the tenant's verified
 * obligation. The provable tenant contribution is the recorded basis when the
 * fee stored it, otherwise the tenant share minus reconciled payments by the
 * grace deadline. When the tenant share itself is unrecorded, the basis is
 * explicitly unavailable rather than fabricated as zero.
 */
function feeChargeUnpaidExplanation_(lease, charge, unpaidAtDeadline,
  charges, payments, allocations, deadline) {
  var total = parsePositiveCents_(lease && lease.rent_cents);
  var tenant = parseNonNegativeCents_(lease && lease.tenant_rent_cents);
  var recorded = recordedLateFeeBasis_(charge && charge.note);

  // An unrecorded tenant share is never assumed to equal the contractual
  // total: that would present a government contribution as tenant debt.
  if (tenant === null || (total !== null && tenant > total)) {
    return {
      unpaid_rent_at_deadline_cents: null,
      total_contractual_unpaid_cents: unpaidAtDeadline,
      unpaid_basis: 'UNKNOWN',
      basis_source: 'UNAVAILABLE',
      subsidy_applies: tenant !== null,
      recorded_unpaid_rent_cents: recorded,
    };
  }
  // Conventional only when both amounts are recorded and equal. An
  // unparseable Total Rent is not evidence that the lease is conventional.
  if (total !== null && tenant === total) {
    return {
      unpaid_rent_at_deadline_cents: unpaidAtDeadline,
      total_contractual_unpaid_cents: unpaidAtDeadline,
      unpaid_basis: 'TOTAL_RENT',
      basis_source: 'DERIVED',
      subsidy_applies: false,
      recorded_unpaid_rent_cents: recorded,
    };
  }

  // Tenant-share basis: a fully subsidized lease (0), a partially subsidized
  // lease (0 < tenant < total), or a lease whose Total Rent is unparseable.
  var explanation = {
    total_contractual_unpaid_cents: unpaidAtDeadline,
    unpaid_basis: 'TENANT_SHARE',
    subsidy_applies: tenant === 0 || (total !== null && tenant < total),
    recorded_unpaid_rent_cents: recorded,
  };
  if (recorded !== null && recorded <= tenant) {
    explanation.unpaid_rent_at_deadline_cents = recorded;
    explanation.basis_source = 'RECORDED';
    return explanation;
  }
  if (recorded !== null && recorded > tenant) {
    // A recorded basis larger than the tenant's recorded share describes the
    // government-inclusive remainder, not the tenant's obligation. It is
    // exposed as recorded evidence only, never as a verified tenant amount.
    explanation.unpaid_rent_at_deadline_cents = null;
    explanation.basis_source = 'UNSUPPORTED';
    return explanation;
  }
  var paidByDeadline = computeReconciledRentPaidByDeadline_(
    charges, payments, allocations, charge.lease_id, charge.rent_period, deadline
  );
  explanation.unpaid_rent_at_deadline_cents = Math.max(0, tenant - paidByDeadline);
  explanation.basis_source = 'DERIVED';
  return explanation;
}

function decorateFeeCharge_(charge, allocatedCents, tenantName, lease, explanation) {
  explanation = explanation || {};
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
    unpaid_rent_at_deadline_cents: explanation.unpaid_rent_at_deadline_cents === undefined
      ? null : explanation.unpaid_rent_at_deadline_cents,
    total_contractual_unpaid_cents: explanation.total_contractual_unpaid_cents,
    unpaid_basis: explanation.unpaid_basis || 'TOTAL_RENT',
    basis_source: explanation.basis_source || 'DERIVED',
    subsidy_applies: !!explanation.subsidy_applies,
    recorded_unpaid_rent_cents: explanation.recorded_unpaid_rent_cents === undefined
      ? null : explanation.recorded_unpaid_rent_cents,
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
    var explanation = feeChargeUnpaidExplanation_(
      lease, charge, unpaidAtDeadline, charges, payments, allocations, deadline
    );
    rows.push(decorateFeeCharge_(
      charge, allocatedByCharge[charge.charge_id] || 0,
      tenant ? tenant.name : '', lease, explanation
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

function buildFeeChargeRow_(chargeId, lease, period, policyId, feeAmount, unpaidAtDeadline, actor, now) {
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
  row.policy_id = policyId || '';
  row.status = CHARGE_STATUS_PROPOSED_;
  row.created_at = now;
  row.created_by = actor;
  row.unique_key = buildLateFeeUniqueKey_(lease.lease_id, period, policyId || '');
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

    // Existing LATE_FEE charges, keyed by unique_key (and by lease|period|policy
    // fallback) and by lease|period, so re-generation is idempotent and a
    // legacy policy-based fee can never be double-counted alongside the new
    // per-lease amount.
    var existingKeys = {};
    var existingFeeByLeasePeriod = {};
    for (var c = 0; c < charges.length; c++) {
      if (charges[c].category === FEE_CATEGORY_LATE_FEE_) {
        if (charges[c].unique_key) {existingKeys[charges[c].unique_key] = true;}
        existingKeys[charges[c].lease_id + '|' + charges[c].rent_period + '|' +
          (charges[c].policy_id || '')] = true;
        existingFeeByLeasePeriod[charges[c].lease_id + '|' + charges[c].rent_period] = true;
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

      // INC-10: the single authoritative per-lease Late Fee Amount authorizes
      // a fee. Zero means no new fee applies; there is no legacy-policy
      // fallback and no percentage configuration.
      var feeAmount = leaseLateFeeAmountCents_(lease);
      if (feeAmount === 0) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'NO_LATE_FEE_CONFIGURED', reasonLabel: 'NO_LATE_FEE_CONFIGURED',
        });
        continue;
      }

      // INC-10 (FR-03): a late fee is never auto-authorized against a
      // government-only or unrecorded tenant balance. A lease whose Tenant Rent
      // is zero (fully subsidized) or not yet recorded has no personal rent
      // obligation to be late on, so no fee candidate is proposed.
      var tenantPortion = parseNonNegativeCents_(lease.tenant_rent_cents);
      if (tenantPortion === null || tenantPortion === 0) {
        excluded.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'NO_TENANT_RENT', reasonLabel: 'NO_TENANT_RENT',
        });
        continue;
      }

      if (existingFeeByLeasePeriod[lease.lease_id + '|' + period]) {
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

      // INC-10 owner decision: for a partially subsidized lease the ledger's
      // total-rent unpaid figure does not establish that the tenant's own
      // contribution is unpaid. Propose a fee only when reconciled payments for
      // the period by the grace deadline are provably below the tenant's
      // recorded share. This reuses existing allocations and never invents a
      // government/tenant payment split.
      var unpaidBasis = unpaidAtDeadline;
      if (leaseIsPartiallySubsidized_(lease)) {
        var paidByDeadline = computeReconciledRentPaidByDeadline_(
          charges, payments, allocations, lease.lease_id, period, deadline
        );
        unpaidBasis = Math.max(0, tenantPortion - paidByDeadline);
        if (unpaidBasis <= 0) {
          excluded.push({
            lease_id: lease.lease_id, tenant_id: lease.tenant_id,
            reason: 'TENANT_SHARE_UNVERIFIED', reasonLabel: 'TENANT_SHARE_UNVERIFIED',
          });
          continue;
        }
      }

      var uniqueKey = buildLateFeeUniqueKey_(lease.lease_id, period, '');
      var candidate = {
        lease_id: lease.lease_id,
        tenant_id: lease.tenant_id,
        rent_period: period,
        policy_id: '',
        unpaid_rent_at_deadline_cents: unpaidBasis,
        fee_amount_cents: feeAmount,
        grace_deadline: deadline,
        charge_id: null,
      };

      if (!options.dryRun) {
        var chargeId = nextLedgerId_('C-', 5, existingChargeIds);
        existingChargeIds.push(chargeId);
        var row = buildFeeChargeRow_(
          chargeId, lease, period, '', feeAmount, unpaidBasis, actor, now
        );
        newRows.push(row);
        candidate.charge_id = chargeId;
        existingKeys[uniqueKey] = true;
        existingKeys[lease.lease_id + '|' + period + '|'] = true;
        existingFeeByLeasePeriod[lease.lease_id + '|' + period] = true;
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
    if (leaseLateFeeAmountCents_(lease) === 0) {
      return {
        success: false, charge_id: chargeId,
        errors: ['Fee posting is disabled: lease ' + (charge.lease_id || '') +
          ' has no configured Late Fee Amount.'],
      };
    }

    var beforeDigest = operationRowDigest_('Charges', charge);
    var before = JSON.stringify(charge);
    var actor = currentActor_();
    var now = ledgerNowIso_();
    charge.status = CHARGE_STATUS_POSTED_;
    charge.note = (charge.note ? charge.note + ' | ' : '') +
      'Approved ' + now + ' by ' + actor;
    var after = JSON.stringify(charge);
    var auditReason = 'Owner approved late fee ' + chargeId;

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('LATE_FEE_APPROVE', 'CHARGE', chargeId, {
        summary: auditReason,
        writes: [{
          tab: 'Charges', key: 'charge_id', id: chargeId, kind: 'update',
          before_digest: beforeDigest, after_digest: operationRowDigest_('Charges', charge),
        }],
        audit: [{
          action: 'LATE_FEE_APPROVED', entity_type: 'CHARGE', entity_id: chargeId,
          reason: auditReason, before: before, after: after,
        }],
      });
    } catch (_startError) {
      return {
        success: false, charge_id: chargeId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }

    try {
      if (!updateRowByKey_('Charges', 'charge_id', chargeId, charge)) {
        throw new Error('Charge ' + chargeId + ' was not found during the write.');
      }
      var invalidation = invalidateReconciliationUnderLock_(
        [charge.rent_period], 'Late fee ' + chargeId + ' approved'
      );
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'LATE_FEE_APPROVED', 'CHARGE', chargeId, before, after, auditReason, operation.actor
      )], operation.actor);
      return {
        success: true, alreadyApproved: false, charge_id: chargeId,
        status: CHARGE_STATUS_POSTED_, invalidated: invalidation.invalidated,
        errors: [],
      };
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        charge_id: chargeId,
      });
    }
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

    var beforeDigest = operationRowDigest_('Charges', charge);
    var before = JSON.stringify(charge);
    var now = ledgerNowIso_();
    charge.status = CHARGE_STATUS_WAIVED_;
    charge.note = (charge.note ? charge.note + ' | ' : '') +
      'Waived ' + now + ': ' + cleanReason;
    var after = JSON.stringify(charge);

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('LATE_FEE_WAIVE', 'CHARGE', chargeId, {
        summary: 'Late fee ' + chargeId + ' waived',
        writes: [{
          tab: 'Charges', key: 'charge_id', id: chargeId, kind: 'update',
          before_digest: beforeDigest, after_digest: operationRowDigest_('Charges', charge),
        }],
        audit: [{
          action: 'LATE_FEE_WAIVED', entity_type: 'CHARGE', entity_id: chargeId,
          reason: cleanReason, before: before, after: after,
        }],
      });
    } catch (_startError) {
      return {
        success: false, charge_id: chargeId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }

    try {
      if (!updateRowByKey_('Charges', 'charge_id', chargeId, charge)) {
        throw new Error('Charge ' + chargeId + ' was not found during the write.');
      }
      var invalidation = invalidateReconciliationUnderLock_(
        [charge.rent_period], 'Late fee ' + chargeId + ' waived'
      );
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'LATE_FEE_WAIVED', 'CHARGE', chargeId, before, after, cleanReason, operation.actor
      )], operation.actor);
      return {
        success: true, alreadyWaived: false, charge_id: chargeId,
        status: CHARGE_STATUS_WAIVED_, invalidated: invalidation.invalidated,
        errors: [],
      };
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        charge_id: chargeId,
      });
    }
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

    var beforeDigest = operationRowDigest_('Charges', charge);
    var before = JSON.stringify(charge);
    var now = ledgerNowIso_();
    charge.amount_cents = String(amount);
    charge.note = (charge.note ? charge.note + ' | ' : '') +
      'Adjusted ' + now + ' to ' + amount + ' cents: ' + cleanReason;
    var after = JSON.stringify(charge);

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('LATE_FEE_ADJUST', 'CHARGE', chargeId, {
        summary: 'Late fee ' + chargeId + ' adjusted',
        writes: [{
          tab: 'Charges', key: 'charge_id', id: chargeId, kind: 'update',
          before_digest: beforeDigest, after_digest: operationRowDigest_('Charges', charge),
        }],
        audit: [{
          action: 'LATE_FEE_ADJUSTED', entity_type: 'CHARGE', entity_id: chargeId,
          reason: cleanReason, before: before, after: after,
        }],
      });
    } catch (_startError) {
      return {
        success: false, charge_id: chargeId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }

    try {
      if (!updateRowByKey_('Charges', 'charge_id', chargeId, charge)) {
        throw new Error('Charge ' + chargeId + ' was not found during the write.');
      }
      var invalidation = invalidateReconciliationUnderLock_(
        [charge.rent_period], 'Late fee ' + chargeId + ' adjusted'
      );
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'LATE_FEE_ADJUSTED', 'CHARGE', chargeId, before, after, cleanReason, operation.actor
      )], operation.actor);
      return {
        success: true, charge_id: chargeId, amount_cents: amount,
        status: charge.status, invalidated: invalidation.invalidated, errors: [],
      };
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        charge_id: chargeId,
      });
    }
  });
}
