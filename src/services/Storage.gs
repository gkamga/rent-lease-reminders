/**
 * LockService-protected storage helpers for Google Sheets tab operations.
 * INC-01: Reads/writes tab rows, creates structured tabs, validates headers.
 *
 * All operations require a LockService lock held by the caller
 * (except read-only operations like getRows_ without a lock).
 */

var SHEET_CACHE_DURATION_MS_ = 30000; // 30 second cache for tab existence checks

// ---- Lock helpers ----

function withLock_(fn, timeoutMs) {
  timeoutMs = timeoutMs || 10000;
  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(timeoutMs)) {
      throw new Error('Could not acquire script lock within ' + timeoutMs + 'ms');
    }
    return fn();
  } finally {
    // Spreadsheet writes are queued. Commit them while the lock is still held;
    // otherwise the next execution can acquire the lock and read the pre-write
    // state, which duplicated INC-06 dry-run evidence under concurrency.
    try {
      if (typeof SpreadsheetApp !== 'undefined' && typeof SpreadsheetApp.flush === 'function') {
        SpreadsheetApp.flush();
      }
    } catch (_flushError) {
      // Never mask the real result or error; the lock is still released below.
    }
    lock.releaseLock();
  }
}

// ---- Spreadsheet access ----

/**
 * Resolve the target workbook.
 *
 * A container-bound script uses its active spreadsheet. A standalone script
 * (the documented deployment model) has no active spreadsheet, so it must open
 * the private DEV/PROD workbook by the owner-configured SHEET_ID.
 */
function getWorkbook_() {
  var active = null;
  try {
    active = SpreadsheetApp.getActiveSpreadsheet();
  } catch (_e) {
    active = null;
  }
  if (active) {return active;}

  var sheetId = '';
  try {
    sheetId = String(PropertiesService.getScriptProperties().getProperty('SHEET_ID') || '').trim();
  } catch (_e) {
    sheetId = '';
  }
  if (!sheetId || sheetId.indexOf('REPLACE_WITH_') === 0) {
    throw new Error('Workbook unavailable: set SHEET_ID in Script Properties or bind the script to a workbook.');
  }
  return SpreadsheetApp.openById(sheetId);
}

function getSheetByName_(name) {
  return getWorkbook_().getSheetByName(name);
}

// ---- Tab creation ----

function ensureTabExists_(name, columns) {
  var ss = getWorkbook_();
  var sheet = ss.getSheetByName(name);

  if (!sheet) {
    // Create the tab
    sheet = ss.insertSheet(name);
    if (columns && columns.length > 0) {
      var headerRange = sheet.getRange(1, 1, 1, columns.length);
      headerRange.setValues([columns]);
      headerRange.setFontWeight('bold');
    }
  }

  return sheet;
}

function ensureTabsExist_(tabMap) {
  var results = {};
  for (var name in tabMap) {
    results[name] = ensureTabExists_(name, tabMap[name]);
  }
  return results;
}

/**
 * Create all structured INC-01 tabs while preserving existing Unpaid Rent and any other tabs.
 * Returns { created: [], existed: [] }.
 */
function createStructuredTabs_() {
  var created = [];
  var existed = [];

  var tabNames = getAllTabNames_();
  for (var i = 0; i < tabNames.length; i++) {
    var name = tabNames[i];
    var cols = getAllTabColumns_(name);
    if (!cols) {continue;}

    var ss = getWorkbook_();
    var existing = ss.getSheetByName(name);

    if (!existing) {
      ensureTabExists_(name, cols);
      created.push(name);
    } else {
      // Validate against expected headers
      var actualHeaders = getRowValues_(existing, 1);
      var mismatches = headerMismatches_(cols, actualHeaders);
      if (mismatches.length > 0) {
        // Tab exists with unexpected headers — still record it as existed
        existed.push({ name: name, mismatches: mismatches });
      } else {
        existed.push({ name: name });
      }
    }
  }

  return { created: created, existed: existed };
}

// ---- Row reading ----

/**
 * Read all rows from a tab as an array of objects keyed by column header.
 * Line 1 is the header row; data starts at line 2.
 */
function getRows_(tabName) {
  var sheet = getSheetByName_(tabName);
  if (!sheet) {throw new Error('Tab not found: ' + tabName);}

  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {return [];}

  var lastCol = sheet.getLastColumn();
  if (lastCol === 0) {return [];}

  var headers = getRowValues_(sheet, 1);
  if (headers.length === 0) {return [];}

  var data = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return rowsToObjects_(tabName, headers, data);
}

function getRowValues_(sheet, rowIndex) {
  var lastCol = sheet.getLastColumn();
  if (lastCol === 0) {return [];}
  var row = sheet.getRange(rowIndex, 1, 1, lastCol).getValues();
  return row[0] || [];
}

function rowsToObjects_(tabName, headers, dataRows) {
  var results = [];
  for (var r = 0; r < dataRows.length; r++) {
    var row = dataRows[r];
    var obj = {};
    var hasValues = false;
    for (var c = 0; c < headers.length && c < row.length; c++) {
      var value = row[c];
      // Sheets may return Date objects even though the app writes strings.
      // Normalize date-only and timestamp columns back to their canonical
      // string representation before any caller sees them.
      if (isDateOnlyColumn_(tabName, headers[c]) ||
          isTimestampColumn_(tabName, headers[c]) ||
          isTextColumn_(tabName, headers[c])) {
        value = normalizeStoredValue_(tabName, headers[c], value);
      }
      obj[headers[c]] = value;
      if (value !== '' && value !== undefined && value !== null) {
        hasValues = true;
      }
    }
    if (hasValues) {
      results.push(obj);
    }
  }
  return results;
}

// ---- Row writing ----

/**
 * Write rows to a tab. Replaces all existing data (past row 1 header).
 * Use under a lock for data-integrity-critical tabs.
 *
 * The replacement is written before any surplus rows are removed. Clearing the
 * old range first (the pre-INC-12 order) meant a failure between the clear and
 * the write left the tab empty and depended on a backup restore. Writing first
 * means the new content is in place before any destructive step; a failure
 * while removing trailing rows leaves the new rows intact and is detectable as
 * a digest mismatch by the operation journal. This is still a whole-tab
 * replacement, not a transaction: Google Sheets provides no cross-range
 * commit guarantee.
 */
function setRows_(tabName, rows) {
  var sheet = ensureTabExists_(tabName, getAllTabColumns_(tabName));
  var cols = getAllTabColumns_(tabName);
  if (!cols) {throw new Error('Unknown tab schema: ' + tabName);}
  var existingLastRow = sheet.getLastRow();

  if (rows.length === 0) {
    // An explicit empty replacement is the only case that must clear first.
    if (existingLastRow > 1) {
      sheet.getRange(2, 1, existingLastRow - 1, cols.length).clearContent();
    }
    return;
  }

  // Build data matrix from objects. Date and timestamp columns are converted
  // to their canonical string form so Google Sheets cannot reinterpret them
  // into a different representation.
  var data = [];
  for (var r = 0; r < rows.length; r++) {
    var normalized = normalizeRowForWrite_(tabName, rows[r]);
    var rowArr = [];
    for (var c = 0; c < cols.length; c++) {
      rowArr.push(normalized[cols[c]] !== undefined ? normalized[cols[c]] : '');
    }
    data.push(rowArr);
  }

  // Force date-only columns to plain text before writing. Without this,
  // setValues() parses "yyyy-MM-dd" into a Date and the next read returns a
  // Date object (the original B-01 failure).
  applyDateOnlyColumnFormats_(tabName, sheet, 2, data.length);
  applyTextColumnFormats_(tabName, sheet, 2, data.length);
  sheet.getRange(2, 1, data.length, cols.length).setValues(data);

  // Remove surplus rows that belonged to the previous contents. They are
  // cleared only after the replacement is written, so a failure here cannot
  // erase the new content.
  if (existingLastRow > 1 + data.length) {
    sheet.getRange(2 + data.length, 1, existingLastRow - 1 - data.length, cols.length)
      .clearContent();
  }
}

/**
 * Append rows to a tab (preserving existing data).
 */
function appendRows_(tabName, rows) {
  var sheet = ensureTabExists_(tabName, getAllTabColumns_(tabName));
  var cols = getAllTabColumns_(tabName);
  if (!cols) {throw new Error('Unknown tab schema: ' + tabName);}
  if (rows.length === 0) {return;}

  var data = [];
  for (var r = 0; r < rows.length; r++) {
    var normalized = normalizeRowForWrite_(tabName, rows[r]);
    var rowArr = [];
    for (var c = 0; c < cols.length; c++) {
      rowArr.push(normalized[cols[c]] !== undefined ? normalized[cols[c]] : '');
    }
    data.push(rowArr);
  }

  var nextRow = Math.max(sheet.getLastRow(), 1) + 1;
  applyDateOnlyColumnFormats_(tabName, sheet, nextRow, data.length);
  applyTextColumnFormats_(tabName, sheet, nextRow, data.length);
  sheet.getRange(nextRow, 1, data.length, cols.length).setValues(data);
}

/**
 * Set date-only columns to plain-text format for the rows about to be written.
 * This keeps "yyyy-MM-dd" values text so later reads never see a Date object.
 * Feature-detected so lightweight test doubles remain usable.
 */
function applyDateOnlyColumnFormats_(tabName, sheet, startRow, numRows) {
  var dateColumns = getDateOnlyColumns_(tabName);
  if (!dateColumns.length || !numRows || numRows < 1) {return;}
  var cols = getAllTabColumns_(tabName) || [];
  for (var i = 0; i < dateColumns.length; i++) {
    var index = cols.indexOf(dateColumns[i]);
    if (index === -1) {continue;}
    var range = sheet.getRange(startRow, index + 1, numRows, 1);
    if (typeof range.setNumberFormat === 'function') {
      range.setNumberFormat('@');
    }
  }
}

/**
 * Force text columns to plain-text format before writing. Without this,
 * Sheets parses values such as "2026-12" or a numeric reference into a Date
 * or number, and the next read returns the wrong type.
 */
function applyTextColumnFormats_(tabName, sheet, startRow, numRows) {
  var textColumns = getTextColumns_(tabName);
  if (!textColumns.length || !numRows || numRows < 1) {return;}
  var cols = getAllTabColumns_(tabName) || [];
  for (var i = 0; i < textColumns.length; i++) {
    var index = cols.indexOf(textColumns[i]);
    if (index === -1) {continue;}
    var range = sheet.getRange(startRow, index + 1, numRows, 1);
    if (typeof range.setNumberFormat === 'function') {
      range.setNumberFormat('@');
    }
  }
}

// ---- Lock-protected mutations ----

function setRowsUnderLock_(tabName, rows) {
  return withLock_(function () { return setRows_(tabName, rows); });
}

function appendRowsUnderLock_(tabName, rows) {
  return withLock_(function () { return appendRows_(tabName, rows); });
}

// ---- Row-scoped updates (financial mutations) ----

/**
 * Find the 1-based sheet row number for a primary key value.
 * Returns -1 when the tab or key is absent.
 */
function findRowNumberByKey_(tabName, keyField, key) {
  var sheet = getSheetByName_(tabName);
  if (!sheet) {return -1;}
  var headers = getRowValues_(sheet, 1);
  var keyIndex = headers.indexOf(keyField);
  if (keyIndex === -1) {return -1;}
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {return -1;}
  var values = sheet.getRange(2, keyIndex + 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    var value = values[i][0];
    // A key column such as rent_period may have been coerced to a Date by
    // Sheets. Normalize it before comparing so the row is still found.
    if (isTextColumn_(tabName, keyField)) {
      value = normalizeStoredValue_(tabName, keyField, value);
    }
    if (String(value) === String(key)) {return i + 2;}
  }
  return -1;
}

/**
 * Update exactly one row identified by its primary key, leaving every other
 * row (and its cell types/formats) untouched. The caller must hold the lock.
 */
function updateRowByKey_(tabName, keyField, key, row) {
  var cols = getAllTabColumns_(tabName);
  if (!cols) {throw new Error('Unknown tab schema: ' + tabName);}
  var sheet = ensureTabExists_(tabName, cols);
  var rowNumber = findRowNumberByKey_(tabName, keyField, key);
  if (rowNumber === -1) {return false;}

  var normalized = normalizeRowForWrite_(tabName, row);
  var values = [];
  for (var c = 0; c < cols.length; c++) {
    values.push(normalized[cols[c]] !== undefined ? normalized[cols[c]] : '');
  }
  applyDateOnlyColumnFormats_(tabName, sheet, rowNumber, 1);
  applyTextColumnFormats_(tabName, sheet, rowNumber, 1);
  sheet.getRange(rowNumber, 1, 1, cols.length).setValues([values]);
  return true;
}

/**
 * Apply record-scoped writes by primary key without clearing the tab.
 *
 * Ordinary record updates and creates use this instead of setRows_: an updated
 * row is written in place and a created row is appended, so unrelated rows are
 * never touched. The caller must already hold the script lock. A missing update
 * target throws rather than silently doing nothing, so a partial write cannot
 * be reported as success.
 *
 * changes: [{ kind: 'create'|'update', key?, keyField?, row }]
 */
function applyRowWritesUnderLock_(tabName, changes) {
  var keyField = getPrimaryKey_(tabName);
  var applied = [];
  for (var i = 0; i < (changes || []).length; i++) {
    var change = changes[i] || {};
    var row = change.row;
    if (!row) {throw new Error('Row write for ' + tabName + ' is missing its row.');}
    var kind = change.kind || 'update';
    var field = change.keyField || keyField;
    var key = change.key !== undefined && change.key !== null
      ? change.key
      : (field ? row[field] : '');
    if (kind === 'create') {
      appendRows_(tabName, [row]);
    } else {
      if (!field || key === undefined || key === null || String(key).trim() === '') {
        throw new Error('Row update for ' + tabName + ' is missing its primary key.');
      }
      if (!updateRowByKey_(tabName, field, key, row)) {
        throw new Error('Expected ' + tabName + ' row ' + key +
          ' was not found; the write was refused.');
      }
    }
    applied.push({ tab: tabName, kind: kind, key: String(key) });
  }
  return applied;
}

// ---- Tab existence / schema verification ----

function verifyTabHeaders_(tabName) {
  var sheet = getSheetByName_(tabName);
  if (!sheet) {return { exists: false, mismatches: null };}

  var expected = getAllTabColumns_(tabName);
  var actual = getRowValues_(sheet, 1);
  var mismatches = headerMismatches_(expected, actual);

  return { exists: true, mismatches: mismatches.length > 0 ? mismatches : null };
}

// ---- Bulk export ----

/**
 * Final transport guarantee for google.script.run: a returned value must be
 * JSON-serializable. Typed columns are already normalized on read; this
 * converts any Date left in an untyped column to a faithful ISO-8601 string
 * (and a non-finite number to empty text) instead of failing the whole RPC.
 * It never changes calendar values or reinterprets a period.
 */
function jsonSafeValue_(value) {
  if (isDateObject_(value)) {
    return isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'number' && !isFinite(value)) {return '';}
  return value;
}

function jsonSafeRow_(row) {
  var safe = {};
  for (var key in row) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      safe[key] = jsonSafeValue_(row[key]);
    }
  }
  return safe;
}

function exportAllTabRows_() {
  var allData = {};
  var names = getAllTabNames_();
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    var sheet = getSheetByName_(name);
    if (!sheet) {continue;} // skip missing tabs
    allData[name] = getRows_(name).map(jsonSafeRow_);
  }
  return allData;
}
