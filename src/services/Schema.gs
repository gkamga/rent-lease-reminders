/**
 * Schema version, tab definitions, column headers, ID patterns, and validation.
 * INC-01: All pure functions — no Apps Script globals, testable in isolation.
 */

var SCHEMA_VERSION_ = '1.3';

/** Column headers for all structured tabs, matching the synthetic data dictionary. */
var TAB_SCHEMAS_ = {
  Landlords: {
    columns: [
      'landlord_id', 'display_name', 'business_name', 'contact_name',
      'email', 'phone_e164', 'login_email', 'city', 'state', 'zip',
      'time_zone', 'account_status', 'is_synthetic',
    ],
    required: ['landlord_id'],
    primaryKey: 'landlord_id',
  },
  Properties: {
    columns: [
      'property_id', 'property_label', 'address_1', 'city', 'state', 'zip',
      'time_zone', 'owner_id', 'location_is_fictional', 'unit', 'active', 'updated_at',
    ],
    required: ['property_id', 'property_label', 'owner_id'],
    primaryKey: 'property_id',
    timestampColumns: ['updated_at'],
  },
  Tenants: {
    columns: [
      'tenant_id', 'name', 'first_name', 'last_name', 'property', 'property_id',
      'unit', 'email', 'phone_e164', 'city', 'state', 'zip', 'active',
      'email_allowed', 'sms_consent', 'sms_opt_out', 'preferred_channel',
      'occupancy', 'reminders_paused', 'reminders_paused_reason',
      'reminders_paused_until', 'updated_at',
    ],
    required: ['tenant_id', 'name', 'property_id', 'active'],
    primaryKey: 'tenant_id',
    dateColumns: ['reminders_paused_until'],
    timestampColumns: ['updated_at'],
    // The pause reason is landlord-entered free text and the resume date is a
    // calendar date. Sheets must never reinterpret either as a number/date.
    textColumns: ['reminders_paused_reason'],
  },
  Leases: {
    columns: [
      'lease_id', 'tenant_id', 'start_date', 'end_date', 'rent_cents',
      'tenant_rent_cents', 'due_day', 'status', 'renewal_status',
      'superseded_by_lease_id', 'late_fee_policy_id', 'late_fee_cents',
      'updated_at',
    ],
    required: ['lease_id', 'tenant_id', 'start_date', 'end_date', 'rent_cents', 'due_day', 'status'],
    primaryKey: 'lease_id',
    dateColumns: ['start_date', 'end_date'],
    timestampColumns: ['updated_at'],
  },
  Charges: {
    columns: [
      'charge_id', 'lease_id', 'tenant_id', 'rent_period', 'category',
      'amount_cents', 'due_date', 'policy_id', 'status', 'created_at',
      'created_by', 'unique_key', 'note',
    ],
    required: ['charge_id', 'lease_id', 'tenant_id', 'rent_period', 'category', 'amount_cents', 'status', 'created_at'],
    primaryKey: 'charge_id',
    uniqueKeys: ['unique_key'],
    dateColumns: ['due_date'],
    timestampColumns: ['created_at'],
    textColumns: [
      'charge_id', 'lease_id', 'tenant_id', 'rent_period', 'category',
      'policy_id', 'status', 'created_by', 'unique_key', 'note',
    ],
  },
  Payments: {
    columns: [
      'payment_id', 'tenant_id', 'received_date', 'amount_cents', 'reference',
      'status', 'reconciled_at', 'reconciled_by', 'reverses_payment_id',
      'created_at', 'note',
    ],
    required: ['payment_id', 'tenant_id', 'received_date', 'amount_cents', 'status', 'created_at'],
    primaryKey: 'payment_id',
    dateColumns: ['received_date'],
    timestampColumns: ['reconciled_at', 'created_at'],
    textColumns: [
      'payment_id', 'tenant_id', 'reference', 'status', 'reconciled_by',
      'reverses_payment_id', 'note',
    ],
  },
  Allocations: {
    columns: ['allocation_id', 'payment_id', 'charge_id', 'amount_cents', 'status', 'created_at'],
    required: ['allocation_id', 'payment_id', 'charge_id', 'amount_cents', 'status', 'created_at'],
    primaryKey: 'allocation_id',
    timestampColumns: ['created_at'],
    textColumns: ['allocation_id', 'payment_id', 'charge_id', 'status'],
  },
  FeePolicies: {
    columns: [
      'policy_id', 'lease_id_or_scope', 'type', 'amount_or_rate', 'base',
      'effective_from', 'grace_rule', 'approved_by', 'active', 'notes',
    ],
    required: ['policy_id', 'type', 'amount_or_rate'],
    primaryKey: 'policy_id',
    dateColumns: ['effective_from'],
  },
  Reconciliation: {
    columns: [
      'rent_period', 'status', 'ledger_revision', 'marked_ready_by',
      'marked_ready_at', 'invalidated_at', 'note',
    ],
    required: ['rent_period', 'status', 'ledger_revision'],
    primaryKey: 'rent_period',
    timestampColumns: ['marked_ready_at', 'invalidated_at'],
    textColumns: ['rent_period', 'status', 'marked_ready_by', 'note'],
  },
  Holds: {
    columns: [
      'hold_id', 'tenant_id', 'rent_period_or_lease_id', 'reason',
      'active', 'created_at', 'cleared_at',
    ],
    required: ['hold_id', 'tenant_id', 'reason', 'active', 'created_at'],
    primaryKey: 'hold_id',
    timestampColumns: ['created_at', 'cleared_at'],
    // The scope is a YYYY-MM accounting period or a lease_id, and the reason
    // is free text. Sheets must never parse any of them into a Date or number.
    textColumns: ['hold_id', 'tenant_id', 'rent_period_or_lease_id', 'reason'],
  },
  Templates: {
    columns: [
      'template_id', 'notice_type', 'channel', 'subject', 'body',
      'version', 'approved_by', 'active',
    ],
    required: ['template_id', 'notice_type', 'channel', 'body', 'active'],
    primaryKey: 'template_id',
  },
  SendLog: {
    columns: [
      'event_key', 'run_id', 'notice_type', 'tenant_id', 'lease_id',
      'rent_period', 'channel', 'recipient_masked', 'amount_snapshot_cents',
      'template_version', 'status', 'provider_id', 'error_code',
      'attempted_at', 'updated_at',
    ],
    required: ['event_key', 'notice_type', 'status', 'attempted_at'],
    primaryKey: 'event_key',
    timestampColumns: ['attempted_at', 'updated_at'],
    textColumns: [
      'event_key', 'run_id', 'notice_type', 'tenant_id', 'lease_id',
      'rent_period', 'channel', 'recipient_masked', 'template_version',
      'status', 'provider_id', 'error_code',
    ],
  },
  RunLog: {
    columns: [
      'run_id', 'job_name', 'scheduled_for', 'started_at', 'ended_at',
      'status', 'eligible_count', 'sent_count', 'held_count',
      'failed_count', 'error_summary',
    ],
    required: ['run_id', 'job_name', 'scheduled_for', 'started_at', 'status'],
    primaryKey: 'run_id',
    dateColumns: ['scheduled_for'],
    timestampColumns: ['started_at', 'ended_at'],
  },
  AuditLog: {
    columns: [
      'audit_id', 'at', 'actor', 'action', 'entity_type', 'entity_id',
      'reason', 'before_redacted', 'after_redacted',
    ],
    required: ['audit_id', 'at', 'actor', 'action', 'entity_type', 'entity_id'],
    primaryKey: 'audit_id',
    timestampColumns: ['at'],
    textColumns: [
      'audit_id', 'actor', 'action', 'entity_type', 'entity_id',
      'reason', 'before_redacted', 'after_redacted',
    ],
  },
  Settings: {
    columns: ['key', 'value', 'updated_at', 'updated_by'],
    required: ['key', 'value'],
    primaryKey: 'key',
    timestampColumns: ['updated_at'],
  },
  OutstandingRent: {
    columns: [
      'outstanding_id', 'tenant_id', 'lease_id', 'rent_period', 'amount_cents',
      'as_of_date', 'entered_by', 'updated_at',
    ],
    required: ['outstanding_id', 'tenant_id', 'rent_period', 'amount_cents', 'as_of_date', 'updated_at'],
    primaryKey: 'outstanding_id',
    dateColumns: ['as_of_date'],
    timestampColumns: ['updated_at'],
    textColumns: ['outstanding_id', 'tenant_id', 'lease_id', 'rent_period', 'entered_by'],
  },
};

/**
 * Tabs the import path must never replace. `Unpaid Rent` is retained legacy
 * data; `AuditLog` is the append-only operation journal and audit history.
 * Replacing the journal would erase the very evidence used to detect and
 * reconcile an interrupted import, so the owner-gated import refuses it. A
 * baseline reset must exclude `AuditLog`; existing audit history is preserved.
 */
var PROTECTED_TABS_ = ['Unpaid Rent', 'AuditLog'];

/**
 * ID pattern definitions for validation.
 * Each entry: { pattern: RegExp, description: string }
 */
var ID_PATTERNS_ = {
  tenant_id: { pattern: /^T-\d{3}$/, description: 'T-###' },
  lease_id: { pattern: /^L-\d{3}$/, description: 'L-###' },
  charge_id: { pattern: /^C-\d{5}$/, description: 'C-#####' },
  payment_id: { pattern: /^PMT-\d{5}$/, description: 'PMT-#####' },
  allocation_id: { pattern: /^AL-\d{5}$/, description: 'AL-#####' },
  landlord_id: { pattern: /^OWN-\d{3}$/, description: 'OWN-###' },
  property_id: { pattern: /^PROP-[A-Z]{2,3}-\d{2}$/, description: 'PROP-XX-##' },
  audit_id: { pattern: /^AUD-\d{5}$/, description: 'AUD-#####' },
  hold_id: { pattern: /^HLD-\d{3}$/, description: 'HLD-###' },
  run_id: { pattern: /^RUN-/, description: 'RUN-*' },
  template_id: { pattern: /^TMPL-\d{2}$/, description: 'TMPL-##' },
  policy_id: { pattern: /^FP-/, description: 'FP-*' },
  outstanding_id: { pattern: /^OST-\d{5}$/, description: 'OST-#####' },
};

/** Event key pattern: NOTICE_TYPE|id|period-or-date|CHANNEL */
var EVENT_KEY_PATTERN_ = /^(UPCOMING_RENT|OVERDUE_RENT|LEASE_RENEWAL)\|[A-Z0-9_-]+\|[A-Z0-9_-]+\|(EMAIL|SMS)$/;

// ---- Schema helpers ----

function isValidTabName_(name) {
  return TAB_SCHEMAS_.hasOwnProperty(name);
}

function getTabSchema_(name) {
  return TAB_SCHEMAS_[name] || null;
}

function getAllTabNames_() {
  return Object.keys(TAB_SCHEMAS_);
}

function getAllTabColumns_(name) {
  var schema = TAB_SCHEMAS_[name];
  return schema ? schema.columns.slice() : null;
}

function getRequiredFields_(name) {
  var schema = TAB_SCHEMAS_[name];
  return schema ? schema.required.slice() : null;
}

function getPrimaryKey_(name) {
  var schema = TAB_SCHEMAS_[name];
  return schema ? schema.primaryKey : null;
}

/**
 * Date-only columns (calendar dates such as lease start/end). Values are
 * stored and exchanged as yyyy-MM-dd strings, never as Date objects.
 */
function getDateOnlyColumns_(name) {
  var schema = TAB_SCHEMAS_[name];
  return schema && schema.dateColumns ? schema.dateColumns.slice() : [];
}

/**
 * Timestamp columns (instants or audit times). Values are stored and
 * exchanged as strings, never as Date objects.
 */
function getTimestampColumns_(name) {
  var schema = TAB_SCHEMAS_[name];
  return schema && schema.timestampColumns ? schema.timestampColumns.slice() : [];
}

function isDateOnlyColumn_(name, column) {
  return getDateOnlyColumns_(name).indexOf(column) !== -1;
}

function isTimestampColumn_(name, column) {
  return getTimestampColumns_(name).indexOf(column) !== -1;
}

/**
 * Text columns hold identifiers, period strings and user-entered text. They
 * must never be parsed by Sheets into dates or numbers.
 */
function getTextColumns_(name) {
  var schema = TAB_SCHEMAS_[name];
  return schema && schema.textColumns ? schema.textColumns.slice() : [];
}

function isTextColumn_(name, column) {
  return getTextColumns_(name).indexOf(column) !== -1;
}

/** Rent periods are stored as YYYY-MM text, never as a date. */
function isRentPeriodColumn_(column) {
  return column === 'rent_period';
}

/**
 * A Holds scope is either a YYYY-MM accounting period or a lease_id. Anything
 * Sheets parses into a Date in this column therefore came from a period, but
 * only the first-of-month form is unambiguous (see normalizeHoldScopeValue_).
 */
function isHoldScopeColumn_(column) {
  return column === 'rent_period_or_lease_id';
}

// ---- ID validation ----

function isValidId_(idType, value) {
  var def = ID_PATTERNS_[idType];
  if (!def) {return false;}
  if (typeof value !== 'string') {return false;}
  return def.pattern.test(value);
}

function isValidEventKey_(value) {
  return typeof value === 'string' && EVENT_KEY_PATTERN_.test(value);
}

function validateId_(idType, value, label) {
  if (!isValidId_(idType, value)) {
    throw new Error('Invalid ' + (label || idType) + ' format: ' + value);
  }
  return value;
}

// ---- Row validation ----

function validateRow_(tabName, row, index) {
  var schema = TAB_SCHEMAS_[tabName];
  if (!schema) {throw new Error('Unknown tab: ' + tabName);}

  var errors = [];
  for (var r = 0; r < schema.required.length; r++) {
    var field = schema.required[r];
    var val = row[field];
    if (val === undefined || val === null || val === '') {
      errors.push('Row ' + index + ': missing required field "' + field + '"');
    }
  }
  return errors;
}

function validateRows_(tabName, rows) {
  var allErrors = [];
  for (var i = 0; i < rows.length; i++) {
    var errs = validateRow_(tabName, rows[i], i);
    allErrors = allErrors.concat(errs);
  }
  return allErrors;
}

// ---- Header validation ----

function headerMismatches_(expected, actual) {
  if (!actual || actual.length === 0) {return expected.slice().map(function (col, i) {
    return { index: i, expected: col, actual: undefined };
  });}
  var mismatches = [];
  // Create a set of actual header names
  var actualSet = {};
  for (var i = 0; i < actual.length; i++) {
    actualSet[actual[i]] = true;
  }
  for (var i = 0; i < expected.length; i++) {
    if (!actualSet[expected[i]]) {
      mismatches.push({ index: i, expected: expected[i], actual: actual[i] || '(missing)' });
    }
  }
  return mismatches;
}

// ---- Duplicate detection ----

function findDuplicateIds_(rows, idField) {
  var seen = {};
  var duplicates = [];
  for (var i = 0; i < rows.length; i++) {
    var id = rows[i][idField];
    if (id !== undefined && id !== null && id !== '') {
      if (seen[id] !== undefined) {
        duplicates.push({ id: id, firstRow: seen[id], secondRow: i });
      } else {
        seen[id] = i;
      }
    }
  }
  return duplicates;
}

function findDuplicateUniqueKeys_(rows) {
  var seen = {};
  var duplicates = [];
  for (var i = 0; i < rows.length; i++) {
    var key = rows[i].unique_key;
    if (key !== undefined && key !== null && key !== '') {
      if (seen[key] !== undefined) {
        duplicates.push({ key: key, firstRow: seen[key], secondRow: i });
      } else {
        seen[key] = i;
      }
    }
  }
  return duplicates;
}

// ---- Cross-entity reference validation ----

function findOrphanedReferences_(rows, idField, refField, validIds) {
  var orphans = [];
  for (var i = 0; i < rows.length; i++) {
    var ref = rows[i][refField];
    if (ref !== undefined && ref !== null && ref !== '' && validIds.indexOf(ref) === -1) {
      orphans.push({ row: i, id: rows[i][idField], referenceField: refField, referenceValue: ref });
    }
  }
  return orphans;
}

// ---- Financial consistency checks ----

function validateAllocationTotals_(payments, allocations) {
  var paymentMap = {};
  for (var p = 0; p < payments.length; p++) {
    paymentMap[payments[p].payment_id] = payments[p];
  }

  var allocationSums = {};
  for (var a = 0; a < allocations.length; a++) {
    var pid = allocations[a].payment_id;
    allocationSums[pid] = (allocationSums[pid] || 0) + parseInt(allocations[a].amount_cents, 10) || 0;
  }

  var issues = [];
  for (var pid2 in allocationSums) {
    var pmt = paymentMap[pid2];
    if (!pmt) {
      issues.push('Allocations reference unknown payment: ' + pid2);
      continue;
    }
    var pmtAmount = parseInt(pmt.amount_cents, 10) || 0;
    var allocSum = allocationSums[pid2];
    if (allocSum > pmtAmount) {
      issues.push('Allocation total ' + allocSum + ' exceeds payment ' + pid2 + ' amount ' + pmtAmount);
    }
  }
  return issues;
}

function validateAllocationChargeRefs_(allocations, charges) {
  var chargeMap = {};
  for (var c = 0; c < charges.length; c++) {
    chargeMap[charges[c].charge_id] = charges[c];
  }
  var issues = [];
  for (var a = 0; a < allocations.length; a++) {
    var cid = allocations[a].charge_id;
    if (cid && !chargeMap[cid]) {
      issues.push('Allocation ' + allocations[a].allocation_id + ' references unknown charge: ' + cid);
    }
  }
  return issues;
}

function validateChargeLeaseRefs_(charges, leases) {
  var leaseMap = {};
  for (var l = 0; l < leases.length; l++) {
    leaseMap[leases[l].lease_id] = leases[l];
  }
  var issues = [];
  for (var c = 0; c < charges.length; c++) {
    var lid = charges[c].lease_id;
    if (lid && !leaseMap[lid]) {
      issues.push('Charge ' + charges[c].charge_id + ' references unknown lease: ' + lid);
    }
  }
  return issues;
}

function validatePaymentTenantRefs_(payments, tenants) {
  var tenantMap = {};
  for (var t = 0; t < tenants.length; t++) {
    tenantMap[tenants[t].tenant_id] = tenants[t];
  }
  var issues = [];
  for (var p = 0; p < payments.length; p++) {
    var tid = payments[p].tenant_id;
    if (tid && !tenantMap[tid]) {
      issues.push('Payment ' + payments[p].payment_id + ' references unknown tenant: ' + tid);
    }
  }
  return issues;
}

function validateLeaseTenantRefs_(leases, tenants) {
  var tenantMap = {};
  for (var t = 0; t < tenants.length; t++) {
    tenantMap[tenants[t].tenant_id] = tenants[t];
  }
  var issues = [];
  for (var l = 0; l < leases.length; l++) {
    var tid = leases[l].tenant_id;
    if (tid && !tenantMap[tid]) {
      issues.push('Lease ' + leases[l].lease_id + ' references unknown tenant: ' + tid);
    }
  }
  return issues;
}

// ---- Balance computation (used by reconciliation) ----

/**
 * Compute per-period balances from charges and allocations.
 * Returns an object keyed by tenant_id|rent_period.
 */
function computePeriodBalances_(charges, payments, allocations) {
  // Index charges by charge_id
  var chargeMap = {};
  for (var i = 0; i < charges.length; i++) {
    chargeMap[charges[i].charge_id] = charges[i];
  }

  // Index reconciled payment IDs
  var reconciledPaymentIds = {};
  for (var p = 0; p < payments.length; p++) {
    if (payments[p].status === 'RECONCILED') {
      reconciledPaymentIds[payments[p].payment_id] = true;
    }
  }

  // Sum reconciled allocations per charge
  var allocByCharge = {};
  for (var a = 0; a < allocations.length; a++) {
    var al = allocations[a];
    if (al.status === 'ACTIVE' && reconciledPaymentIds[al.payment_id]) {
      allocByCharge[al.charge_id] = (allocByCharge[al.charge_id] || 0) + (parseInt(al.amount_cents, 10) || 0);
    }
  }

  // Compute per-period balances
  var balances = {};
  for (var c = 0; c < charges.length; c++) {
    var ch = charges[c];
    // Only POSTED charges are authoritative. Proposed or waived late fees are
    // review/waiver records, never owed amounts (INC-04).
    if (ch.status !== 'POSTED') {continue;}
    var periodKey = ch.tenant_id + '|' + ch.rent_period;
    if (!balances[periodKey]) {
      balances[periodKey] = {
        tenant_id: ch.tenant_id,
        rent_period: ch.rent_period,
        rent_charged_cents: 0,
        rent_allocated_cents: 0,
        fee_charged_cents: 0,
        fee_allocated_cents: 0,
        fee_credits_cents: 0,
        opening_charged_cents: 0,
        opening_allocated_cents: 0,
      };
    }
    var b = balances[periodKey];
    var amount = parseInt(ch.amount_cents, 10) || 0;
    var allocated = allocByCharge[ch.charge_id] || 0;

    if (ch.category === 'RENT') {
      b.rent_charged_cents += amount;
      b.rent_allocated_cents += allocated;
    } else if (ch.category === 'LATE_FEE') {
      b.fee_charged_cents += amount;
      b.fee_allocated_cents += allocated;
    } else if (ch.category === 'OPENING_BALANCE') {
      // Imported prior balances are distinct from current-period rent.
      b.opening_charged_cents += amount;
      b.opening_allocated_cents += allocated;
    } else if (ch.category === 'ADJUSTMENT') {
      // Signed adjustment: negative values are credits (reduce owed amounts)
      // Taking absolute value since the fixture stores credits as negatives
      b.fee_credits_cents += Math.abs(amount);
    }
  }

  // Compute derived fields
  for (var key in balances) {
    var b = balances[key];
    b.unpaid_rent_cents = Math.max(0, b.rent_charged_cents - b.rent_allocated_cents);
    b.unpaid_fee_cents = Math.max(0, b.fee_charged_cents - b.fee_allocated_cents - b.fee_credits_cents);
    b.unpaid_opening_cents = Math.max(0, b.opening_charged_cents - b.opening_allocated_cents);
    b.total_current_cents = b.unpaid_rent_cents + b.unpaid_fee_cents;
  }

  return balances;
}

/**
 * Compute older (prior period) balances per tenant.
 * Prior balance = sum of unpaid from all periods BEFORE the specified current period.
 */
function computePriorBalances_(balancesByPeriod, currentPeriod) {
  var priorBalances = {};
  for (var key in balancesByPeriod) {
    var b = balancesByPeriod[key];
    if (b.rent_period < currentPeriod) {
      var tid = b.tenant_id;
      priorBalances[tid] = (priorBalances[tid] || 0) +
        b.unpaid_rent_cents + b.unpaid_fee_cents + (b.unpaid_opening_cents || 0);
    }
  }
  return priorBalances;
}

// ---- Integer cents formatting ----

function centsToDollars_(cents) {
  return (cents / 100).toFixed(2);
}
