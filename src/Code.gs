const APP_VERSION_ = '0.0.0-inc08';

/** Owner-only foundation page. Request parameters confer no authority. */
function doGet() {
  const health = getHealth();
  const template = HtmlService.createTemplateFromFile('ui/Index');
  template.health = health;
  return template.evaluate()
    .setTitle('Rent & Lease Reminder Manager')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Health endpoint. Safe for owner-only access. */
function getHealth() {
  const config = requireOwner_();
  const deliveryMode = config.emailMode || 'DISABLED';
  const sms = readSmsHealth_();
  return {
    status: 'OK',
    version: APP_VERSION_,
    environment: config.environment,
    dryRun: deliveryMode !== 'LIVE',
    liveSendEnabled: deliveryMode === 'LIVE',
    emailEnabled: deliveryMode !== 'DISABLED',
    smsEnabled: sms.enabled,
    deliveryMode: deliveryMode,
    smsDeliveryMode: sms.mode,
    smsKillSwitch: sms.killSwitch,
    smsBrandClass: sms.brandClass,
    smsBrandClassVerified: sms.brandClassVerified,
    smsRegistrationConfigured: sms.registrationConfigured,
    smsBalanceConfigured: sms.balanceConfigured,
    smsConsentSync: sms.consentSync,
    smsCaps: sms.caps,
  };
}

// =========================================================================
// INC-01: Schema, Import Preview, Backup and Audit Foundation
// =========================================================================

/**
 * Return the schema version and all tab definitions.
 */
function getSchemaVersion() {
  requireOwner_();
  return {
    schemaVersion: SCHEMA_VERSION_,
    tabs: Object.keys(TAB_SCHEMAS_).sort(),
    tabDetails: (function () {
      var details = {};
      var names = Object.keys(TAB_SCHEMAS_).sort();
      for (var i = 0; i < names.length; i++) {
        var n = names[i];
        details[n] = {
          columns: TAB_SCHEMAS_[n].columns,
          required: TAB_SCHEMAS_[n].required,
          primaryKey: TAB_SCHEMAS_[n].primaryKey,
          rowCount: TAB_SCHEMAS_[n].rowCount || 0,
        };
      }
      return details;
    })(),
    idPatterns: (function () {
      var patterns = {};
      for (var key in ID_PATTERNS_) {
        patterns[key] = ID_PATTERNS_[key].description;
      }
      return patterns;
    })(),
  };
}

/**
 * Validate an ID against known patterns.
 */
function validateId(idType, value) {
  requireOwner_();
  var valid = isValidId_(idType, value);
  return { valid: valid, type: idType, description: ID_PATTERNS_[idType] ? ID_PATTERNS_[idType].description : null };
}

/**
 * Validate an event key format.
 */
function validateEventKey(value) {
  requireOwner_();
  return { valid: isValidEventKey_(value), value: value };
}

/**
 * Import synthetic data rows organized by tab name.
 * Returns preview with validation errors/warnings and reconciliation report.
 * This is a **preview only** — does not write to the sheet unless execute=true.
 * @param {Object} importRows - Object mapping tabName -> array of row objects.
 * @param {boolean} execute - If true, writes validated rows to the sheet under lock.
 */
function importData(importRows, execute) {
  requireOwner_();

  if (!importRows || typeof importRows !== 'object') {
    throw new Error('importRows must be a non-null object mapping tab names to row arrays.');
  }

  // Preview/validation pass
  var preview = buildImportPreview_(importRows);

  if (!execute) {
    // Return preview only
    var result = {
      phase: 'preview',
      outcome: preview.errors.length === 0 ? 'PASS' : 'VALIDATION_ERRORS',
      summary: preview.summary,
      errors: preview.errors,
      warnings: preview.warnings,
      reconciliation: preview.reconciliation,
      readyTabCount: preview.readyTabs,
      errorTabCount: preview.errorTabs,
    };
    return result;
  }

  // Execution is fail-closed: any validation error blocks the write. Partially
  // committing an import can drop consent evidence or double-count rent.
  if (preview.errors.length > 0) {
    return {
      phase: 'preview',
      outcome: 'REJECTED',
      summary: preview.summary,
      errors: preview.errors,
      warnings: preview.warnings,
      reconciliation: preview.reconciliation,
      imported: [],
      safeToProceed: false,
    };
  }

  var importResult = executeImport_(importRows);

  // Re-read and reconcile
  var allData = {};
  for (var i = 0; i < importResult.imported.length; i++) {
    allData[importResult.imported[i]] = getRows_(importResult.imported[i]);
  }
  var reconciliation = computeReconciliationReport_(allData);

  return {
    phase: 'complete',
    outcome: importResult.errors.length === 0 ? 'COMMITTED' : 'PARTIAL',
    summary: preview.summary,
    errors: preview.errors.concat(importResult.errors),
    warnings: preview.warnings,
    reconciliation: reconciliation,
    imported: importResult.imported,
    operation_id: importResult.operation_id || '',
    partial: importResult.partial === true,
    recovery_required: importResult.recovery_required === true,
    safeToProceed: importResult.errors.length === 0 && preview.errors.length === 0,
  };
}

/**
 * Create structured tabs as defined by the schema.
 * Preserves the existing "Unpaid Rent" tab and any other non-canonical tabs.
 */
function initializeTabs() {
  requireOwner_();
  return createStructuredTabs_();
}

/**
 * Get tab existence and header verification for all canonical tabs.
 */
function verifyTabs() {
  requireOwner_();
  var results = {};
  var names = getAllTabNames_();
  for (var i = 0; i < names.length; i++) {
    results[names[i]] = verifyTabHeaders_(names[i]);
  }
  return results;
}

/**
 * Compute a reconciliation report from the current workbook data.
 * Compared against ExpectedBalances if present.
 */
function getReconciliationReport(period) {
  requireOwner_();
  var allData = exportAllTabRows_();
  var report = computeReconciliationReport_(allData);

  if (period) {
    // Filter to a specific period
    var filteredDiscrepancies = [];
    for (var d = 0; d < (report.discrepancies || []).length; d++) {
      if (report.discrepancies[d].key.indexOf('|' + period) !== -1) {
        filteredDiscrepancies.push(report.discrepancies[d]);
      }
    }
    report.discrepancies = filteredDiscrepancies;
    report.periodFilter = period;
  }

  return report;
}

/**
 * Create a backup of the current workbook.
 * Returns backup metadata (file ID, name, sheet count).
 */
function createBackup() {
  requireOwner_();
  var actor = currentActor_();
  var baseFolder = PropertiesService.getScriptProperties().getProperty('BACKUP_FOLDER_ID');
  var result;
  try {
    if (baseFolder) {
      result = createWorkbookBackupToFolder_(baseFolder);
    } else {
      result = createWorkbookBackup_();
    }
  } catch (error) {
    // Record a truthful failure marker; never claim a backup that was not made.
    try {
      withLock_(function () {
        appendAuditEntriesUnderLock_([recordBackupInAuditLog_(
          { backupFileId: '', backupFileName: '' }, actor, 'BACKUP_FAILED',
          { error: String(error && error.message ? error.message : error).slice(0, 300) }
        )]);
      });
    } catch (_auditError) {
      // The backup failure is still returned to the owner.
    }
    throw error;
  }

  // Distinguish a created backup from a verified one, and never report success
  // if its audit evidence could not be recorded. recordBackupAudit() can
  // recover the missing evidence for an existing backup file.
  try {
    withLock_(function () {
      appendAuditEntriesUnderLock_([recordBackupInAuditLog_(result, actor, 'BACKUP_CREATED')]);
    });
    result.audit_recorded = true;
  } catch (_auditError2) {
    result.audit_recorded = false;
    result.audit_warning = 'Backup created but its audit evidence could not be recorded. ' +
      'Use recordBackupAudit with this backup file id to record it.';
  }

  return result;
}

/**
 * Verify a backup file is restorable. Records a distinct verification outcome.
 */
function verifyBackup(backupFileId) {
  requireOwner_();
  if (!backupFileId || typeof backupFileId !== 'string') {
    throw new Error('backupFileId is required.');
  }
  var expectedTabs = getAllTabNames_();
  var result = verifyBackup_(backupFileId, expectedTabs);
  try {
    withLock_(function () {
      appendAuditEntriesUnderLock_([recordBackupInAuditLog_(
        { backupFileId: backupFileId }, currentActor_(),
        result.restorable ? 'BACKUP_VERIFIED' : 'BACKUP_FAILED',
        { restorable: result.restorable, errors: result.errors }
      )]);
    });
    result.audit_recorded = true;
  } catch (_auditError) {
    result.audit_recorded = false;
    result.audit_warning = 'Verification result could not be recorded in the audit log.';
  }
  return result;
}

/**
 * Record missing audit evidence for an existing, verified backup. Idempotent:
 * a backup that already has a BACKUP_CREATED audit row is not recorded twice.
 */
function recordBackupAudit(backupFileId, options) {
  requireOwner_();
  options = options || {};
  if (!backupFileId || typeof backupFileId !== 'string') {
    throw new Error('backupFileId is required.');
  }
  var verified = verifyBackup_(backupFileId, getAllTabNames_());
  if (!verified.restorable) {
    return {
      success: false, recorded: false,
      errors: ['The backup is not restorable: ' + verified.errors.join('; ')],
    };
  }
  return withLock_(function () {
    var audits = getRows_('AuditLog') || [];
    for (var i = 0; i < audits.length; i++) {
      if (String(audits[i].action || '') === 'BACKUP_CREATED' &&
          String(audits[i].entity_id || '') === String(backupFileId)) {
        return { success: true, recorded: false, already_recorded: true, errors: [] };
      }
    }
    appendAuditEntriesUnderLock_([recordBackupInAuditLog_(
      { backupFileId: backupFileId }, currentActor_(), 'BACKUP_CREATED',
      {
        recovered_missing_audit: true,
        recovery_reason: String(options.reason || 'Missing backup audit evidence recovered').slice(0, 300),
      }
    )]);
    return { success: true, recorded: true, already_recorded: false, errors: [] };
  });
}

/**
 * Owner-operated restore with an exact confirmation phrase. Audit, send and run
 * evidence tabs are always preserved; newer business changes are kept.
 */
function restoreBackup(backupFileId, options) {
  requireOwner_();
  options = options || {};
  if (!backupFileId || typeof backupFileId !== 'string') {
    throw new Error('backupFileId is required.');
  }
  if (String(options.confirmation || '').trim() !== 'RESTORE BACKUP') {
    return {
      success: false, restoredSheets: [], preservedSheets: [], skippedSheets: [],
      errors: ['The exact confirmation phrase "RESTORE BACKUP" is required.'],
    };
  }
  var result = restoreFromBackup_(backupFileId, true, options);
  result.success = (result.errors || []).length === 0;
  return result;
}

/**
 * Export all tab data as arrays of objects.
 */
function exportAllData() {
  requireOwner_();
  return exportAllTabRows_();
}

/**
 * Compute balances from existing sheet data for a given tenant and period.
 */
function getTenantBalance(tenantId, rentPeriod) {
  requireOwner_();
  var allData = exportAllTabRows_();
  var charges = allData.Charges || [];
  var payments = allData.Payments || [];
  var allocations = allData.Allocations || [];

  var balances = computePeriodBalances_(charges, payments, allocations);
  var periodKey = tenantId + '|' + (rentPeriod || '2026-12');
  var balance = balances[periodKey];

  if (!balance) {
    // Compute prior balance if period not found
    var prior = computePriorBalances_(balances, rentPeriod || '2026-12');
    return {
      tenant_id: tenantId,
      rent_period: rentPeriod,
      prior_balance_cents: prior[tenantId] || 0,
      found: false,
    };
  }

  var priorBalances = computePriorBalances_(balances, balance.rent_period);

  return {
    tenant_id: balance.tenant_id,
    rent_period: balance.rent_period,
    rent_charged_cents: balance.rent_charged_cents,
    rent_allocated_cents: balance.rent_allocated_cents,
    unpaid_rent_cents: balance.unpaid_rent_cents,
    fee_charged_cents: balance.fee_charged_cents,
    fee_allocated_cents: balance.fee_allocated_cents,
    fee_credits_cents: balance.fee_credits_cents,
    unpaid_fee_cents: balance.unpaid_fee_cents,
    prior_balance_cents: priorBalances[balance.tenant_id] || 0,
    total_due_cents: balance.unpaid_rent_cents + balance.unpaid_fee_cents + (priorBalances[balance.tenant_id] || 0),
    found: true,
  };
}

/**
 * Audit log: retrieve entries filtered by optional parameters.
 */
function getAuditLog(filters) {
  requireOwner_();
  var allData = exportAllTabRows_();
  // Operations.gs durability markers are internal control rows, not business
  // activity; the Settings convenience view shows business events only.
  var entries = (allData.AuditLog || []).filter(function (e) {
    return e.entity_type !== OPERATION_ENTITY_TYPE_ &&
      String(e.action || '').indexOf('OPERATION_') !== 0;
  });

  if (filters) {
    if (filters.action) {
      entries = entries.filter(function (e) { return e.action === filters.action; });
    }
    if (filters.entityType) {
      entries = entries.filter(function (e) { return e.entity_type === filters.entityType; });
    }
    if (filters.limit) {
      entries = entries.slice(-filters.limit);
    }
  }

  // Format for display only. The sheet is not rewritten, and each entry is
  // copied so callers never receive a mutated historical record.
  var timeZone = getConfiguredTimeZone_();
  return entries.map(function (entry) {
    var display = {};
    for (var key in entry) {
      if (Object.prototype.hasOwnProperty.call(entry, key)) {
        display[key] = entry[key];
      }
    }
    display.at = formatAuditTimestamp_(entry.at, timeZone);
    return display;
  });
}

// =========================================================================
// INC-12: dedicated Ledger and Notifications reporting (read-only)
// =========================================================================

/** Owner-gated, read-only Ledger history with filters and pagination. */
function getLedgerEntries(filters) {
  return getLedgerEntries_(filters);
}

/** Owner-gated CSV export of every Ledger row matching the active filters. */
function exportLedgerCsv(filters) {
  return getLedgerCsv_(filters);
}

/** Owner-gated list of unresolved tracked operations requiring review. */
function getOperationRecoveryReport() {
  return getOperationRecoveryReport_();
}

/** Owner-gated reconciliation of one unresolved tracked operation. */
function reconcileOperation(operationId, options) {
  return reconcileOperation_(operationId, options);
}

/**
 * Owner-gated reconciliation with explicit evidence. Acknowledgement alone does
 * not restore notification eligibility; a verifiable evidence reference does.
 */
function reconcileOperationByEvidence(operationId, options) {
  return reconcileOperationByEvidence_(operationId, options);
}

/** Owner-gated, read-only review of a missed scheduled run (never replays). */
function getMissedRunReview(runDate, options) {
  return getMissedRunReview_(runDate, options);
}

/** Owner-gated operational health: scheduler state and recorded run outcomes. */
function getSchedulerHealth() {
  return getSchedulerHealth_();
}

/** Owner-gated, read-only data readiness check. */
function getDataReadinessReport() {
  return getDataReadinessReport_();
}

/** Owner-gated, read-only notification history and summary counts. */
function getNotificationReport(filters) {
  return getNotificationReport_(filters);
}

/** Owner-gated CSV export of every notification row matching the filters. */
function exportNotificationCsv(filters) {
  return getNotificationCsv_(filters);
}

/**
 * Lock test: acquire and release a script lock.
 */
function testLock() {
  requireOwner_();
  var acquired = false;
  try {
    var lock = LockService.getScriptLock();
    acquired = lock.tryLock(5000);
    if (acquired) {
      return { lockAcquired: true };
    } else {
      return { lockAcquired: false, reason: 'Could not acquire lock within 5s' };
    }
  } finally {
    if (acquired) {
      LockService.getScriptLock().releaseLock();
    }
  }
}

// =========================================================================
// INC-02: Tenant and Lease Management
// =========================================================================

/**
 * List tenants with search and filters.
 */
function listTenants(filters) {
  return listTenants_(filters);
}

/**
 * Get a single tenant by ID.
 */
function getTenant(tenantId) {
  return getTenant_(tenantId);
}

/**
 * List properties for dropdown selection and the property management view.
 */
function listProperties() {
  return listProperties_();
}

/**
 * Get a single property by ID.
 */
function getProperty(propertyId) {
  return getProperty_(propertyId);
}

/**
 * Save (create or update) a property record.
 */
function saveProperty(data) {
  return saveProperty_(data);
}

/**
 * Deactivate (archive) a property.
 */
function deactivateProperty(propertyId, reason) {
  return deactivateProperty_(propertyId, reason);
}

/**
 * Save (create or update) a tenant record.
 */
function saveTenant(data) {
  return saveTenant_(data);
}

/**
 * Deactivate a tenant.
 */
function deactivateTenant(tenantId, reason) {
  return deactivateTenant_(tenantId, reason);
}

/**
 * Pause all reminders for one tenant. The reason is required; the resume date
 * is optional (indefinite when omitted). Owner-gated; sends nothing.
 * @param {Object} request - { tenant_id, reason, until? }
 */
function pauseTenantReminders(request) {
  return pauseTenantReminders_(request);
}

/** Resume reminders for one tenant early. Owner-gated; sends nothing. */
function resumeTenantReminders(tenantId, reason) {
  return resumeTenantReminders_(tenantId, reason);
}

/**
 * Authorize SMS reminders for one tenant after signed-lease initials are
 * verified. This records authorization only; it never sends a message.
 */
function authorizeTenantSms(request) {
  return authorizeTenantSms_(request);
}

/**
 * Authorize SMS reminders for selected tenants in one atomic operation.
 */
function authorizeTenantsSms(request) {
  return authorizeTenantsSms_(request);
}

/** Disable SMS reminders for one tenant; opt-out and phone are preserved. */
function disableTenantSms(tenantId, reason) {
  return disableTenantSms_(tenantId, reason);
}

/**
 * Record an owner-verified inbound STOP / SMS opt-out for one tenant. This
 * records the suppression only; it never sends a message or clears consent.
 * @param {Object} request - { tenant_id, reason, confirmed, provider_reference }
 */
function reconcileSmsStop(request) {
  return reconcileSmsStop_(request);
}

/**
 * Owner-only, DEV/TEST-only SMS test dispatch to the allowlisted recipients.
 * It never writes SendLog and never contacts a tenant phone.
 */
function runTestSmsDispatch(runDate, maxSends, confirmation) {
  return runTestSmsDispatch_(runDate, maxSends, confirmation);
}

/**
 * Owner-only SMS health and bounded delivery-status evidence. Read-only.
 */
function getSmsDeliveryStatus(runDate) {
  return getSmsDeliveryStatus_(runDate);
}

/**
 * Owner-only bounded provider status poll for ACCEPTED SMS events. One
 * request per event, no retry and no provider call under the script lock.
 */
function pollSmsDeliveryStatus(limit) {
  return pollSmsDeliveryStatus_(limit);
}

/**
 * List leases with optional filters.
 */
function listLeases(filters) {
  return listLeases_(filters);
}

/**
 * Get a single lease by ID.
 */
function getLease(leaseId) {
  return getLease_(leaseId);
}

/**
 * Save (create or update) a lease record.
 */
function saveLease(data) {
  return saveLease_(data);
}

/** Read-only report of invalid supersession links and unresolved overlaps. */
function getLeaseSupersessionReport() {
  return getLeaseSupersessionReport_();
}

// =========================================================================
// INC-03: Charges, Payments, Allocations and Corrections
// =========================================================================

/** Generate missing monthly rent charges for a YYYY-MM period. */
function generateRentCharges(period, options) {
  return generateRentCharges_(period, options);
}

/** Generate charges for the month after the property-local as-of date. */
function generateNextMonthCharges(asOfDate) {
  return generateNextMonthCharges_(asOfDate);
}

/** List charges filtered by tenant, period, category or status. */
function listCharges(filters) {
  return listCharges_(filters);
}

/** Get one charge with allocated and unpaid amounts. */
function getCharge(chargeId) {
  return getCharge_(chargeId);
}

/** Record an unreconciled payment with explicit charge allocations. */
function recordPayment(payload) {
  return recordPayment_(payload);
}

/** Mark a payment reconciled after the owner verifies clearance. */
function reconcilePayment(paymentId) {
  return reconcilePayment_(paymentId);
}

/** Reverse a payment with a mandatory reason. */
function reversePayment(paymentId, reason) {
  return reversePayment_(paymentId, reason);
}

/** Atomically reverse a payment and record its replacement. */
function replacePayment(paymentId, payload, reason) {
  return replacePayment_(paymentId, payload, reason);
}

/** List payments with allocations, periods and unapplied credits. */
function listPayments(filters) {
  return listPayments_(filters);
}

/** Get one payment with allocation detail. */
function getPayment(paymentId) {
  return getPayment_(paymentId);
}

/** Tenant account view for one rent period. */
function getTenantAccount(tenantId, period) {
  return getTenantAccount_(tenantId, period);
}

/** Outstanding balances for a rent period, in integer cents. */
function getOutstandingBalances(filters) {
  return getOutstandingBalances_(filters);
}

/** Derived, read-only Unpaid Rent projection. */
function getUnpaidRentProjection(period) {
  return getUnpaidRentProjection_(period);
}

/** Compare the projection with the read-only Unpaid Rent tab. */
function detectUnpaidRentDiscrepancies(period) {
  return detectUnpaidRentDiscrepancies_(period);
}

// =========================================================================
// INC-04: Late-fee policies, holds and reconciliation
// =========================================================================

/** List configured late-fee policies. */
function listFeePolicies() {
  return listFeePolicies_();
}

/**
 * Create or update a landlord-approved late-fee policy and apply it to the
 * chosen lease(s). Never posts a fee or enables automatic fee posting.
 */
function saveFeePolicy(data) {
  return saveFeePolicy_(data);
}

/** List late-fee charges (proposed, posted, waived) for review. */
function listLateFeeCandidates(filters) {
  return listLateFeeCandidates_(filters);
}

/** Generate PROPOSED late-fee candidates for a period (dry-run unless executed). */
function generateLateFeeCandidates(period, options) {
  return generateLateFeeCandidates_(period, options);
}

/** Approve a PROPOSED late fee, posting it to the ledger. */
function approveLateFee(chargeId) {
  return approveLateFee_(chargeId);
}

/** Waive a PROPOSED late fee with a mandatory reason. */
function waiveLateFee(chargeId, reason) {
  return waiveLateFee_(chargeId, reason);
}

/** Adjust a PROPOSED late fee amount with a mandatory reason. */
function adjustLateFee(chargeId, amountCents, reason) {
  return adjustLateFee_(chargeId, amountCents, reason);
}

/** Place a tenant/period dispute hold. */
function placeHold(payload) {
  return placeHold_(payload);
}

/** Clear a dispute hold with a mandatory reason. */
function clearHold(holdId, reason) {
  return clearHold_(holdId, reason);
}

/** List dispute holds. */
function listHolds(filters) {
  return listHolds_(filters);
}

/** Mark a period READY after unresolved payments, holds and fees are resolved. */
function markPeriodReady(period) {
  return markPeriodReady_(period);
}

/** Readiness status, blockers and excluded accounts for a period. */
function getReconciliationStatus(period) {
  return getReconciliationStatus_(period);
}

// =========================================================================
// INC-05: Owner dashboard and operator review (read-only)
// =========================================================================

/** Owner-only dashboard for one rent period. Never writes to the workbook. */
function getDashboard(period) {
  return getDashboard_(period);
}

// =========================================================================
// Simplified MVP 1.2: landlord-entered outstanding rent
// =========================================================================

/** Save (create or correct) the landlord-entered outstanding rent. */
function saveOutstandingRent(data) {
  return saveOutstandingRent_(data);
}

/** List latest outstanding-rent snapshots for a rent period. */
function listOutstandingRent(filters) {
  return listOutstandingRent_(filters);
}
