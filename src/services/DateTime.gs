/**
 * Date/time helpers for human-facing display.
 *
 * AuditLog.at is written by the application as an ISO-8601 string, but a
 * historical row can also be a Google Sheets date serial (a plain number) or a
 * Date object if the cell was formatted as a date. This module normalizes all
 * of those forms to one display string without rewriting the stored value.
 *
 * The display timezone is the application's configured timezone:
 *   1. the optional APP_TIME_ZONE Script Property,
 *   2. the script timezone from appsscript.json (Session.getScriptTimeZone()),
 *   3. the workbook timezone,
 *   4. UTC only when no configured timezone is available at all.
 */

var AUDIT_TIME_PLACEHOLDER_ = '—';
var SHEETS_SERIAL_MIN_ = 1;
var SHEETS_SERIAL_MAX_ = 2958466; // 9999-12-31
var SHEETS_SERIAL_EPOCH_MS_ = Date.UTC(1899, 11, 30);

// ---------------------------------------------------------------------
// Stored-value normalization
//
// Google Sheets does not preserve the JavaScript type written by the app:
// setValues() parses a date-only string such as "2027-01-01" into a real
// Date, and getValues() then returns that Date object. Every value that
// crosses the storage boundary therefore goes through these helpers:
//
//   date-only columns  -> "yyyy-MM-dd" strings
//   timestamp columns  -> strings (ISO-8601 or the sheet's wall clock)
//
// A Date at local midnight is a Sheets date cell; its local calendar
// components are the date the user sees. A Date at exact UTC midnight is
// the ordinary result of parsing "yyyy-MM-dd", so its UTC components are
// used. Neither path applies a timezone offset to the calendar date.
// ---------------------------------------------------------------------

function isDateObject_(value) {
  return Object.prototype.toString.call(value) === '[object Date]';
}

function pad4_(value) {
  var text = String(value);
  while (text.length < 4) {text = '0' + text;}
  return text;
}

function dateOnlyFromDateObject_(date) {
  if (!isDateObject_(date) || isNaN(date.getTime())) {return '';}
  var utcMidnight = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
  if (utcMidnight) {
    return pad4_(date.getUTCFullYear()) + '-' +
      pad2_(date.getUTCMonth() + 1) + '-' + pad2_(date.getUTCDate());
  }
  return pad4_(date.getFullYear()) + '-' +
    pad2_(date.getMonth() + 1) + '-' + pad2_(date.getDate());
}

/**
 * Normalize a value for a date-only column. Returns yyyy-MM-dd or the
 * original non-date text (so invalid data is surfaced, not silently lost).
 */
function normalizeDateOnlyValue_(value) {
  if (value === null || value === undefined) {return '';}
  if (isDateObject_(value)) {return dateOnlyFromDateObject_(value);}

  if (typeof value === 'number') {
    var serialDate = dateFromSheetsSerial_(value);
    if (!serialDate) {return '';}
    return pad4_(serialDate.getUTCFullYear()) + '-' +
      pad2_(serialDate.getUTCMonth() + 1) + '-' + pad2_(serialDate.getUTCDate());
  }

  if (typeof value !== 'string') {return String(value);}
  var text = value.trim();
  if (text === '') {return '';}
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {return text;}

  // An ISO timestamp in a date-only column keeps the calendar date that was
  // written; converting through a timezone could move it to another day.
  var isoPrefix = text.match(/^(\d{4}-\d{2}-\d{2})[T ]/);
  if (isoPrefix) {return isoPrefix[1];}

  if (/^\d+(?:\.\d+)?$/.test(text)) {
    var numericDate = dateFromSheetsSerial_(parseFloat(text));
    if (!numericDate) {return text;}
    return pad4_(numericDate.getUTCFullYear()) + '-' +
      pad2_(numericDate.getUTCMonth() + 1) + '-' + pad2_(numericDate.getUTCDate());
  }

  return text;
}

/** Normalize a value for a timestamp column. Never returns a Date object. */
function normalizeTimestampValue_(value) {
  if (value === null || value === undefined) {return '';}
  if (isDateObject_(value)) {
    return isNaN(value.getTime()) ? '' : value.toISOString();
  }

  if (typeof value === 'number') {
    var serialDate = dateFromSheetsSerial_(value);
    return serialDate ? formatWallIso_(serialDate) : '';
  }

  if (typeof value !== 'string') {return String(value);}
  var text = value.trim();
  if (text === '') {return '';}

  if (/^\d+(?:\.\d+)?$/.test(text)) {
    var numericDate = dateFromSheetsSerial_(parseFloat(text));
    return numericDate ? formatWallIso_(numericDate) : text;
  }

  // ISO-8601, an already formatted display value, or another text timestamp
  // is preserved as-is. Dates are normalized at the boundary; text is not
  // reinterpreted twice.
  return text;
}

/** ISO-like wall-clock text without a timezone designator. */
function formatWallIso_(date) {
  return date.getUTCFullYear() + '-' + pad2_(date.getUTCMonth() + 1) + '-' +
    pad2_(date.getUTCDate()) + 'T' + pad2_(date.getUTCHours()) + ':' +
    pad2_(date.getUTCMinutes()) + ':' + pad2_(date.getUTCSeconds());
}

/**
 * Normalize a Holds scope to canonical text.
 *
 * A scope is a YYYY-MM accounting period or a lease_id. Sheets parses a
 * written "2026-12" into a Date for the first of the month, which is the only
 * unambiguous way a Date can appear here; that form is mapped back to
 * YYYY-MM. Any other date (for example a legacy "2027-01-15") is preserved as
 * date-only text so callers can report it instead of silently reinterpreting
 * it as a period.
 */
function normalizeHoldScopeValue_(value) {
  if (value === null || value === undefined) {return '';}
  if (typeof value === 'string') {return value.trim();}

  var dateOnly = normalizeDateOnlyValue_(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateOnly) && dateOnly.slice(8, 10) === '01') {
    return dateOnly.slice(0, 7);
  }
  return dateOnly;
}

/**
 * Normalize a value for a text column. Sheets can coerce a period such as
 * "2026-12" or a reference such as "2026-12" into a Date; convert such cells
 * back to deterministic text instead of leaking a Date object to callers.
 * Genuine strings are always returned unchanged.
 */
function normalizeTextValue_(tabName, column, value) {
  if (typeof value !== 'number' && !isDateObject_(value)) {return value;}

  // Holds scope has its own rule: only a first-of-month Date is a period.
  if (isHoldScopeColumn_(column)) {return normalizeHoldScopeValue_(value);}

  var dateOnly = normalizeDateOnlyValue_(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {return value;}

  // Rent periods are always YYYY-MM.
  if (isRentPeriodColumn_(column)) {return dateOnly.slice(0, 7);}

  // A date-like audit entity is almost always a rent period: Sheets parsed
  // "2026-12" as the first day of December.
  if (tabName === 'AuditLog' && column === 'entity_id' && dateOnly.slice(8, 10) === '01') {
    return dateOnly.slice(0, 7);
  }

  return dateOnly;
}

/**
 * Normalize one stored cell according to its schema column type.
 * Unknown columns are returned unchanged.
 */
function normalizeStoredValue_(tabName, column, value) {
  if (isDateOnlyColumn_(tabName, column)) {return normalizeDateOnlyValue_(value);}
  if (isTimestampColumn_(tabName, column)) {return normalizeTimestampValue_(value);}
  if (isTextColumn_(tabName, column)) {return normalizeTextValue_(tabName, column, value);}
  return value;
}

/**
 * Normalize a row object before writing so the sheet always receives strings
 * for date and timestamp columns. Returns a shallow copy.
 */
function normalizeRowForWrite_(tabName, row) {
  var normalized = {};
  for (var key in row) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      normalized[key] = normalizeStoredValue_(tabName, key, row[key]);
    }
  }
  return normalized;
}

/** Parse yyyy-MM-dd to a UTC millisecond value, or null if invalid. */
function parseDateOnlyToUtcMs_(value) {
  var text = normalizeDateOnlyValue_(value);
  var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) {return null;}
  var year = parseInt(match[1], 10);
  var month = parseInt(match[2], 10);
  var day = parseInt(match[3], 10);
  var ms = Date.UTC(year, month - 1, day);
  var date = new Date(ms);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day) {
    return null;
  }
  return ms;
}

/** Compare two date-only values without relying on string-only inputs. */
function compareDateOnly_(left, right) {
  var leftMs = parseDateOnlyToUtcMs_(left);
  var rightMs = parseDateOnlyToUtcMs_(right);
  if (leftMs === null && rightMs === null) {return 0;}
  if (leftMs === null) {return -1;}
  if (rightMs === null) {return 1;}
  if (leftMs < rightMs) {return -1;}
  if (leftMs > rightMs) {return 1;}
  return 0;
}

/** True when the value is an IANA timezone supported by the runtime. */
function isValidTimeZone_(timeZone) {
  if (typeof timeZone !== 'string' || timeZone === '') {return false;}
  try {
    if (typeof Intl === 'undefined' || !Intl.DateTimeFormat) {return false;}
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone }).format(new Date(0));
    return true;
  } catch (_e) {
    return false;
  }
}

/** Resolve the application's configured timezone, failing safe to UTC. */
function getConfiguredTimeZone_() {
  var configured = '';
  try {
    configured = String(
      PropertiesService.getScriptProperties().getProperty('APP_TIME_ZONE') || ''
    ).trim();
  } catch (_e) {
    configured = '';
  }
  if (isValidTimeZone_(configured)) {return configured;}

  try {
    var scriptTimeZone = Session.getScriptTimeZone();
    if (isValidTimeZone_(scriptTimeZone)) {return scriptTimeZone;}
  } catch (_e) {
    // Session unavailable (for example, a pure-function test context).
  }

  try {
    var workbookTimeZone = getWorkbook_().getSpreadsheetTimeZone();
    if (isValidTimeZone_(workbookTimeZone)) {return workbookTimeZone;}
  } catch (_e) {
    // Workbook unavailable; fall through.
  }

  return 'UTC';
}

/**
 * Format one AuditLog.at value for display.
 * @param {*} value - serial number, Date, ISO string, or already-formatted text
 * @param {string=} timeZone - optional override for tests/callers
 * @returns {string} e.g. "11/20/2026, 12:00 PM", or an em-dash placeholder
 */
function formatAuditTimestamp_(value, timeZone) {
  var tz = isValidTimeZone_(timeZone) ? timeZone : getConfiguredTimeZone_();
  var parsed = parseAuditTimestamp_(value);
  if (!parsed) {return AUDIT_TIME_PLACEHOLDER_;}
  if (parsed.kind === 'text') {return parsed.text;}
  if (parsed.kind === 'wall') {return formatWallClock_(parsed.date);}
  return formatZonedInstant_(parsed.date, tz);
}

/**
 * Classify a timestamp value.
 * "wall" means the components are already the intended local date/time and
 * must not be shifted again; "instant" means it denotes a moment in time and
 * is converted to the configured timezone.
 */
function parseAuditTimestamp_(value) {
  if (value === null || value === undefined) {return null;}

  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? null : { kind: 'instant', date: value };
  }

  if (typeof value === 'number') {
    var serialDate = dateFromSheetsSerial_(value);
    return serialDate ? { kind: 'wall', date: serialDate } : null;
  }

  if (typeof value !== 'string') {return null;}
  var text = value.trim();
  if (text === '' || text === AUDIT_TIME_PLACEHOLDER_) {return null;}

  // Already human-readable (possibly from a previous formatting pass).
  // Return unchanged so a display string is never parsed or converted again.
  if (/^\d{1,2}\/\d{1,2}\/\d{4}(?:,\s+\d{1,2}:\d{2}\s*(?:AM|PM))?$/i.test(text)) {
    return { kind: 'text', text: text };
  }

  // A serial that arrived as a string (e.g. through JSON serialization).
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    var numericDate = dateFromSheetsSerial_(parseFloat(text));
    return numericDate ? { kind: 'wall', date: numericDate } : null;
  }

  // ISO-8601 with an explicit UTC/offset designator: a real instant.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    var instantMs = Date.parse(text);
    return isNaN(instantMs) ? null : { kind: 'instant', date: new Date(instantMs) };
  }

  // ISO-8601 without a designator: local wall time in the configured zone.
  // Treating it as UTC would shift the displayed date/time.
  var naive = text.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/
  );
  if (naive) {
    return buildWallClock_(
      parseInt(naive[1], 10), parseInt(naive[2], 10), parseInt(naive[3], 10),
      naive[4] === undefined ? 0 : parseInt(naive[4], 10),
      naive[5] === undefined ? 0 : parseInt(naive[5], 10),
      naive[6] === undefined ? 0 : parseInt(naive[6], 10)
    );
  }

  return null;
}

/** Convert a Google Sheets date serial to a UTC Date carrying wall components. */
function dateFromSheetsSerial_(serial) {
  if (typeof serial !== 'number' || !isFinite(serial)) {return null;}
  if (serial < SHEETS_SERIAL_MIN_ || serial > SHEETS_SERIAL_MAX_) {return null;}
  var date = new Date(SHEETS_SERIAL_EPOCH_MS_ + Math.round(serial * 86400000));
  if (isNaN(date.getTime())) {return null;}
  var year = date.getUTCFullYear();
  if (year < 1900 || year > 9999) {return null;}
  return date;
}

/** Build a wall-clock Date, rejecting overflow such as 2026-02-31. */
function buildWallClock_(year, month, day, hour, minute, second) {
  if (month < 1 || month > 12 || day < 1 || day > 31 ||
      hour < 0 || hour > 23 || minute < 0 || minute > 59 ||
      second < 0 || second > 59) {
    return null;
  }
  var ms = Date.UTC(year, month - 1, day, hour, minute, second);
  var date = new Date(ms);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day || date.getUTCHours() !== hour ||
      date.getUTCMinutes() !== minute) {
    return null;
  }
  return { kind: 'wall', date: date };
}

function pad2_(value) {
  return (value < 10 ? '0' : '') + value;
}

/** Format wall components directly; no timezone shift. */
function formatWallClock_(date) {
  return formatParts_(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes()
  );
}

/** Format an instant in the configured timezone. */
function formatZonedInstant_(date, timeZone) {
  var parts = null;
  try {
    if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).formatToParts(date);
    }
  } catch (_e) {
    parts = null;
  }

  if (!parts) {
    // No Intl support: show the instant's UTC components rather than throwing.
    return formatWallClock_(date);
  }

  var values = {};
  for (var i = 0; i < parts.length; i++) {
    values[parts[i].type] = parts[i].value;
  }
  var year = parseInt(values.year, 10);
  var month = parseInt(values.month, 10);
  var day = parseInt(values.day, 10);
  var hour = parseInt(values.hour, 10);
  var minute = parseInt(values.minute, 10);
  if (!isFinite(year) || !isFinite(month) || !isFinite(day) ||
      !isFinite(hour) || !isFinite(minute)) {
    return AUDIT_TIME_PLACEHOLDER_;
  }
  return formatParts_(year, month, day, hour, minute, values.dayPeriod);
}

function formatParts_(year, month, day, hour, minute, dayPeriod) {
  var period = dayPeriod || (hour >= 12 ? 'PM' : 'AM');
  var hour12 = hour % 12;
  if (hour12 === 0) {hour12 = 12;}
  return pad2_(month) + '/' + pad2_(day) + '/' + year + ', ' +
    hour12 + ':' + pad2_(minute) + ' ' + period;
}
