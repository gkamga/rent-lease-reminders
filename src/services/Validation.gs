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
    ['tenant_id', 'start_date', 'end_date', 'rent_cents', 'due_day', 'status'], 'Lease'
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

  // Rent cents
  if (data.rent_cents !== undefined && data.rent_cents !== null && data.rent_cents !== '') {
    if (!isValidCents_(data.rent_cents)) {
      errors.push('Lease: rent_cents must be a positive integer (in cents).');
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
    } else if (lease.status === 'EXPIRED') {
      warnings.push('SMS authorization: lease ' + leaseId + ' is expired; verify the current signed term.');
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