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

  return {
    backupFileId: backupSs.getId(),
    backupFileName: backupName,
    sheetCount: sheets.length,
    timestamp: new Date().toISOString(),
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
 * Restore a backup workbook by copying its sheets into the current workbook.
 * Returns { restoredSheets: string[], errors: string[] }.
 * WARNING: This is a destructive operation. Requires explicit confirmation.
 *
 * The copy happens before any sheet is deleted, so a failed copy cannot leave
 * the workbook without its previous data. SMS authorization is reconciled
 * afterwards so a backup never grants consent or clears a sticky opt-out.
 */
function restoreFromBackup_(backupFileId, overwriteExisting) {
  return withLock_(function () {
    var errors = [];
    var restoredSheets = [];

    try {
      var backupSs = SpreadsheetApp.openById(backupFileId);
    } catch (e) {
      return { restoredSheets: [], errors: ['Cannot open backup file: ' + e.message] };
    }

    var targetSs = getWorkbook_();

    var priorById = {};
    try {
      var priorTenants = getRows_('Tenants') || [];
      for (var p = 0; p < priorTenants.length; p++) {
        priorById[String(priorTenants[p].tenant_id || '')] = priorTenants[p];
      }
    } catch (_priorError) {
      priorById = {};
    }

    var backupSheets = backupSs.getSheets();

    for (var i = 0; i < backupSheets.length; i++) {
      var sheetName = backupSheets[i].getName();
      try {
        // Copy first; only remove the previous sheet after the copy succeeds.
        var copied = backupSheets[i].copyTo(targetSs);
        var newSheet = copied || targetSs.getSheetByName('Copy of ' + sheetName);
        var existing = targetSs.getSheetByName(sheetName);
        if (existing && existing !== newSheet) {
          if (!overwriteExisting) {
            errors.push('Sheet "' + sheetName + '" already exists; restore skipped.');
            if (newSheet && typeof targetSs.deleteSheet === 'function') {
              targetSs.deleteSheet(newSheet);
            }
            continue;
          }
          targetSs.deleteSheet(existing);
        }
        if (newSheet) {
          newSheet.setName(sheetName);
        }
        restoredSheets.push(sheetName);
      } catch (e2) {
        errors.push('Failed to restore sheet "' + sheetName + '": ' + e2.message);
        continue;
      }

      // Reconcile consent immediately after the Tenants sheet lands. It must
      // not depend on later sheets copying successfully, or a failure on an
      // unrelated tab would leave the backup's raw consent flags in place.
      if (sheetName === 'Tenants') {
        try {
          setRows_('Tenants', reconcileRestoredTenantConsent_(getRows_('Tenants'), priorById));
        } catch (e3) {
          errors.push('Failed to reconcile restored SMS consent: ' + e3.message);
        }
      }
    }

    return { restoredSheets: restoredSheets, errors: errors };
  });
}

// ---- Backup metadata ----

function recordBackupInAuditLog_(backupResult, actor) {
  var auditEntry = {
    audit_id: 'AUD-BACKUP-' + formatBackupTimestamp_(),
    at: new Date().toISOString(),
    actor: actor || 'system',
    action: 'BACKUP_CREATED',
    entity_type: 'WORKBOOK',
    entity_id: backupResult.backupFileId,
    reason: 'Scheduled or manual backup',
    before_redacted: '[current state]',
    after_redacted: '[backup: ' + backupResult.backupFileName + ']',
  };
  return auditEntry;
}
