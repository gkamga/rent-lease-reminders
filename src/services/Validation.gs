/**
 * Validation helpers for tenant and lease data (INC-02).
 * Pure functions — testable in isolation, no Apps Script globals.
 */

/**
 * E.164 phone validation.
 * Accepts optional leading + and exactly 10-15 digits after country code.
 */
function isValidE164_(phone) {
  if (!phone || typeof phone !== 'string') {return false;}
  return /^\+[1-9]\d{6,14}$/.test(phone.trim());
}

/**
 * Basic email validation.
 * Accepts standard email format with optional display-name prefix.
 */
function isValidEmail_(email) {
  if (!email || typeof email !== 'string') {return false;}
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/**
 * Validate that start date is before end date.
 * @param {string} start ISO date YYYY-MM-DD
 * @param {string} end ISO date YYYY-MM-DD
 * @returns {boolean}
 */
function isValidDateRange_(start, end) {
  if (!start || !end) {return false;}
  // Compare calendar dates directly; parsing as Date would let the host
  // timezone shift midnight to the previous/next day on some runtimes.
  var s = parseDateOnlyToUtcMs_(start);
  var e = parseDateOnlyToUtcMs_(end);
  if (s === null || e === null) {return false;}
  return s < e;
}

/**
 * Validate a date is YYYY-MM-DD (or a real Date object) and represents a
 * real calendar date.
 */
function isValidDate_(dateStr) {
  if (isDateObject_(dateStr)) {return !isNaN(dateStr.getTime());}
  if (!dateStr || typeof dateStr !== 'string') {return false;}
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {return false;}
  return parseDateOnlyToUtcMs_(dateStr) !== null;
}

/**
 * Validate due_day is 1-31.
 */
function isValidDueDay_(day) {
  var n = parseInt(day, 10);
  return !isNaN(n) && n >= 1 && n <= 31;
}

/**
 * Validate positive integer cents (non-negative, non-NaN, integer).
 * Accepts string or number.
 */
function isValidCents_(value) {
  if (value === '' || value === null || value === undefined) {return false;}
  var n = parseInt(value, 10);
  if (isNaN(n)) {return false;}
  return n >= 0 && String(n) === String(parseInt(value, 10));
}

/**
 * Validate boolean-like field (accepts True/False strings, booleans, and 0/1).
 */
function isValidBool_(value) {
  if (typeof value === 'boolean') {return true;}
  if (typeof value === 'string') {return ['true', 'false', 'True', 'False'].indexOf(value) !== -1;}
  return false;
}

/**
 * Validate a renewal_status value.
 */
function isValidRenewalStatus_(status) {
  if (!status || typeof status !== 'string') {return false;}
  var valid = ['PENDING', 'INTERESTED', 'RENEWED', 'DECLINED', 'SIGNED', 'NOT_APPLICABLE', ''];
  return valid.indexOf(status) !== -1;
}

/**
 * Validate a lease status value.
 */
function isValidLeaseStatus_(status) {
  if (!status || typeof status !== 'string') {return false;}
  var valid = ['ACTIVE', 'EXPIRED', 'FUTURE'];
  return valid.indexOf(status) !== -1;
}

/**
 * Validate a preferred_channel value.
 */
function isValidChannel_(channel) {
  var valid = ['EMAIL', 'SMS', 'BOTH', ''];
  return valid.indexOf(channel) !== -1;
}

/**
 * Normalize a unit occupancy value to 'OCCUPIED', 'VACANT' or '' (unset).
 * Occupancy is unit-level (Simplified MVP 1.1): vacant units are excluded from
 * rent reminders and counted on the dashboard.
 */
function normalizeOccupancy_(value) {
  var occ = String(value === undefined || value === null ? '' : value).trim().toUpperCase();
  if (occ === 'OCCUPIED') {return 'OCCUPIED';}
  if (occ === 'VACANT') {return 'VACANT';}
  return '';
}

/** True when a tenant's unit is marked Vacant. */
function tenantIsVacant_(tenant) {
  return normalizeOccupancy_(tenant && tenant.occupancy) === 'VACANT';
}

/** True when the supplied value is a valid occupancy value. */
function isValidOccupancy_(value) {
  return normalizeOccupancy_(value) !== '';
}

/**
 * Check required fields are present and non-empty.
 * @param {Object} data - The data object
 * @param {string[]} required - Array of field names
 * @param {string} label - Label for error messages
 * @returns {string[]} Array of error messages, empty if valid
 */
function checkRequiredFields_(data, required, label) {
  var errors = [];
  for (var i = 0; i < required.length; i++) {
    var field = required[i];
    var val = data[field];
    if (val === undefined || val === null || val === '') {
      errors.push((label || 'Record') + ': ' + field + ' is required.');
    }
  }
  return errors;
}

/**
 * Validate complete tenant data before save.
 * @param {Object} data - Tenant data object
 * @param {Object[]} existingTenants - All current tenants (for duplicate check)
 * @returns {Object} { valid: boolean, errors: string[], warnings: string[] }
 */
function validateTenantData_(data, existingTenants) {
  var errors = [];
  var warnings = [];

  // Required fields
  var requiredErrors = checkRequiredFields_(data, ['name', 'property_id', 'active'], 'Tenant');
  errors = errors.concat(requiredErrors);

  // Name
  if (!data.name || data.name.trim().length === 0) {
    errors.push('Tenant: name is required.');
  }

  // ID format if provided (for updates)
  if (data.tenant_id && !isValidId_('tenant_id', data.tenant_id)) {
    errors.push('Tenant: invalid tenant_id format.');
  }

  // Email validation (optional field but validate if provided)
  if (data.email && data.email.trim() !== '' && !isValidEmail_(data.email)) {
    errors.push('Tenant: invalid email format.');
  }

  // Phone validation (optional field but validate if provided)
  if (data.phone_e164 && data.phone_e164.trim() !== '') {
    if (!isValidE164_(data.phone_e164)) {
      errors.push('Tenant: phone must be in E.164 format (e.g. +14785550101).');
    }
  }

  // Active field
  if (data.active !== undefined && data.active !== null) {
    var activeVal = data.active;
    if (typeof activeVal === 'string') {
      if (activeVal !== 'true' && activeVal !== 'false' && activeVal !== 'True' && activeVal !== 'False') {
        errors.push('Tenant: active must be true or false.');
      }
    } else if (typeof activeVal !== 'boolean') {
      errors.push('Tenant: active must be true or false.');
    }
  }

  // Preference channel validation
  if (data.preferred_channel && data.preferred_channel !== '') {
    if (!isValidChannel_(data.preferred_channel)) {
      errors.push('Tenant: invalid preferred_channel (must be EMAIL, SMS, BOTH, or blank).');
    }
  }

  // Occupancy validation (Simplified MVP 1.1). Unset is allowed and defaults to
  // OCCUPIED; an explicitly invalid value is rejected rather than guessed.
  if (data.occupancy !== undefined && data.occupancy !== null && data.occupancy !== '') {
    if (!isValidOccupancy_(data.occupancy)) {
      errors.push('Tenant: invalid occupancy (must be OCCUPIED or VACANT).');
    }
  }

  // Duplicate tenant detection (same property + unit)
  if (data.tenant_id !== undefined && existingTenants) {
    var dups = findDuplicateTenantsByUnit_(existingTenants, data.property_id, data.unit, data.tenant_id);
    if (dups.length > 0) {
      warnings.push('Tenant: Another tenant already exists at this property/unit (' + dups[0].name + ', ' + dups[0].tenant_id + ').');
    }
  }

  return { valid: errors.length === 0, errors: errors, warnings: warnings };
}

/**
 * Validate complete lease data before save.
 * @param {Object} data - Lease data object
 * @param {Object[]} existingLeases - All current leases (for conflict check)
 * @param {Object[]} existingTenants - All current tenants (for ref check)
 * @returns {Object} { valid: boolean, errors: string[], warnings: string[] }
 */
function validateLeaseData_(data, existingLeases, existingTenants) {
  var errors = [];
  var warnings = [];
  var leaseId = data.lease_id || null;

  // Required fields
  var requiredErrors = checkRequiredFields_(data,
    ['tenant_id', 'start_date', 'end_date', 'rent_cents', 'tenant_rent_cents',
      'due_day', 'status', 'late_fee_cents'], 'Lease'
  );
  errors = errors.concat(requiredErrors);

  // ID format if provided
  if (data.lease_id && !isValidId_('lease_id', data.lease_id)) {
    errors.push('Lease: invalid lease_id format.');
  }

  // Tenant reference
  if (data.tenant_id && existingTenants) {
    var tenantExists = false;
    for (var i = 0; i < existingTenants.length; i++) {
      if (existingTenants[i].tenant_id === data.tenant_id) {
        tenantExists = true;
        break;
      }
    }
    if (!tenantExists) {
      errors.push('Lease: referenced tenant ' + data.tenant_id + ' does not exist.');
    }
  }

  // Date range validation
  if (data.start_date && data.end_date) {
    if (!isValidDate_(data.start_date)) {
      errors.push('Lease: start_date must be YYYY-MM-DD format.');
    }
    if (!isValidDate_(data.end_date)) {
      errors.push('Lease: end_date must be YYYY-MM-DD format.');
    }
    if (isValidDate_(data.start_date) && isValidDate_(data.end_date)) {
      if (!isValidDateRange_(data.start_date, data.end_date)) {
        errors.push('Lease: start_date must be before end_date.');
      }
    }
  }

  // Total Rent (rent_cents) — required, positive integer cents within the
  // ledger ceiling.
  var totalRentCents = null;
  if (data.rent_cents !== undefined && data.rent_cents !== null && data.rent_cents !== '') {
    totalRentCents = parsePositiveCents_(data.rent_cents);
    if (totalRentCents === null) {
      errors.push('Lease: rent_cents (Total Rent) must be a positive integer (in cents).');
    }
  }

  // Tenant Rent (tenant_rent_cents) — required, non-negative, and never more
  // than Total Rent. A conventional tenant may equal Total Rent; a fully
  // subsidized tenant may be zero.
  var tenantRentCents = null;
  if (data.tenant_rent_cents !== undefined && data.tenant_rent_cents !== null &&
      data.tenant_rent_cents !== '') {
    tenantRentCents = parseNonNegativeCents_(data.tenant_rent_cents);
    if (tenantRentCents === null) {
      errors.push('Lease: tenant_rent_cents (Tenant Rent) must be a non-negative integer (in cents).');
    } else if (totalRentCents !== null && tenantRentCents > totalRentCents) {
      errors.push('Lease: Tenant Rent cannot exceed Total Rent.');
    }
  }

  // Late Fee Amount (late_fee_cents) — required, non-negative, within the
  // ledger ceiling. Zero means no new late fee applies; there is no empty or
  // percentage configuration.
  if (data.late_fee_cents !== undefined && data.late_fee_cents !== null &&
      data.late_fee_cents !== '') {
    if (parseNonNegativeCents_(data.late_fee_cents) === null) {
      errors.push('Lease: late_fee_cents (Late Fee Amount) must be a non-negative integer (in cents).');
    }
  }

  // Due day
  if (data.due_day !== undefined && data.due_day !== null && data.due_day !== '') {
    if (!isValidDueDay_(data.due_day)) {
      errors.push('Lease: due_day must be 1-31.');
    }
  }

  // Status validation
  if (data.status && !isValidLeaseStatus_(data.status)) {
    errors.push('Lease: status must be ACTIVE, EXPIRED, or FUTURE.');
  }

  // Renewal status validation
  if (data.renewal_status && data.renewal_status !== '' && !isValidRenewalStatus_(data.renewal_status)) {
    errors.push('Lease: invalid renewal_status.');
  }

  // Overlapping lease detection
  if (data.tenant_id && data.start_date && data.end_date && existingLeases) {
    var conflicts = findConflictingLeases_(existingLeases, data.tenant_id, data.start_date, data.end_date, leaseId);
    if (conflicts.length > 0) {
      warnings.push('Lease: overlaps with existing lease ' + conflicts[0].lease_id +
        ' (' + conflicts[0].start_date + ' to ' + conflicts[0].end_date + ').');
    }
  }

  return { valid: errors.length === 0, errors: errors, warnings: warnings };
}

/**
 * Find tenants with the same property_id and unit (potential duplicates).
 * @param {Object[]} tenants - Array of tenant objects
 * @param {string} propertyId - Property ID to match
 * @param {string} unit - Unit to match
 * @param {string} excludeId - Tenant ID to exclude from check (for edits)
 * @returns {Object[]} Array of matching tenants
 */
function findDuplicateTenantsByUnit_(tenants, propertyId, unit, excludeId) {
  if (!propertyId || !unit) {return [];}
  var matches = [];
  for (var i = 0; i < tenants.length; i++) {
    if (tenants[i].property_id === propertyId &&
        tenants[i].unit === unit &&
        tenants[i].tenant_id !== excludeId) {
      matches.push(tenants[i]);
    }
  }
  return matches;
}

/**
 * Find leases that overlap with given date range for a tenant.
 * @param {Object[]} leases - Array of lease objects
 * @param {string} tenantId - Tenant ID
 * @param {string} startDate - Start date (YYYY-MM-DD)
 * @param {string} endDate - End date (YYYY-MM-DD)
 * @param {string} excludeLeaseId - Lease ID to exclude (for edits)
 * @returns {Object[]} Array of conflicting leases
 */
function findConflictingLeases_(leases, tenantId, startDate, endDate, excludeLeaseId) {
  if (!tenantId || !startDate || !endDate) {return [];}
  var conflicts = [];
  var newStart = parseDateOnlyToUtcMs_(startDate);
  var newEnd = parseDateOnlyToUtcMs_(endDate);
  if (newStart === null || newEnd === null) {return [];}

  for (var i = 0; i < leases.length; i++) {
    var l = leases[i];
    if (l.tenant_id !== tenantId) {continue;}
    if (excludeLeaseId && l.lease_id === excludeLeaseId) {continue;}
    if (l.status === 'EXPIRED') {continue;} // expired leases don't conflict

    var existingStart = parseDateOnlyToUtcMs_(l.start_date);
    var existingEnd = parseDateOnlyToUtcMs_(l.end_date);
    if (existingStart === null || existingEnd === null) {continue;}

    // Check overlap: two ranges overlap if one starts before the other ends
    if (newStart <= existingEnd && newEnd >= existingStart) {
      conflicts.push(l);
    }
  }
  return conflicts;
}

/**
 * Validate one supersession link (lease -> successor).
 *
 * A successor must exist, belong to the same tenant, cannot be the lease
 * itself and must not create a cycle. Its term must cover the end of the
 * predecessor term: it may start no later than the day after the predecessor
 * ends and must end on or after the predecessor end. A contiguous renewal
 * therefore passes, while a gap or a successor that ends early fails.
 *
 * @param {string|null} leaseId - The lease being edited, or null for a new one.
 * @param {string} tenantId - Tenant of the lease being edited.
 * @param {string} successorId - Proposed successor lease ID.
 * @param {string} startDate - Lease start date (YYYY-MM-DD).
 * @param {string} endDate - Lease end date (YYYY-MM-DD).
 * @param {Object[]} leases - Current lease rows.
 * @returns {Object} { valid: boolean, errors: string[], codes: string[] }
 */
function validateLeaseSupersession_(leaseId, tenantId, successorId, startDate, endDate, leases) {
  var errors = [];
  var codes = [];

  function fail(code, message) {
    codes.push(code);
    errors.push('Lease: ' + message);
  }

  if (!successorId) {
    return { valid: true, errors: errors, codes: codes };
  }

  successorId = String(successorId).trim();
  if (leaseId && successorId === String(leaseId)) {
    fail('SELF_REFERENCE', 'a lease cannot be superseded by itself.');
    return { valid: false, errors: errors, codes: codes };
  }

  if (!isValidId_('lease_id', successorId)) {
    fail('INVALID_SUCCESSOR_ID', 'superseded_by_lease_id must be a valid L-### lease ID.');
    return { valid: false, errors: errors, codes: codes };
  }

  var byId = {};
  for (var i = 0; i < (leases || []).length; i++) {
    byId[leases[i].lease_id] = leases[i];
  }

  var successor = byId[successorId];
  if (!successor) {
    fail('SUCCESSOR_NOT_FOUND', 'successor lease ' + successorId + ' does not exist.');
    return { valid: false, errors: errors, codes: codes };
  }

  if (String(successor.tenant_id || '') !== String(tenantId || '')) {
    fail('TENANT_MISMATCH', 'successor lease ' + successorId +
      ' belongs to tenant ' + (successor.tenant_id || '(none)') +
      ', not ' + (tenantId || '(none)') + '.');
  }

  var predecessorStart = parseDateOnlyToUtcMs_(startDate);
  var predecessorEnd = parseDateOnlyToUtcMs_(endDate);
  var successorStart = parseDateOnlyToUtcMs_(successor.start_date);
  var successorEnd = parseDateOnlyToUtcMs_(successor.end_date);
  if (predecessorStart !== null && predecessorEnd !== null) {
    if (successorStart === null || successorEnd === null ||
        !isValidDateRange_(successor.start_date, successor.end_date)) {
      fail('SUCCESSOR_INVALID_DATES', 'successor lease ' + successorId +
        ' does not have a valid start/end date range.');
    } else {
      if (successorEnd < predecessorEnd) {
        fail('SUCCESSOR_ENDS_BEFORE_PREDECESSOR', 'successor lease ' + successorId +
          ' ends before this lease, so it cannot cover the superseded term.');
      }
      if (successorStart > predecessorEnd + 86400000) {
        fail('SUCCESSOR_GAP', 'successor lease ' + successorId +
          ' starts more than one day after this lease ends, leaving an uncovered gap.');
      }
    }
  }

  // Walk the successor chain. Reaching the edited lease or revisiting any
  // lease in the chain is a cycle and must be refused.
  var seen = {};
  seen[successorId] = true;
  var cursor = successor;
  while (cursor && String(cursor.superseded_by_lease_id || '').trim() !== '') {
    var nextId = String(cursor.superseded_by_lease_id).trim();
    if ((leaseId && nextId === String(leaseId)) || seen[nextId]) {
      fail('CYCLE', 'supersession chain for ' + successorId + ' creates a cycle.');
      break;
    }
    seen[nextId] = true;
    cursor = byId[nextId];
  }

  return { valid: errors.length === 0, errors: errors, codes: codes };
}

/**
 * Validate every existing link that points at an edited lease. The caller
 * passes the lease array with the edited row already in place, so an edit that
 * would break another lease's supersession (for example a tenant or end-date
 * change) is refused before it is written.
 */
function validateAffectedSupersessionLinks_(editedLease, leases) {
  var errors = [];
  if (!editedLease || !editedLease.lease_id) {
    return { valid: true, errors: errors };
  }
  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    if (lease.lease_id === editedLease.lease_id) {continue;}
    if (String(lease.superseded_by_lease_id || '').trim() !== editedLease.lease_id) {continue;}
    var result = validateLeaseSupersession_(
      lease.lease_id, lease.tenant_id, lease.superseded_by_lease_id,
      lease.start_date, lease.end_date, leases
    );
    for (var e = 0; e < result.errors.length; e++) {
      errors.push('Affected lease ' + lease.lease_id + ': ' + result.errors[e]);
    }
  }
  return { valid: errors.length === 0, errors: errors };
}

/**
 * Read-only inventory of invalid supersession relationships.
 * @param {Object[]} leases
 * @returns {Object[]}
 */
function evaluateLeaseSupersessionLinks_(leases) {
  var issues = [];
  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    var successorId = String(lease.superseded_by_lease_id || '').trim();
    if (!successorId) {continue;}
    var result = validateLeaseSupersession_(
      lease.lease_id, lease.tenant_id, successorId,
      lease.start_date, lease.end_date, leases
    );
    if (!result.valid) {
      issues.push({
        lease_id: lease.lease_id,
        tenant_id: lease.tenant_id,
        superseded_by_lease_id: successorId,
        codes: result.codes,
        errors: result.errors,
      });
    }
  }
  return issues;
}

/**
 * Find tenants whose overlapping ACTIVE/FUTURE leases have no explicit
 * supersession link. These are the tenants for which rent-charge generation
 * must refuse to pick a lease automatically.
 * @param {Object[]} leases
 * @returns {Object[]}
 */
function findUnresolvedOverlappingActiveLeases_(leases) {
  var byTenant = {};
  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    if (lease.status !== 'ACTIVE' && lease.status !== 'FUTURE') {continue;}
    if (!byTenant[lease.tenant_id]) {byTenant[lease.tenant_id] = [];}
    byTenant[lease.tenant_id].push(lease);
  }

  var issues = [];
  for (var tenantId in byTenant) {
    if (!Object.prototype.hasOwnProperty.call(byTenant, tenantId)) {continue;}
    var tenantLeases = byTenant[tenantId];
    for (var a = 0; a < tenantLeases.length; a++) {
      for (var b = a + 1; b < tenantLeases.length; b++) {
        var left = tenantLeases[a];
        var right = tenantLeases[b];
        var leftStart = parseDateOnlyToUtcMs_(left.start_date);
        var leftEnd = parseDateOnlyToUtcMs_(left.end_date);
        var rightStart = parseDateOnlyToUtcMs_(right.start_date);
        var rightEnd = parseDateOnlyToUtcMs_(right.end_date);
        if (leftStart === null || leftEnd === null ||
            rightStart === null || rightEnd === null) {continue;}
        if (leftStart > rightEnd || rightStart > leftEnd) {continue;}
        var resolved = String(left.superseded_by_lease_id || '').trim() === right.lease_id ||
          String(right.superseded_by_lease_id || '').trim() === left.lease_id;
        if (resolved) {continue;}
        issues.push({
          tenant_id: tenantId,
          lease_ids: [left.lease_id, right.lease_id],
          statuses: [left.status, right.status],
          start_dates: [normalizeDateOnlyValue_(left.start_date), normalizeDateOnlyValue_(right.start_date)],
          end_dates: [normalizeDateOnlyValue_(left.end_date), normalizeDateOnlyValue_(right.end_date)],
        });
      }
    }
  }

  issues.sort(function (left, right) {
    if (left.tenant_id < right.tenant_id) {return -1;}
    if (left.tenant_id > right.tenant_id) {return 1;}
    return 0;
  });
  return issues;
}

/**
 * Normalize a stored boolean-like consent/opt-out value to "True"/"False".
 * Anything other than a recognized true value is treated as false so a
 * malformed cell can never grant authorization.
 */
function normalizeConsentFlag_(value) {
  if (value === true) {return 'True';}
  if (typeof value === 'string' && value.trim().toLowerCase() === 'true') {return 'True';}
  return 'False';
}

function consentFlagIsTrue_(value) {
  return normalizeConsentFlag_(value) === 'True';
}

/**
 * Normalize a stored activation flag (property or tenant `active`) to a
 * boolean. The truth set matches the notification engine's notificationBool_
 * exactly (true, 'True', 'true'), so a tenant's displayed/guarded activation
 * can never disagree with whether reminders consider it active. Consent uses
 * the stricter, case-insensitive normalizeConsentFlag_ and is intentionally
 * not reused here: 'TRUE' must stay inactive/unauthorized.
 *
 * An empty or missing cell falls back to the caller's default so a legacy row
 * without the column is never silently deactivated (properties default active;
 * tenants default inactive).
 */
function normalizeActiveFlag_(value, defaultActive) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return !!defaultActive;
  }
  return value === true || value === 'True' || value === 'true';
}

/** Uppercase, trimmed initials exactly as the owner read them on the lease. */
function normalizeSmsAuthorizationInitials_(value) {
  if (value === undefined || value === null) {return '';}
  return String(value).trim().toUpperCase();
}

/** Affirmative signed-lease initials: 2-4 letters. */
function isValidSmsAuthorizationInitials_(value) {
  return /^[A-Z]{2,4}$/.test(normalizeSmsAuthorizationInitials_(value));
}

/**
 * Validate a request to authorize SMS reminders for one tenant.
 *
 * Authorization is explicit: the owner must confirm, supply the initials seen
 * next to the SMS clause on the tenant's signed lease, name that lease, and
 * the tenant must have a valid E.164 phone. `sms_opt_out` is a warning, not a
 * refusal: an opted-out tenant stays authorized but remains unsendable.
 *
 * @param {Object} tenant - Tenants row.
 * @param {Object[]} leases - All lease rows.
 * @param {Object} request - { lease_id, initials, confirmed }
 * @returns {Object} { valid, errors, warnings, initials, lease_id, lease }
 */
function validateSmsAuthorizationRequest_(tenant, leases, request) {
  var errors = [];
  var warnings = [];
  request = request || {};

  if (!tenant) {
    errors.push('SMS authorization: tenant not found.');
    return { valid: false, errors: errors, warnings: warnings, initials: '', lease_id: '', lease: null };
  }

  if (request.confirmed !== true) {
    errors.push('SMS authorization: explicit verification confirmation is required.');
  }

  var initials = normalizeSmsAuthorizationInitials_(request.initials);
  if (!isValidSmsAuthorizationInitials_(initials)) {
    errors.push('SMS authorization: initials from the signed lease (2-4 letters) are required.');
  }

  var phone = String(tenant.phone_e164 || '').trim();
  if (!phone || !isValidE164_(phone)) {
    errors.push('SMS authorization: tenant must have a valid E.164 phone number.');
  }

  var leaseId = String(request.lease_id || '').trim();
  var lease = null;
  if (!leaseId) {
    errors.push('SMS authorization: the signed lease is required.');
  } else if (!isValidId_('lease_id', leaseId)) {
    errors.push('SMS authorization: lease_id must be a valid L-### lease ID.');
  } else {
    for (var i = 0; i < (leases || []).length; i++) {
      if (leases[i].lease_id === leaseId) {
        lease = leases[i];
        break;
      }
    }
    if (!lease) {
      errors.push('SMS authorization: lease ' + leaseId + ' does not exist.');
    } else if (String(lease.tenant_id || '') !== String(tenant.tenant_id || '')) {
      errors.push('SMS authorization: lease ' + leaseId +
        ' does not belong to tenant ' + tenant.tenant_id + '.');
    } else if (lease.status !== 'ACTIVE' && lease.status !== 'FUTURE') {
      errors.push('SMS authorization: lease ' + leaseId +
        ' is not an active or future signed lease.');
    } else if (String(lease.superseded_by_lease_id || '').trim() !== '') {
      errors.push('SMS authorization: lease ' + leaseId +
        ' has been superseded; cite the current signed lease.');
    }
  }

  if (consentFlagIsTrue_(tenant.sms_opt_out)) {
    warnings.push('SMS authorization: tenant has opted out, so delivery remains suppressed.');
  }

  return {
    valid: errors.length === 0,
    errors: errors,
    warnings: warnings,
    initials: initials,
    lease_id: lease ? lease.lease_id : leaseId,
    lease: lease,
  };
}

/**
 * Sanitize a string for safe HTML display.
 */
function sanitizeHtml_(text) {
  if (typeof text !== 'string') {return '';}
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

/**
 * Generate the next available ID for a given ID type.
 * @param {string} idType - 'tenant_id' or 'lease_id'
 * @param {string[]} existingIds - Array of existing IDs
 * @returns {string} New ID
 */
function generateNextId_(idType, existingIds) {
  var def = ID_PATTERNS_[idType];
  if (!def) {throw new Error('Unknown ID type: ' + idType);}

  var maxNum = 0;
  for (var i = 0; i < existingIds.length; i++) {
    var match = String(existingIds[i]).match(/\d+$/);
    if (match) {
      var num = parseInt(match[0], 10);
      if (num > maxNum) {maxNum = num;}
    }
  }

  if (idType === 'tenant_id') {
    var pad = String(maxNum + 1);
    while (pad.length < 3) {pad = '0' + pad;}
    return 'T-' + pad;
  }
  if (idType === 'lease_id') {
    var pad = String(maxNum + 1);
    while (pad.length < 3) {pad = '0' + pad;}
    return 'L-' + pad;
  }
  if (idType === 'audit_id') {
    var pad = String(maxNum + 1);
    while (pad.length < 5) {pad = '0' + pad;}
    return 'AUD-' + pad;
  }

  throw new Error('Cannot generate ID for type: ' + idType);
}

/**
 * Derive a stable 2-3 letter code from a property's city (or state) for its
 * system-generated ID. Returns 'ZZ' when no letters are available so the ID
 * always matches the PROP-[A-Z]{2,3}-\d{2} pattern.
 */
function derivePropertyCode_(city, state) {
  var src = String(city || state || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (src.length >= 2) {return src.slice(0, 3);}
  return 'ZZ';
}

/**
 * Generate the next available property ID for a city, preserving the
 * PROP-XX-## convention. Uniqueness is scoped to the derived city/state code,
 * so two different cities can never collide on the same ID.
 *
 * The suffix is exactly two digits (01–99). If that range is exhausted the
 * creation is rejected rather than emitting an ID that violates
 * ID_PATTERNS_.property_id.
 */
function generateNextPropertyId_(city, state, existingIds) {
  var prefix = derivePropertyCode_(city, state);
  var maxNum = 0;
  for (var i = 0; i < existingIds.length; i++) {
    var match = String(existingIds[i]).match(/^PROP-([A-Z]{2,3})-(\d{2})$/);
    if (match && match[1] === prefix) {
      var num = parseInt(match[2], 10);
      if (num > maxNum) {maxNum = num;}
    }
  }
  var next = maxNum + 1;
  if (next > 99) {
    throw new Error('Property IDs for the "' + prefix + '" code are exhausted ' +
      '(PROP-' + prefix + '-01 through -99). Deactivate or remove unused ' +
      'properties with this code before adding another.');
  }
  var padded = String(next);
  while (padded.length < 2) {padded = '0' + padded;}
  return 'PROP-' + prefix + '-' + padded;
}

/** Normalized address + unit key used for property duplicate detection. */
function normalizePropertyAddressKey_(address1, city, state, zip, unit) {
  var parts = [
    String(address1 || '').trim().toLowerCase(),
    String(city || '').trim().toLowerCase(),
    String(state || '').trim().toLowerCase(),
    String(zip || '').trim().toLowerCase(),
    String(unit || '').trim().toLowerCase(),
  ];
  if (!parts[0] && !parts[3]) {return '';}
  return parts.join('|');
}

/**
 * Find properties at the same normalized street address and unit. This is a
 * warning, not a hard block: a landlord may legitimately record two units at
 * one address distinguished by unit.
 */
function findDuplicateProperties_(properties, data, excludeId) {
  var key = normalizePropertyAddressKey_(
    data && data.address_1, data && data.city, data && data.state,
    data && data.zip, data && data.unit
  );
  if (!key) {return [];}
  var matches = [];
  for (var i = 0; i < (properties || []).length; i++) {
    var property = properties[i];
    if (excludeId && property.property_id === excludeId) {continue;}
    var candidateKey = normalizePropertyAddressKey_(
      property.address_1, property.city, property.state, property.zip, property.unit
    );
    if (candidateKey && candidateKey === key) {matches.push(property);}
  }
  return matches;
}

/**
 * Validate property data before save. The property label is required; address
 * fields and unit are optional text; active defaults to True and must be a
 * recognized boolean when supplied.
 */
function validatePropertyData_(data, existingProperties) {
  var errors = [];
  var warnings = [];

  var requiredErrors = checkRequiredFields_(data, ['property_label'], 'Property');
  errors = errors.concat(requiredErrors);

  if (data.property_id && !isValidId_('property_id', data.property_id)) {
    errors.push('Property: invalid property_id format.');
  }

  if (data.active !== undefined && data.active !== null && data.active !== '') {
    if (!isValidBool_(data.active)) {
      errors.push('Property: active must be true or false.');
    }
  }

  if (existingProperties && data.address_1) {
    var duplicates = findDuplicateProperties_(existingProperties, data, data.property_id || null);
    if (duplicates.length > 0) {
      var first = duplicates[0];
      warnings.push('Property: another property already exists at this address' +
        (first.unit ? ' / unit ' + first.unit : '') + ' (' + first.property_id + ').');
    }
  }

  return { valid: errors.length === 0, errors: errors, warnings: warnings };
}

/**
 * Format cents as dollar string for display.
 */
function formatCents_(cents) {
  if (cents === undefined || cents === null) {return '$0.00';}
  var n = parseInt(cents, 10) || 0;
  var sign = n < 0 ? '-' : '';
  var abs = Math.abs(n);
  var dollars = Math.floor(abs / 100);
  var centsPart = abs % 100;
  return sign + '$' + dollars + '.' + (centsPart < 10 ? '0' : '') + centsPart;
}

/**
 * Create a timestamp string in ISO-like format for the current time.
 * Used for audit log entries.
 */
function makeTimestamp_() {
  return new Date().toISOString();
}