/**
 * Tenant and Lease management service (INC-02).
 * CRUD operations, validation, auditing, and conflict detection.
 * All functions here are private (_ suffix); Code.gs provides the RPC endpoints.
 */

/**
 * List tenants with optional search and filter.
 * @param {Object} filters - {
 *   search: string,
 *   activeStatus: 'all'|'active'|'inactive',
 *   activeOnly: boolean (legacy; false means no active filter, so it cannot
 *               express "inactive only"),
 *   inactiveOnly: boolean (legacy convenience),
 *   propertyId: string
 * }
 * @returns {Object} { tenants: Array, totalCount: number, activeStatus: string }
 */
function listTenants_(filters) {
  requireOwner_();
  filters = filters || {};

  var allData = exportAllTabRows_();
  var tenants = allData.Tenants || [];
  var properties = allData.Properties || [];
  var leases = allData.Leases || [];
  var holds = allData.Holds || [];

  // Build property lookup
  var propMap = {};
  for (var i = 0; i < properties.length; i++) {
    propMap[properties[i].property_id] = properties[i];
  }

  // Build lease lookup per tenant
  var leaseMap = {};
  for (var i = 0; i < leases.length; i++) {
    var tid = leases[i].tenant_id;
    if (!leaseMap[tid]) {leaseMap[tid] = [];}
    leaseMap[tid].push(leases[i]);
  }

  // Build active holds lookup per tenant
  var holdMap = {};
  for (var i = 0; i < holds.length; i++) {
    if (holds[i].active === 'True' || holds[i].active === true) {
      var hid = holds[i].tenant_id;
      if (!holdMap[hid]) {holdMap[hid] = [];}
      holdMap[hid].push(holds[i]);
    }
  }

  // Apply filters and decorate
  var results = [];
  var currentPeriod = currentRentPeriod_();
  var pauseRunDate = localDateString_(new Date(), getConfiguredTimeZone_());
  var search = (filters.search || '').toLowerCase().trim();
  var activeStatus = resolveActiveStatus_(filters);
  var propertyId = filters.propertyId || '';

  for (var i = 0; i < tenants.length; i++) {
    var t = tenants[i];
    var incl = true;

    // Active/inactive/all filter. Previously only activeOnly existed, so
    // "inactive only" was indistinguishable from "all".
    if (activeStatus !== 'all') {
      var isActive = normalizeActiveFlag_(t.active, false);
      if (activeStatus === 'active' && !isActive) {incl = false;}
      if (activeStatus === 'inactive' && isActive) {incl = false;}
    }

    // Property filter
    if (propertyId && propertyId !== '' && t.property_id !== propertyId) {
      incl = false;
    }

    // Search filter
    if (search !== '' && incl) {
      var matchSearch =
        (t.name && t.name.toLowerCase().indexOf(search) !== -1) ||
        (t.tenant_id && t.tenant_id.toLowerCase().indexOf(search) !== -1) ||
        (t.email && t.email.toLowerCase().indexOf(search) !== -1) ||
        (t.unit && t.unit.toLowerCase().indexOf(search) !== -1) ||
        (t.property && t.property.toLowerCase().indexOf(search) !== -1);
      if (!matchSearch) {incl = false;}
    }

    if (incl) {
      // Decorate with derived fields
      var prop = propMap[t.property_id] || null;
      var tenantLeases = leaseMap[t.tenant_id] || [];
      var activeLease = findActiveLease_(tenantLeases);
      var applicable = resolveApplicableLeaseForTenant_(
        leases, tenants, t.tenant_id, currentPeriod
      );
      var tenantHolds = holdMap[t.tenant_id] || [];

      results.push({
        tenant_id: t.tenant_id,
        name: t.name,
        first_name: t.first_name || '',
        last_name: t.last_name || '',
        property: t.property || (prop ? prop.property_label : ''),
        property_label: prop ? prop.property_label : (t.property || ''),
        address_1: prop ? prop.address_1 : '',
        property_id: t.property_id,
        unit: t.unit || '',
        email: t.email || '',
        phone_e164: t.phone_e164 || '',
        city: t.city || '',
        state: t.state || '',
        zip: t.zip || '',
        active: normalizeActiveFlag_(t.active, false),
        email_allowed: t.email_allowed === 'True' || t.email_allowed === true,
        sms_consent: t.sms_consent === 'True' || t.sms_consent === true,
        sms_opt_out: t.sms_opt_out === 'True' || t.sms_opt_out === true,
        preferred_channel: t.preferred_channel || '',
        occupancy: normalizeOccupancy_(t.occupancy) || 'OCCUPIED',
        reminders_paused: tenantReminderPauseRequested_(t),
        reminders_paused_reason: normalizeTenantPauseReason_(t.reminders_paused_reason),
        reminders_paused_until: tenantReminderPauseState_(t, pauseRunDate).until,
        reminders_pause_effective: tenantReminderPauseState_(t, pauseRunDate).paused,
        reminders_pause_auto_resumed: tenantReminderPauseState_(t, pauseRunDate).automatic_expiry,
        updated_at: normalizeTimestampValue_(t.updated_at),
        updated_at_display: formatAuditTimestamp_(t.updated_at),
        leaseCount: tenantLeases.length,
        activeLease: activeLease ? {
          lease_id: activeLease.lease_id,
          start_date: normalizeDateOnlyValue_(activeLease.start_date),
          end_date: normalizeDateOnlyValue_(activeLease.end_date),
          rent_cents: activeLease.rent_cents,
          due_day: activeLease.due_day,
          status: activeLease.status,
          renewal_status: activeLease.renewal_status || '',
        } : null,
        // Rent read from the applicable lease for the Tenants table. The Tenant
        // record stores no rent amounts; the lease is authoritative.
        applicable_lease_id: applicable.lease ? applicable.lease.lease_id : '',
        applicable_lease_missing: applicable.missing,
        applicable_lease_ambiguous: applicable.ambiguous,
        rent_cents: applicable.lease ? (parsePositiveCents_(applicable.lease.rent_cents) || 0) : null,
        tenant_rent_cents: applicable.lease
          ? parseNonNegativeCents_(applicable.lease.tenant_rent_cents) : null,
        rent_dollars: applicable.lease ? formatCents_(applicable.lease.rent_cents) : '',
        tenant_rent_dollars: applicable.lease ? tenantRentDollars_(applicable.lease) : '',
        holdCount: tenantHolds.length,
      });
    }
  }

  return {
    tenants: results,
    totalCount: results.length,
    allCount: tenants.length,
    activeStatus: activeStatus,
    hasActiveOnly: activeStatus === 'active',
  };
}

/**
 * Normalize the status filter. activeStatus is authoritative; the older
 * boolean flags remain supported for callers that have not migrated.
 */
function resolveActiveStatus_(filters) {
  if (filters.activeStatus === 'active' || filters.activeStatus === 'inactive' ||
      filters.activeStatus === 'all') {
    return filters.activeStatus;
  }
  if (filters.inactiveOnly === true) {return 'inactive';}
  if (filters.activeOnly === true) {return 'active';}
  return 'all';
}

/**
 * Get a single tenant by ID with full details.
 * @param {string} tenantId
 * @returns {Object|null}
 */
function getTenant_(tenantId) {
  requireOwner_();
  if (!isValidId_('tenant_id', tenantId)) {
    throw new Error('Invalid tenant_id format: ' + tenantId);
  }

  var allData = exportAllTabRows_();
  var tenants = allData.Tenants || [];

  for (var i = 0; i < tenants.length; i++) {
    if (tenants[i].tenant_id === tenantId) {
      return decorateTenant_(tenants[i], allData);
    }
  }
  return null;
}

/**
 * Get all properties for dropdown/selection and the property management view.
 * @returns {Object[]}
 */
function listProperties_() {
  requireOwner_();
  var allData = exportAllTabRows_();
  var props = allData.Properties || [];
  var decorated = props.map(function (p) {
    return {
      property_id: p.property_id,
      property_label: p.property_label,
      address_1: p.address_1 || '',
      unit: p.unit || '',
      city: p.city || '',
      state: p.state || '',
      zip: p.zip || '',
      time_zone: p.time_zone || '',
      active: propertyIsActive_(p),
      updated_at: normalizeTimestampValue_(p.updated_at),
      updated_at_display: formatAuditTimestamp_(p.updated_at),
    };
  });
  decorated.sort(function (a, b) {
    if (a.active !== b.active) {return a.active ? -1 : 1;}
    var left = String(a.property_label || '').toLowerCase();
    var right = String(b.property_label || '').toLowerCase();
    if (left < right) {return -1;}
    if (left > right) {return 1;}
    return 0;
  });
  return decorated;
}

/**
 * A property is active unless explicitly deactivated. Rows that predate the
 * active column default to active. The stored flag is read with the same
 * boolean normalization the notification engine uses, so 'false', 'FALSE' and
 * other recognized false forms cannot leave a deactivated property active.
 */
function propertyIsActive_(property) {
  return normalizeActiveFlag_(property && property.active, true);
}

/** Default value for a newly-added property column when backfilling legacy rows. */
function propertyColumnDefault_(column) {
  return column === 'active' ? 'True' : '';
}

/** Redacted property snapshot for AuditLog evidence. */
function redactPropertyAuditSnapshot_(property) {
  if (!property) {return null;}
  return {
    property_id: String(property.property_id || ''),
    property_label: String(property.property_label || ''),
    address_1: String(property.address_1 || ''),
    unit: String(property.unit || ''),
    city: String(property.city || ''),
    state: String(property.state || ''),
    zip: String(property.zip || ''),
    active: String(property.active === undefined || property.active === null ? 'True' : property.active),
  };
}

/**
 * Get a single property by ID for the edit form.
 * @param {string} propertyId
 * @returns {Object|null}
 */
function getProperty_(propertyId) {
  requireOwner_();
  if (!isValidId_('property_id', propertyId)) {
    throw new Error('Invalid property_id format: ' + propertyId);
  }
  var allData = exportAllTabRows_();
  var props = allData.Properties || [];
  for (var i = 0; i < props.length; i++) {
    if (props[i].property_id === propertyId) {
      var p = props[i];
      return {
        property_id: p.property_id,
        property_label: p.property_label,
        address_1: p.address_1 || '',
        unit: p.unit || '',
        city: p.city || '',
        state: p.state || '',
        zip: p.zip || '',
        time_zone: p.time_zone || '',
        active: propertyIsActive_(p),
        updated_at: normalizeTimestampValue_(p.updated_at),
        updated_at_display: formatAuditTimestamp_(p.updated_at),
      };
    }
  }
  return null;
}

/**
 * Build a property row from schema columns and input data.
 */
function buildPropertyRowFromColumns_(cols, data, propertyId, existing) {
  var row = {};
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    if (col === 'property_id') {
      row[col] = propertyId;
    } else if (col === 'updated_at') {
      row[col] = new Date().toISOString();
    } else if (col === 'owner_id') {
      row[col] = existing && existing.owner_id ? existing.owner_id : 'OWN-001';
    } else if (col === 'active') {
      if (data.active === undefined || data.active === null || data.active === '') {
        row[col] = existing && existing.active ? existing.active : 'True';
      } else {
        row[col] = (data.active === true || data.active === 'True' || data.active === 'true')
          ? 'True' : 'False';
      }
    } else if (col === 'location_is_fictional') {
      row[col] = existing && existing.location_is_fictional
        ? existing.location_is_fictional : 'False';
    } else if (col === 'time_zone') {
      row[col] = existing && existing.time_zone ? existing.time_zone : 'America/New_York';
    } else if (data[col] !== undefined) {
      row[col] = data[col];
    } else {
      row[col] = existing && existing[col] !== undefined ? existing[col] : '';
    }
  }
  return row;
}

/** True when a property edit changes none of the landlord-facing fields. */
function propertyRowsUnchanged_(before, after) {
  var fields = ['property_label', 'address_1', 'unit', 'city', 'state', 'zip'];
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    var left = before[f] === undefined || before[f] === null ? '' : before[f];
    var right = after[f] === undefined || after[f] === null ? '' : after[f];
    if (String(left) !== String(right)) {
      return false;
    }
  }
  return propertyIsActive_(before) === propertyIsActive_(after);
}

/**
 * Save (create or update) a property record. Locked, audited and change-aware:
 * an unchanged edit preserves the stored updated_at and writes nothing.
 * @param {Object} data - Property data
 * @returns {Object} { success, property_id, isNew, unchanged, errors, warnings }
 */
function saveProperty_(data) {
  requireOwner_();
  if (!data || typeof data !== 'object') {
    throw new Error('Property data is required.');
  }

  return withLock_(function () {
    migratePropertiesTabUnderLock_();

    var allData = exportAllTabRows_();
    var properties = allData.Properties || [];

    var validation = validatePropertyData_(data, properties);
    if (!validation.valid) {
      return {
        success: false, errors: validation.errors, warnings: validation.warnings, property_id: null,
      };
    }

    var existingIndex = -1;
    var isNew = false;
    var propertyId = data.property_id;
    if (propertyId && isValidId_('property_id', propertyId)) {
      for (var i = 0; i < properties.length; i++) {
        if (properties[i].property_id === propertyId) {
          existingIndex = i;
          break;
        }
      }
    }

    if (existingIndex === -1) {
      isNew = true;
      var existingIds = [];
      for (var j = 0; j < properties.length; j++) {
        existingIds.push(properties[j].property_id);
      }
      try {
        propertyId = generateNextPropertyId_(data.city, data.state, existingIds);
      } catch (idError) {
        return {
          success: false, errors: [idError.message], warnings: validation.warnings,
          property_id: null,
        };
      }
    }

    var existing = isNew ? null : properties[existingIndex];
    var warnings = validation.warnings.slice();

    var cols = TAB_SCHEMAS_.Properties.columns;
    var row = buildPropertyRowFromColumns_(cols, data, propertyId, existing);

    var before = isNew ? null : existing;
    var after = {};
    for (var c = 0; c < cols.length; c++) {
      after[cols[c]] = row[cols[c]];
    }

    if (before && propertyRowsUnchanged_(before, after)) {
      return {
        success: true, property_id: propertyId, isNew: false, unchanged: true,
        errors: [], warnings: warnings,
      };
    }

    if (isNew) {
      properties.push(after);
    } else {
      properties[existingIndex] = after;
    }

    var plannedAudit = {
      action: isNew ? 'PROPERTY_CREATED' : 'PROPERTY_UPDATED',
      entity_type: 'PROPERTY', entity_id: propertyId,
      reason: 'Property ' + (isNew ? 'created' : 'updated'),
      before: before ? JSON.stringify(redactPropertyAuditSnapshot_(before)) : null,
      after: JSON.stringify(redactPropertyAuditSnapshot_(after)),
    };
    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('PROPERTY_SAVE', 'PROPERTY', propertyId, {
        summary: 'Property ' + (isNew ? 'created' : 'updated'),
        writes: [{
          tab: 'Properties', key: 'property_id', id: propertyId, kind: isNew ? 'create' : 'update',
          before_digest: before ? operationRowDigest_('Properties', before) : '',
          after_digest: operationRowDigest_('Properties', after),
        }],
        audit: [plannedAudit],
      });
    } catch (_startError) {
      return {
        success: false, property_id: propertyId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
        warnings: warnings,
      };
    }

    try {
      applyRowWritesUnderLock_('Properties', [{
        kind: isNew ? 'create' : 'update', key: propertyId, row: after,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        plannedAudit.action, plannedAudit.entity_type, plannedAudit.entity_id,
        plannedAudit.before, plannedAudit.after, plannedAudit.reason, operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        property_id: propertyId, warnings: warnings,
      });
    }

    return {
      success: true,
      property_id: propertyId,
      isNew: isNew,
      unchanged: false,
      errors: [],
      warnings: warnings,
    };
  });
}

/**
 * Deactivate (archive) a property. Refuses while an active tenant references
 * it so a tenant/lease is never orphaned.
 * @param {string} propertyId
 * @param {string} reason - Optional reason
 * @returns {Object} { success, property_id, changed, errors }
 */
function deactivateProperty_(propertyId, reason) {
  requireOwner_();
  if (!isValidId_('property_id', propertyId)) {
    throw new Error('Invalid property_id format: ' + propertyId);
  }

  return withLock_(function () {
    migratePropertiesTabUnderLock_();

    var allData = exportAllTabRows_();
    var properties = allData.Properties || [];
    var tenants = allData.Tenants || [];

    var index = -1;
    for (var i = 0; i < properties.length; i++) {
      if (properties[i].property_id === propertyId) {index = i; break;}
    }
    if (index === -1) {
      return { success: false, property_id: propertyId, errors: ['Property ' + propertyId + ' not found.'] };
    }

    var property = properties[index];
    if (!propertyIsActive_(property)) {
      return {
        success: true, property_id: propertyId, changed: false, already_deactivated: true, errors: [],
      };
    }

    var activeTenants = [];
    for (var t = 0; t < tenants.length; t++) {
      var tenant = tenants[t];
      if (tenant.property_id === propertyId && normalizeActiveFlag_(tenant.active, false)) {
        activeTenants.push(tenant.tenant_id);
      }
    }
    if (activeTenants.length > 0) {
      return {
        success: false, property_id: propertyId,
        errors: ['Property ' + propertyId + ' still has active tenant(s): ' +
          activeTenants.join(', ') + '. Reassign or deactivate those tenants first.'],
      };
    }

    var beforeDigest = operationRowDigest_('Properties', property);
    var before = JSON.stringify(redactPropertyAuditSnapshot_(property));
    property.active = 'False';
    property.updated_at = new Date().toISOString();
    properties[index] = property;
    var after = JSON.stringify(redactPropertyAuditSnapshot_(property));

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('PROPERTY_DEACTIVATE', 'PROPERTY', propertyId, {
        summary: 'Property deactivated',
        writes: [{
          tab: 'Properties', key: 'property_id', id: propertyId, kind: 'update',
          before_digest: beforeDigest,
          after_digest: operationRowDigest_('Properties', property),
        }],
        audit: [{
          action: 'PROPERTY_DEACTIVATED', entity_type: 'PROPERTY', entity_id: propertyId,
          reason: reason || 'Property deactivated', before: before, after: after,
        }],
      });
    } catch (_startError) {
      return {
        success: false, property_id: propertyId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }

    try {
      applyRowWritesUnderLock_('Properties', [{
        kind: 'update', key: propertyId, row: property,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'PROPERTY_DEACTIVATED', 'PROPERTY', propertyId, before, after,
        reason || 'Property deactivated', operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        property_id: propertyId,
      });
    }

    return { success: true, property_id: propertyId, changed: true, errors: [] };
  });
}

/**
 * Add the INC-09 property columns (unit, active, updated_at) to an existing
 * Properties tab. Idempotent and additive: existing columns keep their
 * positions, existing rows are backfilled with safe defaults, and no history
 * is removed. The caller must already hold the script lock.
 */
function migratePropertiesTabUnderLock_() {
  var expected = getAllTabColumns_('Properties');
  var sheet = getSheetByName_('Properties');
  if (!sheet) {
    ensureTabExists_('Properties', expected);
    return { migrated: true, addedColumns: expected.slice() };
  }

  var current = getRowValues_(sheet, 1).filter(function (cell) {
    return String(cell).trim() !== '';
  });

  // Fail closed on any column that is not part of the Properties schema. The
  // migration cannot safely preserve an unknown column, and setRows_ writes
  // canonical column order, so continuing would silently drop or misalign it.
  var unknown = [];
  for (var i = 0; i < current.length; i++) {
    if (expected.indexOf(current[i]) === -1) {unknown.push(current[i]);}
  }
  if (unknown.length > 0) {
    throw new Error('Properties tab has unexpected column(s): ' + unknown.join(', ') +
      '. Add them to the schema or remove them before editing properties.');
  }

  var missing = [];
  for (var m = 0; m < expected.length; m++) {
    if (current.indexOf(expected[m]) === -1) {missing.push(expected[m]);}
  }

  // The header is canonical only when every expected column is present, in
  // order, with nothing extra. setRows_ writes canonical order, so any other
  // arrangement (a reordered legacy header, or all columns present but out of
  // order) must be rebuilt to avoid silent column misalignment.
  var canonical = current.length === expected.length;
  for (var c = 0; canonical && c < expected.length; c++) {
    if (current[c] !== expected[c]) {canonical = false;}
  }
  if (canonical) {return { migrated: false, addedColumns: [] };}

  var existingRows = getRows_('Properties');
  for (var r = 0; r < existingRows.length; r++) {
    for (var m2 = 0; m2 < missing.length; m2++) {
      var col = missing[m2];
      if (existingRows[r][col] === undefined) {
        existingRows[r][col] = propertyColumnDefault_(col);
      }
    }
  }

  // Rebuild the header and rows in one atomic write so a failure cannot leave
  // a new header over the old row order.
  rebuildTabFromRowsUnderLock_('Properties', expected, existingRows);

  return { migrated: true, addedColumns: missing };
}

/** Lock-protected wrapper for a standalone Properties schema migration. */
function migratePropertiesTab_() {
  return withLock_(function () { return migratePropertiesTabUnderLock_(); });
}

/**
 * Replace one tab's header and rows in a single Range.setValues call.
 *
 * Schema migration and restore must not write a new header and then the rows in
 * two separate operations: a failure between them would leave the new header
 * over the old row order, and a retry would see a canonical header and never
 * repair the misalignment. Google Sheets applies one setValues atomically. The
 * caller must already hold the script lock.
 */
function rebuildTabFromRowsUnderLock_(tabName, columns, rows) {
  var sheet = getSheetByName_(tabName);
  if (!sheet) {
    ensureTabExists_(tabName, columns);
    sheet = getSheetByName_(tabName);
  }
  var data = [columns.slice()];
  for (var r = 0; r < (rows || []).length; r++) {
    var normalized = normalizeRowForWrite_(tabName, rows[r]);
    var line = [];
    for (var c = 0; c < columns.length; c++) {
      line.push(normalized[columns[c]] !== undefined ? normalized[columns[c]] : '');
    }
    data.push(line);
  }
  applyDateOnlyColumnFormats_(tabName, sheet, 2, rows ? rows.length : 0);
  applyTextColumnFormats_(tabName, sheet, 2, rows ? rows.length : 0);
  sheet.getRange(1, 1, data.length, columns.length).setValues(data);
  return sheet;
}

/**
 * Add the INC-10 lease columns (`tenant_rent_cents`, `late_fee_cents`) to an
 * existing Leases tab. Idempotent and additive: existing columns keep their
 * positions, existing rows are backfilled with safe defaults, and no history is
 * removed. `late_fee_cents` defaults to `0` ("no late fee applies");
 * `tenant_rent_cents` defaults to empty ("unrecorded — landlord verification
 * required") and is never silently assumed to equal Total Rent. The caller must
 * already hold the script lock.
 */
function migrateLeasesTabUnderLock_() {
  var expected = getAllTabColumns_('Leases');
  var sheet = getSheetByName_('Leases');
  if (!sheet) {
    ensureTabExists_('Leases', expected);
    return { migrated: true, addedColumns: expected.slice() };
  }

  var current = getRowValues_(sheet, 1).filter(function (cell) {
    return String(cell).trim() !== '';
  });

  // Fail closed on any column that is not part of the Leases schema, for the
  // same reason as the Properties migration.
  var unknown = [];
  for (var i = 0; i < current.length; i++) {
    if (expected.indexOf(current[i]) === -1) {unknown.push(current[i]);}
  }
  if (unknown.length > 0) {
    throw new Error('Leases tab has unexpected column(s): ' + unknown.join(', ') +
      '. Add them to the schema or remove them before editing leases.');
  }

  var missing = [];
  for (var m = 0; m < expected.length; m++) {
    if (current.indexOf(expected[m]) === -1) {missing.push(expected[m]);}
  }

  var canonical = current.length === expected.length;
  for (var c = 0; canonical && c < expected.length; c++) {
    if (current[c] !== expected[c]) {canonical = false;}
  }
  if (canonical) {return { migrated: false, addedColumns: [] };}

  var existingRows = getRows_('Leases');
  for (var r = 0; r < existingRows.length; r++) {
    for (var m2 = 0; m2 < missing.length; m2++) {
      var col = missing[m2];
      if (existingRows[r][col] === undefined) {
        existingRows[r][col] = leaseColumnDefault_(col);
      }
    }
  }

  rebuildTabFromRowsUnderLock_('Leases', expected, existingRows);

  return { migrated: true, addedColumns: missing };
}

/** Lock-protected wrapper for a standalone Leases schema migration. */
function migrateLeasesTab_() {
  return withLock_(function () { return migrateLeasesTabUnderLock_(); });
}

/** Default value for a newly-added lease column when backfilling legacy rows. */
function leaseColumnDefault_(column) {
  return column === 'late_fee_cents' ? '0' : '';
}

/**
 * Add the INC-13 tenant reminder-pause columns to an existing Tenants tab.
 * Idempotent and additive: existing columns keep their values, legacy rows are
 * backfilled as not paused, and no history is removed. A failed migration
 * throws before any write, so a partially added header cannot be read as a
 * different schema. The caller must already hold the script lock.
 */
function migrateTenantsTabUnderLock_() {
  var expected = getAllTabColumns_('Tenants');
  var sheet = getSheetByName_('Tenants');
  if (!sheet) {
    ensureTabExists_('Tenants', expected);
    return { migrated: true, addedColumns: expected.slice() };
  }

  var current = getRowValues_(sheet, 1).filter(function (cell) {
    return String(cell).trim() !== '';
  });

  var unknown = [];
  for (var i = 0; i < current.length; i++) {
    if (expected.indexOf(current[i]) === -1) {unknown.push(current[i]);}
  }
  if (unknown.length > 0) {
    throw new Error('Tenants tab has unexpected column(s): ' + unknown.join(', ') +
      '. Add them to the schema or remove them before editing tenants.');
  }

  var missing = [];
  for (var m = 0; m < expected.length; m++) {
    if (current.indexOf(expected[m]) === -1) {missing.push(expected[m]);}
  }

  var canonical = current.length === expected.length;
  for (var c = 0; canonical && c < expected.length; c++) {
    if (current[c] !== expected[c]) {canonical = false;}
  }
  if (canonical) {return { migrated: false, addedColumns: [] };}

  var existingRows = getRows_('Tenants');
  for (var r = 0; r < existingRows.length; r++) {
    for (var m2 = 0; m2 < missing.length; m2++) {
      var col = missing[m2];
      if (existingRows[r][col] === undefined) {
        existingRows[r][col] = tenantColumnDefault_(col);
      }
    }
  }

  rebuildTabFromRowsUnderLock_('Tenants', expected, existingRows);

  return { migrated: true, addedColumns: missing };
}

/** Lock-protected wrapper for a standalone Tenants schema migration. */
function migrateTenantsTab_() {
  return withLock_(function () { return migrateTenantsTabUnderLock_(); });
}

/** Default value for a newly-added tenant column when backfilling legacy rows. */
function tenantColumnDefault_(column) {
  if (column === 'reminders_paused') {return 'False';}
  return '';
}

// =====================================================================
// INC-13: tenant reminder pauses (D5)
// =====================================================================

var TENANT_PAUSE_REASON_MAX_ = 500;

/** True when the stored pause flag requests a pause. */
function tenantReminderPauseRequested_(tenant) {
  var value = tenant ? tenant.reminders_paused : null;
  return value === true || value === 'True' || value === 'true';
}

function normalizeTenantPauseReason_(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TENANT_PAUSE_REASON_MAX_);
}

/**
 * Resolve the effective pause for a run date. Pure and side-effect free, so
 * previews and reads never mutate a tenant.
 *
 * A stored pause is effective while runDate is before `reminders_paused_until`.
 * On or after that date the pause has automatically expired; eligibility then
 * resumes on the next normally scheduled date (there is no catch-up). An empty
 * resume date is an indefinite pause. A malformed stored resume date is treated
 * as an indefinite pause (fail closed) and reported as `invalid_until`.
 */
function tenantReminderPauseState_(tenant, runDate) {
  var requested = tenantReminderPauseRequested_(tenant);
  var rawUntil = tenant && tenant.reminders_paused_until !== undefined &&
    tenant.reminders_paused_until !== null
    ? String(tenant.reminders_paused_until).trim() : '';
  var until = rawUntil ? normalizeDateOnlyValue_(rawUntil) : '';
  var validUntil = until !== '' && isValidDateOnly_(until);
  var invalidUntil = rawUntil !== '' && !validUntil;
  var paused = requested;
  if (requested && validUntil && isValidDateOnly_(runDate)) {
    paused = compareDateOnly_(runDate, until) < 0;
  }
  return {
    requested: requested,
    paused: paused,
    automatic_expiry: requested && validUntil && !paused,
    until: validUntil ? until : '',
    invalid_until: invalidUntil,
    reason: normalizeTenantPauseReason_(tenant && tenant.reminders_paused_reason),
  };
}

/** Redacted pause snapshot for AuditLog evidence. */
function tenantPauseAuditSnapshot_(tenant) {
  var reason = normalizeTenantPauseReason_(tenant && tenant.reminders_paused_reason);
  // The pause reason is free text. Redact contact-shaped values before they
  // reach the audit journal; the stored tenant row keeps the operator's text.
  if (typeof redactContactText_ === 'function') {reason = redactContactText_(reason);}
  return {
    tenant_id: String(tenant && tenant.tenant_id || ''),
    reminders_paused: tenantReminderPauseRequested_(tenant) ? 'True' : 'False',
    reminders_paused_reason: reason,
    reminders_paused_until: tenant && tenant.reminders_paused_until
      ? normalizeDateOnlyValue_(tenant.reminders_paused_until) : '',
  };
}

/**
 * Persist a pause/resume for one tenant under the script lock. Business write
 * and audit are recorded through the existing tracked-operation journal, so a
 * failure cannot report success. An idempotent re-save writes nothing and
 * records no audit row.
 */
function saveTenantReminderPauseUnderLock_(tenant, paused, reason, until, action, auditReason, actor) {
  var tenants = getRows_('Tenants') || [];
  var indexes = tenantRowIndexes_(tenants, tenant.tenant_id);
  if (indexes.length > 1) {throw new Error(duplicateTenantError_(tenant.tenant_id));}
  if (indexes.length === 0) {throw new Error('Tenant ' + tenant.tenant_id + ' not found.');}
  var existing = tenants[indexes[0]];

  var nextPaused = paused ? 'True' : 'False';
  var nextReason = paused ? normalizeTenantPauseReason_(reason) : '';
  var nextUntil = paused ? (until ? normalizeDateOnlyValue_(until) : '') : '';
  var unchanged = tenantReminderPauseRequested_(existing) === paused &&
    normalizeTenantPauseReason_(existing.reminders_paused_reason) === nextReason &&
    normalizeDateOnlyValue_(existing.reminders_paused_until) === nextUntil;
  if (unchanged) {
    return {
      success: true, tenant_id: existing.tenant_id, unchanged: true,
      pause: tenantReminderPauseState_(existing, ''),
    };
  }

  var after = {};
  for (var key in existing) {
    if (Object.prototype.hasOwnProperty.call(existing, key)) {after[key] = existing[key];}
  }
  after.reminders_paused = nextPaused;
  after.reminders_paused_reason = nextReason;
  after.reminders_paused_until = nextUntil;
  after.updated_at = new Date().toISOString();

  var operation = beginTrackedOperationUnderLock_(action, 'TENANT', existing.tenant_id, {
    summary: auditReason,
    writes: [{
      tab: 'Tenants', key: 'tenant_id', id: existing.tenant_id, kind: 'update',
      before_digest: operationRowDigest_('Tenants', existing),
      after_digest: operationRowDigest_('Tenants', after),
    }],
    audit: [{
      action: action, entity_type: 'TENANT', entity_id: existing.tenant_id,
      reason: auditReason,
      before: JSON.stringify(tenantPauseAuditSnapshot_(existing)),
      after: JSON.stringify(tenantPauseAuditSnapshot_(after)),
    }],
  }, actor);
  applyRowWritesUnderLock_('Tenants', [{
    kind: 'update', key: existing.tenant_id, row: after,
  }]);
  commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
    action, 'TENANT', existing.tenant_id,
    JSON.stringify(tenantPauseAuditSnapshot_(existing)),
    JSON.stringify(tenantPauseAuditSnapshot_(after)),
    auditReason, operation.actor
  )], operation.actor);

  return {
    success: true, tenant_id: existing.tenant_id, unchanged: false,
    pause: tenantReminderPauseState_(after, ''),
  };
}

/**
 * Pause all reminders for one tenant. The reason is required; the resume date
 * is optional (indefinite when omitted). Pause applies to email and SMS and
 * never changes consent, opt-out or an independent financial hold.
 *
 * @param {Object} request - { tenant_id, reason, until? }
 */
function pauseTenantReminders_(request) {
  requireOwner_();
  request = request || {};
  var tenantId = String(request.tenant_id || '').trim();
  if (!isValidId_('tenant_id', tenantId)) {
    return { success: false, errors: ['tenant_id must be in T-### format.'] };
  }
  var reason = normalizeTenantPauseReason_(request.reason);
  if (!reason) {
    return { success: false, errors: ['A pause reason is required.'] };
  }
  var rawUntil = request.until !== undefined && request.until !== null
    ? String(request.until).trim() : '';
  var until = rawUntil ? normalizeDateOnlyValue_(rawUntil) : '';
  if (rawUntil && !isValidDateOnly_(until)) {
    return { success: false, errors: ['Resume date must be a valid YYYY-MM-DD date.'] };
  }
  if (until) {
    var today = localDateString_(new Date(), getConfiguredTimeZone_());
    if (isValidDateOnly_(today) && compareDateOnly_(until, today) < 0) {
      return { success: false, errors: ['Resume date must be today or later.'] };
    }
  }

  return withLock_(function () {
    migrateTenantsTabUnderLock_();
    var tenants = getRows_('Tenants') || [];
    var target = null;
    for (var i = 0; i < tenants.length; i++) {
      if (String(tenants[i].tenant_id || '') === tenantId) {target = tenants[i]; break;}
    }
    if (!target) {return { success: false, errors: ['Tenant ' + tenantId + ' not found.'] };}
    var auditReason = 'Reminders paused' + (until ? ' until ' + until : ' indefinitely') +
      ': ' + reason;
    if (typeof redactContactText_ === 'function') {auditReason = redactContactText_(auditReason);}
    return saveTenantReminderPauseUnderLock_(
      target, true, reason, until, 'TENANT_REMINDERS_PAUSED', auditReason
    );
  });
}

/**
 * Resume reminders for one tenant. Independent consent, opt-out and holds are
 * untouched. A resume reason is optional and recorded when supplied.
 */
function resumeTenantReminders_(tenantId, reason) {
  requireOwner_();
  var id = String(tenantId || '').trim();
  if (!isValidId_('tenant_id', id)) {
    return { success: false, errors: ['tenant_id must be in T-### format.'] };
  }
  var note = normalizeTenantPauseReason_(reason);
  return withLock_(function () {
    migrateTenantsTabUnderLock_();
    var tenants = getRows_('Tenants') || [];
    var target = null;
    for (var i = 0; i < tenants.length; i++) {
      if (String(tenants[i].tenant_id || '') === id) {target = tenants[i]; break;}
    }
    if (!target) {return { success: false, errors: ['Tenant ' + id + ' not found.'] };}
    return saveTenantReminderPauseUnderLock_(
      target, false, '', '', 'TENANT_REMINDERS_RESUMED',
      'Reminders resumed' + (note ? ': ' + note : '')
    );
  });
}

/**
 * Record effective automatic resumption exactly once per pause window.
 *
 * Automatic resumption is a real state transition: the tenant row is updated
 * (pause cleared, reason/until cleared, `updated_at` bumped) through the same
 * tracked-operation path as a manual resume, so the audit and the persisted
 * state cannot diverge and an interrupted write is recoverable. Previews and
 * every other read remain side-effect free. This runs only from an
 * already-authorized write path while the script lock is held.
 */
function recordExpiredPauseResumptionsUnderLock_(runDate) {
  if (!isValidDateOnly_(runDate)) {return { recorded: 0 };}
  var tenants = getRows_('Tenants') || [];
  var recorded = 0;
  for (var i = 0; i < tenants.length; i++) {
    var state = tenantReminderPauseState_(tenants[i], runDate);
    if (!state.automatic_expiry || !state.until) {continue;}
    try {
      var result = saveTenantReminderPauseUnderLock_(
        tenants[i], false, '', '', 'TENANT_REMINDERS_RESUMED',
        'Reminders resumed automatically after the pause date ' + state.until + '.',
        'system'
      );
      if (result && result.success && !result.unchanged) {recorded++;}
    } catch (error) {
      // A tracked-operation failure leaves an unresolved, owner-visible
      // operation; it is never silently treated as a successful resumption.
      try {
        if (typeof Logger !== 'undefined' && Logger && Logger.log) {
          Logger.log('Automatic reminder resumption did not complete: ' +
            (error && error.message ? error.message : String(error)));
        }
      } catch (_logError) {
        // Best effort only.
      }
    }
  }
  return { recorded: recorded };
}

/**
 * Every row index for one tenant_id.
 *
 * A tenant_id is a primary key. More than one matching row is a data conflict:
 * updating only the first match would leave a divergent duplicate that can
 * still be selected for SMS authorization. Callers fail closed instead.
 */
function tenantRowIndexes_(tenants, tenantId) {
  var indexes = [];
  var target = String(tenantId);
  for (var i = 0; i < (tenants || []).length; i++) {
    if (String(tenants[i].tenant_id || '') === target) {indexes.push(i);}
  }
  return indexes;
}

function duplicateTenantError_(tenantId) {
  return 'Tenant ' + tenantId + ' appears more than once in the Tenants tab; ' +
    'resolve the duplicate before changing it.';
}

/** Mask an email address or phone number for audit evidence. */
function maskTenantAuditContact_(channel, value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  if (!text) {return '';}
  if (channel === 'EMAIL') {
    var at = text.indexOf('@');
    if (at === -1) {return '***';}
    var local = text.slice(0, at);
    return (local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2)) +
      '***@' + text.slice(at + 1);
  }
  var digits = text.replace(/[^\d]/g, '');
  return '***' + digits.slice(-4);
}

/**
 * Tenant snapshot for AuditLog evidence. AuditLog must never receive a raw
 * email address, phone number, street address or personal name; it records the
 * operational state and masked contact values instead.
 */
function redactTenantAuditSnapshot_(tenant) {
  if (!tenant) {return null;}
  return {
    tenant_id: String(tenant.tenant_id || ''),
    property_id: String(tenant.property_id || ''),
    unit: String(tenant.unit || ''),
    active: String(tenant.active === undefined || tenant.active === null ? '' : tenant.active),
    email_allowed: String(tenant.email_allowed === undefined || tenant.email_allowed === null
      ? '' : tenant.email_allowed),
    sms_consent: String(tenant.sms_consent === undefined || tenant.sms_consent === null
      ? '' : tenant.sms_consent),
    sms_opt_out: String(tenant.sms_opt_out === undefined || tenant.sms_opt_out === null
      ? '' : tenant.sms_opt_out),
    email_masked: maskTenantAuditContact_('EMAIL', tenant.email),
    phone_masked: maskTenantAuditContact_('SMS', tenant.phone_e164),
  };
}

/**
 * Save (create or update) a tenant record.
 * @param {Object} data - Tenant data (includes tenant_id for updates, excludes for creation)
 * @returns {Object} { success: boolean, tenant_id: string, errors: string[], warnings: string[] }
 */
function saveTenant_(data) {
  requireOwner_();

  if (!data || typeof data !== 'object') {
    throw new Error('Tenant data is required.');
  }

  return withLock_(function () {
    // Bring a legacy Tenants header up to the current schema before reading, so
    // the reminder-pause columns and updated_at are never misaligned.
    migrateTenantsTabUnderLock_();
    // The Tenants page can enter Tenant Rent and Total Rent, but the Lease is
    // the authoritative record. Bring a legacy Leases header up to the current
    // schema before reading, so the rent write below is never misaligned.
    var rentProvidedEarly = data.rent_cents !== undefined || data.tenant_rent_cents !== undefined;
    if (rentProvidedEarly) {migrateLeasesTabUnderLock_();}
    var allData = exportAllTabRows_();
    var tenants = allData.Tenants || [];

    // Validate
    var validation = validateTenantData_(data, tenants);
    if (!validation.valid) {
      return { success: false, errors: validation.errors, warnings: validation.warnings, tenant_id: null };
    }

    var existingIndex = -1;
    var isNew = false;
    var tenantId = data.tenant_id;
    if (tenantId && isValidId_('tenant_id', tenantId)) {
      var matching = tenantRowIndexes_(tenants, tenantId);
      if (matching.length > 1) {
        return {
          success: false, errors: [duplicateTenantError_(tenantId)],
          warnings: validation.warnings, tenant_id: tenantId,
        };
      }
      if (matching.length === 1) {existingIndex = matching[0];}
    }

    if (existingIndex === -1) {
      // Create new
      isNew = true;
      var existingIds = [];
      for (var j = 0; j < tenants.length; j++) {
        existingIds.push(tenants[j].tenant_id);
      }
      tenantId = generateNextId_('tenant_id', existingIds);
    }

    var existing = isNew ? null : tenants[existingIndex];
    var warnings = validation.warnings.slice();

    // SMS authorization and opt-out are controlled only by the dedicated
    // authorization actions. A generic tenant save must never grant consent,
    // clear an opt-out, or silently change either flag.
    if (isNew) {
      if (data.sms_consent !== undefined && consentFlagIsTrue_(data.sms_consent)) {
        warnings.push('Tenant: new tenants start with SMS reminders unauthorized; use the SMS authorization control.');
      }
    } else {
      if (data.sms_consent !== undefined &&
          normalizeConsentFlag_(data.sms_consent) !== normalizeConsentFlag_(existing.sms_consent)) {
        warnings.push('Tenant: SMS authorization is managed separately; the submitted consent change was ignored.');
      }
      if (data.sms_opt_out !== undefined &&
          normalizeConsentFlag_(data.sms_opt_out) !== normalizeConsentFlag_(existing.sms_opt_out)) {
        warnings.push('Tenant: SMS opt-out is preserved; the submitted opt-out change was ignored.');
      }
    }

    // Build row from schema columns. Preserve the stored consent and opt-out
    // flag verbatim on an edit. Canonicalizing a malformed value here could
    // change what the notification engine treats as consent without the
    // dedicated authorization action.
    var cols = TAB_SCHEMAS_.Tenants.columns;
    var row = buildRowFromColumns_(cols, data, tenantId);
    row.sms_consent = existing && existing.sms_consent !== undefined && existing.sms_consent !== null
      ? existing.sms_consent : 'False';
    row.sms_opt_out = existing && existing.sms_opt_out !== undefined && existing.sms_opt_out !== null
      ? existing.sms_opt_out : 'False';
    // Occupancy defaults to OCCUPIED. An unset value on edit preserves the
    // stored state; a new tenant starts OCCUPIED. Invalid values were rejected
    // by validateTenantData_.
    if (!normalizeOccupancy_(row.occupancy)) {
      row.occupancy = existing && normalizeOccupancy_(existing.occupancy)
        ? normalizeOccupancy_(existing.occupancy) : 'OCCUPIED';
    }

    // Reminder pauses are managed only by the dedicated pause/resume actions.
    // A generic tenant edit must never clear a pause or overwrite its reason and
    // resume date, so the stored values are preserved verbatim. New tenants
    // start unpaused.
    row.reminders_paused = existing && existing.reminders_paused !== undefined &&
      existing.reminders_paused !== null
      ? existing.reminders_paused : 'False';
    row.reminders_paused_reason = existing && existing.reminders_paused_reason !== undefined &&
      existing.reminders_paused_reason !== null
      ? existing.reminders_paused_reason : '';
    row.reminders_paused_until = existing && existing.reminders_paused_until !== undefined &&
      existing.reminders_paused_until !== null
      ? existing.reminders_paused_until : '';

    // The tenant form edits a single full name and re-derives first/last name
    // from it. When the full name is unchanged, keep the stored components
    // verbatim so a re-split (for example a multi-word surname) is not recorded
    // as a false edit that bumps updated_at (FR-04).
    if (existing && String(row.name || '').trim() === String(existing.name || '').trim()) {
      row.first_name = existing.first_name !== undefined && existing.first_name !== null
        ? existing.first_name : '';
      row.last_name = existing.last_name !== undefined && existing.last_name !== null
        ? existing.last_name : '';
    }

    // A tenant may only be assigned to an active property. Preserve an existing
    // historical assignment to a property that has since been deactivated, so
    // unrelated edits to that tenant remain possible.
    var targetProperty = null;
    var properties = allData.Properties || [];
    for (var p = 0; p < properties.length; p++) {
      if (properties[p].property_id === row.property_id) {targetProperty = properties[p]; break;}
    }
    if (targetProperty && !propertyIsActive_(targetProperty)) {
      var alreadyAssigned = existing && existing.property_id === row.property_id;
      if (isNew || !alreadyAssigned) {
        return {
          success: false,
          errors: ['Property ' + row.property_id + ' is deactivated. Choose an active property.'],
          warnings: warnings,
          tenant_id: tenantId,
        };
      }
    }

    // INC-10 FR-03: the Tenants page also enters and modifies Tenant Rent and
    // Total Rent, but the Lease is the only authoritative record. The submitted
    // amounts are applied to the tenant's single applicable lease; the Tenant
    // row gains no rent columns. Every amount and the resulting lease are
    // validated before either record is written, so a multi-record save never
    // reports success after a partial business failure.
    var rentProvided = data.rent_cents !== undefined || data.tenant_rent_cents !== undefined;
    var leaseUpdate = null;
    if (rentProvided) {
      var applicable = resolveApplicableLeaseForTenant_(
        allData.Leases || [], tenants, tenantId, currentRentPeriod_()
      );
      if (!applicable.lease) {
        return {
          success: false, tenant_id: tenantId,
          errors: [applicable.ambiguous
            ? 'Tenant ' + tenantId + ' has more than one applicable lease for the ' +
              'current period. Resolve the overlap on the Leases page before entering rent.'
            : 'Tenant ' + tenantId + ' has no applicable lease for the current period. ' +
              'Add or activate a lease on the Leases page before entering rent.'],
          warnings: warnings,
        };
      }

      var totalRentCents = parsePositiveCents_(data.rent_cents);
      var tenantRentCents = parseNonNegativeCents_(data.tenant_rent_cents);
      var rentErrors = [];
      if (totalRentCents === null) {
        rentErrors.push('Total Rent must be a positive integer number of cents within the ledger limit.');
      }
      if (tenantRentCents === null) {
        rentErrors.push('Tenant Rent must be a non-negative integer number of cents within the ledger limit.');
      }
      if (totalRentCents !== null && tenantRentCents !== null && tenantRentCents > totalRentCents) {
        rentErrors.push('Tenant Rent cannot exceed Total Rent.');
      }

      if (rentErrors.length === 0) {
        var storedTotal = parseInt(applicable.lease.rent_cents, 10) || 0;
        var storedTenant = parseNonNegativeCents_(applicable.lease.tenant_rent_cents);
        if (totalRentCents !== storedTotal || tenantRentCents !== storedTenant) {
          var mergedLease = {};
          for (var mk in applicable.lease) {
            if (Object.prototype.hasOwnProperty.call(applicable.lease, mk)) {
              mergedLease[mk] = applicable.lease[mk];
            }
          }
          mergedLease.rent_cents = String(totalRentCents);
          mergedLease.tenant_rent_cents = String(tenantRentCents);
          var leaseValidation = validateLeaseData_(
            mergedLease, allData.Leases || [], tenants
          );
          if (!leaseValidation.valid) {
            rentErrors = rentErrors.concat(leaseValidation.errors);
          } else {
            warnings = warnings.concat(leaseValidation.warnings);
            var leaseIndex = -1;
            for (var li = 0; li < (allData.Leases || []).length; li++) {
              if (allData.Leases[li].lease_id === applicable.lease.lease_id) {leaseIndex = li; break;}
            }
            if (leaseIndex === -1) {
              rentErrors.push('The applicable lease could not be located; nothing was changed.');
            } else {
              leaseUpdate = {
                lease: applicable.lease,
                index: leaseIndex,
                row: buildLeaseRowFromColumns_(
                  TAB_SCHEMAS_.Leases.columns, mergedLease, applicable.lease.lease_id
                ),
              };
            }
          }
        }
      }
      if (rentErrors.length > 0) {
        return { success: false, tenant_id: tenantId, errors: rentErrors, warnings: warnings };
      }
    }

    // Audit before/after snapshot
    var before = isNew ? null : existing;
    var after = {};
    for (var c = 0; c < cols.length; c++) {
      after[cols[c]] = row[cols[c]];
    }

    var tenantUnchanged = !!before &&
      tenantBusinessSignature_(before) === tenantBusinessSignature_(after);
    var rentChanged = leaseUpdate !== null;

    // An unchanged edit must preserve the stored timestamp and write nothing
    // (FR-04). Consent/opt-out are managed by dedicated actions, so they are
    // excluded from the comparison. A rent-only change still writes the lease.
    if (tenantUnchanged && !rentChanged) {
      return {
        success: true,
        tenant_id: tenantId,
        isNew: false,
        unchanged: true,
        rent_updated: false,
        errors: [],
        warnings: warnings,
      };
    }

    // Fail closed on header drift (for example a workbook that predates the
    // occupancy column) before any persistent change. setRows_ writes cells in
    // schema order, so writing against an old header would misalign every row.
    if (!tenantUnchanged) {
      var headerCheck = verifyTabHeaders_('Tenants');
      if (headerCheck.exists && headerCheck.mismatches) {
        return {
          success: false, tenant_id: tenantId, errors: [
            'Tenants tab headers do not match the current schema; add the occupancy ' +
            'column between preferred_channel and updated_at before saving.',
          ],
          warnings: warnings,
        };
      }
    }

    // Prepare the in-memory rows and the exact audit payloads to persist.
    // A Tenant-save can touch both the Tenants and the Leases tabs; the durable
    // operation record lets a partial failure between those writes be detected
    // and recovered without inventing success or overwriting a later change.
    var plannedAudit = [];
    var writeIntent = [];
    if (!tenantUnchanged) {
      if (isNew) {
        tenants.push(after);
      } else {
        tenants[existingIndex] = after;
      }
      plannedAudit.push({
        action: isNew ? 'TENANT_CREATED' : 'TENANT_UPDATED',
        entity_type: 'TENANT', entity_id: tenantId,
        reason: 'Tenant ' + (isNew ? 'created' : 'updated'),
        before: before ? JSON.stringify(redactTenantAuditSnapshot_(before)) : null,
        after: JSON.stringify(redactTenantAuditSnapshot_(after)),
      });
      writeIntent.push({
        tab: 'Tenants', key: 'tenant_id', id: tenantId,
        kind: isNew ? 'create' : 'update',
        before_digest: before ? operationRowDigest_('Tenants', before) : '',
        after_digest: operationRowDigest_('Tenants', after),
      });
    }
    if (rentChanged) {
      var leaseAuditReason = 'Lease rent updated from tenant ' + tenantId;
      var moneySummary = leaseMoneyChangeSummary_(leaseUpdate.lease, leaseUpdate.row);
      if (moneySummary) {leaseAuditReason += ' — ' + moneySummary;}
      plannedAudit.push({
        action: 'LEASE_UPDATED', entity_type: 'LEASE', entity_id: leaseUpdate.lease.lease_id,
        reason: leaseAuditReason,
        before: JSON.stringify(leaseUpdate.lease),
        after: JSON.stringify(leaseUpdate.row),
      });
      writeIntent.push({
        tab: 'Leases', key: 'lease_id', id: leaseUpdate.lease.lease_id, kind: 'update',
        before_digest: operationRowDigest_('Leases', leaseUpdate.lease),
        after_digest: operationRowDigest_('Leases', leaseUpdate.row),
      });
    }

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('TENANT_SAVE', 'TENANT', tenantId, {
        summary: 'Tenant save for ' + tenantId + ' (' + writeIntent.length + ' record' +
          (writeIntent.length === 1 ? '' : 's') + ')',
        writes: writeIntent,
        audit: plannedAudit,
      });
    } catch (_startError) {
      return {
        success: false,
        tenant_id: tenantId,
        recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
        warnings: warnings,
      };
    }

    try {
      if (!tenantUnchanged) {
        applyRowWritesUnderLock_('Tenants', [{
          kind: isNew ? 'create' : 'update', key: tenantId, row: after,
        }]);
      }
      if (rentChanged) {
        applyRowWritesUnderLock_('Leases', [{
          kind: 'update', key: leaseUpdate.lease.lease_id, row: leaseUpdate.row,
        }]);
      }
      var businessEntries = [];
      for (var pa = 0; pa < plannedAudit.length; pa++) {
        businessEntries.push(buildAuditEntry_(
          plannedAudit[pa].action, plannedAudit[pa].entity_type, plannedAudit[pa].entity_id,
          plannedAudit[pa].before, plannedAudit[pa].after, plannedAudit[pa].reason, operation.actor
        ));
      }
      commitTrackedOperationUnderLock_(operation.operation_id, businessEntries, operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        tenant_id: tenantId, warnings: warnings,
      });
    }

    return {
      success: true,
      tenant_id: tenantId,
      isNew: isNew,
      unchanged: false,
      rent_updated: rentChanged,
      errors: [],
      warnings: warnings,
    };
  });
}

// =====================================================================
// SMS reminder authorization
// =====================================================================

/** Redacted snapshot used as AuditLog evidence for consent changes. */
function smsAuthorizationAuditSnapshot_(tenant) {
  return {
    sms_consent: normalizeConsentFlag_(tenant && tenant.sms_consent),
    sms_opt_out: normalizeConsentFlag_(tenant && tenant.sms_opt_out),
  };
}

/**
 * Authorize SMS reminders for one tenant after the owner verifies the
 * tenant's affirmative initials on the signed lease.
 * @param {Object} request - { tenant_id, lease_id, initials, confirmed }
 * @returns {Object}
 */
function authorizeTenantSms_(request) {
  requireOwner_();
  if (!request || typeof request !== 'object') {
    throw new Error('SMS authorization request is required.');
  }
  var tenantId = String(request.tenant_id || '').trim();
  if (!isValidId_('tenant_id', tenantId)) {
    return {
      success: false, changed: false, tenant_id: tenantId,
      errors: ['SMS authorization: invalid tenant_id format.'], warnings: [],
    };
  }

  return withLock_(function () {
    var allData = exportAllTabRows_();
    var tenants = allData.Tenants || [];
    var leases = allData.Leases || [];
    var matching = tenantRowIndexes_(tenants, tenantId);
    if (matching.length > 1) {
      return {
        success: false, changed: false, tenant_id: tenantId,
        errors: ['SMS authorization: ' + duplicateTenantError_(tenantId)], warnings: [],
      };
    }
    var index = matching.length === 1 ? matching[0] : -1;
    if (index === -1) {
      return {
        success: false, changed: false, tenant_id: tenantId,
        errors: ['SMS authorization: tenant ' + tenantId + ' not found.'], warnings: [],
      };
    }

    var tenant = tenants[index];
    var check = validateSmsAuthorizationRequest_(tenant, leases, request);
    if (!check.valid) {
      return {
        success: false, changed: false, tenant_id: tenantId,
        errors: check.errors, warnings: check.warnings,
      };
    }

    if (consentFlagIsTrue_(tenant.sms_consent)) {
      return {
        success: true, changed: false, already_authorized: true,
        tenant_id: tenantId, lease_id: check.lease_id,
        errors: [], warnings: check.warnings,
      };
    }

    var beforeDigest = operationRowDigest_('Tenants', tenant);
    var before = smsAuthorizationAuditSnapshot_(tenant);
    tenant.sms_consent = 'True';
    tenant.updated_at = new Date().toISOString();
    tenants[index] = tenant;
    var after = smsAuthorizationAuditSnapshot_(tenant);

    var reason = 'SMS reminders authorized after signed-lease initials attestation (' +
      check.initials + ') on lease ' + check.lease_id;
    if (consentFlagIsTrue_(tenant.sms_opt_out)) {
      reason += '; tenant opt-out remains active';
    }
    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('TENANT_SMS_AUTHORIZE', 'TENANT', tenantId, {
        summary: reason,
        writes: [{
          tab: 'Tenants', key: 'tenant_id', id: tenantId, kind: 'update',
          before_digest: beforeDigest, after_digest: operationRowDigest_('Tenants', tenant),
        }],
        audit: [{
          action: 'TENANT_SMS_AUTHORIZED', entity_type: 'TENANT', entity_id: tenantId,
          reason: reason, before: JSON.stringify(before), after: JSON.stringify(after),
        }],
      });
    } catch (_startError) {
      return {
        success: false, changed: false, tenant_id: tenantId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'], warnings: check.warnings,
      };
    }
    try {
      applyRowWritesUnderLock_('Tenants', [{
        kind: 'update', key: tenantId, row: tenant,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'TENANT_SMS_AUTHORIZED', 'TENANT', tenantId,
        JSON.stringify(before), JSON.stringify(after), reason, operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        tenant_id: tenantId, changed: false, warnings: check.warnings,
      });
    }

    return {
      success: true, changed: true, tenant_id: tenantId,
      lease_id: check.lease_id, errors: [], warnings: check.warnings,
    };
  });
}

/**
 * Authorize SMS reminders for several tenants in one atomic operation.
 * Every item is validated before any tenant is changed.
 * @param {Object} request - { tenants: [{tenant_id, lease_id, initials}], confirmed }
 * @returns {Object}
 */
function authorizeTenantsSms_(request) {
  requireOwner_();
  request = request || {};
  var items = request.tenants;
  if (!Array.isArray(items) || items.length === 0) {
    return {
      success: false, changed_count: 0, unchanged_count: 0,
      errors: ['SMS authorization: select at least one tenant.'], warnings: [],
    };
  }
  if (items.length > 100) {
    return {
      success: false, changed_count: 0, unchanged_count: 0,
      errors: ['SMS authorization: a bulk request may not exceed 100 tenants.'], warnings: [],
    };
  }

  return withLock_(function () {
    var allData = exportAllTabRows_();
    var tenants = allData.Tenants || [];
    var leases = allData.Leases || [];

    var tenantIndex = {};
    var duplicateIds = {};
    for (var i = 0; i < tenants.length; i++) {
      var rowId = tenants[i].tenant_id;
      if (Object.prototype.hasOwnProperty.call(tenantIndex, rowId)) {
        duplicateIds[rowId] = true;
      } else {
        tenantIndex[rowId] = i;
      }
    }

    var seen = {};
    var targets = [];
    var errors = [];
    var warnings = [];

    for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
      var item = items[itemIndex] || {};
      var tenantId = String(item.tenant_id || '').trim();
      if (!isValidId_('tenant_id', tenantId)) {
        errors.push('SMS authorization: invalid tenant_id format.');
        continue;
      }
      if (seen[tenantId]) {
        errors.push('SMS authorization: tenant ' + tenantId + ' was selected more than once.');
        continue;
      }
      seen[tenantId] = true;

      if (duplicateIds[tenantId]) {
        errors.push('SMS authorization: ' + duplicateTenantError_(tenantId));
        continue;
      }
      var index = tenantIndex[tenantId];
      if (index === undefined) {
        errors.push('SMS authorization: tenant ' + tenantId + ' not found.');
        continue;
      }

      var check = validateSmsAuthorizationRequest_(tenants[index], leases, {
        lease_id: item.lease_id,
        initials: item.initials,
        confirmed: request.confirmed,
      });
      if (!check.valid) {
        for (var e = 0; e < check.errors.length; e++) {
          errors.push('Tenant ' + tenantId + ': ' + check.errors[e].replace(/^SMS authorization: /, ''));
        }
      }
      for (var w = 0; w < check.warnings.length; w++) {
        warnings.push('Tenant ' + tenantId + ': ' + check.warnings[w].replace(/^SMS authorization: /, ''));
      }
      targets.push({ tenant_id: tenantId, index: index, check: check });
    }

    if (errors.length > 0) {
      return {
        success: false, changed_count: 0, unchanged_count: 0,
        changed_tenant_ids: [], unchanged_tenant_ids: [],
        errors: errors, warnings: warnings,
      };
    }

    var changed = [];
    var unchanged = [];
    var auditEntries = [];
    var auditPayloads = [];
    var writeIntent = [];
    var writeChanges = [];
    var now = new Date().toISOString();
    for (var t = 0; t < targets.length; t++) {
      var target = targets[t];
      var tenant = tenants[target.index];
      if (consentFlagIsTrue_(tenant.sms_consent)) {
        unchanged.push(target.tenant_id);
        continue;
      }
      var beforeDigest = operationRowDigest_('Tenants', tenant);
      var before = smsAuthorizationAuditSnapshot_(tenant);
      tenant.sms_consent = 'True';
      tenant.updated_at = now;
      tenants[target.index] = tenant;
      var after = smsAuthorizationAuditSnapshot_(tenant);
      var perTenantReason = 'SMS reminders authorized after signed-lease initials attestation (' +
        target.check.initials + ') on lease ' + target.check.lease_id +
        (consentFlagIsTrue_(tenant.sms_opt_out) ? '; tenant opt-out remains active' : '');
      changed.push(target.tenant_id);
      writeChanges.push({ kind: 'update', key: target.tenant_id, row: tenant });
      writeIntent.push({
        tab: 'Tenants', key: 'tenant_id', id: target.tenant_id, kind: 'update',
        before_digest: beforeDigest,
        after_digest: operationRowDigest_('Tenants', tenant),
      });
      auditPayloads.push({
        action: 'TENANT_SMS_AUTHORIZED', entity_type: 'TENANT', entity_id: target.tenant_id,
        reason: perTenantReason,
        before: JSON.stringify(before), after: JSON.stringify(after),
      });
      auditEntries.push(buildAuditEntry_(
        'TENANT_SMS_AUTHORIZED', 'TENANT', target.tenant_id,
        JSON.stringify(before), JSON.stringify(after), perTenantReason, currentActor_()
      ));
    }

    if (changed.length === 0) {
      return {
        success: true,
        changed_count: 0,
        unchanged_count: unchanged.length,
        changed_tenant_ids: changed,
        unchanged_tenant_ids: unchanged,
        errors: [], warnings: warnings,
      };
    }

    var bulkReason = 'Bulk SMS authorization recorded for ' + changed.length + ' tenant(s): ' +
      changed.join(', ') + '; initials attested per tenant.';
    var bulkEntry = buildAuditEntry_(
      'TENANT_SMS_AUTHORIZED_BULK', 'TENANT_BATCH', 'SMS_BULK',
      null, JSON.stringify({ tenant_ids: changed }), bulkReason
    );
    auditEntries.push(bulkEntry);
    auditPayloads.push({
      action: 'TENANT_SMS_AUTHORIZED_BULK', entity_type: 'TENANT_BATCH', entity_id: 'SMS_BULK',
      reason: bulkReason, before: null, after: JSON.stringify({ tenant_ids: changed }),
    });

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_(
        'TENANT_SMS_AUTHORIZE_BULK', 'TENANT_BATCH', 'SMS_BULK', {
          summary: bulkReason,
          writes: writeIntent,
          audit: auditPayloads,
        }
      );
    } catch (_startError) {
      return {
        success: false, changed_count: 0, unchanged_count: unchanged.length,
        changed_tenant_ids: [], unchanged_tenant_ids: unchanged,
        recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'], warnings: warnings,
      };
    }
    try {
      applyRowWritesUnderLock_('Tenants', writeChanges);
      commitTrackedOperationUnderLock_(operation.operation_id, auditEntries, operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        changed_count: 0, unchanged_count: unchanged.length,
        changed_tenant_ids: [], unchanged_tenant_ids: unchanged,
        warnings: warnings,
      });
    }

    return {
      success: true,
      changed_count: changed.length,
      unchanged_count: unchanged.length,
      changed_tenant_ids: changed,
      unchanged_tenant_ids: unchanged,
      errors: [], warnings: warnings,
    };
  });
}

/**
 * Disable SMS reminders for one tenant. This never clears sms_opt_out and
 * never changes the phone number.
 * @param {string} tenantId
 * @param {string=} reason
 * @returns {Object}
 */
function disableTenantSms_(tenantId, reason) {
  requireOwner_();
  tenantId = String(tenantId || '').trim();
  if (!isValidId_('tenant_id', tenantId)) {
    return {
      success: false, changed: false,
      errors: ['SMS authorization: invalid tenant_id format.'],
    };
  }

  return withLock_(function () {
    var allData = exportAllTabRows_();
    var tenants = allData.Tenants || [];
    var matching = tenantRowIndexes_(tenants, tenantId);
    if (matching.length > 1) {
      return {
        success: false, changed: false,
        errors: ['SMS authorization: ' + duplicateTenantError_(tenantId)],
      };
    }
    var index = matching.length === 1 ? matching[0] : -1;
    if (index === -1) {
      return {
        success: false, changed: false,
        errors: ['SMS authorization: tenant ' + tenantId + ' not found.'],
      };
    }

    var tenant = tenants[index];
    if (!consentFlagIsTrue_(tenant.sms_consent)) {
      return {
        success: true, changed: false, already_disabled: true,
        tenant_id: tenantId, errors: [],
      };
    }

    var beforeDigest = operationRowDigest_('Tenants', tenant);
    var before = smsAuthorizationAuditSnapshot_(tenant);
    tenant.sms_consent = 'False';
    tenant.updated_at = new Date().toISOString();
    tenants[index] = tenant;
    var after = smsAuthorizationAuditSnapshot_(tenant);
    var auditReason = String(reason || '').trim() || 'Owner disabled SMS authorization.';

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_(
        'TENANT_SMS_DISABLE', 'TENANT', tenantId, {
          summary: auditReason,
          writes: [{
            tab: 'Tenants', key: 'tenant_id', id: tenantId, kind: 'update',
            before_digest: beforeDigest, after_digest: operationRowDigest_('Tenants', tenant),
          }],
          audit: [{
            action: 'TENANT_SMS_AUTHORIZATION_DISABLED', entity_type: 'TENANT',
            entity_id: tenantId, reason: auditReason,
            before: JSON.stringify(before), after: JSON.stringify(after),
          }],
        }
      );
    } catch (_startError) {
      return {
        success: false, changed: false, tenant_id: tenantId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }
    try {
      applyRowWritesUnderLock_('Tenants', [{
        kind: 'update', key: tenantId, row: tenant,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'TENANT_SMS_AUTHORIZATION_DISABLED', 'TENANT', tenantId,
        JSON.stringify(before), JSON.stringify(after), auditReason, operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        tenant_id: tenantId, changed: false,
      });
    }

    return { success: true, changed: true, tenant_id: tenantId, errors: [] };
  });
}

/**
 * Record an owner-verified inbound STOP / opt-out for one tenant.
 *
 * This is the manual reconciliation path for a STOP received outside the
 * provider webhook: owner-controlled, confirmed, locked, audited and
 * idempotent. The opt-out is sticky and never clears consent or changes the
 * phone number. Only a masked provider reference is written to evidence.
 */
function reconcileSmsStop_(request) {
  requireOwner_();
  request = request || {};
  if (request.confirmed !== true) {
    return { success: false, changed: false, errors: ['Owner confirmation is required.'] };
  }
  var tenantId = String(request.tenant_id || '').trim();
  if (!isValidId_('tenant_id', tenantId)) {
    return { success: false, changed: false, errors: ['SMS opt-out: invalid tenant_id format.'] };
  }
  var reason = String(request.reason || '').trim();
  if (!reason) {
    return {
      success: false, changed: false,
      errors: ['A reason is required to record an inbound STOP.'],
    };
  }
  var providerRefMasked = maskTenantAuditContact_('SMS', request.provider_reference);

  return withLock_(function () {
    var tenants = exportAllTabRows_().Tenants || [];
    var indexes = tenantRowIndexes_(tenants, tenantId);
    if (indexes.length > 1) {
      return { success: false, changed: false, errors: [duplicateTenantError_(tenantId)] };
    }
    if (indexes.length === 0) {
      return {
        success: false, changed: false,
        errors: ['SMS opt-out: tenant ' + tenantId + ' not found.'],
      };
    }

    var tenant = tenants[indexes[0]];
    if (consentFlagIsTrue_(tenant.sms_opt_out)) {
      return {
        success: true, changed: false, already_opted_out: true,
        tenant_id: tenantId, errors: [],
      };
    }

    var beforeDigest = operationRowDigest_('Tenants', tenant);
    var before = smsAuthorizationAuditSnapshot_(tenant);
    tenant.sms_opt_out = 'True';
    tenant.updated_at = new Date().toISOString();
    tenants[indexes[0]] = tenant;
    var after = smsAuthorizationAuditSnapshot_(tenant);
    var auditReason = 'Owner-recorded inbound STOP' +
      (providerRefMasked ? ' (' + providerRefMasked + ')' : '') + ': ' + reason;

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_(
        'TENANT_SMS_OPT_OUT', 'TENANT', tenantId, {
          summary: auditReason,
          writes: [{
            tab: 'Tenants', key: 'tenant_id', id: tenantId, kind: 'update',
            before_digest: beforeDigest, after_digest: operationRowDigest_('Tenants', tenant),
          }],
          audit: [{
            action: 'TENANT_SMS_OPT_OUT_OWNER_RECONCILED', entity_type: 'TENANT',
            entity_id: tenantId, reason: auditReason,
            before: JSON.stringify(before), after: JSON.stringify(after),
          }],
        }
      );
    } catch (_startError) {
      return {
        success: false, changed: false, tenant_id: tenantId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }
    try {
      applyRowWritesUnderLock_('Tenants', [{
        kind: 'update', key: tenantId, row: tenant,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'TENANT_SMS_OPT_OUT_OWNER_RECONCILED', 'TENANT', tenantId,
        JSON.stringify(before), JSON.stringify(after), auditReason, operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        tenant_id: tenantId, changed: false,
      });
    }

    return { success: true, changed: true, tenant_id: tenantId, errors: [] };
  });
}

/**
 * Deactivate a tenant (set active = False).
 * @param {string} tenantId
 * @param {string} reason - Optional reason
 * @returns {Object} { success: boolean, errors: string[] }
 */
function deactivateTenant_(tenantId, reason) {
  requireOwner_();
  if (!isValidId_('tenant_id', tenantId)) {
    throw new Error('Invalid tenant_id format: ' + tenantId);
  }

  // Read, validate and write under one lock. A snapshot read before the lock
  // can overwrite a concurrent consent or opt-out change when it is written
  // back, and a duplicate tenant_id must be resolved before either row is
  // edited.
  return withLock_(function () {
    // exportAllTabRows_ tolerates a workbook without a Tenants tab, which is
    // still reported as "tenant not found" rather than an exception.
    var tenants = exportAllTabRows_().Tenants || [];
    var matching = tenantRowIndexes_(tenants, tenantId);
    if (matching.length > 1) {
      return { success: false, errors: [duplicateTenantError_(tenantId)] };
    }
    if (matching.length === 0) {
      return { success: false, errors: ['Tenant ' + tenantId + ' not found.'] };
    }

    var tenant = tenants[matching[0]];
    var beforeDigest = operationRowDigest_('Tenants', tenant);
    var before = JSON.stringify(redactTenantAuditSnapshot_(tenant));
    tenant.active = 'False';
    var after = JSON.stringify(redactTenantAuditSnapshot_(tenant));
    tenants[matching[0]] = tenant;

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('TENANT_DEACTIVATE', 'TENANT', tenantId, {
        summary: 'Tenant deactivated',
        writes: [{
          tab: 'Tenants', key: 'tenant_id', id: tenantId, kind: 'update',
          before_digest: beforeDigest,
          after_digest: operationRowDigest_('Tenants', tenant),
        }],
        audit: [{
          action: 'TENANT_DEACTIVATED', entity_type: 'TENANT', entity_id: tenantId,
          reason: reason || 'Tenant deactivated', before: before, after: after,
        }],
      });
    } catch (_startError) {
      return {
        success: false, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
      };
    }

    try {
      applyRowWritesUnderLock_('Tenants', [{
        kind: 'update', key: tenantId, row: tenant,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        'TENANT_DEACTIVATED', 'TENANT', tenantId, before, after,
        reason || 'Tenant deactivated', operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {});
    }

    return { success: true, errors: [] };
  });
}

// =====================================================================
// Lease operations
// =====================================================================

/**
 * Formatted Tenant Rent for display, or '—' when the tenant portion is
 * unrecorded (unknown). A conventional tenant equals Total Rent; a fully
 * subsidized tenant is $0.00; an unverified legacy row is never shown as a
 * confirmed zero.
 */
function tenantRentDollars_(lease) {
  var cents = parseNonNegativeCents_(lease && lease.tenant_rent_cents);
  return cents === null ? '—' : formatCents_(cents);
}

/**
 * List leases with optional filters, decorated with tenant names.
 * @param {Object} filters - { tenantId: string, status: string, renewalFilter: string }
 * @returns {Object[]}
 */
function listLeases_(filters) {
  requireOwner_();
  filters = filters || {};

  var allData = exportAllTabRows_();
  var leases = allData.Leases || [];
  var tenants = allData.Tenants || [];

  // Tenant name lookup
  var tenantNameMap = {};
  for (var i = 0; i < tenants.length; i++) {
    tenantNameMap[tenants[i].tenant_id] = tenants[i].name;
  }

  // Apply filters
  var results = [];
  for (var i = 0; i < leases.length; i++) {
    var l = leases[i];
    var include = true;

    if (filters.tenantId && l.tenant_id !== filters.tenantId) {include = false;}
    if (filters.status && l.status !== filters.status) {include = false;}

    if (!include) {continue;}

    results.push({
      lease_id: l.lease_id,
      tenant_id: l.tenant_id,
      tenant_name: tenantNameMap[l.tenant_id] || '',
      start_date: normalizeDateOnlyValue_(l.start_date),
      end_date: normalizeDateOnlyValue_(l.end_date),
      rent_cents: parseInt(l.rent_cents, 10) || 0,
      rent_dollars: formatCents_(l.rent_cents),
      tenant_rent_cents: parseNonNegativeCents_(l.tenant_rent_cents),
      tenant_rent_dollars: tenantRentDollars_(l),
      due_day: parseInt(l.due_day, 10) || 1,
      status: l.status,
      renewal_status: l.renewal_status || '',
      superseded_by_lease_id: l.superseded_by_lease_id || '',
      late_fee_policy_id: l.late_fee_policy_id || '',
      late_fee_cents: leaseLateFeeAmountCents_(l),
      late_fee_dollars: formatCents_(leaseLateFeeAmountCents_(l)),
      updated_at: normalizeTimestampValue_(l.updated_at),
      updated_at_display: formatAuditTimestamp_(l.updated_at),
    });
  }

  // Sort by start_date descending. compareDateOnly_ accepts Date values as
  // well as strings, so a stray Date can never break the lease list.
  results.sort(function (a, b) {
    return compareDateOnly_(b.start_date, a.start_date);
  });

  return results;
}

/**
 * Get a single lease by ID.
 * @param {string} leaseId
 * @returns {Object|null}
 */
function getLease_(leaseId) {
  requireOwner_();
  if (!isValidId_('lease_id', leaseId)) {
    throw new Error('Invalid lease_id format: ' + leaseId);
  }

  var allData = exportAllTabRows_();
  var leases = allData.Leases || [];

  for (var i = 0; i < leases.length; i++) {
    if (leases[i].lease_id === leaseId) {
      var l = leases[i];
      var tenantName = '';
      var tenants = allData.Tenants || [];
      for (var t = 0; t < tenants.length; t++) {
        if (tenants[t].tenant_id === l.tenant_id) {
          tenantName = tenants[t].name;
          break;
        }
      }

      return {
        lease_id: l.lease_id,
        tenant_id: l.tenant_id,
        tenant_name: tenantName,
        start_date: normalizeDateOnlyValue_(l.start_date),
        end_date: normalizeDateOnlyValue_(l.end_date),
        rent_cents: parseInt(l.rent_cents, 10) || 0,
        rent_dollars: formatCents_(l.rent_cents),
        tenant_rent_cents: parseNonNegativeCents_(l.tenant_rent_cents),
        tenant_rent_dollars: tenantRentDollars_(l),
        due_day: parseInt(l.due_day, 10) || 1,
        status: l.status,
        renewal_status: l.renewal_status || '',
        superseded_by_lease_id: l.superseded_by_lease_id || '',
        late_fee_policy_id: l.late_fee_policy_id || '',
        late_fee_cents: leaseLateFeeAmountCents_(l),
        late_fee_dollars: formatCents_(leaseLateFeeAmountCents_(l)),
        updated_at: normalizeTimestampValue_(l.updated_at),
      };
    }
  }
  return null;
}

/**
 * Save (create or update) a lease record.
 * @param {Object} data - Lease data
 * @returns {Object} { success: boolean, lease_id: string, errors: string[], warnings: string[] }
 */
function saveLease_(data) {
  requireOwner_();

  if (!data || typeof data !== 'object') {
    throw new Error('Lease data is required.');
  }

  // Read, validate, mutate and audit under one lock so a concurrent lease edit
  // cannot be silently overwritten and so affected supersession links are
  // validated against the state that is actually written.
  return withLock_(function () {
    migrateLeasesTabUnderLock_();

    var allData = exportAllTabRows_();
    var leases = allData.Leases || [];
    var tenants = allData.Tenants || [];

    var existingIndex = -1;
    var leaseId = data.lease_id;
    if (leaseId && isValidId_('lease_id', leaseId)) {
      for (var i = 0; i < leases.length; i++) {
        if (leases[i].lease_id === leaseId) {
          existingIndex = i;
          break;
        }
      }
    }

    var existing = existingIndex === -1 ? null : leases[existingIndex];
    var effective = {};
    for (var key in data) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        effective[key] = data[key];
      }
    }

    // Editing a lease must never erase its supersession link merely because
    // the form did not submit the field. Clearing is an explicit action.
    if (existing) {
      var submittedSuccessor = data.superseded_by_lease_id;
      if (data.clear_superseded === true) {
        effective.superseded_by_lease_id = '';
      } else if (submittedSuccessor === undefined || submittedSuccessor === null ||
                 String(submittedSuccessor).trim() === '') {
        effective.superseded_by_lease_id = existing.superseded_by_lease_id || '';
      }
    }

    // INC-10: the legacy late-fee policy link is no longer configurable from
    // the lease form (the single Late Fee Amount replaces it), but the stored
    // link is historical evidence and must not be silently erased on an edit
    // that no longer submits it.
    if (existing) {
      var submittedPolicy = data.late_fee_policy_id;
      if (submittedPolicy === undefined || submittedPolicy === null ||
          String(submittedPolicy).trim() === '') {
        effective.late_fee_policy_id = existing.late_fee_policy_id || '';
      }
    }

    // Validate the lease and its supersession link against current state.
    var validation = validateLeaseData_(effective, leases, tenants);
    var linkValidation = validateLeaseSupersession_(
      effective.lease_id || null,
      effective.tenant_id,
      effective.superseded_by_lease_id,
      effective.start_date,
      effective.end_date,
      leases
    );
    if (!linkValidation.valid) {
      validation.errors = validation.errors.concat(linkValidation.errors);
      validation.valid = false;
    }
    if (!validation.valid) {
      return {
        success: false, errors: validation.errors, warnings: validation.warnings,
        lease_id: null,
      };
    }

    var isNew = existingIndex === -1;
    if (isNew) {
      var existingIds = [];
      for (var j = 0; j < leases.length; j++) {
        existingIds.push(leases[j].lease_id);
      }
      leaseId = generateNextId_('lease_id', existingIds);
    }

    // Build row from schema columns.
    var cols = TAB_SCHEMAS_.Leases.columns;
    var row = buildLeaseRowFromColumns_(cols, effective, leaseId);

    var before = existing;
    var after = {};
    for (var c = 0; c < cols.length; c++) {
      after[cols[c]] = row[cols[c]];
    }

    // An unchanged edit must preserve the stored timestamp and write nothing
    // (FR-04).
    if (before && leaseBusinessSignature_(before) === leaseBusinessSignature_(after)) {
      return {
        success: true,
        lease_id: leaseId,
        isNew: false,
        unchanged: true,
        errors: [],
        warnings: validation.warnings,
      };
    }

    if (isNew) {
      leases.push(after);
    } else {
      leases[existingIndex] = after;
    }

    // An edit can invalidate a link held by another lease (for example by
    // changing this lease's tenant or end date). Refuse before writing.
    var affected = validateAffectedSupersessionLinks_(after, leases);
    if (!affected.valid) {
      return {
        success: false, errors: affected.errors, warnings: validation.warnings,
        lease_id: null,
      };
    }

    var leaseAuditReason = 'Lease ' + (isNew ? 'created' : 'updated') +
      ' for tenant ' + effective.tenant_id;
    if (!isNew) {
      var moneySummary = leaseMoneyChangeSummary_(before, after);
      if (moneySummary) {leaseAuditReason += ' — ' + moneySummary;}
    }
    var plannedAudit = {
      action: isNew ? 'LEASE_CREATED' : 'LEASE_UPDATED',
      entity_type: 'LEASE', entity_id: leaseId,
      reason: leaseAuditReason,
      before: before ? JSON.stringify(before) : null,
      after: JSON.stringify(after),
    };
    var writeIntent = {
      tab: 'Leases', key: 'lease_id', id: leaseId, kind: isNew ? 'create' : 'update',
      before_digest: before ? operationRowDigest_('Leases', before) : '',
      after_digest: operationRowDigest_('Leases', after),
    };

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_('LEASE_SAVE', 'LEASE', leaseId, {
        summary: 'Lease ' + (isNew ? 'created' : 'updated') + ' for tenant ' + effective.tenant_id,
        writes: [writeIntent],
        audit: [plannedAudit],
      });
    } catch (_startError) {
      return {
        success: false, lease_id: leaseId, recovery_required: false,
        errors: ['Changes were not saved because durable operation evidence could not ' +
          'be recorded. Nothing was changed.'],
        warnings: validation.warnings,
      };
    }

    try {
      applyRowWritesUnderLock_('Leases', [{
        kind: isNew ? 'create' : 'update', key: leaseId, row: after,
      }]);
      commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
        plannedAudit.action, plannedAudit.entity_type, plannedAudit.entity_id,
        plannedAudit.before, plannedAudit.after, plannedAudit.reason, operation.actor
      )], operation.actor);
    } catch (writeError) {
      return trackedMutationFailureResult_(operation.operation_id, writeError, {
        lease_id: leaseId, warnings: validation.warnings,
      });
    }

    return {
      success: true,
      lease_id: leaseId,
      isNew: isNew,
      unchanged: false,
      errors: [],
      warnings: validation.warnings,
    };
  });
}

/**
 * Read-only report of existing supersession problems. It never writes.
 * @returns {Object}
 */
function getLeaseSupersessionReport_() {
  requireOwner_();
  var leases = exportAllTabRows_().Leases || [];
  var linkCount = 0;
  for (var i = 0; i < leases.length; i++) {
    if (String(leases[i].superseded_by_lease_id || '').trim() !== '') {
      linkCount++;
    }
  }
  var invalidLinks = evaluateLeaseSupersessionLinks_(leases);
  var unresolvedOverlaps = findUnresolvedOverlappingActiveLeases_(leases);
  return {
    generated_at: new Date().toISOString(),
    lease_count: leases.length,
    supersession_link_count: linkCount,
    invalid_links: invalidLinks,
    unresolved_overlaps: unresolvedOverlaps,
    invalid_link_count: invalidLinks.length,
    unresolved_overlap_count: unresolvedOverlaps.length,
  };
}

// =====================================================================
// Private helpers
// =====================================================================

/**
 * Find the most recent active lease for a tenant from lease array.
 */
function findActiveLease_(leases) {
  var best = null;
  for (var i = 0; i < leases.length; i++) {
    var l = leases[i];
    if (l.status === 'ACTIVE' || l.status === 'FUTURE') {
      if (!best || compareDateOnly_(l.start_date, best.start_date) > 0) {
        best = l;
      }
    }
  }
  return best;
}

/**
 * Resolve the single lease whose rent the tenant management workflow may edit
 * for the current rent period. It reuses the same applicable-lease definition
 * as rent charging, so a historical, superseded or non-covering lease is never
 * edited. A missing or ambiguous result is returned as a safe refusal; the
 * caller never guesses which lease was meant.
 *
 * @returns {Object} { lease: Object|null, missing: boolean, ambiguous: boolean }
 */
function resolveApplicableLeaseForTenant_(leases, tenants, tenantId, period) {
  var eligible = eligibleLeasesForPeriod_(leases || [], tenants || [], period);
  var matches = [];
  for (var i = 0; i < eligible.length; i++) {
    if (eligible[i].tenant_id === tenantId) {matches.push(eligible[i]);}
  }
  if (matches.length === 1) {return { lease: matches[0], missing: false, ambiguous: false };}
  return { lease: null, missing: matches.length === 0, ambiguous: matches.length > 1 };
}

/**
 * Decorate a tenant with computed fields.
 */
function decorateTenant_(tenant, allData) {
  var props = allData.Properties || [];
  var leases = allData.Leases || [];
  var holds = allData.Holds || [];

  var propMap = {};
  for (var i = 0; i < props.length; i++) {
    propMap[props[i].property_id] = props[i];
  }

  var tenantLeases = [];
  for (var i = 0; i < leases.length; i++) {
    if (leases[i].tenant_id === tenant.tenant_id) {
      tenantLeases.push(leases[i]);
    }
  }

  var activeLease = findActiveLease_(tenantLeases);
  // The lease whose rent the tenant form may edit. This is the unique lease
  // applicable to the current period; missing/ambiguous is surfaced, never
  // guessed.
  var applicable = resolveApplicableLeaseForTenant_(
    leases, allData.Tenants || [], tenant.tenant_id, currentRentPeriod_()
  );

  var activeHolds = [];
  for (var i = 0; i < holds.length; i++) {
    if (holds[i].tenant_id === tenant.tenant_id &&
        (holds[i].active === 'True' || holds[i].active === true)) {
      activeHolds.push(holds[i]);
    }
  }

  var prop = propMap[tenant.property_id] || null;
  var pauseState = tenantReminderPauseState_(
    tenant, localDateString_(new Date(), getConfiguredTimeZone_())
  );

  return {
    tenant_id: tenant.tenant_id,
    name: tenant.name,
    first_name: tenant.first_name || '',
    last_name: tenant.last_name || '',
    property: tenant.property || (prop ? prop.property_label : ''),
    property_id: tenant.property_id,
    unit: tenant.unit || '',
    email: tenant.email || '',
    phone_e164: tenant.phone_e164 || '',
    city: tenant.city || '',
    state: tenant.state || '',
    zip: tenant.zip || '',
    active: normalizeActiveFlag_(tenant.active, false),
    email_allowed: tenant.email_allowed === 'True' || tenant.email_allowed === true,
    sms_consent: tenant.sms_consent === 'True' || tenant.sms_consent === true,
    sms_opt_out: tenant.sms_opt_out === 'True' || tenant.sms_opt_out === true,
    preferred_channel: tenant.preferred_channel || '',
    occupancy: normalizeOccupancy_(tenant.occupancy) || 'OCCUPIED',
    reminders_paused: pauseState.requested,
    reminders_paused_reason: pauseState.reason,
    reminders_paused_until: pauseState.until,
    reminders_pause_effective: pauseState.paused,
    reminders_pause_auto_resumed: pauseState.automatic_expiry,
    updated_at: normalizeTimestampValue_(tenant.updated_at),
    leases: tenantLeases.map(function (l) { return {
      lease_id: l.lease_id,
      start_date: normalizeDateOnlyValue_(l.start_date),
      end_date: normalizeDateOnlyValue_(l.end_date),
      rent_cents: parseInt(l.rent_cents, 10) || 0,
      rent_dollars: formatCents_(l.rent_cents),
      due_day: parseInt(l.due_day, 10) || 1,
      status: l.status,
      renewal_status: l.renewal_status || '',
      superseded_by_lease_id: l.superseded_by_lease_id || '',
    }; }),
    activeLease: activeLease ? {
      lease_id: activeLease.lease_id,
      start_date: normalizeDateOnlyValue_(activeLease.start_date),
      end_date: normalizeDateOnlyValue_(activeLease.end_date),
      rent_cents: parseInt(activeLease.rent_cents, 10) || 0,
      rent_dollars: formatCents_(activeLease.rent_cents),
      due_day: parseInt(activeLease.due_day, 10) || 1,
      status: activeLease.status,
      renewal_status: activeLease.renewal_status || '',
      superseded_by_lease_id: activeLease.superseded_by_lease_id || '',
    } : null,
    activeHolds: activeHolds.map(function (h) { return {
      hold_id: h.hold_id,
      reason: h.reason,
      rent_period_or_lease_id: h.rent_period_or_lease_id || '',
      created_at: normalizeTimestampValue_(h.created_at),
    }; }),
    // Rent shown/edited on the tenant form is read from and written to the
    // applicable lease. The Tenant record itself stores no rent amounts.
    applicable_lease_id: applicable.lease ? applicable.lease.lease_id : '',
    applicable_lease_missing: applicable.missing,
    applicable_lease_ambiguous: applicable.ambiguous,
    rent_cents: applicable.lease ? (parsePositiveCents_(applicable.lease.rent_cents) || 0) : null,
    tenant_rent_cents: applicable.lease
      ? parseNonNegativeCents_(applicable.lease.tenant_rent_cents) : null,
    rent_dollars: applicable.lease ? formatCents_(applicable.lease.rent_cents) : '',
    tenant_rent_dollars: applicable.lease ? tenantRentDollars_(applicable.lease) : '',
    propertyLabel: prop ? prop.property_label : (tenant.property || ''),
  };
}

/**
 * Build a row object from columns and input data.
 */
function buildRowFromColumns_(cols, data, tenantId) {
  var row = {};
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    if (col === 'tenant_id') {
      row[col] = tenantId;
    } else if (col === 'updated_at') {
      row[col] = new Date().toISOString();
    } else if (data[col] !== undefined) {
      row[col] = data[col];
    } else {
      row[col] = '';
    }
  }
  return row;
}

/**
 * Build a lease row from columns and input data.
 */
function buildLeaseRowFromColumns_(cols, data, leaseId) {
  var row = {};
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    if (col === 'lease_id') {
      row[col] = leaseId;
    } else if (col === 'updated_at') {
      row[col] = new Date().toISOString();
    } else if (col === 'late_fee_cents') {
      // New and edited leases default to zero ("no late fee applies") when the
      // value is omitted; the validated form always supplies an integer.
      row[col] = (data[col] === undefined || data[col] === null || data[col] === '')
        ? '0' : data[col];
    } else if (data[col] !== undefined) {
      row[col] = data[col];
    } else {
      row[col] = '';
    }
  }
  return row;
}

/**
 * Canonical signature of the landlord-editable tenant fields. Consent and
 * opt-out flags are managed by dedicated authorization actions, and updated_at
 * is a write timestamp, so neither participates in change detection.
 *
 * Activation and email flags are compared through normalizeActiveFlag_ so a
 * non-canonical stored value (for example 'TRUE', which the notification
 * engine already treats as inactive) does not register as a semantic change
 * and bump updated_at on an otherwise-unchanged save.
 */
function tenantBusinessSignature_(row) {
  return [
    String(row.name || '').trim(),
    String(row.first_name || '').trim(),
    String(row.last_name || '').trim(),
    String(row.property_id || '').trim(),
    String(row.unit || '').trim(),
    String(row.email || '').trim(),
    String(row.phone_e164 || '').trim(),
    String(row.city || '').trim(),
    String(row.state || '').trim(),
    String(row.zip || '').trim(),
    normalizeActiveFlag_(row.active, false),
    normalizeActiveFlag_(row.email_allowed, false),
    String(row.preferred_channel || '').trim(),
    normalizeOccupancy_(row.occupancy) || 'OCCUPIED',
  ].join('\u0001');
}

/**
 * Canonical signature of the landlord-editable lease fields. updated_at is a
 * write timestamp and is excluded.
 */
function leaseBusinessSignature_(row) {
  return [
    String(row.tenant_id || '').trim(),
    normalizeDateOnlyValue_(row.start_date),
    normalizeDateOnlyValue_(row.end_date),
    String(row.rent_cents === undefined || row.rent_cents === null ? '' : row.rent_cents).trim(),
    String(row.tenant_rent_cents === undefined || row.tenant_rent_cents === null
      ? '' : row.tenant_rent_cents).trim(),
    String(row.due_day === undefined || row.due_day === null ? '' : row.due_day).trim(),
    String(row.status || '').trim(),
    String(row.renewal_status || '').trim(),
    String(row.late_fee_cents === undefined || row.late_fee_cents === null
      ? '' : row.late_fee_cents).trim(),
    String(row.superseded_by_lease_id || '').trim(),
  ].join('\u0001');
}

/**
 * Plain-language previous→new summary of the monetary lease fields changed by a
 * save, for the AuditLog `reason`. Only actual changes are listed, so an
 * unchanged monetary field is never reported as a modification.
 */
function leaseMoneyChangeSummary_(before, after) {
  var fields = [
    { key: 'rent_cents', label: 'Total Rent' },
    { key: 'tenant_rent_cents', label: 'Tenant Rent' },
    { key: 'late_fee_cents', label: 'Late Fee' },
  ];
  var parts = [];
  for (var i = 0; i < fields.length; i++) {
    var key = fields[i].key;
    var b = before ? String(before[key] === undefined || before[key] === null
      ? '' : before[key]).trim() : '';
    var a = after ? String(after[key] === undefined || after[key] === null
      ? '' : after[key]).trim() : '';
    if (b !== a) {
      parts.push(fields[i].label + ' ' + leaseCentsDisplay_(b) + ' → ' + leaseCentsDisplay_(a));
    }
  }
  return parts.join('; ');
}

function leaseCentsDisplay_(value) {
  if (value === '' || value === undefined || value === null) {return 'unset';}
  var cents = parseInt(value, 10);
  if (isNaN(cents)) {return String(value);}
  return formatCents_(cents);
}

/**
 * Build an AuditLog row without assigning an audit_id.
 * Callers must hold the script lock.
 */
function buildAuditEntry_(action, entityType, entityId, before, after, reason, actor) {
  var entry = {};
  var cols = TAB_SCHEMAS_.AuditLog.columns;
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    if (col === 'at') {
      entry[col] = new Date().toISOString();
    } else if (col === 'actor') {
      entry[col] = actor || currentActor_();
    } else if (col === 'action') {
      entry[col] = action;
    } else if (col === 'entity_type') {
      entry[col] = entityType;
    } else if (col === 'entity_id') {
      entry[col] = entityId;
    } else if (col === 'reason') {
      entry[col] = reason || '';
    } else if (col === 'before_redacted') {
      entry[col] = before || '';
    } else if (col === 'after_redacted') {
      entry[col] = after || '';
    } else {
      entry[col] = '';
    }
  }
  return entry;
}

/**
 * Append audit entries while the caller already holds the script lock.
 * This avoids nesting LockService acquisition inside a mutation.
 */
function appendAuditEntriesUnderLock_(entries) {
  if (!entries || entries.length === 0) {return;}
  var audits = getSheetByName_('AuditLog') ? (getRows_('AuditLog') || []) : [];
  var existingIds = [];
  for (var i = 0; i < audits.length; i++) {
    existingIds.push(audits[i].audit_id);
  }

  var newRows = [];
  for (var e = 0; e < entries.length; e++) {
    var auditId = generateNextId_('audit_id', existingIds);
    existingIds.push(auditId);
    entries[e].audit_id = auditId;
    newRows.push(entries[e]);
  }

  // Append only the new audit rows; existing history is never rewritten.
  appendRows_('AuditLog', newRows);
}

/** Record one audit entry while the caller already holds the lock. */
function recordAuditUnderLock_(action, entityType, entityId, before, after, reason, actor) {
  appendAuditEntriesUnderLock_([
    buildAuditEntry_(action, entityType, entityId, before, after, reason, actor),
  ]);
}

/**
 * Write an audit log entry and acquire the lock itself.
 * Use recordAuditUnderLock_ from inside an existing withLock_ block.
 */
function recordAudit_(action, entityType, entityId, before, after, reason) {
  withLock_(function () {
    recordAuditUnderLock_(action, entityType, entityId, before, after, reason);
  });
}