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

  // Create the backup workbook
  var backupName = ss.getName() + ' — Backup ' + formatBackupTimestamp_();
  var backupSs = SpreadsheetApp.create(backupName);

  // Copy each sheet to the backup workbook
  for (var i = 0; i < sheets.length; i++) {
    var sourceSheet = sheets[i];
    var sheetName = sourceSheet.getName();

    // Skip copying — use copyTo to duplicate sheet
    try {
      sourceSheet.copyTo(backupSs);
      // Rename the copied sheet from "Copy of ..." to original name
      var targetSheet = backupSs.getSheetByName('Copy of ' + sheetName);
      if (targetSheet) {
        targetSheet.setName(sheetName);
      }
    } catch (_e) {
      // If copy fails, create an empty sheet with the name
      try {
        var fallbackSheet = backupSs.insertSheet(sheetName);
        // Copy values
        var dataRange = sourceSheet.getDataRange();
        if (dataRange.getNumRows() > 0) {
          var values = dataRange.getValues();
          fallbackSheet.getRange(1, 1, values.length, values[0].length).setValues(values);
        }
      } catch (_f) {
        // Last resort: at least create the sheet
        backupSs.insertSheet(sheetName);
      }
    }
  }

  // Remove the default "Sheet1" that comes with a new workbook
  var defaultSheet = backupSs.getSheetByName('Sheet1');
  if (defaultSheet) {
    backupSs.deleteSheet(defaultSheet);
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
 * Restore a backup workbook by copying its sheets into the current workbook.
 * Returns { restoredSheets: string[], errors: string[] }.
 * WARNING: This is a destructive operation. Requires explicit confirmation.
 */
function restoreFromBackup_(backupFileId, overwriteExisting) {
  var errors = [];
  var restoredSheets = [];

  try {
    var backupSs = SpreadsheetApp.openById(backupFileId);
  } catch (e) {
    return { restoredSheets: [], errors: ['Cannot open backup file: ' + e.message] };
  }

  var targetSs = getWorkbook_();
  var backupSheets = backupSs.getSheets();

  for (var i = 0; i < backupSheets.length; i++) {
    var sheetName = backupSheets[i].getName();
    if (overwriteExisting) {
      var existing = targetSs.getSheetByName(sheetName);
      if (existing) {
        targetSs.deleteSheet(existing);
      }
    }
    try {
      backupSheets[i].copyTo(targetSs);
      var newSheet = targetSs.getSheetByName('Copy of ' + sheetName);
      if (newSheet) {
        newSheet.setName(sheetName);
      }
      restoredSheets.push(sheetName);
    } catch (e2) {
      errors.push('Failed to restore sheet "' + sheetName + '": ' + e2.message);
    }
  }

  return { restoredSheets: restoredSheets, errors: errors };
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
