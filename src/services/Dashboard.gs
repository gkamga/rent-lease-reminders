/**
 * INC-05 owner dashboard and operator review screen (read-only).
 *
 * The dashboard is a composition layer, never a second source of truth. It
 * reads the workbook snapshot once and derives every card, tenant row and
 * exception from the existing ledger, late-fee, hold, reconciliation, lease
 * and run-log services. It performs no mutation and returns only JSON-safe
 * values, so a Sheets Date in a stored cell can never break the RPC.
 */

var DASHBOARD_EXPIRING_MONTHS_ = 3;
var DASHBOARD_PAYMENT_HISTORY_LIMIT_ = 100;
var DASHBOARD_MONTH_LABELS_ = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

/** "2026-11" -> "November 2026". An invalid period is returned unchanged. */
function rentPeriodDisplayLabel_(period) {
  var match = /^(\d{4})-(\d{2})$/.exec(String(period || ''));
  if (!match) {return String(period || '');}
  var monthIndex = parseInt(match[2], 10) - 1;
  if (monthIndex < 0 || monthIndex > 11) {return String(period);}
  return DASHBOARD_MONTH_LABELS_[monthIndex] + ' ' + match[1];
}

/** Whole calendar days from one date-only value to another, or null. */
function daysBetweenDateOnly_(fromDate, toDate) {
  var fromMs = parseDateOnlyToUtcMs_(fromDate);
  var toMs = parseDateOnlyToUtcMs_(toDate);
  if (fromMs === null || toMs === null) {return null;}
  return Math.round((toMs - fromMs) / 86400000);
}

function sumObjectValues_(map) {
  var total = 0;
  for (var key in map) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) {continue;}
    total += parseInt(map[key], 10) || 0;
  }
  return total;
}

function hasOwn_(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * Cash totals for one period, taken from the same per-tenant balances the rest
 * of the ledger uses. Only POSTED charges and reconciled allocations count.
 */
function sumPeriodBalances_(balances, period) {
  var totals = {
    rent_charged_cents: 0,
    rent_allocated_cents: 0,
    fee_charged_cents: 0,
    fee_allocated_cents: 0,
    fee_credits_cents: 0,
    unpaid_rent_cents: 0,
    unpaid_fee_cents: 0,
    opening_charged_cents: 0,
    opening_allocated_cents: 0,
    unpaid_opening_cents: 0,
  };
  for (var key in balances) {
    if (!hasOwn_(balances, key)) {continue;}
    var balance = balances[key];
    if (balance.rent_period !== period) {continue;}
    totals.rent_charged_cents += parseInt(balance.rent_charged_cents, 10) || 0;
    totals.rent_allocated_cents += parseInt(balance.rent_allocated_cents, 10) || 0;
    totals.fee_charged_cents += parseInt(balance.fee_charged_cents, 10) || 0;
    totals.fee_allocated_cents += parseInt(balance.fee_allocated_cents, 10) || 0;
    totals.fee_credits_cents += parseInt(balance.fee_credits_cents, 10) || 0;
    totals.unpaid_rent_cents += parseInt(balance.unpaid_rent_cents, 10) || 0;
    totals.unpaid_fee_cents += parseInt(balance.unpaid_fee_cents, 10) || 0;
    totals.opening_charged_cents += parseInt(balance.opening_charged_cents, 10) || 0;
    totals.opening_allocated_cents += parseInt(balance.opening_allocated_cents, 10) || 0;
    totals.unpaid_opening_cents += parseInt(balance.unpaid_opening_cents, 10) || 0;
  }
  totals.reconciled_applied_cents = totals.rent_allocated_cents +
    totals.fee_allocated_cents + totals.opening_allocated_cents;
  totals.current_due_cents = totals.unpaid_rent_cents + totals.unpaid_fee_cents +
    totals.unpaid_opening_cents;
  return totals;
}

/**
 * Split known unpaid money into starting balances, current-period amounts and
 * older rent/fees. Imported OPENING_BALANCE rows stay labelled as starting
 * balances; this helper never changes what total_due_cents means.
 */
function buildOutstandingSummary_(balances, period, totalDue) {
  var currentPeriodCents = 0;
  var priorOpeningCents = 0;
  var currentOpeningCents = 0;
  var startingBalanceCents = 0;
  var tenantsWithStartingBalance = {};

  for (var key in balances) {
    if (!hasOwn_(balances, key)) {continue;}
    var balance = balances[key];
    var opening = parseInt(balance.unpaid_opening_cents, 10) || 0;
    if (balance.rent_period <= period) {
      startingBalanceCents += opening;
      if (opening > 0) {
        tenantsWithStartingBalance[balance.tenant_id] = true;
      }
    }
    if (balance.rent_period < period) {
      priorOpeningCents += opening;
    } else if (balance.rent_period === period) {
      currentOpeningCents += opening;
      currentPeriodCents += (parseInt(balance.unpaid_rent_cents, 10) || 0) +
        (parseInt(balance.unpaid_fee_cents, 10) || 0);
    }
  }

  return {
    total_known_unpaid_cents: totalDue + currentOpeningCents,
    total_due_cents: totalDue,
    current_period_cents: currentPeriodCents,
    prior_rent_fee_cents: totalDue - currentPeriodCents - priorOpeningCents,
    starting_balance_cents: startingBalanceCents,
    starting_balance_tenant_count: Object.keys(tenantsWithStartingBalance).length,
    current_opening_cents: currentOpeningCents,
  };
}

/** Next scheduled reminder plus whether preview evidence is recorded. */
function buildDashboardReminderSummary_(leases, runRows, today) {
  var next = nextScheduledNotice_(
    today, leases || [], NOTIFICATION_SCHEDULE_HORIZON_DAYS_
  );
  var evidenceStatus = 'NONE';
  var recordedStatus = '';
  if (next.date) {
    var recorded = null;
    for (var i = 0; i < (runRows || []).length; i++) {
      var run = runRows[i];
      if (next.notice_types.indexOf(String(run.job_name || '')) === -1) {continue;}
      if (normalizeDateOnlyValue_(run.scheduled_for) !== next.date) {continue;}
      if (!recorded || String(run.started_at || '') > String(recorded.started_at || '')) {
        recorded = run;
      }
    }
    evidenceStatus = recorded ? 'RECORDED' : 'NOT_RECORDED';
    recordedStatus = recorded ? String(recorded.status || '') : '';
  }
  var daysUntil = next.date ? daysBetweenDateOnly_(today, next.date) : null;
  return {
    next_date: next.date,
    notice_types: next.notice_types,
    days_until: daysUntil,
    within_90_days: daysUntil !== null && daysUntil <= 90,
    evidence_status: evidenceStatus,
    recorded_run_status: recordedStatus,
    horizon_days: NOTIFICATION_SCHEDULE_HORIZON_DAYS_,
  };
}

/** Compact, transport-safe payment row for the dashboard history. */
function dashboardPaymentRow_(payment) {
  return {
    payment_id: payment.payment_id,
    tenant_id: payment.tenant_id,
    tenant_name: payment.tenant_name || '',
    received_date: normalizeDateOnlyValue_(payment.received_date),
    amount_cents: parseInt(payment.amount_cents, 10) || 0,
    allocated_cents: parseInt(payment.allocated_cents, 10) || 0,
    unapplied_cents: parseInt(payment.unapplied_cents, 10) || 0,
    status: payment.status,
    reference: payment.reference || '',
    reconciled_at: normalizeTimestampValue_(payment.reconciled_at),
    periods: (payment.periods || []).slice(),
  };
}

// ---------------------------------------------------------------------------
// Tenant rows
// ---------------------------------------------------------------------------

/**
 * Build the operator-facing tenant rows. Current-period rent, prior debt,
 * credits and unreconciled money stay separate; total due follows the same
 * rule as getOutstandingBalances.
 */
function buildDashboardTenantRows_(data, period, outstandingRows, unreconciledPayments) {
  var balances = computePeriodBalances_(
    data.Charges || [], data.Payments || [], data.Allocations || []
  );
  var unreconciledByTenant = {};
  for (var p = 0; p < (unreconciledPayments || []).length; p++) {
    var payment = unreconciledPayments[p];
    unreconciledByTenant[payment.tenant_id] =
      (unreconciledByTenant[payment.tenant_id] || 0) + (parseInt(payment.amount_cents, 10) || 0);
  }

  var rows = [];
  for (var i = 0; i < (outstandingRows || []).length; i++) {
    var source = outstandingRows[i];
    var current = balanceForTenantPeriod_(balances, source.tenant_id, period);
    var charged = parseInt(current.rent_charged_cents, 10) || 0;
    var rentApplied = parseInt(current.rent_allocated_cents, 10) || 0;
    var unpaidRent = parseInt(current.unpaid_rent_cents, 10) || 0;
    var feeApplied = parseInt(current.fee_allocated_cents, 10) || 0;
    var openingApplied = parseInt(current.opening_allocated_cents, 10) || 0;
    var feeUnpaid = parseInt(current.unpaid_fee_cents, 10) || 0;
    var prior = parseInt(source.prior_balance_cents, 10) || 0;
    var credit = parseInt(source.unapplied_credit_cents, 10) || 0;
    var unreconciled = unreconciledByTenant[source.tenant_id] || 0;
    var totalDue = unpaidRent + feeUnpaid + prior;

    var paymentStatus = 'NO_CHARGE';
    if (charged > 0) {
      if (unpaidRent <= 0) {paymentStatus = 'PAID';}
      else if (rentApplied <= 0) {paymentStatus = 'UNPAID';}
      else {paymentStatus = 'PARTIAL';}
    }

    rows.push({
      tenant_id: source.tenant_id,
      name: jsonSafeValue_(source.name || ''),
      property: jsonSafeValue_(source.property || ''),
      unit: jsonSafeValue_(source.unit || ''),
      active: source.active === true,
      current_rent_charged_cents: charged,
      rent_reconciled_cents: rentApplied,
      current_rent_unpaid_cents: unpaidRent,
      current_fee_charged_cents: parseInt(current.fee_charged_cents, 10) || 0,
      current_fee_applied_cents: feeApplied,
      current_opening_applied_cents: openingApplied,
      approved_fee_cents: feeUnpaid,
      prior_balance_cents: prior,
      unapplied_credit_cents: credit,
      unreconciled_payment_cents: unreconciled,
      total_due_cents: totalDue,
      net_due_after_credit_cents: Math.max(0, totalDue - credit),
      reconciled_applied_cents: rentApplied + feeApplied + openingApplied,
      payment_status: paymentStatus,
      balance_status: totalDue > 0 ? 'OWING'
        : (credit > 0 ? 'CREDIT' : (paymentStatus === 'NO_CHARGE' ? 'NO_CHARGE' : 'PAID')),
      has_prior_debt: prior > 0,
      has_fee_balance: feeUnpaid > 0,
      has_unreconciled: unreconciled > 0,
      has_credit: credit > 0,
    });
  }

  rows.sort(function (a, b) {
    if (a.total_due_cents !== b.total_due_cents) {return b.total_due_cents - a.total_due_cents;}
    if (a.prior_balance_cents !== b.prior_balance_cents) {
      return b.prior_balance_cents - a.prior_balance_cents;
    }
    if (a.name < b.name) {return -1;}
    if (a.name > b.name) {return 1;}
    if (a.tenant_id < b.tenant_id) {return -1;}
    if (a.tenant_id > b.tenant_id) {return 1;}
    return 0;
  });
  return rows;
}

// ---------------------------------------------------------------------------
// Fees, holds and expiring leases
// ---------------------------------------------------------------------------

function splitFeeCandidates_(candidates) {
  var result = {
    proposed: [], posted: [], waived: [],
    proposed_count: 0, proposed_total_cents: 0,
    posted_count: 0, posted_total_cents: 0,
    waived_count: 0,
  };
  for (var i = 0; i < (candidates || []).length; i++) {
    var candidate = candidates[i];
    var amount = parseInt(candidate.amount_cents, 10) || 0;
    if (candidate.status === CHARGE_STATUS_PROPOSED_) {
      result.proposed.push(candidate);
      result.proposed_count++;
      result.proposed_total_cents += amount;
    } else if (candidate.status === CHARGE_STATUS_POSTED_) {
      result.posted.push(candidate);
      result.posted_count++;
      result.posted_total_cents += amount;
    } else if (candidate.status === CHARGE_STATUS_WAIVED_) {
      result.waived.push(candidate);
      result.waived_count++;
    }
  }
  return result;
}

/**
 * Inclusive upper bound of the dashboard's upcoming lease-expiration window:
 * the reference date plus three calendar months, clamped to the target month's
 * last day. The dashboard reports a prospective window from the current
 * business date; it is not the scheduler's per-lease reminder-date predicate.
 */
function dashboardExpiringWindowUpper_(today) {
  if (!isValidDateOnly_(today)) {return null;}
  return addMonthsToDateOnly_(today, DASHBOARD_EXPIRING_MONTHS_);
}

/**
 * True when a lease belongs to the dashboard's upcoming expiration population.
 *
 * The primary metric and the Needs attention list both call this predicate
 * with the same reference date, so they report one count for one population.
 * Included: an ACTIVE lease with a valid future end date on or before the
 * three-calendar-month upper bound, whose renewal is not already closed and
 * which is not superseded. The closed set (RENEWED, SIGNED, DECLINED,
 * TERMINATED) matches the lease-renewal notification eligibility semantics, so
 * a terminated, declined, renewed, signed, superseded or expired lease is never
 * reported as upcoming.
 */
function isLeaseInDashboardExpirationWindow_(lease, today, upper) {
  if (!lease || lease.status !== 'ACTIVE') {return false;}
  if (!isValidDateOnly_(today) || !upper) {return false;}
  var endDate = normalizeDateOnlyValue_(lease.end_date);
  if (!endDate || compareDateOnly_(endDate, today) <= 0) {return false;}
  if (compareDateOnly_(endDate, upper) > 0) {return false;}
  var renewalStatus = String(lease.renewal_status || '').trim().toUpperCase();
  if (renewalStatus === 'RENEWED' || renewalStatus === 'SIGNED' ||
      renewalStatus === 'DECLINED' || renewalStatus === 'TERMINATED') {
    return false;
  }
  return String(lease.superseded_by_lease_id || '').trim() === '';
}

/**
 * Eligible leases in the dashboard's three-calendar-month expiration window.
 * Every returned row needs a renewal decision, so the Needs attention count is
 * exactly the metric count. The window is measured from `today` (the current
 * business date), never from a selected historical rent-reporting period.
 */
function buildDashboardExpiringLeases_(leases, tenants, today) {
  var tenantMap = ledgerIndex_(tenants || [], 'tenant_id');
  var rows = [];
  var upper = dashboardExpiringWindowUpper_(today);
  if (upper === null) {return {within_window_count: 0, leases: []};}

  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    if (!isLeaseInDashboardExpirationWindow_(lease, today, upper)) {continue;}

    var endDate = normalizeDateOnlyValue_(lease.end_date);
    var days = daysBetweenDateOnly_(today, endDate);
    var tenant = tenantMap[lease.tenant_id] || {};
    rows.push({
      lease_id: lease.lease_id,
      tenant_id: lease.tenant_id,
      tenant_name: jsonSafeValue_(tenant.name || ''),
      property: jsonSafeValue_(tenant.property || ''),
      unit: jsonSafeValue_(tenant.unit || ''),
      end_date: endDate,
      days_remaining: days,
      renewal_status: lease.renewal_status || '',
      superseded_by_lease_id: String(lease.superseded_by_lease_id || '').trim(),
      renewal_action_needed: true,
      rent_cents: parseInt(lease.rent_cents, 10) || 0,
    });
  }

  rows.sort(function (a, b) {
    var compared = compareDateOnly_(a.end_date, b.end_date);
    if (compared !== 0) {return compared;}
    if (a.lease_id < b.lease_id) {return -1;}
    if (a.lease_id > b.lease_id) {return 1;}
    return 0;
  });

  return {
    within_window_count: rows.length,
    leases: rows,
  };
}

/**
 * Rentable units that are currently vacant.
 *
 * The Properties tab is the authoritative list of rentable units ("one unit per
 * property record", PRD §5). A unit's occupancy comes from its tenant row
 * (property_id + unit), but a unit may have no tenant row at all. Count:
 *   1. one unit per distinct property_id + unit whose latest tenant row is
 *      marked Vacant (a previous tenant who moved out), and
 *   2. one unit for every property record with no tenant row at all
 *      (a unit that never had a tenant record).
 *
 * Duplicate tenant rows for the same unit (an old vacated row and a current
 * occupant, or repeated entries) are collapsed to the latest row so one unit is
 * never counted twice. A property that already contributes a tenant row is not
 * also counted as tenant-less.
 */
function countVacantUnits_(tenants, properties) {
  function latestRowWins(candidate, candidateIndex, current, currentIndex) {
    var candidateMs = Date.parse(String((candidate && candidate.updated_at) || ''));
    var currentMs = Date.parse(String((current && current.updated_at) || ''));
    var candidateValid = !isNaN(candidateMs);
    var currentValid = !isNaN(currentMs);
    if (candidateValid && currentValid && candidateMs !== currentMs) {
      return candidateMs > currentMs;
    }
    if (candidateValid !== currentValid) {return candidateValid;}
    // Equal or unparseable timestamps: the later row is the tie-break, which
    // keeps the result deterministic without relying on row position as identity.
    return candidateIndex > currentIndex;
  }

  // Deactivated properties are excluded from the current vacancy count
  // (INC-10). A property absent from the list cannot be deactivated and is
  // treated as active.
  var propertyById = ledgerIndex_(properties || [], 'property_id');
  function countedPropertyActive(id) {
    var prop = propertyById[id];
    return !prop || propertyIsActive_(prop);
  }

  var latestByUnit = {};
  var unitKeys = [];
  for (var i = 0; i < (tenants || []).length; i++) {
    var tenant = tenants[i];
    if (!tenant) {continue;}
    var propertyId = String(tenant.property_id || '').trim();
    var unit = String(tenant.unit || '').trim().toUpperCase();
    if (!propertyId && !unit) {continue;}
    var key = propertyId + '|' + unit;
    var existing = latestByUnit[key];
    if (!existing) {
      latestByUnit[key] = {row: tenant, index: i};
      unitKeys.push(key);
    } else if (latestRowWins(tenant, i, existing.row, existing.index)) {
      latestByUnit[key] = {row: tenant, index: i};
    }
  }

  var vacant = 0;
  var propertiesWithUnits = {};
  for (var k = 0; k < unitKeys.length; k++) {
    var entry = latestByUnit[unitKeys[k]];
    var linkedPropertyId = String((entry.row && entry.row.property_id) || '').trim();
    if (linkedPropertyId) {propertiesWithUnits[linkedPropertyId] = true;}
    if (countedPropertyActive(linkedPropertyId) && tenantIsVacant_(entry.row)) {vacant++;}
  }

  var seenProperties = {};
  for (var p = 0; p < (properties || []).length; p++) {
    var property = properties[p];
    var id = String((property && property.property_id) || '').trim();
    if (!id || seenProperties[id] || propertiesWithUnits[id]) {continue;}
    if (!countedPropertyActive(id)) {continue;}
    seenProperties[id] = true;
    vacant++;
  }
  return vacant;
}

/**
 * Landlord-facing dashboard metrics. The outstanding total and the count of
 * tenants with outstanding rent come from the landlord-entered snapshots and
 * exclude late fees (fees are added only when computing an overdue notice).
 * Vacancy and the three-calendar-month lease window come from occupancy and
 * lease data.
 * Property and active-tenant counts are simple record counts over data the
 * dashboard already reads; they add no financial calculation or schema.
 *
 * An unparseable snapshot amount is never treated as $0 or a truncated number;
 * it is excluded here and surfaced by buildOutstandingRentStatus_ instead.
 */
function buildPrimaryMetrics_(data, period, today) {
  var tenants = data.Tenants || [];
  var leases = data.Leases || [];
  var properties = data.Properties || [];
  var outstanding = latestOutstandingRentByTenant_(data.OutstandingRent || [], period);

  var rentTotal = 0;
  var lateTenants = 0;
  var activeTenants = 0;
  for (var i = 0; i < tenants.length; i++) {
    if (normalizeActiveFlag_(tenants[i].active, false)) {activeTenants++;}
    var snap = outstanding[tenants[i].tenant_id];
    var amount = snap ? parseOutstandingAmountCents_(snap.amount_cents) : null;
    if (amount === null || amount <= 0) {continue;}
    lateTenants++;
    rentTotal += amount;
  }

  // Active properties only: deactivated records are excluded from the current
  // portfolio count (INC-10).
  var activeProperties = 0;
  for (var p = 0; p < properties.length; p++) {
    if (propertyIsActive_(properties[p])) {activeProperties++;}
  }

  var rentTotals = sumApplicableLeaseRent_(data, period);

  return {
    total_outstanding_rent_cents: rentTotal,
    late_tenants: lateTenants,
    vacant_units: countVacantUnits_(tenants, properties),
    expiring_leases: buildDashboardExpiringLeases_(leases, tenants, today).within_window_count,
    active_properties: activeProperties,
    active_tenants: activeTenants,
    total_monthly_rent_cents: rentTotals.total_rent_cents,
    monthly_tenant_rent_cents: rentTotals.tenant_rent_cents,
    tenant_rent_missing_count: rentTotals.tenant_rent_missing_count,
    total_rent_missing_count: rentTotals.total_rent_missing_count,
    ambiguous_lease_count: rentTotals.ambiguous_lease_count,
    applicable_lease_count: rentTotals.applicable_lease_count,
  };
}

/**
 * Total and tenant monthly rent over the leases that apply to the current
 * portfolio for a period.
 *
 * The base set is the same `eligibleLeasesForPeriod_` used for rent-charge
 * generation, so historical, expired and superseded leases are never counted.
 * Two further current-portfolio rules reuse the existing definitions:
 *  - an inactive tenant is not part of the current portfolio;
 *  - a lease on a deactivated property is not part of the current portfolio.
 * A property absent from the list is treated as active (the same convention as
 * the vacancy count). These filters affect only current monthly rent metrics;
 * historical outstanding rent, fee obligations and financial records are
 * untouched.
 *
 * More than one applicable lease for one tenant is ambiguous. It is never
 * silently resolved or double-counted: that tenant is excluded and reported in
 * `ambiguous_lease_count` so the UI can show the aggregate as unknown. A lease
 * whose Tenant Rent is unrecorded is not counted as zero; it is reported in
 * `tenant_rent_missing_count` for the same reason. A lease whose Total Rent is
 * unparseable is reported in `total_rent_missing_count`, never counted as $0.
 */
function sumApplicableLeaseRent_(data, period) {
  var leases = data.Leases || [];
  var tenants = data.Tenants || [];
  var properties = data.Properties || [];
  var eligible = eligibleLeasesForPeriod_(leases, tenants, period);
  var tenantById = ledgerIndex_(tenants, 'tenant_id');
  var propertyById = ledgerIndex_(properties, 'property_id');

  // Group applicable leases by tenant so a duplicate/overlapping lease can be
  // detected instead of counted twice.
  var byTenant = {};
  var tenantOrder = [];
  for (var i = 0; i < eligible.length; i++) {
    var lease = eligible[i];
    var tenant = tenantById[lease.tenant_id];
    if (!tenant) {continue;}
    if (!normalizeActiveFlag_(tenant.active, false)) {continue;}
    var propertyId = String(tenant.property_id || '').trim();
    var property = propertyId ? propertyById[propertyId] : null;
    if (property && !propertyIsActive_(property)) {continue;}
    if (!byTenant[lease.tenant_id]) {
      byTenant[lease.tenant_id] = [];
      tenantOrder.push(lease.tenant_id);
    }
    byTenant[lease.tenant_id].push(lease);
  }

  var totalRent = 0;
  var tenantRent = 0;
  var tenantRentMissing = 0;
  var totalRentMissing = 0;
  var applicableCount = 0;
  var ambiguousCount = 0;
  for (var t = 0; t < tenantOrder.length; t++) {
    var group = byTenant[tenantOrder[t]];
    if (group.length !== 1) {
      ambiguousCount++;
      continue;
    }
    var only = group[0];
    // An unparseable Total Rent is never counted as $0: it is excluded and
    // reported so the aggregate can be shown as unknown rather than verified.
    var totalCents = parsePositiveCents_(only.rent_cents);
    if (totalCents === null) {
      totalRentMissing++;
    } else {
      totalRent += totalCents;
    }
    var tenantPortion = parseNonNegativeCents_(only.tenant_rent_cents);
    if (tenantPortion === null) {
      tenantRentMissing++;
    } else {
      tenantRent += tenantPortion;
    }
    applicableCount++;
  }
  return {
    total_rent_cents: totalRent,
    tenant_rent_cents: tenantRent,
    applicable_lease_count: applicableCount,
    tenant_rent_missing_count: tenantRentMissing,
    total_rent_missing_count: totalRentMissing,
    ambiguous_lease_count: ambiguousCount,
  };
}

/**
 * Freshness of the outstanding-rent snapshots behind the dashboard metrics.
 * This is deliberately NOT a fifth metric; it explains whether the
 * snapshot-derived numbers are confirmed current values or need review.
 *
 * Under Simplified MVP 1.2 the landlord enters only unpaid rent, so a tenant
 * with no entry for the month is simply not reported late. A missing entry is
 * neither proof of payment nor a warning, and it never increases the late
 * tenant count. Stale and invalid positive entries still need review.
 */
function buildOutstandingRentStatus_(data, period, runDate) {
  var tenants = data.Tenants || [];
  var latest = latestOutstandingRentByTenant_(data.OutstandingRent || [], period);

  var counts = {
    recorded: 0, current: 0, paid: 0, stale: 0, invalid: 0, missing: 0,
  };
  for (var i = 0; i < tenants.length; i++) {
    var tenant = tenants[i];
    var tenantId = String(tenant.tenant_id || '');
    var snap = latest[tenantId];
    if (!snap) {continue;}
    counts.recorded++;
    var assessment = outstandingSnapshotAssessment_(snap, period, runDate);
    if (assessment.status === OUTSTANDING_STATUS_CURRENT_) {counts.current++;}
    else if (assessment.status === OUTSTANDING_STATUS_PAID_) {counts.paid++;}
    else if (assessment.status === OUTSTANDING_STATUS_STALE_) {counts.stale++;}
    else if (assessment.status === OUTSTANDING_STATUS_INVALID_) {counts.invalid++;}
  }

  var needsUpdate = counts.stale + counts.invalid > 0;
  var status = needsUpdate ? 'NEEDS_UPDATE'
    : (counts.recorded === 0 ? 'NO_BALANCES' : 'CURRENT');

  // One plain-language freshness message. The dashboard shows it once, next
  // to the existing Update balances action, so the limitation is never
  // repeated on individual metric cards.
  var message = '';
  var periodLabel = rentPeriodDisplayLabel_(period);
  if (status === 'NO_BALANCES') {
    message = 'No rent balances recorded for ' + periodLabel + ' yet.';
  } else if (needsUpdate) {
    var needsCount = counts.stale + counts.invalid;
    var readableCount = counts.current + counts.paid + counts.stale;
    if (readableCount === 0) {
      // Every recorded entry is unreadable: the recorded total is unknown, not
      // zero, so it is shown as a dash and never as a confirmed $0.00.
      message = needsCount + ' rent balance' + (needsCount === 1 ? ' has' : 's have') +
        ' an unreadable amount for ' + periodLabel +
        '. The recorded total is unknown until corrected.';
    } else {
      message = needsCount + ' rent balance' + (needsCount === 1 ? ' needs' : 's need') +
        ' updating for ' + periodLabel +
        '. The known recorded subtotal is not confirmed as current.';
    }
  }

  return {
    status: status,
    needs_update: needsUpdate,
    recorded_count: counts.recorded,
    current_count: counts.current,
    paid_count: counts.paid,
    stale_count: counts.stale,
    invalid_count: counts.invalid,
    missing_count: counts.missing,
    message: message,
  };
}

/** Latest RunLog row, normalized so a Date-typed cell cannot break the RPC. */
function latestRunOutcome_(runRows) {
  // Scheduler inspection lives in TriggerInstaller.gs. The dashboard may run in
  // a context that does not load it, so treat an absent helper as not installed.
  var scheduler = typeof schedulerInstallationState_ === 'function'
    ? schedulerInstallationState_() : { installed: false };
  var best = null;
  for (var i = 0; i < (runRows || []).length; i++) {
    var run = runRows[i];
    var status = String(run.status || '');
    var runId = String(run.run_id || '');
    var mode = 'LIVE';
    if (status.indexOf('DRY_RUN') === 0 || /-DRY(?:-R\d+)?$/.test(runId)) {
      mode = 'DRY_RUN';
    } else if (status.indexOf('_TEST') !== -1) {
      mode = 'HISTORICAL_TEST';
    }
    var candidate = {
      run_id: runId,
      job_name: String(run.job_name || ''),
      scheduled_for: normalizeDateOnlyValue_(run.scheduled_for),
      started_at: normalizeTimestampValue_(run.started_at),
      ended_at: normalizeTimestampValue_(run.ended_at),
      status: status,
      mode: mode,
      eligible_count: parseInt(run.eligible_count, 10) || 0,
      sent_count: parseInt(run.sent_count, 10) || 0,
      held_count: parseInt(run.held_count, 10) || 0,
      failed_count: parseInt(run.failed_count, 10) || 0,
      error_summary: jsonSafeValue_(run.error_summary || ''),
      scheduler_configured: scheduler.installed,
    };
    if (!best) {best = candidate; continue;}
    var byDate = compareDateOnly_(candidate.scheduled_for, best.scheduled_for);
    if (byDate > 0 ||
        (byDate === 0 && candidate.started_at > best.started_at) ||
        (byDate === 0 && candidate.started_at === best.started_at &&
          candidate.run_id > best.run_id)) {
      best = candidate;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Exception / action queue
// ---------------------------------------------------------------------------

var DASHBOARD_SEVERITY_RANK_ = { HIGH: 0, MEDIUM: 1, INFO: 2 };

function dashboardException_(type, severity, title, detail, actionPage, extra) {
  var item = {
    type: type,
    severity: severity,
    title: title,
    detail: detail,
    action_page: actionPage,
  };
  for (var key in (extra || {})) {
    if (hasOwn_(extra, key)) {item[key] = extra[key];}
  }
  return item;
}

function buildDashboardExceptions_(period, data, readiness, unreconciledPayments,
  feeSplit, holds, expiring) {
  var exceptions = [];
  var tenantMap = ledgerIndex_(data.Tenants || [], 'tenant_id');

  // 1. Unreconciled payments touching this period.
  for (var p = 0; p < (unreconciledPayments || []).length; p++) {
    var payment = unreconciledPayments[p];
    exceptions.push(dashboardException_(
      'UNRECONCILED_PAYMENT', 'HIGH',
      'Unreconciled payment ' + payment.payment_id,
      (payment.tenant_name || payment.tenant_id) + ' · ' + formatCents_(payment.amount_cents) +
        ' received ' + payment.received_date + ' is not yet trusted as paid',
      'rent',
      {
        payment_id: payment.payment_id, tenant_id: payment.tenant_id,
        amount_cents: payment.amount_cents, period: period,
      }
    ));
  }

  // 2. Proposed late fees awaiting a landlord decision.
  for (var f = 0; f < (feeSplit.proposed || []).length; f++) {
    var fee = feeSplit.proposed[f];
    exceptions.push(dashboardException_(
      'PROPOSED_FEE', 'MEDIUM',
      'Late fee awaiting review ' + fee.charge_id,
      (fee.tenant_name || fee.tenant_id) + ' · ' + formatCents_(fee.amount_cents) +
        ' proposed for ' + fee.rent_period,
      'fees',
      {
        charge_id: fee.charge_id, tenant_id: fee.tenant_id,
        lease_id: fee.lease_id, amount_cents: fee.amount_cents, period: period,
      }
    ));
  }

  // 3. Active dispute holds covering the period.
  for (var h = 0; h < (holds || []).length; h++) {
    var hold = holds[h];
    exceptions.push(dashboardException_(
      'ACTIVE_HOLD', 'HIGH',
      'Active dispute hold ' + hold.hold_id,
      (hold.tenant_name || hold.tenant_id) + ' · scope ' +
        (hold.rent_period_or_lease_id || '—') + ' · ' + (hold.reason || 'Dispute'),
      'fees',
      {
        hold_id: hold.hold_id, tenant_id: hold.tenant_id,
        scope: hold.rent_period_or_lease_id, period: period,
      }
    ));
  }

  // 4. Month-level readiness summary (the blocker detail lives in the panel).
  var blockerTypes = [];
  for (var b = 0; b < (readiness.blockers || []).length; b++) {
    blockerTypes.push(readiness.blockers[b].type);
  }
  if (readiness.review_required) {
    exceptions.push(dashboardException_(
      'MONTH_REVIEW_REQUIRED', 'HIGH',
      period + ' needs review before it is operational',
      'Stored reconciliation status is READY, but current blockers invalidate ' +
        'its operational readiness: ' + blockerTypes.join(', '),
      'fees',
      { period: period }
    ));
  } else if (readiness.status !== 'READY') {
    exceptions.push(dashboardException_(
      'MONTH_NOT_READY', 'MEDIUM',
      period + ' is not READY',
      (readiness.blockers || []).length + ' blocker(s)' +
        (blockerTypes.length ? ': ' + blockerTypes.join(', ') : ''),
      'fees',
      { period: period }
    ));
  }

  // 5. Active leases covering the period with no rent charge row.
  var chargedLeaseIds = {};
  for (var c = 0; c < (data.Charges || []).length; c++) {
    var charge = data.Charges[c];
    if (charge.rent_period === period && charge.category === 'RENT') {
      chargedLeaseIds[charge.lease_id] = true;
    }
  }
  var eligible = eligibleLeasesForPeriod_(data.Leases || [], data.Tenants || [], period);
  for (var e = 0; e < eligible.length; e++) {
    var eligibleLease = eligible[e];
    if (chargedLeaseIds[eligibleLease.lease_id]) {continue;}
    var tenant = tenantMap[eligibleLease.tenant_id] || {};
    exceptions.push(dashboardException_(
      'MISSING_RENT_CHARGE', 'MEDIUM',
      'No rent charge for ' + eligibleLease.lease_id,
      (tenant.name || eligibleLease.tenant_id) + ' has an active lease covering ' +
        period + ' but no rent charge exists',
      'rent',
      {
        lease_id: eligibleLease.lease_id, tenant_id: eligibleLease.tenant_id,
        period: period,
      }
    ));
  }

  // 6. Leases expiring within three calendar months that still need a renewal
  // decision. The shared window predicate guarantees this count matches the
  // "Leases expiring within 3 months" metric card for the same reference date.
  for (var x = 0; x < (expiring.leases || []).length; x++) {
    var lease = expiring.leases[x];
    if (!lease.renewal_action_needed) {continue;}
    exceptions.push(dashboardException_(
      'LEASE_EXPIRING', 'INFO',
      'Lease ' + lease.lease_id + ' expires in ' + lease.days_remaining + ' days',
      (lease.tenant_name || lease.tenant_id) + ' · ends ' + lease.end_date +
        ' · renewal ' + (lease.renewal_status || 'not recorded'),
      'leases',
      {
        lease_id: lease.lease_id, tenant_id: lease.tenant_id,
        end_date: lease.end_date, days_remaining: lease.days_remaining,
        period: period,
      }
    ));
  }

  // INC-13: an unresolved financial/consent/business operation suppresses the
  // affected reminders. Surface it as an actionable item; the Ledger recovery
  // view is where it is reconciled with evidence.
  var operationScope = computeUnresolvedOperationScope_(data.AuditLog || [], data);
  if (operationScope.blocking && operationScope.operationIds.length > 0) {
    var tenantCount = Object.keys(operationScope.tenantIds || {}).length;
    var propertyCount = Object.keys(operationScope.propertyIds || {}).length;
    exceptions.push(dashboardException_(
      'UNRESOLVED_OPERATION', 'HIGH',
      operationScope.global
        ? 'An unresolved operation is holding all reminders'
        : 'An unresolved operation is holding some reminders',
      operationScope.global
        ? 'The affected records could not be identified, so reminders fail closed until the ' +
          'operation is reconciled with evidence.'
        : 'Affected records: ' + tenantCount + ' tenant(s), ' + propertyCount +
          ' property(ies). Reminders stay suppressed until reconciled with evidence.',
      'ledger',
      {
        operation_ids: operationScope.operationIds,
        scope: operationScope.global ? 'WHOLE_RUN' : 'AFFECTED_RECORDS',
        period: period,
      }
    ));
  }

  return sortDashboardExceptions_(exceptions);
}

/** Deterministic order even if the source row order changes. */
function sortDashboardExceptions_(exceptions) {
  exceptions.sort(function (a, b) {
    var aRank = DASHBOARD_SEVERITY_RANK_[a.severity];
    var bRank = DASHBOARD_SEVERITY_RANK_[b.severity];
    if (aRank !== bRank) {return aRank - bRank;}
    if (a.type < b.type) {return -1;}
    if (a.type > b.type) {return 1;}
    var aId = a.entity_id || a.payment_id || a.charge_id || a.hold_id || a.lease_id || '';
    var bId = b.entity_id || b.payment_id || b.charge_id || b.hold_id || b.lease_id || '';
    if (aId < bId) {return -1;}
    if (aId > bId) {return 1;}
    return 0;
  });
  return exceptions;
}

/**
 * INC-06 operator exceptions. Read-only: it inspects the same snapshot the
 * dashboard already read and never plans a send or mutates a row. Period-level
 * reconciliation readiness is intentionally not consulted: under Simplified
 * MVP 1.2 an ordinary overdue notice is driven by the landlord-entered
 * snapshot, not the payment ledger.
 */
function buildNotificationDashboardExceptions_(data, period, today) {
  var exceptions = [];
  var leases = data.Leases || [];
  var runRows = data.RunLog || [];

  function hasRunEvidence(jobName, runDate) {
    for (var i = 0; i < runRows.length; i++) {
      if (String(runRows[i].job_name || '') !== jobName) {continue;}
      if (normalizeDateOnlyValue_(runRows[i].scheduled_for) === runDate) {return true;}
    }
    return false;
  }

  var dueTypes = determineDueNoticeTypes_(today, leases);
  for (var d = 0; d < dueTypes.length; d++) {
    var type = dueTypes[d];
    if (!hasRunEvidence(type, today)) {
      exceptions.push(dashboardException_(
        'NOTIFICATION_PREVIEW_DUE', 'INFO',
        'Notification preview due for ' + type,
        'Today (' + today + ') is a scheduled ' + type + ' date and no dry-run ' +
          'evidence is recorded. Open Notifications to preview it.',
        'notifications',
        { notice_type: type, scheduled_for: today, period: period }
      ));
    }
  }

  var noticeTypeList = ['UPCOMING_RENT', 'OVERDUE_RENT', 'LEASE_RENEWAL'];
  for (var t = 0; t < noticeTypeList.length; t++) {
    for (var c = 0; c < 2; c++) {
      var channel = c === 0 ? 'EMAIL' : 'SMS';
      var selected = selectNotificationTemplate_(data.Templates || [], noticeTypeList[t], channel);
      if (selected.ok) {continue;}
      exceptions.push(dashboardException_(
        selected.reasonCode === 'TEMPLATE_CONFLICT'
          ? 'NOTIFICATION_TEMPLATE_CONFLICT' : 'NOTIFICATION_TEMPLATE_MISSING',
        'MEDIUM',
        'Notification template ' + selected.reasonCode.toLowerCase().replace(/_/g, ' ') +
          ' for ' + noticeTypeList[t] + ' ' + channel,
        'No single approved active template can be selected; this channel will be ' +
          'suppressed in every dry-run preview.',
        'notifications',
        { notice_type: noticeTypeList[t], channel: channel, period: period }
      ));
    }
  }

  // Data conflicts that would suppress a decision, scoped to the period and
  // the next period (the upcoming-rent target).
  var scopedPeriods = [period, nextRentPeriod_(period)].filter(Boolean);
  var rentChargeCounts = {};
  for (var ch = 0; ch < (data.Charges || []).length; ch++) {
    var charge = data.Charges[ch];
    if (charge.category !== 'RENT' || charge.status !== CHARGE_STATUS_POSTED_) {continue;}
    if (scopedPeriods.indexOf(charge.rent_period) === -1) {continue;}
    var chargeKey = charge.lease_id + '|' + charge.rent_period;
    if (!rentChargeCounts[chargeKey]) {rentChargeCounts[chargeKey] = [];}
    rentChargeCounts[chargeKey].push(charge.charge_id);
  }
  for (var key in rentChargeCounts) {
    if (!hasOwn_(rentChargeCounts, key)) {continue;}
    if (rentChargeCounts[key].length < 2) {continue;}
    exceptions.push(dashboardException_(
      'NOTIFICATION_DATA_CONFLICT', 'MEDIUM',
      'Duplicate rent charge for ' + key.split('|')[0],
      'Charges ' + rentChargeCounts[key].join(', ') + ' both post rent for ' + key +
        '; upcoming-rent reminders use the lease rent and are not affected.',
      'notifications',
      { lease_id: key.split('|')[0], rent_period: key.split('|')[1], period: period }
    ));
  }

  for (var p = 0; p < scopedPeriods.length; p++) {
    var eligible = eligibleLeasesForPeriod_(leases, data.Tenants || [], scopedPeriods[p]);
    var byTenant = {};
    for (var e = 0; e < eligible.length; e++) {
      if (!byTenant[eligible[e].tenant_id]) {byTenant[eligible[e].tenant_id] = [];}
      byTenant[eligible[e].tenant_id].push(eligible[e].lease_id);
    }
    for (var tenantId in byTenant) {
      if (!hasOwn_(byTenant, tenantId) || byTenant[tenantId].length < 2) {continue;}
      exceptions.push(dashboardException_(
        'NOTIFICATION_DATA_CONFLICT', 'MEDIUM',
        'Conflicting active leases for ' + tenantId,
        'Leases ' + byTenant[tenantId].join(', ') + ' all cover ' + scopedPeriods[p] +
          '; decisions are suppressed as CONFLICTING_ACTIVE_LEASE.',
        'notifications',
        { tenant_id: tenantId, rent_period: scopedPeriods[p], period: period }
      ));
    }
  }

  var sendLogCounts = {};
  for (var s = 0; s < (data.SendLog || []).length; s++) {
    var eventKey = String(data.SendLog[s].event_key || '');
    if (!eventKey) {continue;}
    sendLogCounts[eventKey] = (sendLogCounts[eventKey] || 0) + 1;
  }
  for (var eventKey2 in sendLogCounts) {
    if (!hasOwn_(sendLogCounts, eventKey2) || sendLogCounts[eventKey2] < 2) {continue;}
    exceptions.push(dashboardException_(
      'NOTIFICATION_DATA_CONFLICT', 'HIGH',
      'Duplicate SendLog key',
      'Event key ' + eventKey2 + ' appears ' + sendLogCounts[eventKey2] +
        ' times; the decision is suppressed as DUPLICATE_SENDLOG_KEY.',
      'notifications',
      { event_key: eventKey2, period: period }
    ));
  }

  for (var l = 0; l < leases.length; l++) {
    if (leases[l].status !== 'ACTIVE') {continue;}
    if (isValidDateOnly_(normalizeDateOnlyValue_(leases[l].end_date))) {continue;}
    exceptions.push(dashboardException_(
      'NOTIFICATION_DATA_CONFLICT', 'MEDIUM',
      'Invalid lease end date for ' + leases[l].lease_id,
      'The renewal workflow cannot compute a reminder date for this lease.',
      'leases',
      { lease_id: leases[l].lease_id, tenant_id: leases[l].tenant_id, period: period }
    ));
  }

  // Missed schedule dates are reported, never backfilled or sent.
  for (var back = 1; back <= 31; back++) {
    var day = addDaysToDateOnly_(today, -back);
    if (!day) {continue;}
    var dayTypes = determineDueNoticeTypes_(day, leases);
    for (var m = 0; m < dayTypes.length; m++) {
      if (hasRunEvidence(dayTypes[m], day)) {continue;}
      exceptions.push(dashboardException_(
        'NOTIFICATION_MISSED', 'MEDIUM',
        'Missed notification date ' + day + ' (' + dayTypes[m] + ')',
        'No run evidence exists for this expected schedule date. Nothing is sent ' +
          'automatically; review and record a dry run if appropriate.',
        'notifications',
        { notice_type: dayTypes[m], scheduled_for: day, period: period }
      ));
    }
  }

  return sortDashboardExceptions_(exceptions);
}

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------

/**
 * Tenants whose money is touched by one readiness blocker. This only maps the
 * existing blocker ids back to their tenant rows; it adds no financial rule.
 */
function dashboardBlockerTenants_(blocker, indexes) {
  var ids = [];
  var lookup = {};
  if (blocker.type === 'UNRECONCILED_PAYMENT') {
    ids = blocker.paymentIds || [];
    lookup = indexes.payments;
  } else if (blocker.type === 'ACTIVE_HOLD') {
    ids = blocker.holdIds || [];
    lookup = indexes.holds;
  } else if (blocker.type === 'PENDING_FEE_REVIEW') {
    ids = blocker.chargeIds || [];
    lookup = indexes.charges;
  }

  var seen = {};
  var tenants = [];
  for (var i = 0; i < ids.length; i++) {
    var row = lookup[ids[i]];
    if (!row || !row.tenant_id || seen[row.tenant_id]) {continue;}
    seen[row.tenant_id] = true;
    var tenant = indexes.tenants[row.tenant_id] || {};
    tenants.push({
      tenant_id: row.tenant_id,
      tenant_name: jsonSafeValue_(tenant.name || ''),
    });
  }
  tenants.sort(function (a, b) {
    if (a.tenant_id < b.tenant_id) {return -1;}
    if (a.tenant_id > b.tenant_id) {return 1;}
    return 0;
  });
  return tenants;
}

function sortTenantRefs_(tenants) {
  tenants.sort(function (a, b) {
    if (a.tenant_id < b.tenant_id) {return -1;}
    if (a.tenant_id > b.tenant_id) {return 1;}
    return 0;
  });
  return tenants;
}

function buildDashboardReadiness_(data, period) {
  var assessment = computeReconciliationBlockers_(data, period);
  var status = reconciliationStatusForPeriod_(data.Reconciliation || [], period);
  var reconRow = null;
  for (var i = 0; i < (data.Reconciliation || []).length; i++) {
    if (data.Reconciliation[i].rent_period === period) {
      reconRow = data.Reconciliation[i];
      break;
    }
  }
  var revision = reconRow ? (parseInt(reconRow.ledger_revision, 10) || 0) : 0;
  var markedReadyAt = reconRow ? normalizeTimestampValue_(reconRow.marked_ready_at) : '';

  var indexes = {
    tenants: ledgerIndex_(data.Tenants || [], 'tenant_id'),
    payments: ledgerIndex_(data.Payments || [], 'payment_id'),
    charges: ledgerIndex_(data.Charges || [], 'charge_id'),
    holds: ledgerIndex_(data.Holds || [], 'hold_id'),
  };
  var blockers = [];
  var affectedTenants = [];
  var seenTenants = {};
  for (var b = 0; b < (assessment.blockers || []).length; b++) {
    var source = assessment.blockers[b];
    var blocker = {};
    for (var key in source) {
      if (hasOwn_(source, key)) {blocker[key] = source[key];}
    }
    blocker.affected_tenants = dashboardBlockerTenants_(source, indexes);
    blockers.push(blocker);
    for (var t = 0; t < blocker.affected_tenants.length; t++) {
      var tenant = blocker.affected_tenants[t];
      if (seenTenants[tenant.tenant_id]) {continue;}
      seenTenants[tenant.tenant_id] = true;
      affectedTenants.push({
        tenant_id: tenant.tenant_id,
        tenant_name: tenant.tenant_name,
      });
    }
  }
  sortTenantRefs_(affectedTenants);

  var storedStatus = status || 'OPEN';
  // A stored READY gate is only operationally ready when the current ledger
  // has no blockers. Keep both facts: the stored gate and the effective state.
  var reviewRequired = storedStatus === 'READY' && assessment.ready === false;

  return {
    status: storedStatus,
    stored_status: storedStatus,
    display_status: reviewRequired ? 'REVIEW REQUIRED' : storedStatus,
    review_required: reviewRequired,
    effective_ready: storedStatus === 'READY' && assessment.ready,
    ready: assessment.ready,
    revision: revision,
    marked_ready_at: markedReadyAt,
    marked_ready_at_display: markedReadyAt
      ? formatAuditTimestamp_(markedReadyAt, getConfiguredTimeZone_())
      : '—',
    blockers: blockers,
    affected_tenants: affectedTenants,
    excluded_accounts: assessment.excludedAccounts,
    pending_fee_review_count: blockers.reduce(function (count, blocker) {
      return count + (blocker.type === 'PENDING_FEE_REVIEW' ? (blocker.chargeIds || []).length : 0);
    }, 0),
  };
}

// ---------------------------------------------------------------------------
// Main service
// ---------------------------------------------------------------------------

function getDashboard_(period, options) {
  requireOwner_();
  options = options || {};
  var targetPeriod = period || currentRentPeriod_();
  if (!isValidRentPeriod_(targetPeriod)) {
    return { success: false, period: targetPeriod || null, errors: ['period must be YYYY-MM.'] };
  }

  var data = readLedgerSnapshot_();
  var timeZone = getConfiguredTimeZone_();
  // Tests may inject a date so the 60/90-day windows stay deterministic. The
  // public RPC never forwards a caller-supplied date.
  var today = options.today
    ? normalizeDateOnlyValue_(options.today)
    : localDateString_(new Date(), timeZone);
  if (parseDateOnlyToUtcMs_(today) === null) {today = localDateString_(new Date(), timeZone);}
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var tenants = data.Tenants || [];

  var balances = computePeriodBalances_(charges, payments, allocations);
  var prior = computePriorBalances_(balances, targetPeriod);
  var credits = computeUnappliedCreditsByTenant_(payments, allocations);
  var balanceTotals = sumPeriodBalances_(balances, targetPeriod);

  var outstandingRows = buildOutstandingRows_(data, targetPeriod);
  var periodPayments = buildPaymentList_(data, { period: targetPeriod });
  var unreconciledPayments = [];
  var unreconciledAllocatedToPeriod = 0;
  var unreconciledUnapplied = 0;
  for (var p = 0; p < periodPayments.length; p++) {
    var payment = periodPayments[p];
    if (payment.status !== PAYMENT_STATUS_UNRECONCILED_) {continue;}
    unreconciledPayments.push(payment);
    unreconciledUnapplied += parseInt(payment.unapplied_cents, 10) || 0;
    for (var a = 0; a < (payment.allocations || []).length; a++) {
      var allocation = payment.allocations[a];
      if (allocation.status === 'ACTIVE' && allocation.rent_period === targetPeriod) {
        unreconciledAllocatedToPeriod += parseInt(allocation.amount_cents, 10) || 0;
      }
    }
  }

  var tenantRows = buildDashboardTenantRows_(
    data, targetPeriod, outstandingRows, unreconciledPayments
  );
  var holdsResult = buildHolds_(data, { period: targetPeriod, activeOnly: true });
  var feeCandidates = buildLateFeeCandidates_(data, { period: targetPeriod });
  var feeSplit = splitFeeCandidates_(feeCandidates.candidates || []);
  var expiring = buildDashboardExpiringLeases_(data.Leases || [], tenants, today);
  var readiness = buildDashboardReadiness_(data, targetPeriod);
  var latestRun = latestRunOutcome_(data.RunLog || []);
  var exceptions = buildDashboardExceptions_(
    targetPeriod, data, readiness, unreconciledPayments, feeSplit,
    holdsResult.holds || [], expiring
  );
  exceptions = exceptions.concat(buildNotificationDashboardExceptions_(
    data, targetPeriod, today
  ));
  exceptions = sortDashboardExceptions_(exceptions);

  var priorTotal = sumObjectValues_(prior);
  var creditTotal = sumObjectValues_(credits);
  // Match getOutstandingBalances exactly: a current-period OPENING_BALANCE is
  // reported as a data-quality warning below rather than silently added to a
  // total the rest of the ledger does not use.
  var totalDue = balanceTotals.unpaid_rent_cents + balanceTotals.unpaid_fee_cents +
    priorTotal;

  var tenantsWithBalance = 0;
  var tenantsPaidInFull = 0;
  var activeTenantCount = 0;
  var tenantRowDueTotal = 0;
  for (var t = 0; t < tenantRows.length; t++) {
    var row = tenantRows[t];
    tenantRowDueTotal += row.total_due_cents;
    if (row.total_due_cents > 0) {tenantsWithBalance++;}
    if (row.total_due_cents === 0 && row.payment_status === 'PAID') {tenantsPaidInFull++;}
    if (row.active) {activeTenantCount++;}
  }

  var dataQuality = [];
  if (balanceTotals.unpaid_opening_cents !== 0) {
    dataQuality.push(
      'A current-period opening balance of ' + balanceTotals.unpaid_opening_cents +
      ' cents is not included in total due, matching getOutstandingBalances; review the ' +
      'imported opening balance for ' + targetPeriod + '.'
    );
  }
  if (tenantRowDueTotal !== totalDue) {
    dataQuality.push(
      'Tenant listing total (' + tenantRowDueTotal + ' cents) differs from ledger total (' +
      totalDue + ' cents). A charge may reference a missing tenant row.'
    );
  }
  if (holdsResult.warnings && holdsResult.warnings.length > 0) {
    for (var w = 0; w < holdsResult.warnings.length; w++) {
      dataQuality.push('Hold ' + holdsResult.warnings[w].hold_id + ': ' +
        holdsResult.warnings[w].detail);
    }
  }

  var paymentHistory = [];
  var historyLimit = Math.min(periodPayments.length, DASHBOARD_PAYMENT_HISTORY_LIMIT_);
  for (var h = 0; h < historyLimit; h++) {
    paymentHistory.push(dashboardPaymentRow_(periodPayments[h]));
  }

  return {
    success: true,
    period: targetPeriod,
    generated_at: ledgerNowIso_(),
    today: today,
    property_time_zone: timeZone,
    readiness: readiness,
    outstanding: buildOutstandingSummary_(balances, targetPeriod, totalDue),
    reminders: buildDashboardReminderSummary_(
      data.Leases || [], data.RunLog || [], today
    ),
    primaryMetrics: buildPrimaryMetrics_(data, targetPeriod, today),
    outstanding_rent_status: buildOutstandingRentStatus_(data, targetPeriod, today),
    kpis: {
      rent_charged_cents: balanceTotals.rent_charged_cents,
      reconciled_payments_applied_cents: balanceTotals.reconciled_applied_cents,
      current_unpaid_rent_cents: balanceTotals.unpaid_rent_cents,
      approved_unpaid_fee_cents: balanceTotals.unpaid_fee_cents,
      prior_balance_cents: priorTotal,
      current_opening_balance_cents: balanceTotals.unpaid_opening_cents,
      unapplied_credit_cents: creditTotal,
      total_due_cents: totalDue,
      net_due_after_credit_cents: Math.max(0, totalDue - creditTotal),
      unreconciled_payment_cents: unreconciledPayments.reduce(function (sum, item) {
        return sum + (parseInt(item.amount_cents, 10) || 0);
      }, 0),
      unreconciled_payment_count: unreconciledPayments.length,
      unreconciled_allocated_to_period_cents: unreconciledAllocatedToPeriod,
      unreconciled_unapplied_cents: unreconciledUnapplied,
      proposed_fee_count: feeSplit.proposed_count,
      proposed_fee_cents: feeSplit.proposed_total_cents,
      posted_fee_count: feeSplit.posted_count,
      posted_fee_cents: feeSplit.posted_total_cents,
      waived_fee_count: feeSplit.waived_count,
      active_hold_count: (holdsResult.holds || []).length,
      expiring_lease_count: expiring.within_window_count,
      tenant_count: tenantRows.length,
      active_tenant_count: activeTenantCount,
      tenants_with_balance_count: tenantsWithBalance,
      tenants_paid_in_full_count: tenantsPaidInFull,
      readiness_status: readiness.display_status,
      readiness_stored_status: readiness.stored_status,
      readiness_review_required: readiness.review_required,
      readiness_revision: readiness.revision,
    },
    tenants: tenantRows,
    payments: paymentHistory,
    payment_history_total_count: periodPayments.length,
    holds: holdsResult.holds || [],
    fees: feeSplit,
    expiring_leases: expiring,
    latest_run: latestRun,
    exceptions: exceptions,
    summary: {
      tenant_count: tenantRows.length,
      active_tenant_count: activeTenantCount,
      tenants_with_balance_count: tenantsWithBalance,
      tenants_paid_in_full_count: tenantsPaidInFull,
      exception_count: exceptions.length,
      data_quality_warning_count: dataQuality.length,
    },
    data_quality_warnings: dataQuality,
    errors: [],
  };
}
