/**
 * INC-06 pure calendar and time-zone arithmetic for scheduled reminders.
 *
 * Every function here is deterministic and free of Apps Script globals so the
 * Node test runner can exercise it directly. Dates are date-only YYYY-MM-DD
 * strings and periods are YYYY-MM strings; no millisecond subtraction across a
 * DST boundary and no fixed 30/60-day approximation is ever used.
 */

var NOTICE_TYPES_ = ['UPCOMING_RENT', 'OVERDUE_RENT', 'LEASE_RENEWAL'];
var NOTICE_CHANNELS_ = ['EMAIL', 'SMS'];
var UPCOMING_RENT_LEAD_DAYS_ = 5;
var RENEWAL_LEAD_MONTHS_ = 3;
var OVERDUE_RENT_DAY_ = 6;
var NOTIFICATION_SCHEDULE_HORIZON_DAYS_ = 366;

/** True when the value is a real calendar date in YYYY-MM-DD form. */
function isValidDateOnly_(value) {
  return parseDateOnlyToUtcMs_(value) !== null;
}

function dateOnlyFromUtcMs_(ms) {
  var date = new Date(ms);
  return pad4_(date.getUTCFullYear()) + '-' +
    pad2_(date.getUTCMonth() + 1) + '-' + pad2_(date.getUTCDate());
}

/** Add whole calendar days to a date-only value. */
function addDaysToDateOnly_(dateOnly, days) {
  var ms = parseDateOnlyToUtcMs_(dateOnly);
  var delta = parseInt(days, 10);
  if (ms === null || isNaN(delta)) {return null;}
  return dateOnlyFromUtcMs_(ms + delta * 86400000);
}

/**
 * Add calendar months to a date-only value, clamping an impossible target day
 * (for example 31 January minus three months) to the target month's last day.
 */
function addMonthsToDateOnly_(dateOnly, delta) {
  var ms = parseDateOnlyToUtcMs_(dateOnly);
  var months = parseInt(delta, 10);
  if (ms === null || isNaN(months)) {return null;}

  var source = new Date(ms);
  var year = source.getUTCFullYear();
  var month = source.getUTCMonth() + 1;
  var day = source.getUTCDate();

  var total = year * 12 + (month - 1) + months;
  var targetYear = Math.floor(total / 12);
  var targetMonth = total % 12;
  if (targetMonth < 0) {
    targetMonth += 12;
    targetYear -= 1;
  }
  if (targetYear < 1900 || targetYear > 9999) {return null;}

  var period = pad4_(targetYear) + '-' + pad2_(targetMonth + 1);
  var lastDay = lastDayOfPeriod_(period);
  if (lastDay === null) {return null;}
  return period + '-' + pad2_(Math.min(day, lastDay));
}

/** Date of the upcoming-rent reminder for a period: its last day minus five. */
function upcomingRentDateForMonth_(period) {
  if (!isValidRentPeriod_(period)) {return null;}
  var lastDay = lastDayOfPeriod_(period);
  if (lastDay === null) {return null;}
  return addDaysToDateOnly_(period + '-' + pad2_(lastDay), -UPCOMING_RENT_LEAD_DAYS_);
}

/** Date of the lease-renewal reminder: the end date minus three calendar months. */
function renewalReminderDate_(leaseEndDate) {
  if (!isValidDateOnly_(leaseEndDate)) {return null;}
  return addMonthsToDateOnly_(leaseEndDate, -RENEWAL_LEAD_MONTHS_);
}

/** Day-of-month for a date-only value, or 0 when invalid. */
function dayOfMonth_(dateOnly) {
  var ms = parseDateOnlyToUtcMs_(dateOnly);
  if (ms === null) {return 0;}
  return new Date(ms).getUTCDate();
}

/**
 * Which notice workflows are due on a run date. More than one can be due.
 * Returns a deterministically sorted array.
 */
function determineDueNoticeTypes_(runDate, leases) {
  if (!isValidDateOnly_(runDate)) {return [];}
  var due = {};
  var currentPeriod = runDate.slice(0, 7);

  if (runDate === upcomingRentDateForMonth_(currentPeriod)) {
    due.UPCOMING_RENT = true;
  }
  if (dayOfMonth_(runDate) === OVERDUE_RENT_DAY_) {
    due.OVERDUE_RENT = true;
  }

  for (var i = 0; i < (leases || []).length; i++) {
    var lease = leases[i];
    if (!lease || lease.status !== 'ACTIVE') {continue;}
    if (renewalReminderDate_(lease.end_date) === runDate) {
      due.LEASE_RENEWAL = true;
      break;
    }
  }

  var result = [];
  for (var t = 0; t < NOTICE_TYPES_.length; t++) {
    if (due[NOTICE_TYPES_[t]]) {result.push(NOTICE_TYPES_[t]);}
  }
  result.sort();
  return result;
}

/**
 * First date on or after fromDate that schedules one notice type, or null.
 * Uses the same due-date rules as determineDueNoticeTypes_; it is read-only.
 */
function nextScheduledDateForNoticeType_(noticeType, fromDate, leases, horizonDays) {
  if (!isValidDateOnly_(fromDate) || NOTICE_TYPES_.indexOf(noticeType) === -1) {return null;}
  var horizon = parseInt(horizonDays, 10);
  if (isNaN(horizon) || horizon < 0) {horizon = NOTIFICATION_SCHEDULE_HORIZON_DAYS_;}
  for (var offset = 0; offset <= horizon; offset++) {
    var day = addDaysToDateOnly_(fromDate, offset);
    if (!day) {return null;}
    if (determineDueNoticeTypes_(day, leases).indexOf(noticeType) !== -1) {return day;}
  }
  return null;
}

/** Next scheduled date per notice type. Missing types map to null. */
function nextScheduledDatesForNoticeTypes_(fromDate, leases, horizonDays) {
  var dates = {};
  for (var i = 0; i < NOTICE_TYPES_.length; i++) {
    dates[NOTICE_TYPES_[i]] = nextScheduledDateForNoticeType_(
      NOTICE_TYPES_[i], fromDate, leases, horizonDays
    );
  }
  return dates;
}

/** First scheduled reminder of any type on or after fromDate. */
function nextScheduledNotice_(fromDate, leases, horizonDays) {
  if (!isValidDateOnly_(fromDate)) {return {date: null, notice_types: []};}
  var horizon = parseInt(horizonDays, 10);
  if (isNaN(horizon) || horizon < 0) {horizon = NOTIFICATION_SCHEDULE_HORIZON_DAYS_;}
  for (var offset = 0; offset <= horizon; offset++) {
    var day = addDaysToDateOnly_(fromDate, offset);
    if (!day) {break;}
    var types = determineDueNoticeTypes_(day, leases);
    if (types.length > 0) {return {date: day, notice_types: types};}
  }
  return {date: null, notice_types: []};
}

/** Next rent period relative to a run date (the upcoming-rent target). */
function upcomingRentTargetPeriod_(runDate) {
  if (!isValidDateOnly_(runDate)) {return null;}
  return nextRentPeriod_(runDate.slice(0, 7));
}

/** Current rent period relative to a run date (the overdue target). */
function overdueTargetPeriod_(runDate) {
  if (!isValidDateOnly_(runDate)) {return null;}
  return runDate.slice(0, 7);
}

/**
 * Resolve the notification time zone without silently falling back to UTC.
 * Order: APP_TIME_ZONE Script Property, Settings.timezone, script time zone.
 * Returns '' when no valid IANA zone is available; callers must fail closed.
 */
function resolveNotificationTimeZone_(sources) {
  var candidates = [
    sources && sources.appTimeZone,
    sources && sources.settingsTimeZone,
    sources && sources.scriptTimeZone,
  ];
  for (var i = 0; i < candidates.length; i++) {
    if (isValidTimeZone_(candidates[i])) {return candidates[i];}
  }
  return '';
}

/** Property-local date-only string for an instant and an IANA zone. */
function propertyLocalDateForInstant_(instant, timeZone) {
  if (!isValidTimeZone_(timeZone)) {return null;}
  var date = isDateObject_(instant) ? instant : new Date(instant);
  if (isNaN(date.getTime())) {return null;}
  return localDateString_(date, timeZone);
}

/**
 * True when a sorted list of ISO timestamps contains a value later than the
 * supplied reference timestamp. Invalid values are ignored. Returns null when
 * the reference itself cannot be parsed.
 */
function hasTimestampAfter_(timestamps, reference) {
  var referenceMs = timestampToEpochMs_(reference);
  if (referenceMs === null) {return null;}
  for (var i = 0; i < (timestamps || []).length; i++) {
    var candidateMs = timestampToEpochMs_(timestamps[i]);
    if (candidateMs !== null && candidateMs > referenceMs) {return true;}
  }
  return false;
}

/** Parse an ISO-8601 timestamp (or Sheets serial) to epoch milliseconds. */
function timestampToEpochMs_(value) {
  if (value === null || value === undefined || value === '') {return null;}
  if (isDateObject_(value)) {
    return isNaN(value.getTime()) ? null : value.getTime();
  }
  if (typeof value === 'number') {
    var serialDate = dateFromSheetsSerial_(value);
    return serialDate ? serialDate.getTime() : null;
  }
  var text = String(value).trim();
  if (text === '') {return null;}
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    var numericDate = dateFromSheetsSerial_(parseFloat(text));
    return numericDate ? numericDate.getTime() : null;
  }
  var parsed = Date.parse(text);
  return isNaN(parsed) ? null : parsed;
}
