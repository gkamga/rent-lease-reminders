/**
 * Synthetic-data import, preview, reconciliation, and migration-report engine.
 * INC-01: All read-model logic — writes happen through Storage.gs under lock.
 *
 * PRE-01 restriction: This implementation runs against the synthetic schema only.
 * No original-sheet mapping is invented. Production migration is not declared ready.
 */

// ---- Preview: dry-run validation of tab rows before import ----

function buildImportPreview_(importRows) {
  var errors = [];
  var warnings = [];
  var summary = {};

  for (var tabName in importRows) {
    if (!isValidTabName_(tabName)) {
      // Known non-canonical tab (oracle tabs, Unpaid Rent, etc.)
      summary[tabName] = { status: 'SKIPPED', reason: 'Non-canonical tab; not imported' };
      continue;
    }

    if (PROTECTED_TABS_.indexOf(tabName) !== -1) {
      summary[tabName] = {
        status: 'SKIPPED',
        reason: tabName === 'AuditLog'
          ? 'Append-only audit history; not replaced by import'
          : 'Protected tab; not overwritten',
      };
      continue;
    }

    var rows = importRows[tabName];
    if (!rows || rows.length === 0) {
      summary[tabName] = { status: 'EMPTY', rowCount: 0 };
      continue;
    }

    // Validate required fields are present in the first row
    var expectedCols = getAllTabColumns_(tabName);
    if (expectedCols && rows.length > 0) {
      var firstRowKeys = Object.keys(rows[0]);
      var missingRequired = [];
      var required = getRequiredFields_(tabName);
      for (var r = 0; r < required.length; r++) {
        if (firstRowKeys.indexOf(required[r]) === -1) {
          missingRequired.push(required[r]);
        }
      }
      if (missingRequired.length > 0) {
        errors.push({
          tab: tabName,
          type: 'header_mismatch',
          details: ['Missing required columns: ' + missingRequired.join(', ')],
        });
        summary[tabName] = { status: 'ERROR', reason: 'Missing required columns', missing: missingRequired };
        continue;
      }
    }

    // Validate required fields
    var fieldErrors = validateRows_(tabName, rows);
    if (fieldErrors.length > 0) {
      errors.push({ tab: tabName, type: 'missing_fields', details: fieldErrors });
      summary[tabName] = { status: 'ERROR', reason: 'Missing required fields', errorCount: fieldErrors.length };
      continue;
    }

    // Detect duplicate primary keys
    var pk = getPrimaryKey_(tabName);
    var dups = pk ? findDuplicateIds_(rows, pk) : [];
    if (dups.length > 0) {
      errors.push({
        tab: tabName, type: 'duplicate_ids',
        details: dups.map(function (d) { return d.id + ' at rows ' + d.firstRow + ', ' + d.secondRow; }),
      });
      summary[tabName] = { status: 'ERROR', reason: 'Duplicate IDs', count: dups.length };
      continue;
    }

    // INC-10: imports must obey the same integer-cent amount rules as a save.
    // A persisted tenant_rent_cents greater than Total Rent would otherwise
    // produce an inflated upcoming payment demand, and an over-ceiling or
    // negative amount would be silently dropped on read. Fail closed here.
    if (tabName === 'Leases') {
      var leaseAmountErrors = validateImportedLeaseAmounts_(rows);
      if (leaseAmountErrors.length > 0) {
        errors.push({ tab: tabName, type: 'invalid_lease_amounts', details: leaseAmountErrors });
        summary[tabName] = {
          status: 'ERROR', reason: 'Invalid lease amounts', errorCount: leaseAmountErrors.length,
        };
        continue;
      }
    }

    // Detect duplicate unique keys for Charges tab
    if (tabName === 'Charges') {
      var uniqueKeyDups = findDuplicateUniqueKeys_(rows);
      if (uniqueKeyDups.length > 0) {
        errors.push({
          tab: tabName, type: 'duplicate_unique_keys',
          details: uniqueKeyDups.map(function (d) { return d.key + ' at rows ' + d.firstRow + ', ' + d.secondRow; }),
        });
        summary[tabName] = { status: 'ERROR', reason: 'Duplicate unique keys', count: uniqueKeyDups.length };
        continue;
      }

      // Rent is billed once per tenant-period. Two POSTED RENT rows for the
      // same tenant and period under different lease IDs carry different
      // unique keys, so the check above misses them and the ledger would
      // double-count unpaid rent.
      var tenantPeriodDups = findDuplicateTenantPeriodRentCharges_(rows);
      if (tenantPeriodDups.length > 0) {
        errors.push({
          tab: tabName, type: 'duplicate_tenant_period_rent',
          details: tenantPeriodDups.map(function (d) {
            return d.key + ' at rows ' + d.firstRow + ', ' + d.secondRow;
          }),
        });
        summary[tabName] = {
          status: 'ERROR', reason: 'Duplicate tenant-period rent charges',
          count: tenantPeriodDups.length,
        };
        continue;
      }
    }

    summary[tabName] = { status: 'READY', rowCount: rows.length };
  }

  // Cross-tab reference checks (only on READY tabs)
  var readyTabs = {};
  for (var name in summary) {
    if (summary[name].status === 'READY') {
      readyTabs[name] = importRows[name];
    }
  }

  if (readyTabs.Tenants && readyTabs.Leases) {
    var leaseOrphans = validateLeaseTenantRefs_(readyTabs.Leases, readyTabs.Tenants);
    leaseOrphans.forEach(function (o) {
      warnings.push({ tab: 'Leases', type: 'orphan_ref', detail: o.referenceValue + ' on ' + o.id });
    });
  }

  if (readyTabs.Leases && readyTabs.Charges) {
    var chargeOrphans = validateChargeLeaseRefs_(readyTabs.Charges, readyTabs.Leases);
    chargeOrphans.forEach(function (o) {
      warnings.push({ tab: 'Charges', type: 'orphan_ref', detail: o.referenceValue + ' on ' + o.id });
    });
  }

  if (readyTabs.Tenants && readyTabs.Payments) {
    var pmtOrphans = validatePaymentTenantRefs_(readyTabs.Payments, readyTabs.Tenants);
    pmtOrphans.forEach(function (o) {
      warnings.push({ tab: 'Payments', type: 'orphan_ref', detail: o.referenceValue + ' on ' + o.id });
    });
  }

  if (readyTabs.Payments && readyTabs.Allocations) {
    var allocIssues = validateAllocationTotals_(readyTabs.Payments, readyTabs.Allocations);
    allocIssues.forEach(function (issue) {
      errors.push({ tab: 'Allocations', type: 'allocation_exceeds_payment', details: [issue] });
    });
  }

  if (readyTabs.Allocations && readyTabs.Charges) {
    var allocChargeIssues = validateAllocationChargeRefs_(readyTabs.Allocations, readyTabs.Charges);
    allocChargeIssues.forEach(function (issue) {
      warnings.push({ tab: 'Allocations', type: 'orphan_charge_ref', detail: issue });
    });
  }

  // Recalculate expected balances from imported data for reconciliation
  var reconciliationData = null;
  if (readyTabs.Charges && readyTabs.Payments && readyTabs.Allocations) {
    // Pass the full importRows (including ExpectedBalances if present) for reconciliation
    reconciliationData = computeReconciliationReport_(importRows);
  }

  return {
    summary: summary,
    errors: errors,
    warnings: warnings,
    reconciliation: reconciliationData,
    totalTabs: Object.keys(importRows).length,
    readyTabs: Object.keys(summary).filter(function (n) { return summary[n].status === 'READY'; }).length,
    errorTabs: Object.keys(summary).filter(function (n) { return summary[n].status === 'ERROR'; }).length,
  };
}

// ---- Duplicate detection ----

/**
 * Two POSTED RENT charges for the same tenant-period are a duplicate even
 * when they belong to different leases (a superseded predecessor and its
 * successor). Unique keys are lease-scoped, so they do not catch this.
 */
function findDuplicateTenantPeriodRentCharges_(rows) {
  var seen = {};
  var duplicates = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i] || {};
    if (String(row.category || '').trim() !== 'RENT') {continue;}
    if (String(row.status || '').trim() !== 'POSTED') {continue;}
    var tenantId = String(row.tenant_id || '').trim();
    var period = String(row.rent_period || '').trim();
    if (!tenantId || !period) {continue;}
    var key = tenantId + '|' + period;
    if (seen[key] !== undefined) {
      duplicates.push({ key: key, firstRow: seen[key], secondRow: i });
    } else {
      seen[key] = i;
    }
  }
  return duplicates;
}

// ---- Reconciliation report ----

function computeReconciliationReport_(allData) {
  var charges = allData.Charges || [];
  var payments = allData.Payments || [];
  var allocations = allData.Allocations || [];
  var expectedBalances = allData.ExpectedBalances;
  var tenants = allData.Tenants || [];
  var leases = allData.Leases || [];

  var balances = computePeriodBalances_(charges, payments, allocations);

  // If we have ExpectedBalances, compare
  var discrepancies = [];
  var matchedCount = 0;
  // var unmatchedCount = 0; -- removed, not currently used

  if (expectedBalances && expectedBalances.length > 0) {
    var expectedMap = {};
    for (var e = 0; e < expectedBalances.length; e++) {
      var eb = expectedBalances[e];
      var key = eb.tenant_id + '|' + eb.rent_period;
      expectedMap[key] = eb;
    }

    for (var bKey in balances) {
      var computed = balances[bKey];
      var expected = expectedMap[bKey];

      if (expected) {
        var expUnpaidRent = parseInt(expected.unpaid_rent_cents, 10) || 0;
        var expUnpaidFee = parseInt(expected.unpaid_fee_cents, 10) || 0;

        if (computed.unpaid_rent_cents !== expUnpaidRent || computed.unpaid_fee_cents !== expUnpaidFee) {
          discrepancies.push({
            key: bKey,
            computed_rent: computed.unpaid_rent_cents,
            expected_rent: expUnpaidRent,
            computed_fee: computed.unpaid_fee_cents,
            expected_fee: expUnpaidFee,
          });
        } else {
          matchedCount++;
        }
        delete expectedMap[bKey];
      } else {
        discrepancies.push({
          key: bKey,
          computed_rent: computed.unpaid_rent_cents,
          computed_fee: computed.unpaid_fee_cents,
          issue: 'No expected balance reference',
        });
      }
    }

    // Remaining expected balances not found in computed
    for (var leftover in expectedMap) {
      discrepancies.push({
        key: leftover,
        issue: 'Expected balance not found in computed data',
        expected_rent: expectedMap[leftover].unpaid_rent_cents,
        expected_fee: expectedMap[leftover].unpaid_fee_cents,
      });
    }
  }

  // Prior period balances (relative to the latest rent period in data)
  var allPeriods = Object.keys(balances).map(function (k) { return balances[k].rent_period; }).sort();
  var latestPeriod = allPeriods[allPeriods.length - 1] || '2026-12';
  var priorBalances = computePriorBalances_(balances, latestPeriod);

  // Tenant counts
  var activeTenantCount = tenants.filter(function (t) { return t.active === true || t.active === 'True' || t.active === 'TRUE'; }).length;

  return {
    periodCount: Object.keys(balances).length,
    matchedBalances: matchedCount,
    balanceDiscrepancies: discrepancies.length,
    discrepancies: discrepancies,
    discrepancyFree: discrepancies.length === 0,
    priorTenantBalances: Object.keys(priorBalances).length,
    activeTenantCount: activeTenantCount,
    chargesTotal: charges.length,
    paymentsTotal: payments.length,
    allocationsTotal: allocations.length,
    leasesTotal: leases.length,
    latestPeriod: latestPeriod,
  };
}

// ---- Import execution ----

/**
 * Imported tenant rows may carry sms_consent=true from an old export or a
 * hand-edited CSV. That is not an authorization. Preserve an existing
 * tenant's recorded authorization and sticky opt-out, but never let the
 * import itself grant SMS consent.
 */
function sanitizeImportedTenantRows_(rows) {
  // A read failure must abort the import, not silently treat every existing
  // tenant as unauthorized and revoke its consent.
  var existingById = {};
  var existingRows = getRows_('Tenants') || [];
  for (var i = 0; i < existingRows.length; i++) {
    existingById[existingRows[i].tenant_id] = existingRows[i];
  }

  var sanitized = [];
  for (var r = 0; r < (rows || []).length; r++) {
    var source = rows[r] || {};
    var row = {};
    for (var key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        row[key] = source[key];
      }
    }
    var existing = existingById[row.tenant_id];
    // Preserve an existing flag verbatim. Consent is granted only by the
    // dedicated authorization action; canonicalizing a malformed value such as
    // 'TRUE' or ' true ' into 'True' would grant authorization the
    // notification engine otherwise does not see.
    row.sms_consent = existing && existing.sms_consent !== undefined &&
      existing.sms_consent !== null ? existing.sms_consent : 'False';
    // Opt-out is sticky and suppression is conservative: keep an existing or
    // imported true value, never clear it.
    row.sms_opt_out = (existing && consentFlagIsTrue_(existing.sms_opt_out)) ||
      consentFlagIsTrue_(source.sms_opt_out) ? 'True' : 'False';
    sanitized.push(row);
  }
  return sanitized;
}

/**
 * Backfill the INC-10 lease columns on imported rows that predate them, so a
 * legacy import produces the same system-initialized state as the migration:
 * `late_fee_cents` defaults to `0` ("no late fee applies") and
 * `tenant_rent_cents` stays empty ("unrecorded").
 */
/**
 * Validate the INC-10 lease amount columns on imported rows. Missing
 * `tenant_rent_cents`/`late_fee_cents` are allowed (a legacy import) and are
 * defaulted by `backfillLeaseImportColumns_`; a supplied value must be a valid
 * integer within the ledger ceiling, Tenant Rent may not exceed Total Rent, and
 * Total Rent must be positive. Returns one human-readable error per bad row.
 */
function validateImportedLeaseAmounts_(rows) {
  var errors = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i] || {};
    var total = parsePositiveCents_(row.rent_cents);
    if (total === null) {
      errors.push('Row ' + (i + 1) +
        ': rent_cents (Total Rent) must be a positive integer within the ledger ceiling.');
      continue;
    }
    var tenantRaw = row.tenant_rent_cents;
    if (!(tenantRaw === undefined || tenantRaw === null || String(tenantRaw).trim() === '')) {
      var tenant = parseNonNegativeCents_(tenantRaw);
      if (tenant === null) {
        errors.push('Row ' + (i + 1) +
          ': tenant_rent_cents (Tenant Rent) must be a non-negative integer within the ledger ceiling.');
      } else if (tenant > total) {
        errors.push('Row ' + (i + 1) +
          ': tenant_rent_cents (Tenant Rent) cannot exceed rent_cents (Total Rent).');
      }
    }
    var feeRaw = row.late_fee_cents;
    if (!(feeRaw === undefined || feeRaw === null || String(feeRaw).trim() === '')) {
      if (parseNonNegativeCents_(feeRaw) === null) {
        errors.push('Row ' + (i + 1) +
          ': late_fee_cents (Late Fee Amount) must be a non-negative integer within the ledger ceiling.');
      }
    }
  }
  return errors;
}

function backfillLeaseImportColumns_(rows) {
  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i];
    if (row.tenant_rent_cents === undefined) {row.tenant_rent_cents = '';}
    if (row.late_fee_cents === undefined || row.late_fee_cents === null ||
        String(row.late_fee_cents).trim() === '') {
      row.late_fee_cents = '0';
    }
  }
  return rows;
}

/**
 * Merge imported tenant rows over the stored ones by tenant_id.
 *
 * An import is not a deletion. A tenant omitted from the file is retained
 * together with its recorded consent and opt-out; a tenant present in the file
 * keeps its sanitized consent flags. New tenants are appended.
 */
function mergeImportedTenantRows_(existingRows, importedRows) {
  var importById = {};
  var order = [];
  for (var i = 0; i < (importedRows || []).length; i++) {
    var incoming = importedRows[i];
    if (!incoming || incoming.tenant_id === undefined) {continue;}
    var id = String(incoming.tenant_id);
    if (!Object.prototype.hasOwnProperty.call(importById, id)) {order.push(id);}
    importById[id] = incoming;
  }

  var merged = [];
  var consumed = {};
  for (var e = 0; e < (existingRows || []).length; e++) {
    var existing = existingRows[e];
    var existingId = String(existing.tenant_id || '');
    if (Object.prototype.hasOwnProperty.call(importById, existingId)) {
      merged.push(importById[existingId]);
      consumed[existingId] = true;
    } else {
      merged.push(existing);
    }
  }
  for (var o = 0; o < order.length; o++) {
    if (!consumed[order[o]]) {merged.push(importById[order[o]]);}
  }
  return merged;
}

/**
 * Import rows into workbook tabs under lock.
 *
 * Every write is a whole-tab replacement, so the import is treated as a
 * correlated batch operation rather than a per-record mutation:
 *
 *   1. Validate completely (the same preview used before execution).
 *   2. Build every target row set, including the Tenants merge and lease
 *      backfill, before any persistent write.
 *   3. Record a durable, privacy-safe operation intent (tab names, row counts,
 *      row digests) before the first business-tab write.
 *   4. Replace one tab at a time, stopping at the first failure.
 *   5. Append the truthful IMPORT_* business audit and the COMMITTED marker in
 *      one append. A failure records IMPORT_PARTIAL/IMPORT_FAILED and keeps the
 *      STARTED marker so recovery can classify the actual persisted tabs.
 *
 * `AuditLog` is protected and is never replaced by an import: it is the
 * append-only journal and audit history, and destroying it would erase the
 * evidence used to detect and reconcile an interrupted import. A baseline
 * reset must exclude `AuditLog`; existing audit history is preserved.
 *
 * Returns { imported: string[], errors: string[], operation_id, ... }.
 */
function executeImport_(importRows) {
  return withLock_(function () {
    var preview = buildImportPreview_(importRows);
    if (preview.errors.length > 0) {
      var validationErrors = [];
      for (var ve = 0; ve < preview.errors.length; ve++) {
        var detail = preview.errors[ve].details;
        validationErrors.push('Import validation failed for ' + preview.errors[ve].tab +
          ': ' + (Array.isArray(detail) ? detail.join('; ') : String(detail || preview.errors[ve].type)));
      }
      return {
        imported: [], errors: validationErrors, operation_id: '',
        validation: preview, partial: false, recovery_required: false,
      };
    }

    var actor = currentActor_();

    // Build every target row set before the first persistent write. A read or
    // merge failure here aborts with nothing changed. `AuditLog` is a protected
    // append-only journal and is skipped by the loop.
    var planned = [];
    try {
      for (var tabName in importRows) {
        if (PROTECTED_TABS_.indexOf(tabName) !== -1) {continue;}
        if (!isValidTabName_(tabName)) {continue;}
        var rows = importRows[tabName];
        if (tabName === 'Tenants') {
          rows = mergeImportedTenantRows_(
            getRows_('Tenants') || [], sanitizeImportedTenantRows_(rows)
          );
        } else if (tabName === 'Leases') {
          // INC-10: a legacy lease import (without the new columns) gets the
          // same system-initialized defaults as the migration — no late fee,
          // and an unrecorded Tenant Rent that is never assumed to equal Total
          // Rent.
          rows = backfillLeaseImportColumns_(rows);
        }
        planned.push({ tab: tabName, rows: rows || [] });
      }
    } catch (buildError) {
      return {
        imported: [], errors: ['Failed to prepare the import: ' + buildError.message],
        operation_id: '', partial: false, recovery_required: false,
      };
    }

    // Record the exact batch the operation intends to persist. Digests are
    // non-reversible and contain no contact values.
    var writeIntent = [];
    var beforeRows = {};
    try {
      for (var p = 0; p < planned.length; p++) {
        var plan = planned[p];
        beforeRows[plan.tab] = getSheetByName_(plan.tab) ? (getRows_(plan.tab) || []) : [];
        writeIntent.push({
          tab: plan.tab, kind: 'replace', count: plan.rows.length,
          before_digest: operationTabDigest_(plan.tab, beforeRows[plan.tab]),
          after_digest: operationTabWriteDigest_(plan.tab, plan.rows),
        });
      }
    } catch (readError) {
      return {
        imported: [], errors: ['Failed to read the current workbook state: ' + readError.message],
        operation_id: '', partial: false, recovery_required: false,
      };
    }

    var counts = {};
    for (var c = 0; c < planned.length; c++) {counts[planned[c].tab] = planned[c].rows.length;}
    var importedTabs = [];
    for (var t = 0; t < planned.length; t++) {importedTabs.push(planned[t].tab);}

    var successAudit = {
      action: 'IMPORT_APPLIED', entity_type: 'IMPORT', entity_id: 'IMPORT',
      reason: 'Data import applied to ' + (importedTabs.length ? importedTabs.join(', ') : 'no tabs'),
      before: null,
      after: JSON.stringify({ imported: importedTabs, counts: counts }),
    };
    var intent = {
      summary: 'Data import of ' + planned.length + ' tab(s)',
      writes: writeIntent,
      audit: [successAudit],
    };

    var operation;
    try {
      operation = beginTrackedOperationUnderLock_(
        'IMPORT_EXECUTE', 'IMPORT', 'IMPORT', intent, actor
      );
    } catch (startError) {
      return {
        imported: [], errors: ['The import was not started because durable operation ' +
          'evidence could not be recorded. No business tabs were changed: ' +
          operationRedactError_(startError.message)],
        operation_id: '', partial: false, recovery_required: false,
      };
    }

    // Replace one tab at a time. Stop at the first failure so a partially
    // applied import is a truthful prefix, never a set of orphaned later tabs.
    var applied = [];
    var importError = '';
    for (var w = 0; w < planned.length; w++) {
      try {
        setRows_(planned[w].tab, planned[w].rows);
        applied.push(planned[w].tab);
      } catch (writeError) {
        importError = 'Failed to import ' + planned[w].tab + ': ' +
          operationRedactError_(writeError.message);
        break;
      }
    }
    var appliedCounts = {};
    for (var ac = 0; ac < applied.length; ac++) {appliedCounts[applied[ac]] = counts[applied[ac]];}

    if (!importError) {
      try {
        commitTrackedOperationUnderLock_(operation.operation_id, [buildAuditEntry_(
          successAudit.action, successAudit.entity_type, successAudit.entity_id,
          successAudit.before, successAudit.after, successAudit.reason, operation.actor
        )], operation.actor);
      } catch (commitError) {
        // Both the business replacement and its audit may be incomplete. The
        // STARTED marker remains authoritative for recovery.
        var commitClassification = 'COMPLETE_AUDIT_PENDING';
        try {
          var startedRow = operationControlIndex_(operationSafeRows_('AuditLog'))[
            operation.operation_id
          ];
          if (startedRow && startedRow.started) {
            commitClassification = classifyTrackedOperation_(
              startedRow.started,
              operationRecoveryData_(operationIntentTabs_(intent))
            ).status;
          }
        } catch (_classifyError) {
          commitClassification = 'UNKNOWN';
        }
        markTrackedOperationFailureUnderLock_(operation.operation_id, {
          classification: commitClassification,
          message: commitError.message,
        });
        return {
          imported: applied, errors: ['The import was applied but its audit record could ' +
            'not be completed: ' + operationRedactError_(commitError.message)],
          operation_id: operation.operation_id, partial: true, recovery_required: true,
        };
      }
      return {
        imported: applied, errors: [], operation_id: operation.operation_id,
        partial: false, recovery_required: false,
      };
    }

    // Classify the persisted state before choosing the audit label. A failure
    // inside a tab replacement can leave new rows written but surplus rows
    // uncleared; that is a CONFLICT and some changes were saved even though the
    // tab is not in the `applied` list.
    var failureClassification = 'UNKNOWN';
    try {
      var control = operationControlIndex_(operationSafeRows_('AuditLog'))[operation.operation_id];
      if (control && control.started) {
        failureClassification = classifyTrackedOperation_(
          control.started, operationRecoveryData_(operationIntentTabs_(intent))
        ).status;
      }
    } catch (_failureClassify) {
      failureClassification = 'UNKNOWN';
    }
    var savedSomething = applied.length > 0 ||
      ['PARTIAL', 'CONFLICT', 'COMPLETE_AUDIT_PENDING', 'UNKNOWN']
        .indexOf(failureClassification) !== -1;

    // Truthful failure evidence: never IMPORT_APPLIED for an incomplete import.
    var failureAction = savedSomething ? 'IMPORT_PARTIAL' : 'IMPORT_FAILED';
    var failurePayload = {
      operation_id: operation.operation_id,
      imported: applied, counts: appliedCounts, errors: [importError],
      classification: failureClassification,
    };
    try {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        failureAction, 'IMPORT', 'IMPORT', null, JSON.stringify(failurePayload),
        (savedSomething
          ? 'Data import partially applied' +
            (applied.length ? ' to ' + applied.join(', ') : ' (a tab needs review)')
          : 'Data import not applied to any tab') +
          ' [op ' + operation.operation_id + ']', operation.actor
      )]);
    } catch (_failureAuditError) {
      // The STARTED marker remains the durable recovery evidence.
    }
    markTrackedOperationFailureUnderLock_(operation.operation_id, {
      classification: failureClassification,
      message: importError,
    });

    return {
      imported: applied, errors: [importError], operation_id: operation.operation_id,
      partial: savedSomething, recovery_required: true,
      classification: failureClassification,
    };
  });
}

/**
 * Full import pipeline: preview, reconcile, execute.
 * Returns a detailed report.
 */
function fullImport_(importRows) {
  // Step 1: Preview and validate
  var preview = buildImportPreview_(importRows);

  if (preview.errors.length > 0) {
    // Report errors but still return what we can
    return {
      phase: 'preview',
      outcome: 'REJECTED',
      preview: preview,
      imported: [],
      reconciliation: preview.reconciliation,
      message: 'Import blocked by validation errors. See preview.errors.',
    };
  }

  // Step 2: Execute
  var result = executeImport_(importRows);

  // Step 3: Final reconciliation report
  var allData = {};
  for (var i = 0; i < result.imported.length; i++) {
    allData[result.imported[i]] = getRows_(result.imported[i]);
  }
  var reconciliation = computeReconciliationReport_(allData);

  return {
    phase: 'complete',
    outcome: result.errors.length === 0 ? 'COMMITTED' : 'PARTIAL',
    preview: preview,
    imported: result.imported,
    importErrors: result.errors,
    operation_id: result.operation_id || '',
    partial: result.partial === true,
    recovery_required: result.recovery_required === true,
    reconciliation: reconciliation,
  };
}

// ---- CSV parsing (for server-side reads, not browser) ----

function parseCsvText_(text) {
  var lines = text.split('\n').filter(function (l) { return l.trim().length > 0; });
  if (lines.length < 1) {return { headers: [], rows: [] };}

  var headers = parseCsvLine_(lines[0]);
  var rows = [];
  for (var i = 1; i < lines.length; i++) {
    var values = parseCsvLine_(lines[i]);
    var obj = {};
    for (var c = 0; c < headers.length && c < values.length; c++) {
      obj[headers[c]] = values[c];
    }
    rows.push(obj);
  }
  return { headers: headers, rows: rows };
}

function parseCsvLine_(line) {
  var result = [];
  var current = '';
  var inQuotes = false;
  for (var i = 0; i < line.length; i++) {
    var ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        result.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
  }
  result.push(current.trim());
  return result;
}
