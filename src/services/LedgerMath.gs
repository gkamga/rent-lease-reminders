/**
 * Pure rent-ledger arithmetic for INC-03.
 *
 * Everything in this file is deterministic and free of Apps Script globals so
 * it can be exercised directly by the Node test runner. Monetary values are
 * always integer cents; rent periods are literal YYYY-MM strings.
 */

var RENT_PERIOD_PATTERN_ = /^\d{4}-(0[1-9]|1[0-2])$/;
var LEDGER_MAX_AMOUNT_CENTS_ = 100000000; // $1,000,000.00 safety ceiling
var RENT_CHARGE_CATEGORIES_ = ['RENT', 'LATE_FEE', 'OPENING_BALANCE'];
var NON_ALLOCATABLE_CATEGORIES_ = ['ADJUSTMENT'];

function isValidRentPeriod_(period) {
  return typeof period === 'string' && RENT_PERIOD_PATTERN_.test(period);
}

/** Derive a rent period from any date-only value, or null when invalid. */
function rentPeriodFromDate_(value) {
  var date = normalizeDateOnlyValue_(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {return null;}
  var period = date.slice(0, 7);
  return isValidRentPeriod_(period) ? period : null;
}

/** Add calendar months to a YYYY-MM period without using fixed day counts. */
function addMonthsToPeriod_(period, delta) {
  if (!isValidRentPeriod_(period)) {return null;}
  var year = parseInt(period.slice(0, 4), 10);
  var month = parseInt(period.slice(5, 7), 10);
  var months = year * 12 + (month - 1) + delta;
  var nextYear = Math.floor(months / 12);
  var nextMonth = months % 12;
  if (nextMonth < 0) {
    nextMonth += 12;
    nextYear -= 1;
  }
  if (nextYear < 1900 || nextYear > 9999) {return null;}
  return String(nextYear) + '-' + pad2_(nextMonth + 1);
}

function nextRentPeriod_(period) {
  return addMonthsToPeriod_(period, 1);
}

function lastDayOfPeriod_(period) {
  if (!isValidRentPeriod_(period)) {return null;}
  var year = parseInt(period.slice(0, 4), 10);
  var month = parseInt(period.slice(5, 7), 10);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Build a due date inside the period, clamping an impossible due day. */
function dueDateForPeriod_(period, dueDay) {
  if (!isValidRentPeriod_(period)) {return null;}
  var day = parseInt(dueDay, 10);
  if (isNaN(day) || day < 1) {day = 1;}
  var lastDay = lastDayOfPeriod_(period);
  if (day > lastDay) {day = lastDay;}
  return period + '-' + pad2_(day);
}

function buildRentChargeUniqueKey_(leaseId, period) {
  return leaseId + '|' + period + '|RENT';
}

function leaseCoversRentPeriod_(lease, period) {
  if (!lease || !isValidRentPeriod_(period)) {return false;}
  var startPeriod = rentPeriodFromDate_(lease.start_date);
  var endPeriod = rentPeriodFromDate_(lease.end_date);
  if (!startPeriod || !endPeriod) {return false;}
  return period >= startPeriod && period <= endPeriod;
}

/** Parse a strictly positive integer amount of cents, or return null. */
function parsePositiveCents_(value) {
  var n;
  if (typeof value === 'number') {
    if (!isFinite(value) || Math.floor(value) !== value) {return null;}
    n = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    n = parseInt(value.trim(), 10);
  } else {
    return null;
  }
  if (!isFinite(n) || n <= 0 || n > LEDGER_MAX_AMOUNT_CENTS_) {return null;}
  return n;
}

function parseNonNegativeCents_(value) {
  if (value === '' || value === null || value === undefined) {return null;}
  var n;
  if (typeof value === 'number') {
    if (!isFinite(value) || Math.floor(value) !== value) {return null;}
    n = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    n = parseInt(value.trim(), 10);
  } else {
    return null;
  }
  if (!isFinite(n) || n < 0 || n > LEDGER_MAX_AMOUNT_CENTS_) {return null;}
  return n;
}

/**
 * The single authoritative per-lease late-fee amount in integer cents
 * (INC-10, revised D3). Missing, empty or malformed values default to 0 — "no
 * new late fee applies" — so a legacy row without the column never invents a
 * fee. This is the only configuration source for new fee determinations; it
 * must not fall back to `late_fee_policy_id`.
 */
function leaseLateFeeAmountCents_(lease) {
  var value = lease && lease.late_fee_cents;
  if (value === undefined || value === null || String(value).trim() === '') {return 0;}
  var cents = parseNonNegativeCents_(value);
  return cents === null ? 0 : cents;
}

/**
 * True when both rent amounts are recorded and the tenant's own contribution is
 * greater than zero but less than the contractual Total Rent — a partially
 * subsidized tenancy. A conventional lease has Tenant Rent equal to Total Rent;
 * a fully subsidized lease has Tenant Rent zero. Missing/unrecorded amounts are
 * not treated as partial; other checks handle them.
 */
function leaseIsPartiallySubsidized_(lease) {
  var total = parsePositiveCents_(lease && lease.rent_cents);
  var tenant = parseNonNegativeCents_(lease && lease.tenant_rent_cents);
  if (total === null || tenant === null) {return false;}
  return tenant > 0 && tenant < total;
}

/**
 * Sum the allocations that apply to one charge.
 * When excludePaymentId is supplied its allocations are ignored (used while
 * replacing a payment that is about to be reversed).
 */
function computeChargeAllocatedCents_(chargeId, allocations, payments, excludePaymentId) {
  var reversedPayments = {};
  for (var p = 0; p < (payments || []).length; p++) {
    if (payments[p].status === 'REVERSED') {
      reversedPayments[payments[p].payment_id] = true;
    }
  }

  var total = 0;
  for (var a = 0; a < (allocations || []).length; a++) {
    var allocation = allocations[a];
    if (allocation.charge_id !== chargeId) {continue;}
    if (allocation.status !== 'ACTIVE') {continue;}
    if (reversedPayments[allocation.payment_id]) {continue;}
    if (excludePaymentId && allocation.payment_id === excludePaymentId) {continue;}
    total += parseInt(allocation.amount_cents, 10) || 0;
  }
  return total;
}

/** Remaining capacity of a charge, never negative. */
function computeChargeRemainingCents_(charge, allocations, payments, excludePaymentId) {
  var amount = parseInt(charge.amount_cents, 10) || 0;
  var allocated = computeChargeAllocatedCents_(
    charge.charge_id, allocations, payments, excludePaymentId
  );
  return Math.max(0, amount - allocated);
}

/** Sum of ACTIVE allocations attached to one payment. */
function computePaymentAllocatedCents_(paymentId, allocations) {
  var total = 0;
  for (var a = 0; a < (allocations || []).length; a++) {
    if (allocations[a].payment_id !== paymentId) {continue;}
    if (allocations[a].status !== 'ACTIVE') {continue;}
    total += parseInt(allocations[a].amount_cents, 10) || 0;
  }
  return total;
}

/**
 * Validate an explicit allocation plan against a payment amount and the
 * current ledger. Returns normalized allocations and human-readable errors.
 */
function validateAllocationPlan_(allocations, amountCents, chargeMap, existingAllocations,
  payments, tenantId, excludePaymentId) {
  var errors = [];
  var normalized = [];
  var seenCharges = {};

  if (!allocations || !Array.isArray(allocations) || allocations.length === 0) {
    return { valid: false, errors: ['At least one charge allocation is required.'], allocations: [] };
  }

  var allocationTotal = 0;
  for (var i = 0; i < allocations.length; i++) {
    var item = allocations[i] || {};
    var chargeId = typeof item.charge_id === 'string' ? item.charge_id.trim() : '';
    var amount = parsePositiveCents_(item.amount_cents);

    if (!chargeId) {
      errors.push('Allocation ' + (i + 1) + ': charge_id is required.');
      continue;
    }
    if (seenCharges[chargeId]) {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' appears more than once.');
      continue;
    }
    seenCharges[chargeId] = true;

    if (amount === null) {
      errors.push('Allocation ' + (i + 1) + ': amount must be a positive integer number of cents.');
      continue;
    }

    var charge = chargeMap[chargeId];
    if (!charge) {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' does not exist.');
      continue;
    }
    if (charge.tenant_id !== tenantId) {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' belongs to another tenant.');
      continue;
    }
    if (charge.status !== 'POSTED') {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' is not POSTED.');
      continue;
    }
    if (NON_ALLOCATABLE_CATEGORIES_.indexOf(charge.category) !== -1) {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' is a credit adjustment and cannot receive money.');
      continue;
    }
    if (RENT_CHARGE_CATEGORIES_.indexOf(charge.category) === -1) {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' has an unsupported category.');
      continue;
    }

    var remaining = computeChargeRemainingCents_(
      charge, existingAllocations, payments, excludePaymentId
    );
    if (amount > remaining) {
      errors.push('Allocation ' + (i + 1) + ': charge ' + chargeId + ' has only ' +
        remaining + ' cents remaining.');
      continue;
    }

    allocationTotal += amount;
    normalized.push({ charge_id: chargeId, amount_cents: amount });
  }

  if (allocationTotal > amountCents) {
    errors.push('Allocation total ' + allocationTotal + ' exceeds payment amount ' + amountCents + '.');
  }

  return { valid: errors.length === 0, errors: errors, allocations: normalized, total_cents: allocationTotal };
}

/**
 * Unapplied credit per tenant from reconciled payments only. Unreconciled
 * money is reported separately and never treated as available credit.
 */
function computeUnappliedCreditsByTenant_(payments, allocations) {
  var credits = {};
  for (var p = 0; p < (payments || []).length; p++) {
    var payment = payments[p];
    if (payment.status !== 'RECONCILED') {continue;}
    var amount = parseInt(payment.amount_cents, 10) || 0;
    var allocated = computePaymentAllocatedCents_(payment.payment_id, allocations);
    var credit = amount - allocated;
    if (credit > 0) {
      credits[payment.tenant_id] = (credits[payment.tenant_id] || 0) + credit;
    }
  }
  return credits;
}

/** Unreconciled payment totals per tenant (money not yet trusted). */
function computeUnreconciledByTenant_(payments, allocations) {
  var result = {};
  for (var p = 0; p < (payments || []).length; p++) {
    var payment = payments[p];
    if (payment.status !== 'UNRECONCILED') {continue;}
    var amount = parseInt(payment.amount_cents, 10) || 0;
    var allocated = computePaymentAllocatedCents_(payment.payment_id, allocations);
    if (!result[payment.tenant_id]) {
      result[payment.tenant_id] = { amount_cents: 0, allocated_cents: 0, unapplied_cents: 0 };
    }
    result[payment.tenant_id].amount_cents += amount;
    result[payment.tenant_id].allocated_cents += allocated;
    result[payment.tenant_id].unapplied_cents += Math.max(0, amount - allocated);
  }
  return result;
}

/** Rent periods touched by a payment's allocations. */
function paymentRentPeriods_(paymentId, allocations, chargeMap) {
  var periods = {};
  var result = [];
  for (var a = 0; a < (allocations || []).length; a++) {
    var allocation = allocations[a];
    if (allocation.payment_id !== paymentId || allocation.status !== 'ACTIVE') {continue;}
    var charge = chargeMap[allocation.charge_id];
    if (charge && charge.rent_period && !periods[charge.rent_period]) {
      periods[charge.rent_period] = true;
      result.push(charge.rent_period);
    }
  }
  result.sort();
  return result;
}

// ---- Late-fee deadline and eligibility math (INC-04) ----
//
// Confirmed landlord policy (PRE-04): rent due the 1st, grace through the 5th
// at 11:59:59 PM America/New_York, late-fee eligibility begins the 6th. The
// grace deadline is inclusive: a reconciled payment whose received_date falls
// on or before the 5th counts as on time.

var LATE_FEE_GRACE_DAY_ = 5;
var LATE_FEE_ELIGIBILITY_DAY_ = 6;
var LATE_FEE_TIME_ZONE_ = 'America/New_York';

/** Inclusive grace deadline as a YYYY-MM-DD date inside the period. */
function lateFeeGraceDeadline_(period, graceDay) {
  if (!isValidRentPeriod_(period)) {return null;}
  var day = parseInt(graceDay, 10);
  if (isNaN(day) || day < 1) {day = LATE_FEE_GRACE_DAY_;}
  var lastDay = lastDayOfPeriod_(period);
  if (day > lastDay) {day = lastDay;}
  return period + '-' + pad2_(day);
}

/** First day late-fee eligibility begins for a period (the 6th by default). */
function lateFeeEligibilityDate_(period, eligibilityDay) {
  if (!isValidRentPeriod_(period)) {return null;}
  var day = parseInt(eligibilityDay, 10);
  if (isNaN(day) || day < 1) {day = LATE_FEE_ELIGIBILITY_DAY_;}
  var lastDay = lastDayOfPeriod_(period);
  if (day > lastDay) {day = lastDay;}
  return period + '-' + pad2_(day);
}

/** Stable duplicate-prevention key for a recurring late-fee charge. */
function buildLateFeeUniqueKey_(leaseId, period, policyId) {
  return leaseId + '|' + period + '|' + (policyId || '') + '|LATE_FEE';
}

/**
 * Resolve a fee policy's amount in integer cents for a given base.
 * FIXED policies carry the amount directly; PERCENT policies apply their rate
 * to the base and round half-up to integer cents (no binary float drift).
 */
function resolveLateFeeAmount_(policy, baseCents) {
  if (!policy) {return null;}
  var type = String(policy.type || '').toUpperCase();
  if (type === 'FIXED') {
    return parsePositiveCents_(policy.amount_or_rate);
  }
  if (type === 'PERCENT') {
    var rate = parseFloat(String(policy.amount_or_rate || '').trim());
    if (!isFinite(rate) || rate <= 0) {return null;}
    var base = parseInt(baseCents, 10);
    if (isNaN(base) || base < 0) {return null;}
    return Math.round(base * rate);
  }
  return null;
}

/**
 * Reconciled, allocated rent for one lease and one period whose effective
 * payment date is on or before the grace deadline. Only POSTED rent charges
 * belonging to the given lease and period, and RECONCILED payments with ACTIVE
 * allocations attached to those charges, count; received_date is the effective
 * date. Other leases, tenants, prior periods and unrelated charges are
 * excluded so a fully paid lease is never offset by someone else's balance.
 */
function computeReconciledRentPaidByDeadline_(charges, payments, allocations, leaseId, period, deadlineDate) {
  var chargeIds = {};
  for (var c = 0; c < (charges || []).length; c++) {
    var charge = charges[c];
    if (charge.category === 'RENT' && charge.status === 'POSTED' &&
        charge.lease_id === leaseId && charge.rent_period === period) {
      chargeIds[charge.charge_id] = true;
    }
  }
  var paymentMap = {};
  for (var p = 0; p < (payments || []).length; p++) {
    paymentMap[payments[p].payment_id] = payments[p];
  }
  var total = 0;
  for (var a = 0; a < (allocations || []).length; a++) {
    var allocation = allocations[a];
    if (!chargeIds[allocation.charge_id]) {continue;}
    if (allocation.status !== 'ACTIVE') {continue;}
    var payment = paymentMap[allocation.payment_id];
    if (!payment || payment.status !== 'RECONCILED') {continue;}
    var received = normalizeDateOnlyValue_(payment.received_date);
    if (received && received <= deadlineDate) {
      total += parseInt(allocation.amount_cents, 10) || 0;
    }
  }
  return total;
}

/** Total POSTED rent charged for one lease and period (the percentage-fee base). */
function computeRentChargedForPeriod_(charges, leaseId, period) {
  var rentCharged = 0;
  for (var c = 0; c < (charges || []).length; c++) {
    var charge = charges[c];
    if (charge.category === 'RENT' && charge.status === 'POSTED' &&
        charge.lease_id === leaseId && charge.rent_period === period) {
      rentCharged += parseInt(charge.amount_cents, 10) || 0;
    }
  }
  return rentCharged;
}

/**
 * Rent still unpaid for one lease as of the grace deadline. Never includes
 * prior-month balances, existing fees, or unrelated charges, and never mixes
 * other leases or tenants into the figure (confirmed PRE-04 rule).
 *
 * Contract: explicit (leaseId, rentPeriod, cutoff). Only RENT charges belonging
 * to that lease and period contribute to the base; only reconciled payment
 * allocations attached to those charges reduce it.
 */
function computeUnpaidRentAtDeadline_(charges, payments, allocations, leaseId, period, deadlineDate) {
  var rentCharged = computeRentChargedForPeriod_(charges, leaseId, period);
  var paid = computeReconciledRentPaidByDeadline_(
    charges, payments, allocations, leaseId, period, deadlineDate
  );
  return Math.max(0, rentCharged - paid);
}
