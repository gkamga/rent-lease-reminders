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
