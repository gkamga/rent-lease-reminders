/**
 * Rent charge, payment, allocation, correction and balance services (INC-03).
 *
 * All mutations run inside withLock_ and write an audit entry. Public RPC
 * wrappers live in Code.gs; every function here re-checks owner authorization
 * so no internal entry point becomes an accidental privileged API.
 *
 * The existing "Unpaid Rent" tab is read-only in this increment: the derived
 * projection is returned to the caller and never written back.
 */

var PAYMENT_STATUS_UNRECONCILED_ = 'UNRECONCILED';
var PAYMENT_STATUS_RECONCILED_ = 'RECONCILED';
var PAYMENT_STATUS_REVERSED_ = 'REVERSED';
var CHARGE_STATUS_POSTED_ = 'POSTED';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function ledgerNowIso_() {
  return new Date().toISOString();
}

/** Property-local calendar date (yyyy-MM-dd) for an instant. */
function localDateString_(date, timeZone) {
  var tz = isValidTimeZone_(timeZone) ? timeZone : getConfiguredTimeZone_();
  try {
    if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(date);
      var values = {};
      for (var i = 0; i < parts.length; i++) {values[parts[i].type] = parts[i].value;}
      if (values.year && values.month && values.day) {
        return values.year + '-' + values.month + '-' + values.day;
      }
    }
  } catch (_e) {
    // Fall through to Apps Script's own formatter.
  }

  try {
    if (typeof Utilities !== 'undefined' && Utilities && Utilities.formatDate) {
      return Utilities.formatDate(date, tz, 'yyyy-MM-dd');
    }
  } catch (_e2) {
    // Fall through to UTC components.
  }

  return pad4_(date.getUTCFullYear()) + '-' + pad2_(date.getUTCMonth() + 1) +
    '-' + pad2_(date.getUTCDate());
}

function currentRentPeriod_() {
  var today = localDateString_(new Date(), getConfiguredTimeZone_());
  return rentPeriodFromDate_(today);
}

function padNumber_(value, width) {
  var text = String(value);
  while (text.length < width) {text = '0' + text;}
  return text;
}

/** Next unused sequential ID for a prefix such as PMT- or C-. */
function nextLedgerId_(prefix, width, existingIds) {
  var max = 0;
  for (var i = 0; i < existingIds.length; i++) {
    var match = String(existingIds[i] || '').match(/(\d+)$/);
    if (match) {
      var n = parseInt(match[1], 10);
      if (n > max) {max = n;}
    }
  }
  return prefix + padNumber_(max + 1, width);
}

function uniquePeriods_(periods) {
  var seen = {};
  var result = [];
  for (var i = 0; i < (periods || []).length; i++) {
    var period = periods[i];
    if (!isValidRentPeriod_(period) || seen[period]) {continue;}
    seen[period] = true;
    result.push(period);
  }
  result.sort();
  return result;
}

function ledgerIndex_(rows, keyField) {
  var map = {};
  for (var i = 0; i < (rows || []).length; i++) {
    if (rows[i][keyField] !== undefined) {map[rows[i][keyField]] = rows[i];}
  }
  return map;
}

function findTenantRow_(tenants, tenantId) {
  for (var i = 0; i < (tenants || []).length; i++) {
    if (tenants[i].tenant_id === tenantId) {return tenants[i];}
  }
  return null;
}

function findPaymentRow_(payments, paymentId) {
  for (var i = 0; i < (payments || []).length; i++) {
    if (payments[i].payment_id === paymentId) {return payments[i];}
  }
  return null;
}

function findChargeRow_(charges, chargeId) {
  for (var i = 0; i < (charges || []).length; i++) {
    if (charges[i].charge_id === chargeId) {return charges[i];}
  }
  return null;
}

/** Allocation totals per charge, ignoring reversed payments/allocations. */
function allocationTotalsByCharge_(allocations, payments, excludePaymentId) {
  var reversedPayments = {};
  for (var p = 0; p < (payments || []).length; p++) {
    if (payments[p].status === PAYMENT_STATUS_REVERSED_) {
      reversedPayments[payments[p].payment_id] = true;
    }
  }
  var totals = {};
  for (var a = 0; a < (allocations || []).length; a++) {
    var allocation = allocations[a];
    if (allocation.status !== 'ACTIVE') {continue;}
    if (reversedPayments[allocation.payment_id]) {continue;}
    if (excludePaymentId && allocation.payment_id === excludePaymentId) {continue;}
    totals[allocation.charge_id] =
      (totals[allocation.charge_id] || 0) + (parseInt(allocation.amount_cents, 10) || 0);
  }
  return totals;
}

function allocationTotalsByPayment_(allocations) {
  var totals = {};
  for (var a = 0; a < (allocations || []).length; a++) {
    if (allocations[a].status !== 'ACTIVE') {continue;}
    var paymentId = allocations[a].payment_id;
    totals[paymentId] = (totals[paymentId] || 0) + (parseInt(allocations[a].amount_cents, 10) || 0);
  }
  return totals;
}

/**
 * Read every canonical tab once. Read-only; snapshot consistency across tabs
 * is not guaranteed while another writer runs. Mutations re-read under lock.
 */
function readLedgerSnapshot_() {
  return exportAllTabRows_();
}

// ---------------------------------------------------------------------------
// Reconciliation readiness invalidation
// ---------------------------------------------------------------------------

/**
 * Mark affected periods OPEN and increment their ledger revision.
 * The caller must already hold the script lock.
 */
function invalidateReconciliationUnderLock_(periods, reason) {
  var targets = uniquePeriods_(periods);
  if (targets.length === 0) {return {invalidated: [], revisions: {}};}

  var reconRows = getSheetByName_('Reconciliation') ? (getRows_('Reconciliation') || []) : [];
  var reconByPeriod = ledgerIndex_(reconRows, 'rent_period');
  var now = ledgerNowIso_();
  var auditEntries = [];
  var revisions = {};

  for (var i = 0; i < targets.length; i++) {
    var period = targets[i];
    var existing = reconByPeriod[period];
    var before = existing ? JSON.stringify(existing) : null;
    var revision = existing ? (parseInt(existing.ledger_revision, 10) || 0) + 1 : 1;

    var next = existing || {};
    next.rent_period = period;
    next.status = 'OPEN';
    next.ledger_revision = revision;
    next.marked_ready_by = existing ? (existing.marked_ready_by || '') : '';
    next.marked_ready_at = existing ? (existing.marked_ready_at || '') : '';
    next.invalidated_at = now;
    next.note = (existing && existing.note ? existing.note + ' | ' : '') +
      'Invalidated ' + now + ': ' + (reason || 'financial change');

    // Row-scoped update: other periods keep their exact stored values and
    // cell formats. A period with no readiness row gets an OPEN row.
    if (existing) {
      updateRowByKey_('Reconciliation', 'rent_period', period, next);
    } else {
      appendRows_('Reconciliation', [next]);
    }
    reconByPeriod[period] = next;
    revisions[period] = revision;

    auditEntries.push(buildAuditEntry_(
      'RECONCILIATION_INVALIDATED', 'RECONCILIATION', period,
      before, JSON.stringify(next), reason || 'Financial change invalidated readiness'
    ));
  }

  appendAuditEntriesUnderLock_(auditEntries);

  return { invalidated: targets, revisions: revisions };
}

// ---------------------------------------------------------------------------
// Charge generation and listing
// ---------------------------------------------------------------------------

/**
 * Leases eligible to be billed for a period: ACTIVE/FUTURE, covering the
 * period, and not superseded by a successor that already covers it.
 */
function eligibleLeasesForPeriod_(leases, tenants, period) {
  var tenantMap = ledgerIndex_(tenants, 'tenant_id');
  var leaseMap = ledgerIndex_(leases, 'lease_id');
  var eligible = [];

  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    if (lease.status !== 'ACTIVE' && lease.status !== 'FUTURE') {continue;}
    if (!tenantMap[lease.tenant_id]) {continue;}
    if (!leaseCoversRentPeriod_(lease, period)) {continue;}

    // Only a successor that is itself billable can displace its predecessor.
    // A link to an EXPIRED (or otherwise non-billable) successor must not
    // suppress the predecessor, or no charge is generated for the period (F2).
    var successorId = lease.superseded_by_lease_id;
    var successor = successorId ? leaseMap[successorId] : null;
    if (successor && (successor.status === 'ACTIVE' || successor.status === 'FUTURE') &&
        leaseCoversRentPeriod_(successor, period)) {
      continue;
    }
    eligible.push(lease);
  }

  eligible.sort(function (a, b) {
    if (a.lease_id < b.lease_id) {return -1;}
    if (a.lease_id > b.lease_id) {return 1;}
    return 0;
  });
  return eligible;
}

function buildRentChargeRow_(chargeId, lease, period, actor, now) {
  var row = {};
  var cols = TAB_SCHEMAS_.Charges.columns;
  for (var i = 0; i < cols.length; i++) {row[cols[i]] = '';}
  row.charge_id = chargeId;
  row.lease_id = lease.lease_id;
  row.tenant_id = lease.tenant_id;
  row.rent_period = period;
  row.category = 'RENT';
  row.amount_cents = String(parseInt(lease.rent_cents, 10));
  row.due_date = dueDateForPeriod_(period, lease.due_day);
  row.policy_id = '';
  row.status = CHARGE_STATUS_POSTED_;
  row.created_at = now;
  row.created_by = actor;
  row.unique_key = buildRentChargeUniqueKey_(lease.lease_id, period);
  row.note = 'Generated monthly rent charge for ' + period +
    ' (historical amount ' + row.amount_cents + ' cents)';
  return row;
}

/**
 * Create the missing monthly rent charges for a period.
 *
 * Idempotent: an existing RENT row for the same lease and period is never
 * updated, so a later rent change cannot rewrite historical amounts.
 */
function generateRentCharges_(period, options) {
  requireOwner_();
  options = options || {};
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['Rent period must be YYYY-MM.'], period: period || null };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var leases = data.Leases || [];
    var tenants = data.Tenants || [];
    var charges = data.Charges || [];
    var actor = currentActor_();
    var now = ledgerNowIso_();

    var existingRent = {};
    var billedTenantPeriods = {};
    for (var c = 0; c < charges.length; c++) {
      var charge = charges[c];
      if (charge.category !== 'RENT') {continue;}
      existingRent[charge.lease_id + '|' + charge.rent_period] = true;
      if (charge.unique_key) {existingRent[charge.unique_key] = true;}
      // Rent is billed once per tenant-period. A supersession link can make a
      // different lease eligible for a month already billed under its
      // predecessor; the existing POSTED charge remains authoritative.
      if (charge.status === CHARGE_STATUS_POSTED_) {
        billedTenantPeriods[charge.tenant_id + '|' + charge.rent_period] = charge.charge_id;
      }
    }

    var candidates = eligibleLeasesForPeriod_(leases, tenants, period);

    // Two overlapping active leases for one tenant are an unresolved data
    // conflict. Billing either one would create a duplicate rent charge, so
    // refuse the whole tenant until the owner records a valid supersession.
    var candidatesByTenant = {};
    for (var c = 0; c < candidates.length; c++) {
      var candidateTenant = candidates[c].tenant_id;
      if (!candidatesByTenant[candidateTenant]) {candidatesByTenant[candidateTenant] = [];}
      candidatesByTenant[candidateTenant].push(candidates[c].lease_id);
    }
    var conflictedTenants = {};
    var conflicts = [];
    for (var candidateTenant in candidatesByTenant) {
      if (!Object.prototype.hasOwnProperty.call(candidatesByTenant, candidateTenant)) {continue;}
      if (candidatesByTenant[candidateTenant].length > 1) {
        conflictedTenants[candidateTenant] = true;
        conflicts.push({
          tenant_id: candidateTenant,
          lease_ids: candidatesByTenant[candidateTenant].slice(),
          reason: 'CONFLICTING_ACTIVE_LEASE',
        });
      }
    }

    var existingChargeIds = [];
    for (var i = 0; i < charges.length; i++) {existingChargeIds.push(charges[i].charge_id);}

    var newRows = [];
    var skipped = [];

    for (var l = 0; l < candidates.length; l++) {
      var lease = candidates[l];
      if (conflictedTenants[lease.tenant_id]) {
        skipped.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'CONFLICTING_ACTIVE_LEASE',
        });
        continue;
      }
      var uniqueKey = buildRentChargeUniqueKey_(lease.lease_id, period);
      if (existingRent[lease.lease_id + '|' + period] || existingRent[uniqueKey]) {
        skipped.push({ lease_id: lease.lease_id, reason: 'ALREADY_EXISTS' });
        continue;
      }
      var tenantPeriodKey = lease.tenant_id + '|' + period;
      if (billedTenantPeriods[tenantPeriodKey]) {
        skipped.push({
          lease_id: lease.lease_id, tenant_id: lease.tenant_id,
          reason: 'TENANT_PERIOD_ALREADY_BILLED',
          existing_charge_id: billedTenantPeriods[tenantPeriodKey],
        });
        continue;
      }
      var rent = parsePositiveCents_(lease.rent_cents);
      if (rent === null) {
        skipped.push({ lease_id: lease.lease_id, reason: 'INVALID_RENT' });
        continue;
      }
      var chargeId = nextLedgerId_('C-', 5, existingChargeIds);
      existingChargeIds.push(chargeId);
      newRows.push(buildRentChargeRow_(chargeId, lease, period, actor, now));
      existingRent[lease.lease_id + '|' + period] = true;
      existingRent[uniqueKey] = true;
      billedTenantPeriods[tenantPeriodKey] = chargeId;
    }

    if (options.dryRun === true) {
      return {
        success: true, dryRun: true, period: period,
        created: newRows.length, skipped: skipped.length,
        charges: newRows, conflicts: conflicts, errors: [],
      };
    }

    if (newRows.length === 0) {
      return {
        success: true, dryRun: false, period: period,
        created: 0, skipped: skipped.length, skippedDetails: skipped,
        charges: [], conflicts: conflicts, invalidated: [], errors: [],
      };
    }

    appendRows_('Charges', newRows);

    var invalidation = invalidateReconciliationUnderLock_(
      [period], 'Rent charges generated for ' + period
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'RENT_CHARGES_GENERATED', 'RENT_PERIOD', period, null,
      JSON.stringify({
        period: period,
        created: newRows.length,
        charge_ids: newRows.map(function (row) { return row.charge_id; }),
      }),
      'Generated ' + newRows.length + ' monthly rent charge(s) for ' + period
    )]);

    return {
      success: true, dryRun: false, period: period,
      created: newRows.length, skipped: skipped.length, skippedDetails: skipped,
      charges: newRows, conflicts: conflicts, invalidated: invalidation.invalidated,
      revisions: invalidation.revisions, errors: [],
    };
  });
}

/** Generate charges for the month after the property-local as-of date. */
function generateNextMonthCharges_(asOfDate) {
  requireOwner_();
  var today;
  if (asOfDate !== undefined && asOfDate !== null && asOfDate !== '') {
    today = normalizeDateOnlyValue_(asOfDate);
    if (!isValidDate_(today)) {
      return { success: false, errors: ['asOfDate must be a valid YYYY-MM-DD date.'], asOfDate: asOfDate };
    }
  } else {
    today = localDateString_(new Date(), getConfiguredTimeZone_());
  }

  var current = rentPeriodFromDate_(today);
  var target = nextRentPeriod_(current);
  if (!current || !target) {
    return { success: false, errors: ['Could not determine the next rent period.'], asOfDate: today };
  }

  var result = generateRentCharges_(target, {});
  result.asOfDate = today;
  result.currentPeriod = current;
  result.nextPeriod = target;
  return result;
}

function decorateCharge_(charge, allocatedCents, tenantName) {
  var amount = parseInt(charge.amount_cents, 10) || 0;
  var allocated = allocatedCents || 0;
  var unpaid = Math.max(0, amount - allocated);
  return {
    charge_id: charge.charge_id,
    lease_id: charge.lease_id,
    tenant_id: charge.tenant_id,
    tenant_name: tenantName || '',
    rent_period: charge.rent_period,
    category: charge.category,
    amount_cents: amount,
    allocated_cents: allocated,
    unpaid_cents: unpaid,
    remaining_cents: unpaid,
    due_date: normalizeDateOnlyValue_(charge.due_date),
    policy_id: charge.policy_id || '',
    status: charge.status,
    created_at: normalizeTimestampValue_(charge.created_at),
    created_by: charge.created_by || '',
    unique_key: charge.unique_key || '',
    note: charge.note || '',
  };
}

function listCharges_(filters) {
  requireOwner_();
  filters = filters || {};

  var data = readLedgerSnapshot_();
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var tenants = data.Tenants || [];
  var tenantMap = ledgerIndex_(tenants, 'tenant_id');
  var allocatedByCharge = allocationTotalsByCharge_(allocations, payments, filters.excludePaymentId);

  var rows = [];
  for (var i = 0; i < charges.length; i++) {
    var c = charges[i];
    if (filters.tenantId && c.tenant_id !== filters.tenantId) {continue;}
    if (filters.period && c.rent_period !== filters.period) {continue;}
    if (filters.category && c.category !== filters.category) {continue;}
    if (filters.status && c.status !== filters.status) {continue;}

    var tenant = tenantMap[c.tenant_id];
    var decorated = decorateCharge_(c, allocatedByCharge[c.charge_id] || 0,
      tenant ? tenant.name : '');
    if (filters.outstandingOnly === true && decorated.unpaid_cents <= 0) {continue;}
    rows.push(decorated);
  }

  rows.sort(function (a, b) {
    if (a.rent_period < b.rent_period) {return 1;}
    if (a.rent_period > b.rent_period) {return -1;}
    if (a.charge_id < b.charge_id) {return -1;}
    if (a.charge_id > b.charge_id) {return 1;}
    return 0;
  });

  return { charges: rows, totalCount: rows.length, filters: filters };
}

function getCharge_(chargeId) {
  requireOwner_();
  if (!isValidId_('charge_id', chargeId)) {
    throw new Error('Invalid charge_id format: ' + chargeId);
  }
  var data = readLedgerSnapshot_();
  var charge = findChargeRow_(data.Charges || [], chargeId);
  if (!charge) {return null;}
  var tenant = findTenantRow_(data.Tenants || [], charge.tenant_id);
  var allocated = allocationTotalsByCharge_(data.Allocations || [], data.Payments || [])[chargeId] || 0;
  return decorateCharge_(charge, allocated, tenant ? tenant.name : '');
}

// ---------------------------------------------------------------------------
// Payment entry, reconciliation, reversal and replacement
// ---------------------------------------------------------------------------

function buildPaymentRow_(paymentId, tenantId, receivedDate, amountCents, reference,
  note, reversesPaymentId, actor, now) {
  var row = {};
  var cols = TAB_SCHEMAS_.Payments.columns;
  for (var i = 0; i < cols.length; i++) {row[cols[i]] = '';}
  row.payment_id = paymentId;
  row.tenant_id = tenantId;
  row.received_date = receivedDate;
  row.amount_cents = String(amountCents);
  row.reference = reference;
  row.status = PAYMENT_STATUS_UNRECONCILED_;
  row.reconciled_at = '';
  row.reconciled_by = '';
  row.reverses_payment_id = reversesPaymentId || '';
  row.created_at = now;
  row.note = note || '';
  return row;
}

/**
 * Validate a payment payload against the current ledger snapshot.
 * Two-phase: shape first, then allocation capacity.
 */
function validatePaymentPayloadUnderLock_(payload, data, options) {
  options = options || {};
  var errors = [];

  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payment data is required.'], allocations: [] };
  }

  var tenantId = typeof payload.tenant_id === 'string' ? payload.tenant_id.trim() : '';
  if (!isValidId_('tenant_id', tenantId)) {
    errors.push('tenant_id must be in T-### format.');
  } else if (!findTenantRow_(data.Tenants || [], tenantId)) {
    errors.push('Tenant ' + tenantId + ' does not exist.');
  }

  var amountCents = parsePositiveCents_(payload.amount_cents);
  if (amountCents === null) {
    errors.push('amount_cents must be a positive integer number of cents.');
  }

  var receivedDate = normalizeDateOnlyValue_(payload.received_date);
  if (!isValidDate_(receivedDate)) {
    errors.push('received_date must be a valid YYYY-MM-DD date.');
  }

  var reference = typeof payload.reference === 'string' ? payload.reference.trim() : '';
  if (!reference) {
    errors.push('reference is required.');
  } else if (reference.length > 120) {
    errors.push('reference must be 120 characters or fewer.');
  }

  var note = typeof payload.note === 'string' ? payload.note.trim() : '';
  if (note.length > 500) {
    errors.push('note must be 500 characters or fewer.');
  }

  var chargeMap = ledgerIndex_(data.Charges || [], 'charge_id');
  var allocationCheck = validateAllocationPlan_(
    payload.allocations, amountCents === null ? 0 : amountCents,
    chargeMap, data.Allocations || [], data.Payments || [],
    tenantId, options.excludePaymentId
  );
  errors = errors.concat(allocationCheck.errors);

  return {
    valid: errors.length === 0,
    errors: errors,
    tenantId: tenantId,
    amountCents: amountCents,
    receivedDate: receivedDate,
    reference: reference,
    note: note,
    allocations: allocationCheck.allocations,
  };
}

function buildAllocationRows_(paymentId, allocations, charges, existingIds, actor, now) {
  var chargeMap = ledgerIndex_(charges, 'charge_id');
  var rows = [];
  for (var i = 0; i < allocations.length; i++) {
    var item = allocations[i];
    var charge = chargeMap[item.charge_id];
    var allocationId = nextLedgerId_('AL-', 5, existingIds);
    existingIds.push(allocationId);
    var row = {};
    var cols = TAB_SCHEMAS_.Allocations.columns;
    for (var c = 0; c < cols.length; c++) {row[cols[c]] = '';}
    row.allocation_id = allocationId;
    row.payment_id = paymentId;
    row.charge_id = item.charge_id;
    row.amount_cents = String(item.amount_cents);
    row.status = 'ACTIVE';
    row.created_at = now;
    rows.push(row);
    // Silence an otherwise-unused lookup while keeping the reference check
    // explicit: a charge must exist for a validated plan.
    if (!charge) {throw new Error('Allocation charge disappeared: ' + item.charge_id);}
  }
  return rows;
}

function recordPayment_(payload) {
  requireOwner_();

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var check = validatePaymentPayloadUnderLock_(payload, data, {});
    if (!check.valid) {
      return { success: false, errors: check.errors, payment_id: null };
    }

    var payments = data.Payments || [];
    var allocations = data.Allocations || [];
    var charges = data.Charges || [];
    var actor = currentActor_();
    var now = ledgerNowIso_();

    var existingPaymentIds = [];
    for (var p = 0; p < payments.length; p++) {existingPaymentIds.push(payments[p].payment_id);}
    var paymentId = nextLedgerId_('PMT-', 5, existingPaymentIds);

    var paymentRow = buildPaymentRow_(
      paymentId, check.tenantId, check.receivedDate, check.amountCents,
      check.reference, check.note, '', actor, now
    );

    var existingAllocationIds = [];
    for (var a = 0; a < allocations.length; a++) {existingAllocationIds.push(allocations[a].allocation_id);}
    var allocationRows = buildAllocationRows_(
      paymentId, check.allocations, charges, existingAllocationIds, actor, now
    );

    appendRows_('Payments', [paymentRow]);
    appendRows_('Allocations', allocationRows);

    var chargeMap = ledgerIndex_(charges, 'charge_id');
    var periods = [];
    for (var i = 0; i < check.allocations.length; i++) {
      periods.push(chargeMap[check.allocations[i].charge_id].rent_period);
    }
    var invalidation = invalidateReconciliationUnderLock_(
      periods, 'Payment ' + paymentId + ' recorded'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'PAYMENT_RECORDED', 'PAYMENT', paymentId, null,
      JSON.stringify({
        payment: paymentRow,
        allocations: allocationRows,
      }),
      'Recorded ' + check.reference + ' for ' + check.tenantId
    )]);

    var allocatedTotal = check.allocations.reduce(function (sum, item) {
      return sum + item.amount_cents;
    }, 0);

    return {
      success: true,
      payment_id: paymentId,
      status: PAYMENT_STATUS_UNRECONCILED_,
      tenant_id: check.tenantId,
      amount_cents: check.amountCents,
      allocated_cents: allocatedTotal,
      unapplied_cents: check.amountCents - allocatedTotal,
      received_date: check.receivedDate,
      reference: check.reference,
      allocations: allocationRows,
      periods: uniquePeriods_(periods),
      invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

function reconcilePayment_(paymentId) {
  requireOwner_();
  if (!isValidId_('payment_id', paymentId)) {
    return { success: false, errors: ['payment_id must be in PMT-##### format.'], payment_id: paymentId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var payments = data.Payments || [];
    var payment = findPaymentRow_(payments, paymentId);
    if (!payment) {
      return { success: false, errors: ['Payment ' + paymentId + ' does not exist.'], payment_id: paymentId };
    }
    if (payment.status === PAYMENT_STATUS_REVERSED_) {
      return { success: false, errors: ['A reversed payment cannot be reconciled.'], payment_id: paymentId };
    }
    if (payment.status === PAYMENT_STATUS_RECONCILED_) {
      return { success: true, alreadyReconciled: true, payment_id: paymentId, errors: [] };
    }

    var before = JSON.stringify(payment);
    var actor = currentActor_();
    var now = ledgerNowIso_();
    payment.status = PAYMENT_STATUS_RECONCILED_;
    payment.reconciled_at = now;
    payment.reconciled_by = actor;

    updateRowByKey_('Payments', 'payment_id', paymentId, payment);

    var chargeMap = ledgerIndex_(data.Charges || [], 'charge_id');
    var periods = paymentRentPeriods_(paymentId, data.Allocations || [], chargeMap);
    var invalidation = invalidateReconciliationUnderLock_(
      periods, 'Payment ' + paymentId + ' reconciled'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'PAYMENT_RECONCILED', 'PAYMENT', paymentId, before, JSON.stringify(payment),
      'Owner confirmed cleared funds for ' + paymentId
    )]);

    return {
      success: true,
      alreadyReconciled: false,
      payment_id: paymentId,
      status: PAYMENT_STATUS_RECONCILED_,
      periods: periods,
      invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

function reversePayment_(paymentId, reason) {
  requireOwner_();
  if (!isValidId_('payment_id', paymentId)) {
    return { success: false, errors: ['payment_id must be in PMT-##### format.'], payment_id: paymentId };
  }
  var cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    return { success: false, errors: ['A reason is required to reverse a payment.'], payment_id: paymentId };
  }
  if (cleanReason.length > 500) {
    return { success: false, errors: ['Reversal reason must be 500 characters or fewer.'], payment_id: paymentId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var payments = data.Payments || [];
    var allocations = data.Allocations || [];
    var payment = findPaymentRow_(payments, paymentId);
    if (!payment) {
      return { success: false, errors: ['Payment ' + paymentId + ' does not exist.'], payment_id: paymentId };
    }
    if (payment.status === PAYMENT_STATUS_REVERSED_) {
      return { success: true, alreadyReversed: true, payment_id: paymentId, errors: [] };
    }

    var chargeMap = ledgerIndex_(data.Charges || [], 'charge_id');
    var periods = paymentRentPeriods_(paymentId, allocations, chargeMap);
    var before = JSON.stringify(payment);
    var now = ledgerNowIso_();
    var oldNote = payment.note || '';
    payment.status = PAYMENT_STATUS_REVERSED_;
    payment.note = (oldNote ? oldNote + ' | ' : '') + 'Reversed ' + now + ': ' + cleanReason;

    for (var a = 0; a < allocations.length; a++) {
      if (allocations[a].payment_id === paymentId && allocations[a].status === 'ACTIVE') {
        allocations[a].status = 'REVERSED';
        updateRowByKey_('Allocations', 'allocation_id',
          allocations[a].allocation_id, allocations[a]);
      }
    }

    updateRowByKey_('Payments', 'payment_id', paymentId, payment);

    var invalidation = invalidateReconciliationUnderLock_(
      periods, 'Payment ' + paymentId + ' reversed'
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'PAYMENT_REVERSED', 'PAYMENT', paymentId, before, JSON.stringify(payment),
      cleanReason
    )]);

    return {
      success: true,
      alreadyReversed: false,
      payment_id: paymentId,
      status: PAYMENT_STATUS_REVERSED_,
      periods: periods,
      invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

/**
 * Atomically reverse an incorrect payment and record a replacement.
 * The replacement is a new UNRECONCILED payment linked with
 * reverses_payment_id; the original row and allocations remain in history.
 */
function replacePayment_(paymentId, payload, reason) {
  requireOwner_();
  if (!isValidId_('payment_id', paymentId)) {
    return { success: false, errors: ['payment_id must be in PMT-##### format.'], payment_id: paymentId };
  }
  var cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    return { success: false, errors: ['A reason is required to replace a payment.'], payment_id: paymentId };
  }

  return withLock_(function () {
    var data = readLedgerSnapshot_();
    var payments = data.Payments || [];
    var allocations = data.Allocations || [];
    var charges = data.Charges || [];
    var oldPayment = findPaymentRow_(payments, paymentId);
    if (!oldPayment) {
      return { success: false, errors: ['Payment ' + paymentId + ' does not exist.'], payment_id: paymentId };
    }
    if (oldPayment.status === PAYMENT_STATUS_REVERSED_) {
      return { success: false, errors: ['A reversed payment cannot be replaced again.'], payment_id: paymentId };
    }

    var check = validatePaymentPayloadUnderLock_(payload, data, { excludePaymentId: paymentId });
    if (!check.valid) {
      return { success: false, errors: check.errors, payment_id: null };
    }

    var actor = currentActor_();
    var now = ledgerNowIso_();
    var chargeMap = ledgerIndex_(charges, 'charge_id');
    var oldPeriods = paymentRentPeriods_(paymentId, allocations, chargeMap);

    var before = JSON.stringify(oldPayment);
    var oldNote = oldPayment.note || '';
    oldPayment.status = PAYMENT_STATUS_REVERSED_;
    oldPayment.note = (oldNote ? oldNote + ' | ' : '') +
      'Replaced ' + now + ' by replacement payment: ' + cleanReason;

    for (var a = 0; a < allocations.length; a++) {
      if (allocations[a].payment_id === paymentId && allocations[a].status === 'ACTIVE') {
        allocations[a].status = 'REVERSED';
        updateRowByKey_('Allocations', 'allocation_id',
          allocations[a].allocation_id, allocations[a]);
      }
    }

    var existingPaymentIds = [];
    for (var p = 0; p < payments.length; p++) {existingPaymentIds.push(payments[p].payment_id);}
    var newPaymentId = nextLedgerId_('PMT-', 5, existingPaymentIds);

    var newPaymentRow = buildPaymentRow_(
      newPaymentId, check.tenantId, check.receivedDate, check.amountCents,
      check.reference, check.note, paymentId, actor, now
    );

    var existingAllocationIds = [];
    for (var i = 0; i < allocations.length; i++) {existingAllocationIds.push(allocations[i].allocation_id);}
    var newAllocationRows = buildAllocationRows_(
      newPaymentId, check.allocations, charges, existingAllocationIds, actor, now
    );

    updateRowByKey_('Payments', 'payment_id', paymentId, oldPayment);
    appendRows_('Payments', [newPaymentRow]);
    appendRows_('Allocations', newAllocationRows);

    var newPeriods = [];
    for (var j = 0; j < check.allocations.length; j++) {
      newPeriods.push(chargeMap[check.allocations[j].charge_id].rent_period);
    }
    var invalidation = invalidateReconciliationUnderLock_(
      oldPeriods.concat(newPeriods), 'Payment ' + paymentId + ' replaced by ' + newPaymentId
    );

    appendAuditEntriesUnderLock_([buildAuditEntry_(
      'PAYMENT_REPLACED', 'PAYMENT', paymentId, before, JSON.stringify(newPaymentRow),
      cleanReason + ' (replacement ' + newPaymentId + ')'
    )]);

    var allocatedTotal = check.allocations.reduce(function (sum, item) {
      return sum + item.amount_cents;
    }, 0);

    return {
      success: true,
      old_payment_id: paymentId,
      payment_id: newPaymentId,
      reversed_payment_id: paymentId,
      status: PAYMENT_STATUS_UNRECONCILED_,
      amount_cents: check.amountCents,
      allocated_cents: allocatedTotal,
      unapplied_cents: check.amountCents - allocatedTotal,
      allocations: newAllocationRows,
      periods: uniquePeriods_(oldPeriods.concat(newPeriods)),
      invalidated: invalidation.invalidated,
      errors: [],
    };
  });
}

// ---------------------------------------------------------------------------
// Payment listing
// ---------------------------------------------------------------------------

function paymentAllocationDetails_(payment, allocations, chargeMap) {
  var details = [];
  for (var a = 0; a < (allocations || []).length; a++) {
    var allocation = allocations[a];
    if (allocation.payment_id !== payment.payment_id) {continue;}
    var charge = chargeMap[allocation.charge_id] || {};
    details.push({
      allocation_id: allocation.allocation_id,
      charge_id: allocation.charge_id,
      rent_period: charge.rent_period || '',
      category: charge.category || '',
      amount_cents: parseInt(allocation.amount_cents, 10) || 0,
      status: allocation.status,
    });
  }
  details.sort(function (left, right) {
    if (left.rent_period < right.rent_period) {return -1;}
    if (left.rent_period > right.rent_period) {return 1;}
    return 0;
  });
  return details;
}

function decoratePayment_(payment, allocations, chargeMap, tenantName) {
  var amount = parseInt(payment.amount_cents, 10) || 0;
  var details = paymentAllocationDetails_(payment, allocations, chargeMap);
  var allocated = 0;
  var periods = {};
  var periodList = [];
  for (var i = 0; i < details.length; i++) {
    if (details[i].status === 'ACTIVE') {allocated += details[i].amount_cents;}
    if (details[i].rent_period && !periods[details[i].rent_period]) {
      periods[details[i].rent_period] = true;
      periodList.push(details[i].rent_period);
    }
  }
  periodList.sort();
  var reversed = payment.status === PAYMENT_STATUS_REVERSED_;
  return {
    payment_id: payment.payment_id,
    tenant_id: payment.tenant_id,
    tenant_name: tenantName || '',
    received_date: normalizeDateOnlyValue_(payment.received_date),
    amount_cents: amount,
    reference: payment.reference || '',
    status: payment.status,
    reconciled_at: normalizeTimestampValue_(payment.reconciled_at),
    reconciled_by: payment.reconciled_by || '',
    reverses_payment_id: payment.reverses_payment_id || '',
    created_at: normalizeTimestampValue_(payment.created_at),
    note: payment.note || '',
    allocated_cents: allocated,
    unapplied_cents: reversed ? 0 : Math.max(0, amount - allocated),
    credit_eligible: payment.status === PAYMENT_STATUS_RECONCILED_,
    periods: periodList,
    allocations: details,
  };
}

function buildPaymentList_(data, filters) {
  filters = filters || {};
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var tenants = data.Tenants || [];
  var chargeMap = ledgerIndex_(data.Charges || [], 'charge_id');
  var tenantMap = ledgerIndex_(tenants, 'tenant_id');

  var rows = [];
  for (var p = 0; p < payments.length; p++) {
    var payment = payments[p];
    if (filters.tenantId && payment.tenant_id !== filters.tenantId) {continue;}
    if (filters.status && payment.status !== filters.status) {continue;}

    var tenant = tenantMap[payment.tenant_id];
    var decorated = decoratePayment_(payment, allocations, chargeMap, tenant ? tenant.name : '');
    if (filters.period && decorated.periods.indexOf(filters.period) === -1) {continue;}
    rows.push(decorated);
  }

  rows.sort(function (a, b) {
    var compared = compareDateOnly_(b.received_date, a.received_date);
    if (compared !== 0) {return compared;}
    if (a.payment_id < b.payment_id) {return 1;}
    if (a.payment_id > b.payment_id) {return -1;}
    return 0;
  });

  if (filters.limit && filters.limit > 0 && rows.length > filters.limit) {
    rows = rows.slice(0, filters.limit);
  }
  return rows;
}

function listPayments_(filters) {
  requireOwner_();
  filters = filters || {};
  var data = readLedgerSnapshot_();
  var rows = buildPaymentList_(data, filters);
  return { payments: rows, totalCount: rows.length, filters: filters };
}

function getPayment_(paymentId) {
  requireOwner_();
  if (!isValidId_('payment_id', paymentId)) {
    throw new Error('Invalid payment_id format: ' + paymentId);
  }
  var data = readLedgerSnapshot_();
  var payment = findPaymentRow_(data.Payments || [], paymentId);
  if (!payment) {return null;}
  var tenant = findTenantRow_(data.Tenants || [], payment.tenant_id);
  var chargeMap = ledgerIndex_(data.Charges || [], 'charge_id');
  return decoratePayment_(payment, data.Allocations || [], chargeMap,
    tenant ? tenant.name : '');
}

// ---------------------------------------------------------------------------
// Balances, account view and Unpaid Rent projection
// ---------------------------------------------------------------------------

function balanceForTenantPeriod_(balances, tenantId, period) {
  return balances[tenantId + '|' + period] || {
    tenant_id: tenantId,
    rent_period: period,
    rent_charged_cents: 0,
    rent_allocated_cents: 0,
    unpaid_rent_cents: 0,
    fee_charged_cents: 0,
    fee_allocated_cents: 0,
    fee_credits_cents: 0,
    unpaid_fee_cents: 0,
    opening_charged_cents: 0,
    opening_allocated_cents: 0,
    unpaid_opening_cents: 0,
    total_current_cents: 0,
  };
}

function reconciliationStatusForPeriod_(reconRows, period) {
  for (var i = 0; i < (reconRows || []).length; i++) {
    if (reconRows[i].rent_period === period) {return reconRows[i].status;}
  }
  return 'OPEN';
}

function buildOutstandingRows_(data, period) {
  var tenants = data.Tenants || [];
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];

  var balances = computePeriodBalances_(charges, payments, allocations);
  var prior = computePriorBalances_(balances, period);
  var credits = computeUnappliedCreditsByTenant_(payments, allocations);
  var pending = computeUnreconciledByTenant_(payments, allocations);

  var rows = [];
  for (var t = 0; t < tenants.length; t++) {
    var tenant = tenants[t];
    var current = balanceForTenantPeriod_(balances, tenant.tenant_id, period);
    var priorBalance = prior[tenant.tenant_id] || 0;
    var credit = credits[tenant.tenant_id] || 0;
    var pendingInfo = pending[tenant.tenant_id] || { amount_cents: 0, allocated_cents: 0, unapplied_cents: 0 };
    var totalDue = current.unpaid_rent_cents + current.unpaid_fee_cents + priorBalance;

    rows.push({
      tenant_id: tenant.tenant_id,
      name: tenant.name,
      property: tenant.property || '',
      unit: tenant.unit || '',
      active: tenant.active === true || tenant.active === 'True',
      rent_period: period,
      current_rent_charged_cents: current.rent_charged_cents,
      current_rent_unpaid_cents: current.unpaid_rent_cents,
      approved_fee_cents: current.unpaid_fee_cents,
      opening_balance_cents: current.unpaid_opening_cents,
      prior_balance_cents: priorBalance,
      unapplied_credit_cents: credit,
      unreconciled_payment_cents: pendingInfo.amount_cents,
      unreconciled_allocated_cents: pendingInfo.allocated_cents,
      unreconciled_unapplied_cents: pendingInfo.unapplied_cents,
      total_due_cents: totalDue,
      net_due_after_credit_cents: Math.max(0, totalDue - credit),
      notice_eligible_unpaid_rent_cents: current.unpaid_rent_cents,
    });
  }

  rows.sort(function (a, b) {
    if (a.tenant_id < b.tenant_id) {return -1;}
    if (a.tenant_id > b.tenant_id) {return 1;}
    return 0;
  });
  return rows;
}

function sumOutstandingRows_(rows) {
  var totals = {
    current_rent_unpaid_cents: 0,
    approved_fee_cents: 0,
    prior_balance_cents: 0,
    unapplied_credit_cents: 0,
    unreconciled_payment_cents: 0,
    total_due_cents: 0,
  };
  for (var i = 0; i < rows.length; i++) {
    totals.current_rent_unpaid_cents += rows[i].current_rent_unpaid_cents;
    totals.approved_fee_cents += rows[i].approved_fee_cents;
    totals.prior_balance_cents += rows[i].prior_balance_cents;
    totals.unapplied_credit_cents += rows[i].unapplied_credit_cents;
    totals.unreconciled_payment_cents += rows[i].unreconciled_payment_cents;
    totals.total_due_cents += rows[i].total_due_cents;
  }
  return totals;
}

function getOutstandingBalances_(filters) {
  requireOwner_();
  filters = filters || {};
  var period = filters.period || currentRentPeriod_();
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['period must be YYYY-MM.'], period: period };
  }

  var data = readLedgerSnapshot_();
  var rows = buildOutstandingRows_(data, period);

  if (filters.activeOnly === true) {
    rows = rows.filter(function (row) { return row.active; });
  }
  if (filters.outstandingOnly === true) {
    rows = rows.filter(function (row) {
      return row.total_due_cents > 0 || row.unapplied_credit_cents > 0 ||
        row.unreconciled_payment_cents > 0;
    });
  }

  return {
    success: true,
    period: period,
    review_status: reconciliationStatusForPeriod_(data.Reconciliation || [], period),
    balances: rows,
    totals: sumOutstandingRows_(rows),
    generated_at: ledgerNowIso_(),
    errors: [],
  };
}

function getTenantAccount_(tenantId, period) {
  requireOwner_();
  if (!isValidId_('tenant_id', tenantId)) {
    throw new Error('Invalid tenant_id format: ' + tenantId);
  }

  var data = readLedgerSnapshot_();
  var tenant = findTenantRow_(data.Tenants || [], tenantId);
  if (!tenant) {return null;}

  var charges = data.Charges || [];
  var periods = {};
  for (var i = 0; i < charges.length; i++) {
    if (charges[i].tenant_id === tenantId && isValidRentPeriod_(charges[i].rent_period)) {
      periods[charges[i].rent_period] = true;
    }
  }
  var periodList = Object.keys(periods).sort();
  var targetPeriod = period || (periodList.length ? periodList[periodList.length - 1] : currentRentPeriod_());
  if (!isValidRentPeriod_(targetPeriod)) {
    return { success: false, errors: ['period must be YYYY-MM.'], tenant_id: tenantId };
  }

  var balances = computePeriodBalances_(charges, data.Payments || [], data.Allocations || []);
  var prior = computePriorBalances_(balances, targetPeriod);
  var credits = computeUnappliedCreditsByTenant_(data.Payments || [], data.Allocations || []);
  var pending = computeUnreconciledByTenant_(data.Payments || [], data.Allocations || []);
  var current = balanceForTenantPeriod_(balances, tenantId, targetPeriod);
  var credit = credits[tenantId] || 0;
  var pendingInfo = pending[tenantId] || { amount_cents: 0, allocated_cents: 0, unapplied_cents: 0 };
  var priorBalance = prior[tenantId] || 0;

  var chargeList = listCharges_({ tenantId: tenantId });
  var paymentList = buildPaymentList_(data, { tenantId: tenantId });

  return {
    success: true,
    tenant: {
      tenant_id: tenant.tenant_id,
      name: tenant.name,
      property: tenant.property || '',
      unit: tenant.unit || '',
      active: tenant.active === true || tenant.active === 'True',
    },
    period: targetPeriod,
    periods: periodList.reverse(),
    review_status: reconciliationStatusForPeriod_(data.Reconciliation || [], targetPeriod),
    current_rent_charged_cents: current.rent_charged_cents,
    current_rent_unpaid_cents: current.unpaid_rent_cents,
    approved_fee_cents: current.unpaid_fee_cents,
    opening_balance_cents: current.unpaid_opening_cents,
    prior_balance_cents: priorBalance,
    unapplied_credit_cents: credit,
    unreconciled_payment_cents: pendingInfo.amount_cents,
    unreconciled_allocated_cents: pendingInfo.allocated_cents,
    unreconciled_unapplied_cents: pendingInfo.unapplied_cents,
    total_due_cents: current.unpaid_rent_cents + current.unpaid_fee_cents + priorBalance,
    charges: chargeList.charges,
    payments: paymentList,
    errors: [],
  };
}

/**
 * Derived read-only projection of the existing Unpaid Rent tab.
 * Nothing is written to that tab (PRE-01 mapping has not been approved).
 */
function buildUnpaidRentProjection_(data, period) {
  var balances = computePeriodBalances_(data.Charges || [], data.Payments || [], data.Allocations || []);
  var prior = computePriorBalances_(balances, period);
  var tenants = ledgerIndex_(data.Tenants || [], 'tenant_id');
  var reviewStatus = reconciliationStatusForPeriod_(data.Reconciliation || [], period);
  var now = ledgerNowIso_();

  var rows = [];
  for (var key in balances) {
    var balance = balances[key];
    if (balance.rent_period !== period) {continue;}
    var tenant = tenants[balance.tenant_id] || {};
    var priorBalance = prior[balance.tenant_id] || 0;
    rows.push({
      tenant_id: balance.tenant_id,
      name: tenant.name || '',
      property: tenant.property || '',
      unit: tenant.unit || '',
      rent_period: period,
      unpaid_rent_cents: balance.unpaid_rent_cents,
      unpaid_fee_cents: balance.unpaid_fee_cents,
      prior_balance_cents: priorBalance,
      total_due_cents: balance.unpaid_rent_cents + balance.unpaid_fee_cents + priorBalance,
      review_status: reviewStatus,
      last_calculated_at: now,
    });
  }

  rows.sort(function (a, b) {
    if (a.tenant_id < b.tenant_id) {return -1;}
    if (a.tenant_id > b.tenant_id) {return 1;}
    return 0;
  });

  var totals = {
    unpaid_rent_cents: 0,
    unpaid_fee_cents: 0,
    prior_balance_cents: 0,
    total_due_cents: 0,
  };
  for (var i = 0; i < rows.length; i++) {
    totals.unpaid_rent_cents += rows[i].unpaid_rent_cents;
    totals.unpaid_fee_cents += rows[i].unpaid_fee_cents;
    totals.prior_balance_cents += rows[i].prior_balance_cents;
    totals.total_due_cents += rows[i].total_due_cents;
  }

  return {
    period: period,
    review_status: reviewStatus,
    rows: rows,
    totals: totals,
    generated_at: now,
    writes: 'NONE',
  };
}

function getUnpaidRentProjection_(period) {
  requireOwner_();
  if (!isValidRentPeriod_(period)) {
    return { success: false, errors: ['period must be YYYY-MM.'], period: period };
  }
  var data = readLedgerSnapshot_();
  var projection = buildUnpaidRentProjection_(data, period);
  projection.success = true;
  projection.errors = [];
  return projection;
}

var UNPAID_RENT_COMPARE_FIELDS_ = [
  'unpaid_rent_cents', 'unpaid_fee_cents', 'prior_balance_cents', 'total_due_cents',
];

/**
 * Compare the derived projection with the read-only Unpaid Rent tab.
 * Never writes to the tab. When period is omitted, every period present in
 * the tab is checked.
 */
function detectUnpaidRentDiscrepancies_(period) {
  requireOwner_();
  if (period !== undefined && period !== null && period !== '' && !isValidRentPeriod_(period)) {
    return { success: false, errors: ['period must be YYYY-MM.'], discrepancyFree: false };
  }

  var sheet = getSheetByName_('Unpaid Rent');
  if (!sheet) {
    return {
      success: true,
      tabPresent: false,
      discrepancyFree: true,
      rowsCompared: 0,
      mismatches: [],
      missingInTab: [],
      missingInProjection: [],
      periodsChecked: [],
      writes: 'NONE',
      errors: [],
    };
  }

  var tabRows = getRows_('Unpaid Rent') || [];
  var periodsChecked = {};
  if (period) {
    periodsChecked[period] = true;
  } else {
    for (var r = 0; r < tabRows.length; r++) {
      if (isValidRentPeriod_(tabRows[r].rent_period)) {
        periodsChecked[tabRows[r].rent_period] = true;
      }
    }
  }
  var periods = Object.keys(periodsChecked).sort();

  var data = readLedgerSnapshot_();
  var mismatches = [];
  var missingInTab = [];
  var missingInProjection = [];
  var rowsCompared = 0;

  for (var p = 0; p < periods.length; p++) {
    var currentPeriod = periods[p];
    var projection = buildUnpaidRentProjection_(data, currentPeriod);
    var projected = {};
    for (var i = 0; i < projection.rows.length; i++) {
      projected[projection.rows[i].tenant_id] = projection.rows[i];
    }

    var tabSeen = {};
    for (var t = 0; t < tabRows.length; t++) {
      var tabRow = tabRows[t];
      if (tabRow.rent_period !== currentPeriod) {continue;}
      tabSeen[tabRow.tenant_id] = true;
      rowsCompared++;
      var expected = projected[tabRow.tenant_id];
      if (!expected) {
        missingInProjection.push(tabRow.tenant_id + '|' + currentPeriod);
        continue;
      }
      for (var f = 0; f < UNPAID_RENT_COMPARE_FIELDS_.length; f++) {
        var field = UNPAID_RENT_COMPARE_FIELDS_[f];
        var expectedValue = parseInt(expected[field], 10) || 0;
        var actualValue = parseInt(tabRow[field], 10) || 0;
        if (expectedValue !== actualValue) {
          mismatches.push({
            tenant_id: tabRow.tenant_id,
            rent_period: currentPeriod,
            field: field,
            expected: expectedValue,
            actual: actualValue,
          });
        }
      }
    }

    for (var tenantId in projected) {
      if (!tabSeen[tenantId]) {missingInTab.push(tenantId + '|' + currentPeriod);}
    }
  }

  return {
    success: true,
    tabPresent: true,
    discrepancyFree: mismatches.length === 0 && missingInTab.length === 0 &&
      missingInProjection.length === 0,
    rowsCompared: rowsCompared,
    periodsChecked: periods,
    mismatches: mismatches,
    missingInTab: missingInTab,
    missingInProjection: missingInProjection,
    writes: 'NONE',
    errors: [],
  };
}
