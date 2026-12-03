/**
 * Read-only operational reporting (INC-12: FR-05 Ledger, FR-07 Notifications).
 *
 * The Ledger renders the existing AuditLog; the Notifications report renders
 * the existing SendLog and RunLog. There is no competing history store. Every
 * builder here is pure over an already-read snapshot so the owner-gated RPCs
 * stay thin and Node tests can exercise filtering, counting, formatting and
 * privacy/csv safeguards directly.
 *
 * Control rows written by Operations.gs (OPERATION_*) are excluded from the
 * Ledger business view; unresolved operations are surfaced separately.
 */

var REPORT_DEFAULT_PAGE_SIZE_ = 50;
var REPORT_MAX_PAGE_SIZE_ = 200;
var REPORT_CSV_MAX_ROWS_ = 20000;

/**
 * Read a report tab. A missing optional tab is a legitimate empty history,
 * but a genuine read error propagates so the report fails visibly instead of
 * presenting a read failure as "no records".
 */
function reportSafeRows_(tabName) {
  if (!getSheetByName_(tabName)) {return [];}
  return getRows_(tabName) || [];
}

function reportText_(value) {
  return String(value === undefined || value === null ? '' : value);
}

function reportTrim_(value) {
  return reportText_(value).trim();
}

/** True for Operations.gs control rows, which are not business events. */
function reportIsControlAudit_(row) {
  return reportTrim_(row && row.entity_type) === OPERATION_ENTITY_TYPE_ ||
    reportTrim_(row && row.action).indexOf('OPERATION_') === 0;
}

/** YYYY-MM-DD as recorded for a timestamp, for date-range filtering. */
function reportDateOnly_(value) {
  var normalized = normalizeTimestampValue_(value);
  if (!normalized) {return '';}
  var match = normalized.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function reportEpochMs_(value) {
  var ms = Date.parse(normalizeTimestampValue_(value));
  return isFinite(ms) ? ms : 0;
}

// ---------------------------------------------------------------------------
// Ledger: plain-language rendering
// ---------------------------------------------------------------------------

var LEDGER_ACTION_LABELS_ = {
  TENANT_CREATED: 'Tenant added',
  TENANT_UPDATED: 'Tenant updated',
  TENANT_DEACTIVATED: 'Tenant deactivated',
  TENANT_SMS_AUTHORIZED: 'SMS reminders authorized',
  TENANT_SMS_AUTHORIZED_BULK: 'SMS reminders authorized (bulk)',
  TENANT_SMS_AUTHORIZATION_DISABLED: 'SMS reminders disabled',
  TENANT_SMS_OPT_OUT_OWNER_RECONCILED: 'SMS opt-out recorded',
  TENANT_REMINDERS_PAUSED: 'Reminders paused',
  TENANT_REMINDERS_RESUMED: 'Reminders resumed',
  LEASE_CREATED: 'Lease added',
  LEASE_UPDATED: 'Lease updated',
  PROPERTY_CREATED: 'Property added',
  PROPERTY_UPDATED: 'Property updated',
  PROPERTY_DEACTIVATED: 'Property deactivated',
  OUTSTANDING_RENT_SAVED: 'Outstanding rent recorded',
  PAYMENT_RECONCILED: 'Payment reconciled',
  PAYMENT_REVERSED: 'Payment reversed',
  PAYMENT_REPLACED: 'Payment replaced',
  RENT_CHARGES_GENERATED: 'Rent charges generated',
  LATE_FEE_CANDIDATES_GENERATED: 'Late-fee candidates generated',
  LATE_FEE_APPROVED: 'Late fee approved',
  LATE_FEE_WAIVED: 'Late fee waived',
  LATE_FEE_ADJUSTED: 'Late fee adjusted',
  FEE_POLICY_CREATED: 'Late-fee policy created',
  FEE_POLICY_UPDATED: 'Late-fee policy updated',
  HOLD_PLACED: 'Dispute hold placed',
  HOLD_CLEARED: 'Dispute hold cleared',
  RECONCILIATION_MARKED_READY: 'Month marked ready',
  IMPORT_APPLIED: 'Data import applied',
  IMPORT_PARTIAL: 'Data import partially applied',
  BACKUP_CREATED: 'Backup created',
  BACKUP_VERIFIED: 'Backup verified',
  BACKUP_FAILED: 'Backup operation failed',
  BACKUP_RESTORED: 'Backup restored',
  BACKUP_RESTORE_FAILED: 'Backup restore failed',
  NOTIFICATION_DRY_RUN: 'Reminder preview recorded',
  NOTIFICATION_DRY_RUN_FAILED: 'Reminder preview failed',
  NOTIFICATION_EVENT_RESERVED: 'Reminder delivery reserved',
  NOTIFICATION_EVENT_SUBMITTING: 'Reminder submission begun',
  NOTIFICATION_EVENT_FINALIZED: 'Reminder delivery finalized',
  EMAIL_OWNER_TRANSITION: 'Email delivery status updated',
  SMS_DELIVERY_STATUS_UPDATED: 'SMS delivery status updated',
};

/** Plain-language label for an action code. Never exposes the raw code alone. */
function ledgerActionLabel_(action) {
  var code = reportTrim_(action);
  if (LEDGER_ACTION_LABELS_[code]) {return LEDGER_ACTION_LABELS_[code];}
  var words = code.replace(/_/g, ' ').toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Recorded action';
}

function ledgerCategoryForAction_(action) {
  var code = reportTrim_(action).toUpperCase();
  if (code.indexOf('PROPERTY_') === 0) {return 'PROPERTY';}
  if (code.indexOf('TENANT_') === 0) {return 'TENANT';}
  if (code.indexOf('LEASE_') === 0) {return 'LEASE';}
  if (/^(OUTSTANDING_RENT_|PAYMENT_|CHARGE_|RENT_CHARGES_|LATE_FEE_|FEE_POLICY_|HOLD_|RECONCILIATION_)/.test(code)) {
    return 'FINANCIAL';
  }
  if (/^(NOTIFICATION_|EMAIL_|SMS_|SEND_)/.test(code)) {return 'NOTIFICATION';}
  if (code.indexOf('IMPORT_') === 0) {return 'IMPORT';}
  if (code.indexOf('BACKUP_') === 0) {return 'ADMIN';}
  return 'OTHER';
}

function ledgerParseSnapshot_(value) {
  var text = reportTrim_(value);
  if (!text || text.charAt(0) !== '{') {return null;}
  try {
    var parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_e) {
    return null;
  }
}

function ledgerCentsLabel_(value) {
  var cents = parseInt(value, 10);
  return isFinite(cents) ? formatCents_(cents) : '—';
}

var LEDGER_FIELD_LABELS_ = {
  TENANT: [
    { key: 'property_id', label: 'Property' },
    { key: 'unit', label: 'Unit' },
    { key: 'active', label: 'Active' },
    { key: 'email_allowed', label: 'Email reminders' },
    { key: 'sms_consent', label: 'SMS reminders' },
    { key: 'sms_opt_out', label: 'SMS opt-out' },
    { key: 'reminders_paused', label: 'Reminder pause' },
    { key: 'reminders_paused_reason', label: 'Pause reason' },
    { key: 'reminders_paused_until', label: 'Resume date' },
  ],
  LEASE: [
    { key: 'rent_cents', label: 'Total Rent', money: true },
    { key: 'tenant_rent_cents', label: 'Tenant Rent', money: true },
    { key: 'late_fee_cents', label: 'Late Fee Amount', money: true },
    { key: 'start_date', label: 'Start date' },
    { key: 'end_date', label: 'End date' },
    { key: 'due_day', label: 'Due day' },
    { key: 'status', label: 'Status' },
    { key: 'renewal_status', label: 'Renewal status' },
    { key: 'superseded_by_lease_id', label: 'Superseded by' },
  ],
  PROPERTY: [
    { key: 'property_label', label: 'Name' },
    { key: 'address_1', label: 'Address' },
    { key: 'unit', label: 'Unit' },
    { key: 'city', label: 'City' },
    { key: 'state', label: 'State' },
    { key: 'zip', label: 'ZIP' },
    { key: 'active', label: 'Active' },
  ],
  OUTSTANDING_RENT: [
    { key: 'amount_cents', label: 'Outstanding rent', money: true },
    { key: 'as_of_date', label: 'As of' },
    { key: 'rent_period', label: 'Rent period' },
  ],
  CHARGE: [
    { key: 'amount_cents', label: 'Amount', money: true },
    { key: 'status', label: 'Status' },
    { key: 'rent_period', label: 'Rent period' },
  ],
  PAYMENT: [
    { key: 'amount_cents', label: 'Amount', money: true },
    { key: 'status', label: 'Status' },
    { key: 'received_date', label: 'Received' },
  ],
};

function ledgerFieldFormat_(field, value) {
  var text = reportTrim_(value);
  if (!text) {return '—';}
  if (field.money) {return ledgerCentsLabel_(value);}
  return text;
}

/** Previous vs new values for the fields a business event changed. */
function ledgerValueDiff_(entityType, before, after) {
  var fields = LEDGER_FIELD_LABELS_[reportTrim_(entityType).toUpperCase()] || [];
  var previous = [];
  var next = [];
  for (var i = 0; i < fields.length; i++) {
    var field = fields[i];
    var b = before ? reportTrim_(before[field.key]) : '';
    var a = after ? reportTrim_(after[field.key]) : '';
    if (b === a) {continue;}
    if (before) {previous.push({ label: field.label, value: ledgerFieldFormat_(field, b) });}
    if (after) {next.push({ label: field.label, value: ledgerFieldFormat_(field, a) });}
  }
  // Contact values are stored masked; surface the change without the value.
  if (reportTrim_(entityType).toUpperCase() === 'TENANT') {
    if (before && after &&
        reportTrim_(before.email_masked) !== reportTrim_(after.email_masked)) {
      previous.push({ label: 'Email', value: reportTrim_(before.email_masked) || '—' });
      next.push({ label: 'Email', value: reportTrim_(after.email_masked) || '—' });
    }
    if (before && after &&
        reportTrim_(before.phone_masked) !== reportTrim_(after.phone_masked)) {
      previous.push({ label: 'Phone', value: reportTrim_(before.phone_masked) || '—' });
      next.push({ label: 'Phone', value: reportTrim_(after.phone_masked) || '—' });
    }
  }
  return { previous: previous, next: next };
}

/**
 * A readable one-line description. Monetary changes read as
 * "Tenant Rent changed from $450.00 to $500.00." rather than raw JSON.
 */
function ledgerEntryDescription_(label, entityType, diff, reason) {
  // A creation has no previous values; the recorded reason (for example
  // "Tenant created") is the clearest description. Unparseable historical
  // rows also fall back to the reason or the plain-language label.
  if (diff.previous.length === 0) {return ledgerCleanReason_(reason) || label;}
  var parts = [];
  for (var i = 0; i < diff.next.length; i++) {
    var field = diff.next[i];
    var prev = '';
    for (var p = 0; p < diff.previous.length; p++) {
      if (diff.previous[p].label === field.label) {prev = diff.previous[p].value; break;}
    }
    if (prev && /^\$/.test(field.value) && /^\$/.test(prev)) {
      parts.push(field.label + ' changed from ' + prev + ' to ' + field.value);
    } else if (prev) {
      parts.push(field.label + ' changed');
    } else {
      parts.push(field.label + ' set');
    }
  }
  if (parts.length > 0) {return parts.join('; ') + '.';}
  var cleanReason = ledgerCleanReason_(reason);
  return cleanReason || label;
}

function ledgerCleanReason_(reason) {
  return reportTrim_(reason)
    .replace(/\s*\[op OP-\d{5}\]/g, '')
    .trim();
}

function ledgerOperationId_(reason) {
  var match = reportTrim_(reason).match(/\[op (OP-\d{5})\]/);
  return match ? match[1] : '';
}

function ledgerSnapshotTenantId_(entityType, entityId, before, after) {
  var type = reportTrim_(entityType).toUpperCase();
  if (type === 'TENANT') {return reportTrim_(entityId);}
  var source = after || before || {};
  return reportTrim_(source.tenant_id);
}

function ledgerSnapshotPropertyId_(entityType, entityId, before, after) {
  var type = reportTrim_(entityType).toUpperCase();
  if (type === 'PROPERTY') {return reportTrim_(entityId);}
  var source = after || before || {};
  return reportTrim_(source.property_id);
}

function ledgerEntryForAudit_(row, tenantMap, propertyMap, timeZone) {
  var action = reportTrim_(row.action);
  var entityType = reportTrim_(row.entity_type).toUpperCase();
  var entityId = reportTrim_(row.entity_id);
  var before = ledgerParseSnapshot_(row.before_redacted);
  var after = ledgerParseSnapshot_(row.after_redacted);
  var diff = ledgerValueDiff_(entityType, before, after);
  var label = ledgerActionLabel_(action);
  var tenantId = ledgerSnapshotTenantId_(entityType, entityId, before, after);
  var propertyId = ledgerSnapshotPropertyId_(entityType, entityId, before, after);
  var tenant = tenantId ? tenantMap[tenantId] : null;
  var property = propertyId ? propertyMap[propertyId] : null;
  // Prefer a value recorded in the event snapshot. A current property label is
  // explicitly labeled as current so a later rename or reassignment is never
  // presented as the historical state.
  var propertyLabel = '';
  var propertyBasis = 'UNAVAILABLE';
  if (entityType === 'PROPERTY') {
    var snapshot = after || before || {};
    if (reportTrim_(snapshot.property_label)) {
      propertyLabel = reportTrim_(snapshot.property_label);
      propertyBasis = 'RECORDED';
    } else if (property) {
      propertyLabel = reportTrim_(property.property_label) || reportTrim_(property.address_1);
      propertyBasis = 'CURRENT';
    }
  } else if (property) {
    propertyLabel = reportTrim_(property.property_label) || reportTrim_(property.address_1);
    propertyBasis = 'CURRENT';
  } else if (propertyId) {
    propertyLabel = propertyId;
    propertyBasis = 'ID_ONLY';
  }
  var at = normalizeTimestampValue_(row.at);
  return {
    audit_id: reportTrim_(row.audit_id),
    at: at,
    at_display: formatAuditTimestamp_(row.at, timeZone),
    at_epoch: reportEpochMs_(row.at),
    action: action,
    operation_label: label,
    category: ledgerCategoryForAction_(action),
    entity_type: entityType,
    entity_id: entityId,
    tenant_id: tenantId,
    tenant_name: tenant ? reportTrim_(tenant.name) : (tenantId || ''),
    tenant_name_basis: tenant ? 'CURRENT' : (tenantId ? 'ID_ONLY' : 'UNAVAILABLE'),
    property_id: propertyId,
    property_label: propertyLabel,
    property_basis: propertyBasis,
    actor: reportTrim_(row.actor) || 'unknown',
    description: (action === 'TENANT_REMINDERS_PAUSED' || action === 'TENANT_REMINDERS_RESUMED')
      ? (label + (ledgerCleanReason_(row.reason) ? ' — ' + ledgerCleanReason_(row.reason) : ''))
      : ledgerEntryDescription_(label, entityType, diff, row.reason),
    previous: diff.previous,
    next: diff.next,
    reason: ledgerCleanReason_(row.reason),
    operation_id: ledgerOperationId_(row.reason),
    recovery: '',
  };
}

/** Apply Ledger filters. Pure over the mapped entry list. */
function ledgerFilterEntries_(entries, filters) {
  filters = filters || {};
  var from = reportTrim_(filters.from);
  var to = reportTrim_(filters.to);
  var category = reportTrim_(filters.category).toUpperCase();
  var action = reportTrim_(filters.action).toUpperCase();
  var propertyId = reportTrim_(filters.propertyId);
  var tenantId = reportTrim_(filters.tenantId);
  var actor = reportTrim_(filters.actor).toLowerCase();
  var search = reportTrim_(filters.search).toLowerCase();
  var out = [];
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    var day = reportDateOnly_(e.at);
    if (from && day && day < from) {continue;}
    if (to && day && day > to) {continue;}
    if (category && category !== 'ALL' && e.category !== category) {continue;}
    if (action && e.action !== action) {continue;}
    if (propertyId && e.property_id !== propertyId) {continue;}
    if (tenantId && e.tenant_id !== tenantId) {continue;}
    if (actor && e.actor.toLowerCase().indexOf(actor) === -1) {continue;}
    if (search) {
      var haystack = [
        e.operation_label, e.description, e.reason, e.entity_id, e.entity_type,
        e.tenant_name, e.property_label, e.actor, e.action, e.operation_id,
      ].join(' ').toLowerCase();
      if (haystack.indexOf(search) === -1) {continue;}
    }
    out.push(e);
  }
  return out;
}

function ledgerSortEntries_(entries, sort) {
  var direction = reportTrim_(sort).toLowerCase() === 'oldest' ? 1 : -1;
  return entries.slice().sort(function (a, b) {
    if (a.at_epoch !== b.at_epoch) {return (a.at_epoch - b.at_epoch) * direction;}
    return (a.audit_id < b.audit_id ? -1 : 1) * direction;
  });
}

/**
 * Build the filtered, sorted Ledger rows. Excludes Operations control rows.
 */
function buildLedgerEntries_(data, filters) {
  var tenantMap = ledgerIndex_(data.Tenants || [], 'tenant_id');
  var propertyMap = ledgerIndex_(data.Properties || [], 'property_id');
  var timeZone = getConfiguredTimeZone_();
  var entries = [];
  var auditRows = data.AuditLog || [];
  for (var i = 0; i < auditRows.length; i++) {
    if (reportIsControlAudit_(auditRows[i])) {continue;}
    entries.push(ledgerEntryForAudit_(auditRows[i], tenantMap, propertyMap, timeZone));
  }
  return ledgerSortEntries_(ledgerFilterEntries_(entries, filters), filters && filters.sort);
}

function reportPageBounds_(filters, total) {
  var pageSize = parseInt(filters && filters.pageSize, 10);
  if (!isFinite(pageSize) || pageSize <= 0) {pageSize = REPORT_DEFAULT_PAGE_SIZE_;}
  if (pageSize > REPORT_MAX_PAGE_SIZE_) {pageSize = REPORT_MAX_PAGE_SIZE_;}
  var page = parseInt(filters && filters.page, 10);
  if (!isFinite(page) || page < 1) {page = 1;}
  var pageCount = Math.max(1, Math.ceil(total / pageSize));
  if (page > pageCount) {page = pageCount;}
  var start = (page - 1) * pageSize;
  return { page: page, pageSize: pageSize, pageCount: pageCount, start: start, end: start + pageSize };
}

/** Owner-gated Ledger read. Read-only; never changes a record. */
function getLedgerEntries_(filters) {
  requireOwner_();
  filters = filters || {};
  var data = {
    AuditLog: reportSafeRows_('AuditLog'),
    Tenants: reportSafeRows_('Tenants'),
    Properties: reportSafeRows_('Properties'),
  };
  var entries = buildLedgerEntries_(data, filters);
  var bounds = reportPageBounds_(filters, entries.length);
  return {
    success: true,
    entries: entries.slice(bounds.start, bounds.end),
    total_matches: entries.length,
    page: bounds.page,
    page_size: bounds.pageSize,
    page_count: bounds.pageCount,
    time_zone: getConfiguredTimeZone_(),
    errors: [],
  };
}

function ledgerCsvRows_(entries) {
  var rows = [];
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    rows.push([
      e.at_display, e.operation_label, e.category,
      e.property_label, e.property_basis, e.tenant_name, e.tenant_name_basis,
      e.description, e.actor, e.entity_type, e.entity_id,
      ledgerJoinValues_(e.previous), ledgerJoinValues_(e.next),
      e.reason, e.operation_id,
    ]);
  }
  return rows;
}

function ledgerJoinValues_(values) {
  var parts = [];
  for (var i = 0; i < (values || []).length; i++) {
    parts.push(values[i].label + ': ' + values[i].value);
  }
  return parts.join('; ');
}

/** Owner-gated Ledger CSV export of every matching row (not just one page). */
function getLedgerCsv_(filters) {
  requireOwner_();
  filters = filters || {};
  var data = {
    AuditLog: reportSafeRows_('AuditLog'),
    Tenants: reportSafeRows_('Tenants'),
    Properties: reportSafeRows_('Properties'),
  };
  var entries = buildLedgerEntries_(data, filters);
  var truncated = entries.length > REPORT_CSV_MAX_ROWS_;
  if (truncated) {entries = entries.slice(0, REPORT_CSV_MAX_ROWS_);}
  var csv = reportBuildCsv_([
    'Date & Time', 'Operation', 'Category', 'Property', 'Property basis',
    'Tenant', 'Tenant name basis', 'Details',
    'Performed By', 'Entity type', 'Entity ID', 'Previous values', 'New values',
    'Reason', 'Operation ID',
  ], ledgerCsvRows_(entries));
  return {
    success: true,
    filename: 'ledger-' + localDateString_(new Date(), getConfiguredTimeZone_()) + '.csv',
    csv: csv,
    row_count: entries.length,
    truncated: truncated,
    errors: [],
  };
}

// ---------------------------------------------------------------------------
// CSV helpers (shared by Ledger and Notifications exports)
// ---------------------------------------------------------------------------

/**
 * CSV-escape one value. Leading =, +, -, @, tab or CR is prefixed with an
 * apostrophe so a spreadsheet cannot execute it as a formula.
 */
function reportCsvCell_(value) {
  var text = value === undefined || value === null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {text = "'" + text;}
  if (/[",\r\n]/.test(text)) {text = '"' + text.replace(/"/g, '""') + '"';}
  return text;
}

function reportBuildCsv_(headers, rows) {
  var lines = [headers.map(reportCsvCell_).join(',')];
  for (var i = 0; i < (rows || []).length; i++) {
    lines.push(rows[i].map(reportCsvCell_).join(','));
  }
  return lines.join('\r\n');
}

// ---------------------------------------------------------------------------
// Notifications reporting (FR-07)
// ---------------------------------------------------------------------------

var NOTIFICATION_TYPE_LABELS_ = {
  UPCOMING_RENT: 'Upcoming rent',
  OVERDUE_RENT: 'Late payment',
  LEASE_RENEWAL: 'Lease expiration',
};

function notificationReportTypeLabel_(type) {
  var code = reportTrim_(type).toUpperCase();
  return NOTIFICATION_TYPE_LABELS_[code] || (code ? code.replace(/_/g, ' ').toLowerCase() : 'Unknown');
}

/** Execution mode derived from the run id the dispatcher already records. */
function notificationExecutionMode_(runId) {
  var id = reportTrim_(runId).toUpperCase();
  if (/-SMSLIVE(?:-R\d+)?$/.test(id) || /-LIVE(?:-R\d+)?$/.test(id)) {return 'LIVE';}
  if (/-SMSTEST(?:-R\d+)?$/.test(id) || /-TEST(?:-R\d+)?$/.test(id)) {return 'TEST';}
  if (/-DRY(?:-R\d+)?$/.test(id)) {return 'DRY';}
  return 'UNKNOWN';
}

function notificationModeLabel_(mode) {
  if (mode === 'LIVE') {return 'Live';}
  if (mode === 'TEST') {return 'Test';}
  if (mode === 'DRY') {return 'Preview (dry run)';}
  return 'Unknown';
}

/**
 * Evidence-based status. A confirmed submission and the latest delivery
 * outcome are separate facts:
 *
 *   ACCEPTED     provider/email service accepted the message; delivery not established
 *   DELIVERED    genuine delivery receipt (also proves acceptance)
 *   UNDELIVERED  accepted earlier, then the provider reported non-delivery; the
 *                submission is not erased. Without recorded provider evidence
 *                (a provider reference) the submission is not counted.
 *   FAILED       the attempt ended without confirmed acceptance
 *   UNKNOWN_*    the logs cannot establish whether the provider accepted
 *
 * Provider acceptance is never labeled Delivered; an ambiguous outcome is never
 * labeled Failed or Delivered.
 */
function notificationStatusEvidence_(channel, status, providerId) {
  var ch = reportTrim_(channel).toUpperCase();
  var code = reportTrim_(status).toUpperCase();
  var acceptedEvidence = reportTrim_(providerId) !== '';
  if (code === 'DELIVERED') {
    return {
      label: 'Delivered', submitted: true, delivered: true, undelivered: false,
      failed: false, unknown: false,
      submission: 'CONFIRMED', delivery: 'DELIVERED',
    };
  }
  if (code === 'UNDELIVERED') {
    if (!acceptedEvidence) {
      // The terminal status alone does not prove the provider ever accepted the
      // message (for example a legacy row without a provider reference).
      return {
        label: 'Undelivered — submission not established',
        submitted: false, delivered: false, undelivered: false,
        failed: false, unknown: true,
        submission: 'UNKNOWN', delivery: 'UNDELIVERED',
      };
    }
    return {
      label: 'Accepted, then undelivered',
      submitted: true, delivered: false, undelivered: true,
      failed: false, unknown: false,
      submission: 'CONFIRMED', delivery: 'UNDELIVERED',
    };
  }
  if (code === 'ACCEPTED') {
    return {
      label: ch === 'SMS' ? 'Submitted to provider' : 'Submitted to email service',
      submitted: true, delivered: false, undelivered: false,
      failed: false, unknown: false,
      submission: 'CONFIRMED', delivery: 'NOT_ESTABLISHED',
    };
  }
  if (code === 'SUBMITTING' || code === 'RESERVED') {
    return {
      label: 'Submission in progress', submitted: false, delivered: false,
      undelivered: false, failed: false, unknown: false,
      submission: 'PENDING', delivery: 'NOT_ESTABLISHED',
    };
  }
  if (code === 'FAILED') {
    return {
      label: 'Failed', submitted: false, delivered: false, undelivered: false,
      failed: true, unknown: false,
      submission: 'NOT_CONFIRMED', delivery: 'NOT_ESTABLISHED',
    };
  }
  if (code === 'UNKNOWN_REVIEW') {
    return {
      label: 'Outcome unknown — needs review', submitted: false, delivered: false,
      undelivered: false, failed: false, unknown: true,
      submission: 'UNKNOWN', delivery: 'UNKNOWN',
    };
  }
  if (code === 'SUPPRESSED' || code === 'HELD') {
    return {
      label: 'Not sent', submitted: false, delivered: false, undelivered: false,
      failed: false, unknown: false,
      submission: 'NOT_SENT', delivery: 'NOT_ESTABLISHED',
    };
  }
  if (code === 'BLOCKED') {
    return {
      label: 'Blocked', submitted: false, delivered: false, undelivered: false,
      failed: false, unknown: false,
      submission: 'NOT_SENT', delivery: 'NOT_ESTABLISHED',
    };
  }
  return {
    label: code ? 'Unknown (' + code.replace(/_/g, ' ').toLowerCase() + ')' : 'Unknown',
    submitted: false, delivered: false, undelivered: false, failed: false, unknown: true,
    submission: 'UNKNOWN', delivery: 'UNKNOWN',
  };
}

function notificationSubmissionLabel_(status) {
  if (status === 'CONFIRMED') {return 'Confirmed';}
  if (status === 'PENDING') {return 'In progress';}
  if (status === 'NOT_SENT') {return 'Not sent';}
  if (status === 'NOT_CONFIRMED') {return 'Not accepted';}
  return 'Not established';
}

function notificationDeliveryLabel_(status) {
  if (status === 'DELIVERED') {return 'Delivered';}
  if (status === 'UNDELIVERED') {return 'Undelivered';}
  if (status === 'UNKNOWN') {return 'Unknown';}
  return 'Not established';
}

/** Never recompute a historical amount from current settings. */
function notificationAmountLabel_(noticeType, snapshot) {
  if (reportTrim_(noticeType).toUpperCase() === 'LEASE_RENEWAL') {
    return { cents: null, label: 'Not applicable' };
  }
  var text = reportTrim_(snapshot);
  if (!text) {return { cents: null, label: 'Unavailable' };}
  var cents = parseInt(text, 10);
  if (!isFinite(cents) || cents < 0) {return { cents: null, label: 'Unavailable' };}
  return { cents: cents, label: formatCents_(cents) };
}

function notificationRecordForRow_(row, tenantMap, propertyMap, timeZone) {
  var channel = reportTrim_(row.channel).toUpperCase();
  var noticeType = reportTrim_(row.notice_type).toUpperCase();
  var tenantId = reportTrim_(row.tenant_id);
  var tenant = tenantId ? tenantMap[tenantId] : null;
  var propertyId = tenant ? reportTrim_(tenant.property_id) : '';
  var property = propertyId ? propertyMap[propertyId] : null;
  var evidence = notificationStatusEvidence_(channel, row.status, row.provider_id);
  var amount = notificationAmountLabel_(noticeType, row.amount_snapshot_cents);
  var mode = notificationExecutionMode_(row.run_id);
  var reference = reportTrim_(row.rent_period);
  return {
    event_key: reportTrim_(row.event_key),
    run_id: reportTrim_(row.run_id),
    notice_type: noticeType,
    notice_label: notificationReportTypeLabel_(noticeType),
    channel: channel === 'SMS' ? 'SMS' : (channel === 'EMAIL' ? 'Email' : 'Unknown'),
    tenant_id: tenantId,
    tenant_name: tenant ? reportTrim_(tenant.name) : tenantId,
    // The name and property assignment are current lookups; the SendLog does
    // not record a historical name or property. They are labeled as current
    // rather than presented as the state at submission time.
    tenant_name_basis: tenant ? 'CURRENT' : 'ID_ONLY',
    property_id: propertyId,
    property_label: property ? reportTrim_(property.property_label) || reportTrim_(property.address_1) : '',
    property_basis: property ? 'CURRENT' : 'UNAVAILABLE',
    unit: tenant ? reportTrim_(tenant.unit) : '',
    rent_period: reference,
    reference_label: noticeType === 'LEASE_RENEWAL' ? 'Expires ' + reference : reference,
    amount_cents: amount.cents,
    amount_label: amount.label,
    status: reportTrim_(row.status).toUpperCase(),
    status_label: evidence.label,
    submitted: evidence.submitted,
    delivered: evidence.delivered,
    undelivered: evidence.undelivered,
    failed: evidence.failed,
    unknown: evidence.unknown,
    submission_status: evidence.submission,
    submission_label: notificationSubmissionLabel_(evidence.submission),
    delivery_status: evidence.delivery,
    delivery_label: notificationDeliveryLabel_(evidence.delivery),
    mode: mode,
    mode_label: notificationModeLabel_(mode),
    recipient_masked: reportTrim_(row.recipient_masked),
    error_code: reportTrim_(row.error_code),
    at: normalizeTimestampValue_(row.updated_at || row.attempted_at),
    at_display: formatAuditTimestamp_(row.updated_at || row.attempted_at, timeZone),
    at_epoch: reportEpochMs_(row.updated_at || row.attempted_at),
  };
}

/** Resolve the default mode scope: LIVE unless the caller asks otherwise. */
function notificationModeScope_(filters) {
  var mode = reportTrim_(filters && filters.mode).toUpperCase();
  if (!mode) {return 'LIVE';}
  if (mode === 'ALL') {return 'ALL';}
  return mode;
}

function notificationFilterRecords_(records, filters) {
  filters = filters || {};
  var from = reportTrim_(filters.from);
  var to = reportTrim_(filters.to);
  var type = reportTrim_(filters.type).toUpperCase();
  var channel = reportTrim_(filters.channel).toUpperCase();
  var status = reportTrim_(filters.status).toUpperCase();
  var tenantId = reportTrim_(filters.tenantId);
  var propertyId = reportTrim_(filters.propertyId);
  var modeScope = notificationModeScope_(filters);
  var search = reportTrim_(filters.search).toLowerCase();
  var out = [];
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    var day = reportDateOnly_(r.at);
    if (from && day && day < from) {continue;}
    if (to && day && day > to) {continue;}
    if (type && type !== 'ALL' && r.notice_type !== type) {continue;}
    if (channel && channel !== 'ALL' && r.channel.toUpperCase() !== channel) {continue;}
    if (status && status !== 'ALL' && r.status !== status) {continue;}
    if (tenantId && r.tenant_id !== tenantId) {continue;}
    if (propertyId && r.property_id !== propertyId) {continue;}
    if (modeScope !== 'ALL' && r.mode !== modeScope) {continue;}
    if (search) {
      var haystack = [
        r.notice_label, r.tenant_name, r.property_label, r.event_key,
        r.recipient_masked, r.status, r.mode_label, r.amount_label,
      ].join(' ').toLowerCase();
      if (haystack.indexOf(search) === -1) {continue;}
    }
    out.push(r);
  }
  return out;
}

function notificationSortRecords_(records) {
  return records.slice().sort(function (a, b) {
    if (a.at_epoch !== b.at_epoch) {return b.at_epoch - a.at_epoch;}
    return a.event_key < b.event_key ? -1 : 1;
  });
}

/**
 * Summary counts for exactly the filtered scope. Distinct event keys prevent a
 * status change or duplicate log row from inflating submission counts. Only a
 * confirmed submission (ACCEPTED/DELIVERED) counts as a message sent.
 */
/**
 * Evidence strength for duplicate collapsing. A confirmed submission outranks
 * an unsubstantiated terminal status so a duplicate row that lost its provider
 * reference cannot erase an otherwise confirmed submission.
 */
function notificationEvidenceRank_(record) {
  if (record.delivered) {return 6;}
  if (record.undelivered) {return 5;}
  if (record.submitted) {return 4;}
  if (record.failed) {return 3;}
  if (record.unknown) {return 2;}
  if (record.submission_status === 'PENDING') {return 1;}
  return 0;
}

function buildNotificationSummary_(records) {
  var uniqueKeyCount = 0;
  var submitted = 0;
  var liveSubmitted = 0;
  var emailSubmitted = 0;
  var smsSubmitted = 0;
  var delivered = 0;
  var undelivered = 0;
  var awaiting = 0;
  var failed = 0;
  var unknown = 0;
  var tenants = {};
  var livePresent = false;
  var duplicateRows = 0;

  // Collapse duplicate rows per event key, keeping the strongest evidence.
  var byKey = {};
  var order = [];
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    var key = r.event_key || ('__row_' + i);
    if (byKey[key] === undefined) {byKey[key] = r; order.push(key);}
    else {
      duplicateRows++;
      if (notificationEvidenceRank_(r) >= notificationEvidenceRank_(byKey[key])) {
        byKey[key] = r;
      }
    }
  }
  for (var o = 0; o < order.length; o++) {
    var row = byKey[order[o]];
    uniqueKeyCount++;
    if (row.mode === 'LIVE') {livePresent = true;}
    if (row.failed) {failed++;}
    if (row.unknown) {unknown++;}
    if (row.delivered) {delivered++;}
    if (row.undelivered) {undelivered++;}
    if (row.submitted) {
      submitted++;
      if (row.mode === 'LIVE') {liveSubmitted++;}
      if (row.channel === 'SMS') {smsSubmitted++;}
      else if (row.channel === 'Email') {emailSubmitted++;}
      tenants[row.tenant_id] = true;
      if (!row.delivered && !row.undelivered) {awaiting++;}
    }
  }
  return {
    total_records: records.length,
    unique_events: uniqueKeyCount,
    duplicate_log_rows: duplicateRows,
    submitted_count: submitted,
    live_submitted_count: liveSubmitted,
    // A confirmed submission is counted once; the latest delivery outcome is
    // reported separately and never reduces the submission count.
    delivered_count: delivered,
    undelivered_count: undelivered,
    awaiting_delivery_count: awaiting,
    unique_tenants: Object.keys(tenants).length,
    email_submitted: emailSubmitted,
    sms_submitted: smsSubmitted,
    failed_attempts: failed,
    unknown_outcomes: unknown,
    live_mode_present: livePresent,
  };
}

function notificationRunRecord_(row) {
  var mode = notificationExecutionMode_(row.run_id);
  return {
    run_id: reportTrim_(row.run_id),
    notice_type: reportTrim_(row.job_name).toUpperCase(),
    notice_label: notificationReportTypeLabel_(row.job_name),
    scheduled_for: normalizeDateOnlyValue_(row.scheduled_for),
    status: reportTrim_(row.status),
    mode: mode,
    mode_label: notificationModeLabel_(mode),
    eligible_count: parseInt(row.eligible_count, 10) || 0,
    sent_count: parseInt(row.sent_count, 10) || 0,
    held_count: parseInt(row.held_count, 10) || 0,
    failed_count: parseInt(row.failed_count, 10) || 0,
    started_at: normalizeTimestampValue_(row.started_at),
  };
}

/**
 * Build the notification report. Runs and previews are kept in a separate list
 * so a workflow evaluation is never counted as a sent message.
 */
function buildNotificationReport_(data, filters) {
  filters = filters || {};
  var tenantMap = ledgerIndex_(data.Tenants || [], 'tenant_id');
  var propertyMap = ledgerIndex_(data.Properties || [], 'property_id');
  var timeZone = getConfiguredTimeZone_();
  var records = [];
  var sendRows = data.SendLog || [];
  for (var i = 0; i < sendRows.length; i++) {
    records.push(notificationRecordForRow_(sendRows[i], tenantMap, propertyMap, timeZone));
  }
  var filtered = notificationSortRecords_(notificationFilterRecords_(records, filters));
  var summary = buildNotificationSummary_(filtered);
  summary.mode_scope = notificationModeScope_(filters);

  var from = reportTrim_(filters.from);
  var to = reportTrim_(filters.to);
  var runs = [];
  var runRows = data.RunLog || [];
  for (var r = 0; r < runRows.length; r++) {
    var scheduled = normalizeDateOnlyValue_(runRows[r].scheduled_for);
    if (from && scheduled && scheduled < from) {continue;}
    if (to && scheduled && scheduled > to) {continue;}
    runs.push(notificationRunRecord_(runRows[r]));
  }
  runs.sort(function (a, b) {return a.scheduled_for < b.scheduled_for ? 1 : -1;});

  return {
    records: filtered,
    summary: summary,
    runs: runs,
    // The SendLog records the masked recipient at submission time but not a
    // historical tenant name or property. Those two columns are current
    // lookups and are labeled as such; missing lookups are not fabricated.
    basis: {
      tenant_name: 'CURRENT',
      property: 'CURRENT',
      recipient: 'RECORDED_AT_SUBMISSION',
      amount: 'RECORDED_AT_SUBMISSION',
    },
  };
}

/** Owner-gated Notifications report. Read-only; never sends or re-evaluates. */
function getNotificationReport_(filters) {
  requireOwner_();
  filters = filters || {};
  var data = {
    SendLog: reportSafeRows_('SendLog'),
    RunLog: reportSafeRows_('RunLog'),
    Tenants: reportSafeRows_('Tenants'),
    Properties: reportSafeRows_('Properties'),
  };
  var built = buildNotificationReport_(data, filters);
  var bounds = reportPageBounds_(filters, built.records.length);
  return {
    success: true,
    records: built.records.slice(bounds.start, bounds.end),
    summary: built.summary,
    runs: built.runs,
    total_matches: built.records.length,
    page: bounds.page,
    page_size: bounds.pageSize,
    page_count: bounds.pageCount,
    mode_scope: built.summary.mode_scope,
    basis: built.basis,
    time_zone: getConfiguredTimeZone_(),
    errors: [],
  };
}

function notificationCsvRows_(records) {
  var rows = [];
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    rows.push([
      r.at_display, r.tenant_name, r.property_label, r.unit, r.notice_label,
      r.channel, r.amount_label, r.status_label, r.submission_label, r.delivery_label,
      r.mode_label, r.reference_label, r.recipient_masked, r.event_key, r.error_code,
    ]);
  }
  return rows;
}

/** Owner-gated notification CSV export of every matching row. */
// ---------------------------------------------------------------------------
// INC-13: read-only data readiness
// ---------------------------------------------------------------------------

var READINESS_MAX_ISSUES_ = 200;

function readinessIssue_(issues, code, severity, tab, entityId, detail) {
  issues.push({
    code: code, severity: severity, tab: tab,
    entity_id: String(entityId || ''), detail: detail,
  });
}

function readinessIndexById_(rows, key) {
  var map = {};
  for (var i = 0; i < (rows || []).length; i++) {
    map[String(rows[i][key] === undefined ? '' : rows[i][key])] = rows[i];
  }
  return map;
}

/**
 * Owner-gated, read-only production-readiness check over the current workbook.
 * It never writes, never sends and never repairs. The checks cover the
 * landlord-verifiable amounts (Tenant Rent, Late Fee Amount), record
 * relationships and unresolved operations that can suppress notifications.
 */
function getDataReadinessReport_() {
  requireOwner_();
  var data = readLedgerSnapshot_();
  var tenants = data.Tenants || [];
  var leases = data.Leases || [];
  var properties = data.Properties || [];
  var charges = data.Charges || [];
  var payments = data.Payments || [];
  var allocations = data.Allocations || [];
  var issues = [];

  var tenantIds = readinessIndexById_(tenants, 'tenant_id');
  var leaseIds = readinessIndexById_(leases, 'lease_id');
  var propertyIds = readinessIndexById_(properties, 'property_id');
  var chargeIds = readinessIndexById_(charges, 'charge_id');
  var paymentIds = readinessIndexById_(payments, 'payment_id');

  for (var l = 0; l < leases.length; l++) {
    var lease = leases[l];
    var totalRent = parsePositiveCents_(lease.rent_cents);
    var tenantRent = parseNonNegativeCents_(lease.tenant_rent_cents);
    if (totalRent === null) {
      readinessIssue_(issues, 'TOTAL_RENT_INVALID', 'HIGH', 'Leases', lease.lease_id,
        'Total Rent is missing or not a positive integer amount.');
    }
    if (tenantRent === null) {
      readinessIssue_(issues, 'TENANT_RENT_UNRECORDED', 'HIGH', 'Leases', lease.lease_id,
        'Tenant Rent is not recorded; upcoming reminders are suppressed until it is verified.');
    } else if (totalRent !== null && tenantRent > totalRent) {
      readinessIssue_(issues, 'TENANT_RENT_EXCEEDS_TOTAL', 'HIGH', 'Leases', lease.lease_id,
        'Tenant Rent exceeds Total Rent.');
    }
    if (parseNonNegativeCents_(lease.late_fee_cents) === null) {
      readinessIssue_(issues, 'LATE_FEE_AMOUNT_INVALID', 'HIGH', 'Leases', lease.lease_id,
        'Late Fee Amount is missing or negative; it must be a non-negative integer (0 = no fee).');
    }
    if (!tenantIds[String(lease.tenant_id || '')]) {
      readinessIssue_(issues, 'LEASE_TENANT_MISSING', 'HIGH', 'Leases', lease.lease_id,
        'Lease references tenant ' + (lease.tenant_id || '(blank)') + ', which does not exist.');
    }
  }

  for (var t = 0; t < tenants.length; t++) {
    var tenant = tenants[t];
    if (!propertyIds[String(tenant.property_id || '')]) {
      readinessIssue_(issues, 'TENANT_PROPERTY_MISSING', 'HIGH', 'Tenants', tenant.tenant_id,
        'Tenant references property ' + (tenant.property_id || '(blank)') + ', which does not exist.');
    }
    if (tenantReminderPauseRequested_(tenant) &&
        String(tenant.reminders_paused_reason || '').trim() === '') {
      readinessIssue_(issues, 'PAUSE_REASON_MISSING', 'MEDIUM', 'Tenants', tenant.tenant_id,
        'Reminders are paused without a recorded reason.');
    }
    if (tenantReminderPauseState_(tenant, '').invalid_until) {
      readinessIssue_(issues, 'PAUSE_RESUME_DATE_INVALID', 'MEDIUM', 'Tenants', tenant.tenant_id,
        'The reminder resume date is not a valid YYYY-MM-DD date; the pause stays in effect.');
    }
  }

  for (var c = 0; c < charges.length; c++) {
    var charge = charges[c];
    if (charge.lease_id && !leaseIds[String(charge.lease_id)]) {
      readinessIssue_(issues, 'CHARGE_LEASE_MISSING', 'HIGH', 'Charges', charge.charge_id,
        'Charge references lease ' + charge.lease_id + ', which does not exist.');
    }
    if (charge.tenant_id && !tenantIds[String(charge.tenant_id)]) {
      readinessIssue_(issues, 'CHARGE_TENANT_MISSING', 'HIGH', 'Charges', charge.charge_id,
        'Charge references tenant ' + charge.tenant_id + ', which does not exist.');
    }
  }

  for (var p = 0; p < payments.length; p++) {
    if (payments[p].tenant_id && !tenantIds[String(payments[p].tenant_id)]) {
      readinessIssue_(issues, 'PAYMENT_TENANT_MISSING', 'HIGH', 'Payments',
        payments[p].payment_id,
        'Payment references tenant ' + payments[p].tenant_id + ', which does not exist.');
    }
  }

  for (var a = 0; a < allocations.length; a++) {
    var allocation = allocations[a];
    if (allocation.charge_id && !chargeIds[String(allocation.charge_id)]) {
      readinessIssue_(issues, 'ALLOCATION_CHARGE_MISSING', 'HIGH', 'Allocations',
        allocation.allocation_id,
        'Allocation references charge ' + allocation.charge_id + ', which does not exist.');
    }
    if (allocation.payment_id && !paymentIds[String(allocation.payment_id)]) {
      readinessIssue_(issues, 'ALLOCATION_PAYMENT_MISSING', 'HIGH', 'Allocations',
        allocation.allocation_id,
        'Allocation references payment ' + allocation.payment_id + ', which does not exist.');
    }
  }

  var scope = computeUnresolvedOperationScope_(data.AuditLog || [], data);
  var controlIndex = operationControlIndex_(data.AuditLog || []);
  var blockingOperations = [];
  var controlIds = Object.keys(controlIndex).sort();
  for (var o = 0; o < controlIds.length; o++) {
    var control = controlIndex[controlIds[o]];
    if (!operationIsNotificationBlocking_(control)) {continue;}
    var intent = parseOperationIntent_(control.started && control.started.after_redacted);
    if (!operationIntentAffectsNotifications_(intent)) {continue;}
    var classified = classifyTrackedOperation_(control.started, data, control.failed);
    blockingOperations.push({
      operation_id: controlIds[o],
      action: classified.action,
      classification: classified.status,
      scope: scope.global ? 'WHOLE_RUN' : 'AFFECTED_RECORDS',
    });
    readinessIssue_(issues, 'UNRESOLVED_OPERATION', 'HIGH', 'AuditLog', controlIds[o],
      'An unresolved operation suppresses notifications; reconcile it with evidence.');
  }

  var high = 0;
  var medium = 0;
  for (var i = 0; i < issues.length; i++) {
    if (issues[i].severity === 'HIGH') {high++;}
    else {medium++;}
  }
  var truncated = issues.length > READINESS_MAX_ISSUES_;

  return {
    success: true,
    generated_at: new Date().toISOString(),
    ready: high === 0,
    high_count: high,
    medium_count: medium,
    issue_count: issues.length,
    issues: truncated ? issues.slice(0, READINESS_MAX_ISSUES_) : issues,
    truncated: truncated,
    unresolved_operations: blockingOperations,
    notification_suppression_scope: scope.global
      ? 'WHOLE_RUN' : (scope.blocking ? 'AFFECTED_RECORDS' : 'NONE'),
    errors: [],
  };
}

function getNotificationCsv_(filters) {
  requireOwner_();
  filters = filters || {};
  var data = {
    SendLog: reportSafeRows_('SendLog'),
    RunLog: reportSafeRows_('RunLog'),
    Tenants: reportSafeRows_('Tenants'),
    Properties: reportSafeRows_('Properties'),
  };
  var built = buildNotificationReport_(data, filters);
  var records = built.records;
  var truncated = records.length > REPORT_CSV_MAX_ROWS_;
  if (truncated) {records = records.slice(0, REPORT_CSV_MAX_ROWS_);}
  var csv = reportBuildCsv_([
    'Date & Time', 'Tenant (current name)', 'Property (current)', 'Unit', 'Notification',
    'Channel', 'Amount', 'Status', 'Submission', 'Delivery outcome',
    'Execution mode', 'Rent period / Expiration',
    'Recipient at submission (masked)', 'Event ID', 'Failure reason',
  ], notificationCsvRows_(records));
  return {
    success: true,
    filename: 'notifications-' + localDateString_(new Date(), getConfiguredTimeZone_()) + '.csv',
    csv: csv,
    row_count: records.length,
    truncated: truncated,
    errors: [],
  };
}
