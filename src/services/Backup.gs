/**
 * Backup and restore helpers for the workbook.
 * INC-01: Pre-migration backup and restore verification.
 *
 * Production backups require PRE-10 (restricted Drive folder + policy).
 * This implements the local/test backup/restore workflow.
 */

// ---- Backup ----

/**
 * Back up the active workbook to a new workbook.
 * In test mode, backs up to a new file in the same Drive location.
 * Returns { backupFileId, backupFileName, sheetCount, timestamp }.
 */
function createWorkbookBackup_() {
  // Get all sheets from the configured workbook
  var ss = getWorkbook_();
  var sheets = ss.getSheets();

  // Create the backup workbook. A new spreadsheet always arrives with one
  // built-in sheet (normally "Sheet1"), so rename that sheet to a token that
  // cannot collide with any source worksheet before copying. This lets a
  // source worksheet named "Sheet1" keep its original name.
  var backupName = ss.getName() + ' — Backup ' + formatBackupTimestamp_();
  var backupSs = SpreadsheetApp.create(backupName);
  var defaultSheets = backupSs.getSheets();
  var temporarySheet = defaultSheets.length > 0 ? defaultSheets[0] : null;
  if (temporarySheet) {
    temporarySheet.setName(backupTemporarySheetName_(sheets));
  }

  // Copy each sheet to the backup workbook. copyTo() returns the new Sheet;
  // rename that object directly rather than guessing its auto-generated name.
  for (var i = 0; i < sheets.length; i++) {
    var sourceSheet = sheets[i];
    var sheetName = sourceSheet.getName();
    var copiedSheet;
    try {
      copiedSheet = sourceSheet.copyTo(backupSs);
    } catch (e) {
      throw new Error('Backup failed: could not copy sheet "' + sheetName + '": ' + e.message);
    }
    if (!copiedSheet || typeof copiedSheet.setName !== 'function') {
      throw new Error('Backup failed: copy of sheet "' + sheetName + '" was not returned');
    }
    try {
      copiedSheet.setName(sheetName);
    } catch (e2) {
      throw new Error('Backup failed: could not restore name of sheet "' + sheetName + '": ' + e2.message);
    }
  }

  // Every source sheet copied successfully; only now drop the placeholder.
  if (temporarySheet) {
    backupSs.deleteSheet(temporarySheet);
  }

  // Record an immutable capture timestamp on the backup file itself. Drive's
  // last-updated time advances when the file is renamed or moved, so it cannot
  // be the authority for "which changes came after the snapshot".
  var capturedAt = new Date().toISOString();
  try {
    var backupFile = DriveApp.getFileById(backupSs.getId());
    if (backupFile && typeof backupFile.setDescription === 'function') {
      backupFile.setDescription('INC13_BACKUP_AT=' + capturedAt);
    }
  } catch (_descriptionError) {
    // The audit row and data-derived fallback still record the backup.
  }

  return {
    backupFileId: backupSs.getId(),
    backupFileName: backupName,
    sheetCount: sheets.length,
    timestamp: capturedAt,
    sourceFileId: ss.getId(),
    sourceFileName: ss.getName(),
  };
}

/**
 * Choose a worksheet name for the backup workbook's built-in default sheet
 * that cannot collide with any worksheet being copied into the backup.
 */
function backupTemporarySheetName_(sourceSheets) {
  var taken = {};
  for (var i = 0; i < sourceSheets.length; i++) {
    taken[sourceSheets[i].getName()] = true;
  }
  var base = '__backup_temporary_sheet__';
  var candidate = base;
  var suffix = 1;
  while (taken[candidate]) {
    candidate = base + '_' + suffix;
    suffix++;
  }
  return candidate;
}

/**
 * Back up the workbook to a specific Drive folder (if configured).
 * Production use requires PRE-10.
 */
function createWorkbookBackupToFolder_(folderId) {
  var result = createWorkbookBackup_();
  if (folderId) {
    try {
      var file = DriveApp.getFileById(result.backupFileId);
      var folder = DriveApp.getFolderById(folderId);
      folder.addFile(file);
      // Remove from root Drive
      DriveApp.getRootFolder().removeFile(file);
      result.backupFolderId = folderId;
    } catch (e) {
      result.backupFolderError = e.message;
    }
  }
  return result;
}

function formatBackupTimestamp_() {
  var now = new Date();
  return now.getFullYear() +
    padTwo_(now.getMonth() + 1) +
    padTwo_(now.getDate()) + 'T' +
    padTwo_(now.getHours()) +
    padTwo_(now.getMinutes()) +
    padTwo_(now.getSeconds());
}

function padTwo_(n) {
  return (n < 10 ? '0' : '') + n;
}

// ---- Restore ----

/**
 * Verify a backup workbook is restorable.
 * Reads the backup file and validates that it has the expected sheets.
 * Returns { restorable: boolean, sheetNames: string[], errors: string[] }.
 */
function verifyBackup_(backupFileId, expectedTabs) {
  var errors = [];

  try {
    var backupSs = SpreadsheetApp.openById(backupFileId);
  } catch (e) {
    return { restorable: false, sheetNames: [], errors: ['Cannot open backup file: ' + e.message] };
  }

  var backupSheets = backupSs.getSheets();
  var sheetNames = backupSheets.map(function (s) { return s.getName(); });

  if (expectedTabs && expectedTabs.length > 0) {
    for (var i = 0; i < expectedTabs.length; i++) {
      if (sheetNames.indexOf(expectedTabs[i]) === -1) {
        errors.push('Missing expected tab: ' + expectedTabs[i]);
      }
    }
  }

  // Try reading data from each sheet
  for (var s = 0; s < backupSheets.length; s++) {
    try {
      var sheet = backupSheets[s];
      var _lastRow = sheet.getLastRow();
      if (_lastRow > 0) {
        sheet.getRange(1, 1, Math.min(_lastRow, 5), sheet.getLastColumn() || 1).getValues();
        // read succeeded — no further check needed
      }
    } catch (e2) {
      errors.push('Cannot read data from sheet "' + sheet.getName() + '": ' + e2.message);
    }
  }

  return {
    restorable: errors.length === 0,
    sheetNames: sheetNames,
    errors: errors,
  };
}

/**
 * Reconcile SMS authorization after a restore.
 *
 * A backup is historical evidence, not a fresh authorization. A restored row
 * therefore keeps consent only if it was already recorded for that tenant
 * before the restore; an opt-out is sticky across the backup and the current
 * state. A tenant that did not exist before is restored unauthorized.
 */
function reconcileRestoredTenantConsent_(restoredRows, priorById) {
  priorById = priorById || {};
  var rows = [];
  for (var i = 0; i < (restoredRows || []).length; i++) {
    var row = {};
    var source = restoredRows[i] || {};
    for (var key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        row[key] = source[key];
      }
    }
    var prior = priorById[String(row.tenant_id || '')];
    if (prior) {
      // Preserve the prior value verbatim. A malformed 'TRUE' is not consent
      // to the notification engine and must not be canonicalized into it.
      row.sms_consent = prior.sms_consent !== undefined && prior.sms_consent !== null
        ? prior.sms_consent : 'False';
      row.sms_opt_out = (consentFlagIsTrue_(prior.sms_opt_out) ||
        consentFlagIsTrue_(source.sms_opt_out)) ? 'True' : 'False';
    } else {
      row.sms_consent = 'False';
      row.sms_opt_out = consentFlagIsTrue_(source.sms_opt_out) ? 'True' : 'False';
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Tabs a restore must never replace: the append-only audit journal and the
 * delivery/run evidence that prevents duplicate sends and supports recovery.
 * Restoring an older snapshot over them would erase the trust evidence.
 */
var RESTORE_PRESERVED_TABS_ = ['AuditLog', 'SendLog', 'RunLog'];

/** Read one sheet into header-named objects without interpreting empty rows. */
function backupSheetRows_(sheet) {
  var values = sheet.getDataRange().getValues();
  if (!values || values.length === 0) {return { headers: [], rows: [] };}
  var headers = [];
  for (var c = 0; c < values[0].length; c++) {
    headers.push(String(values[0][c] === undefined || values[0][c] === null
      ? '' : values[0][c]).trim());
  }
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var hasValue = false;
    var object = {};
    for (var c2 = 0; c2 < headers.length; c2++) {
      if (!headers[c2]) {continue;}
      var value = values[r][c2];
      object[headers[c2]] = value === undefined || value === null ? '' : value;
      if (String(object[headers[c2]]).trim() !== '') {hasValue = true;}
    }
    if (hasValue) {rows.push(object);}
  }
  return { headers: headers, rows: rows };
}

/** Latest business timestamp in a row, in epoch milliseconds, or 0. */
function backupRowTimestampMs_(row) {
  var fields = ['updated_at', 'created_at', 'at', 'marked_ready_at', 'cleared_at',
    'reconciled_at', 'started_at', 'ended_at'];
  var best = 0;
  for (var i = 0; i < fields.length; i++) {
    var value = row && row[fields[i]];
    if (value === undefined || value === null || value === '') {continue;}
    var ms = Date.parse(normalizeTimestampValue_(value) || String(value));
    if (isFinite(ms) && ms > best) {best = ms;}
  }
  return best;
}

/**
 * Capture time of a backup. Prefer the immutable timestamp recorded in the
 * backup file's description at creation; Drive's last-updated time moves when a
 * file is renamed or relocated and is only a fallback. The newest row
 * timestamp is the final fallback.
 */
function backupCaptureMs_(backupFileId, backupRowsByTab) {
  try {
    var file = DriveApp.getFileById(backupFileId);
    if (file && typeof file.getDescription === 'function') {
      var description = String(file.getDescription() || '');
      var recorded = description.match(/INC13_BACKUP_AT=(\S+)/);
      if (recorded) {
        var recordedMs = Date.parse(recorded[1]);
        if (isFinite(recordedMs) && recordedMs > 0) {return recordedMs;}
      }
    }
    if (file && typeof file.getLastUpdated === 'function') {
      var updated = file.getLastUpdated();
      var ms = updated instanceof Date ? updated.getTime() : Date.parse(String(updated || ''));
      if (isFinite(ms) && ms > 0) {return ms;}
    }
  } catch (_e) {
    // Fall through to the data-derived capture time.
  }
  var best = 0;
  for (var tab in backupRowsByTab) {
    if (!Object.prototype.hasOwnProperty.call(backupRowsByTab, tab)) {continue;}
    var rows = backupRowsByTab[tab];
    for (var i = 0; i < rows.length; i++) {
      var rowMs = backupRowTimestampMs_(rows[i]);
      if (rowMs > best) {best = rowMs;}
    }
  }
  return best;
}

function backupKeyForTab_(tab) {
  var schema = TAB_SCHEMAS_[tab];
  return schema ? schema.primaryKey : null;
}

/**
 * Merge a backup snapshot with current business rows. A current row that is
 * newer than the backup capture time is kept, as is a current row the backup
 * does not contain, so a restore never rolls back a later timestamped business
 * change. Configuration tabs with no timestamp column (for example Templates,
 * FeePolicies and Landlords) are restored from the explicitly confirmed
 * snapshot because their recency cannot be established.
 */
function mergeRestoredRows_(tab, backupRows, currentRows, captureMs) {
  var key = backupKeyForTab_(tab);
  if (!key) {return backupRows.slice();}
  var merged = [];
  var indexByKey = {};
  for (var b = 0; b < backupRows.length; b++) {
    var backupKey = String(backupRows[b][key] === undefined ? '' : backupRows[b][key]);
    if (!backupKey) {continue;}
    indexByKey[backupKey] = merged.length;
    merged.push(backupRows[b]);
  }
  for (var c = 0; c < currentRows.length; c++) {
    var currentKey = String(currentRows[c][key] === undefined ? '' : currentRows[c][key]);
    if (!currentKey) {continue;}
    var isNewer = captureMs > 0 && backupRowTimestampMs_(currentRows[c]) > captureMs;
    if (indexByKey[currentKey] === undefined) {
      // Created after the backup (or absent from the snapshot): preserve it.
      indexByKey[currentKey] = merged.length;
      merged.push(currentRows[c]);
    } else if (isNewer) {
      merged[indexByKey[currentKey]] = currentRows[c];
    }
  }
  return merged;
}

/**
 * Restore business tabs from a backup without erasing audit/delivery evidence.
 * Returns { restoredSheets, preservedSheets, skippedSheets, errors }.
 * WARNING: destructive for the business tabs it restores; requires explicit
 * owner confirmation at the RPC layer.
 *
 * `AuditLog`, `SendLog` and `RunLog` are always preserved. Current business
 * rows newer than the backup are kept. SMS authorization is reconciled so a
 * backup never grants consent or clears a sticky opt-out.
 */
function restoreFromBackup_(backupFileId, _overwriteExisting, _options) {
  return withLock_(function () {
    var errors = [];
    var restoredSheets = [];
    var preservedSheets = [];
    var skippedSheets = [];
    var actor = currentActor_();

    try {
      var backupSs = SpreadsheetApp.openById(backupFileId);
    } catch (e) {
      return {
        restoredSheets: [], preservedSheets: [], skippedSheets: [],
        errors: ['Cannot open backup file: ' + e.message],
      };
    }

    var backupSheets = backupSs.getSheets();

    // Read every backup tab once so the capture time and merges are derived
    // from the snapshot, not from wall-clock guesses.
    var backupRowsByTab = {};
    for (var i = 0; i < backupSheets.length; i++) {
      var name = backupSheets[i].getName();
      if (!isValidTabName_(name)) {continue;}
      backupRowsByTab[name] = backupSheetRows_(backupSheets[i]).rows;
    }
    var captureMs = backupCaptureMs_(backupFileId, backupRowsByTab);

    var priorById = {};
    try {
      var priorTenants = getRows_('Tenants') || [];
      for (var p = 0; p < priorTenants.length; p++) {
        priorById[String(priorTenants[p].tenant_id || '')] = priorTenants[p];
      }
    } catch (_priorError) {
      priorById = {};
    }

    var tabs = Object.keys(backupRowsByTab).sort();
    for (var t = 0; t < tabs.length; t++) {
      var tab = tabs[t];
      if (RESTORE_PRESERVED_TABS_.indexOf(tab) !== -1) {
        preservedSheets.push(tab);
        continue;
      }
      if (PROTECTED_TABS_.indexOf(tab) !== -1) {
        skippedSheets.push(tab);
        continue;
      }
      var schema = TAB_SCHEMAS_[tab];
      if (!schema || !schema.primaryKey) {
        skippedSheets.push(tab);
        continue;
      }
      // Preserve the original non-overwriting contract when explicitly
      // requested: only tabs absent from the target are restored.
      if (_overwriteExisting === false && getSheetByName_(tab)) {
        skippedSheets.push(tab);
        continue;
      }
      try {
        var targetSheet = getSheetByName_(tab);
        var currentRows = targetSheet ? (getRows_(tab) || []) : [];
        // Fail closed on a non-canonical target header (an unknown, duplicate
        // or surplus column). Writing canonical values into columns 1..N would
        // leave the extra header to the right shadowing restored rows.
        if (targetSheet) {
          var targetHeader = getRowValues_(targetSheet, 1).filter(function (cell) {
            return String(cell).trim() !== '';
          });
          var headerProblem = '';
          for (var h = 0; h < targetHeader.length; h++) {
            if (schema.columns.indexOf(targetHeader[h]) === -1) {
              headerProblem = 'unexpected column "' + targetHeader[h] + '"';
              break;
            }
            if (targetHeader.indexOf(targetHeader[h]) !== h) {
              headerProblem = 'duplicate column "' + targetHeader[h] + '"';
              break;
            }
          }
          if (!headerProblem && targetHeader.length > schema.columns.length) {
            headerProblem = 'surplus columns';
          }
          if (headerProblem) {
            errors.push('Sheet "' + tab + '" has a non-canonical header (' +
              headerProblem + '); restore skipped.');
            skippedSheets.push(tab);
            continue;
          }
        }

        var merged = mergeRestoredRows_(tab, backupRowsByTab[tab], currentRows, captureMs);
        if (tab === 'Tenants') {
          merged = reconcileRestoredTenantConsent_(merged, priorById);
        }
        // One atomic header+row write, then remove surplus rows that belonged
        // to the previous contents. A trailing-clear failure leaves the new
        // rows intact.
        var restoredSheet = rebuildTabFromRowsUnderLock_(tab, schema.columns, merged);
        var lastRow = restoredSheet.getLastRow();
        var surplus = lastRow - (merged.length + 1);
        if (surplus > 0) {
          restoredSheet.getRange(merged.length + 2, 1, surplus, schema.columns.length)
            .clearContent();
        }
        restoredSheets.push(tab);
      } catch (e2) {
        errors.push('Failed to restore sheet "' + tab + '": ' + e2.message);
      }
    }

    var auditRecorded = true;
    try {
      appendAuditEntriesUnderLock_([buildAuditEntry_(
        errors.length > 0 ? 'BACKUP_RESTORE_FAILED' : 'BACKUP_RESTORED',
        'WORKBOOK', String(backupFileId), null,
        JSON.stringify({
          restored: restoredSheets, preserved: preservedSheets,
          skipped: skippedSheets, errors: errors,
        }),
        errors.length > 0
          ? 'Backup restore completed with errors; review affected tabs'
          : 'Backup restored; audit, delivery and run evidence preserved',
        actor
      )]);
    } catch (_auditError) {
      // The restore already happened; report the missing evidence instead of
      // silently returning a clean result.
      auditRecorded = false;
    }

    return {
      restoredSheets: restoredSheets,
      preservedSheets: preservedSheets,
      skippedSheets: skippedSheets,
      errors: errors,
      audit_recorded: auditRecorded,
      audit_warning: auditRecorded ? '' :
        'Restore completed but its audit evidence could not be recorded.',
    };
  });
}

// ---- Backup metadata ----

/**
 * Build the audit entry for a backup lifecycle event (creation, verification,
 * failure or recovered missing audit). The caller appends it under the lock so
 * the audit id is allocated normally; this function never writes.
 */
function recordBackupInAuditLog_(backupResult, actor, action, extra) {
  var payload = {
    backup_file_name: backupResult && backupResult.backupFileName
      ? String(backupResult.backupFileName) : '',
    sheet_count: backupResult && backupResult.sheetCount !== undefined
      ? backupResult.sheetCount : '',
    folder_error: backupResult && backupResult.backupFolderError
      ? String(backupResult.backupFolderError) : '',
    source_file_name: backupResult && backupResult.sourceFileName
      ? String(backupResult.sourceFileName) : '',
  };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key)) {payload[key] = extra[key];}
  }
  var actionName = action || 'BACKUP_CREATED';
  var reason = actionName === 'BACKUP_CREATED'
    ? 'Scheduled or manual backup'
    : (actionName === 'BACKUP_VERIFIED' ? 'Backup verified as restorable'
      : (actionName === 'BACKUP_FAILED' ? 'Backup operation failed'
        : 'Backup audit evidence recorded'));
  // Build the AuditLog row directly so this module stays usable in isolation
  // (the local storage tests load Backup.gs without the tenant service). The
  // caller appends under the lock, which allocates the audit id.
  var entry = {};
  var cols = TAB_SCHEMAS_.AuditLog.columns;
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    if (col === 'at') {entry[col] = new Date().toISOString();}
    else if (col === 'actor') {entry[col] = actor || 'system';}
    else if (col === 'action') {entry[col] = actionName;}
    else if (col === 'entity_type') {entry[col] = 'WORKBOOK';}
    else if (col === 'entity_id') {
      entry[col] = backupResult && backupResult.backupFileId
        ? String(backupResult.backupFileId) : '';
    } else if (col === 'reason') {entry[col] = reason;}
    else if (col === 'before_redacted') {entry[col] = '';}
    else if (col === 'after_redacted') {entry[col] = JSON.stringify(payload);}
    else {entry[col] = '';}
  }
  return entry;
}
