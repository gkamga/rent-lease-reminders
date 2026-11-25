/**
 * INC-08 Step 1 SMS delivery configuration, mode matrix and strict policy.
 *
 * Pure and fail-closed. Every SMS-capable entry point validates the mode and
 * flags before it reads a workbook or contacts a provider. This module is the
 * configuration gate only: it makes no network call, writes no consent, sends
 * no SMS, and never returns a secret, an EIN value or a tenant phone number.
 *
 * Email and SMS are validated independently (PD-40). SMS_ENABLED is no longer
 * treated as an email-configuration conflict; it must instead match the
 * validated SMS mode. The independent SMS kill switch defaults to ON, so SMS
 * cannot be enabled until the owner explicitly clears it.
 */

var SMS_MODE_DISABLED_ = 'DISABLED';
var SMS_MODE_TEST_ = 'TEST';
var SMS_MODE_LIVE_ = 'LIVE';
var SMS_MODES_ = [SMS_MODE_DISABLED_, SMS_MODE_TEST_, SMS_MODE_LIVE_];

var SMS_TEST_RECIPIENT_LIMIT_ = 3;
var SMS_PILOT_TENANT_LIMIT_ = 5;

var SMS_DEFAULT_TEST_MAX_PER_DAY_ = 5;
var SMS_DEFAULT_MAX_RECIPIENTS_PER_RUN_ = 50;
var SMS_DEFAULT_MAX_SEGMENTS_PER_RUN_ = 100;
var SMS_DEFAULT_MAX_RECIPIENTS_PER_DAY_ = 75;
var SMS_DEFAULT_MAX_SEGMENTS_PER_DAY_ = 150;
var SMS_DEFAULT_MAX_SEGMENTS_PER_MONTH_ = 450;
var SMS_DEFAULT_MONTHLY_BUDGET_USD_ = 15;
var SMS_DEFAULT_ESTIMATED_COST_PER_SEGMENT_USD_ = 0.015;
var SMS_DEFAULT_MIN_BALANCE_USD_ = 5;
var SMS_DEFAULT_BALANCE_MAX_AGE_HOURS_ = 24;
var SMS_DEFAULT_TIME_BUDGET_MS_ = 240000;
var SMS_DEFAULT_INTER_MESSAGE_DELAY_MS_ = 1000;
var SMS_DEFAULT_VALIDITY_PERIOD_SECONDS_ = 3600;

var SMS_DEFAULT_INBOUND_OVERLAP_HOURS_ = 24;
var SMS_DEFAULT_INBOUND_MAX_PAGES_ = 10;
var SMS_DEFAULT_INBOUND_MAX_RECORDS_ = 500;
var SMS_DEFAULT_INBOUND_MAX_STALENESS_HOURS_ = 72;
var SMS_DEFAULT_INBOUND_BACKFILL_DAYS_ = 30;
var SMS_DEFAULT_STATUS_SYNC_MAX_ = 100;
var SMS_DEFAULT_STATUS_SYNC_DAYS_ = 7;

var SMS_BRAND_CLASSES_ = ['SOLE_PROPRIETOR', 'LOW_VOLUME_STANDARD', 'STANDARD'];
var SMS_LEGAL_STATUSES_ = ['REGISTERED_ENTITY', 'INDIVIDUAL_SOLE_PROPRIETOR'];

/** Resolve the authoritative SMS mode without defaulting to a permissive value. */
function resolveSmsMode_(properties) {
  var raw = properties && properties.SMS_SEND_MODE !== undefined
    ? String(properties.SMS_SEND_MODE).trim() : '';
  if (!raw) { return SMS_MODE_DISABLED_; }
  return raw;
}

function smsRefusal_(reasonCode, detail, extra) {
  var result = {
    ok: false,
    mode: extra && extra.mode ? extra.mode : SMS_MODE_DISABLED_,
    reasonCode: reasonCode,
    detail: detail || '',
    conflicts: (extra && extra.conflicts) || [],
  };
  for (var key in (extra || {})) {
    if (Object.prototype.hasOwnProperty.call(extra, key) && result[key] === undefined) {
      result[key] = extra[key];
    }
  }
  return result;
}

function smsProperty_(properties, key) {
  if (!properties || properties[key] === undefined || properties[key] === null) { return ''; }
  return String(properties[key]).trim();
}

/** Read one flag from the Settings tab and Script Properties; disagreement fails closed. */
function smsFlagValues_(settings, properties, key) {
  var values = [];
  if (properties && properties[key] !== undefined && properties[key] !== null) {
    values.push({ source: 'SCRIPT_PROPERTY', value: String(properties[key]).trim() });
  }
  var settingsValue = settings && settings[key] !== undefined ? String(settings[key]).trim() : '';
  if (settingsValue !== '') { values.push({ source: 'SETTINGS', value: settingsValue }); }
  return values;
}

function smsFlagConflict_(values) {
  if (values.length < 2) { return null; }
  var first = values[0].value;
  for (var i = 1; i < values.length; i++) {
    if (values[i].value !== first) {
      return { first: values[0], other: values[i] };
    }
  }
  return null;
}

function smsBooleanFlag_(settings, properties, key, expected, mode, conflicts) {
  var values = smsFlagValues_(settings, properties, key);
  var conflict = smsFlagConflict_(values);
  if (conflict) {
    conflicts.push({ key: key, source: 'CONFLICT', value: conflict.first.value + '/' + conflict.other.value });
    return false;
  }
  if (values.length === 0) {
    return expected === 'true';
  }
  var actual = values[0].value;
  if (actual !== expected) {
    conflicts.push({ key: key, source: values[0].source, value: actual, mode: mode });
    return false;
  }
  return true;
}

function smsFlagAbsentOrFalse_(settings, properties, key, conflicts) {
  var values = smsFlagValues_(settings, properties, key);
  var conflict = smsFlagConflict_(values);
  if (conflict) {
    conflicts.push({ key: key, source: 'CONFLICT', value: conflict.first.value + '/' + conflict.other.value });
    return false;
  }
  for (var i = 0; i < values.length; i++) {
    if (values[i].value !== 'false') {
      conflicts.push({ key: key, source: values[i].source, value: values[i].value });
      return false;
    }
  }
  return true;
}

function smsFlagAbsentOrTrue_(settings, properties, key, conflicts) {
  var values = smsFlagValues_(settings, properties, key);
  var conflict = smsFlagConflict_(values);
  if (conflict) {
    conflicts.push({ key: key, source: 'CONFLICT', value: conflict.first.value + '/' + conflict.other.value });
    return false;
  }
  for (var i = 0; i < values.length; i++) {
    if (values[i].value !== 'true') {
      conflicts.push({ key: key, source: values[i].source, value: values[i].value });
      return false;
    }
  }
  return true;
}

function smsIntSetting_(properties, key, fallback, minimum, maximum, label) {
  var raw = smsProperty_(properties, key);
  if (!raw) { return { ok: true, value: fallback }; }
  if (!/^\d+$/.test(raw)) {
    return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: label + ' must be an integer.' };
  }
  var value = parseInt(raw, 10);
  if (value < minimum || value > maximum) {
    return {
      ok: false, reasonCode: 'SMS_CONFIG_INVALID',
      detail: label + ' must be between ' + minimum + ' and ' + maximum + '.',
    };
  }
  return { ok: true, value: value };
}

function smsDecimalSetting_(properties, key, fallback, minimum, maximum, label) {
  var raw = smsProperty_(properties, key);
  if (!raw) { return { ok: true, value: fallback }; }
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: label + ' must be a number.' };
  }
  var value = parseFloat(raw);
  if (!(value >= minimum) || !(value <= maximum)) {
    return {
      ok: false, reasonCode: 'SMS_CONFIG_INVALID',
      detail: label + ' must be between ' + minimum + ' and ' + maximum + '.',
    };
  }
  return { ok: true, value: value };
}

/** Parse a bounded comma-separated list of numeric country codes. */
function parseSmsCountryCodes_(raw) {
  var text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) { return { ok: true, values: ['1'] }; }
  var parts = text.split(',');
  var values = [];
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var code = parts[i].trim();
    if (!/^\d{1,3}$/.test(code)) {
      return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: 'SMS_ALLOWED_COUNTRY_CODES contains an invalid country code.' };
    }
    if (seen[code]) {
      return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: 'SMS_ALLOWED_COUNTRY_CODES contains a duplicate country code.' };
    }
    seen[code] = true;
    values.push(code);
  }
  return { ok: true, values: values };
}

function parseSmsPilotIds_(raw) {
  var text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) { return { ok: true, values: [] }; }
  var parts = text.split(',');
  if (parts.length > SMS_PILOT_TENANT_LIMIT_) {
    return {
      ok: false, reasonCode: 'SMS_CONFIG_INVALID',
      detail: 'SMS_PILOT_TENANT_IDS allows at most ' + SMS_PILOT_TENANT_LIMIT_ + '.',
    };
  }
  var values = [];
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var id = parts[i].trim();
    if (!/^T-\d{3}$/.test(id)) {
      return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: 'SMS_PILOT_TENANT_IDS contains an invalid tenant id.' };
    }
    if (seen[id]) {
      return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: 'SMS_PILOT_TENANT_IDS contains a duplicate tenant id.' };
    }
    seen[id] = true;
    values.push(id);
  }
  return { ok: true, values: values };
}

/** Strict, bare E.164 allowlist of TEST recipients (1..limit, no duplicates). */
function parseSmsTestRecipients_(raw) {
  var text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) { return { ok: true, values: [] }; }
  var parts = text.split(',');
  if (parts.length > SMS_TEST_RECIPIENT_LIMIT_) {
    return {
      ok: false, reasonCode: 'SMS_CONFIG_INVALID',
      detail: 'SMS_TEST_RECIPIENTS allows at most ' + SMS_TEST_RECIPIENT_LIMIT_ + '.',
    };
  }
  var values = [];
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var phone = parts[i].trim();
    if (!isValidE164_(phone)) {
      return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: 'SMS_TEST_RECIPIENTS contains an invalid E.164 number.' };
    }
    if (seen[phone]) {
      return { ok: false, reasonCode: 'SMS_CONFIG_INVALID', detail: 'SMS_TEST_RECIPIENTS contains a duplicate number.' };
    }
    seen[phone] = true;
    values.push(phone);
  }
  return { ok: true, values: values };
}

/** Normalized, deduplicated tenant E.164 numbers for TEST-recipient isolation. */
function smsTenantPhones_(options) {
  var phones = [];
  var seen = {};
  var rows = options && options.tenantRows ? options.tenantRows : [];
  for (var i = 0; i < rows.length; i++) {
    var raw = rows[i] && rows[i].phone_e164 !== undefined && rows[i].phone_e164 !== null
      ? String(rows[i].phone_e164).trim() : '';
    if (raw && !seen[raw]) {
      seen[raw] = true;
      phones.push(raw);
    }
  }
  return phones;
}

/** Enrollment flag: defaults true; false requires an owner exemption reference. */
function parseSmsEnrollment_(properties) {
  var raw = smsProperty_(properties, 'SMS_ENROLLMENT_REQUIRED');
  if (raw === '') { return { ok: true, required: true, exemptionRef: '' }; }
  if (raw === 'true') { return { ok: true, required: true, exemptionRef: '' }; }
  if (raw === 'false') {
    var exemptionRef = smsProperty_(properties, 'SMS_ENROLLMENT_EXEMPTION_REF');
    if (exemptionRef === '') {
      return {
        ok: false, reasonCode: 'SMS_CONFIG_INVALID',
        detail: 'Disabling SMS_ENROLLMENT_REQUIRED requires an owner exemption reference.',
      };
    }
    return { ok: true, required: false, exemptionRef: exemptionRef };
  }
  return {
    ok: false, reasonCode: 'SMS_CONFIG_INVALID',
    detail: 'SMS_ENROLLMENT_REQUIRED must be true or false.',
  };
}

/**
 * Verify owner-supplied provider balance evidence for LIVE.
 *
 * No provider request is made and no secret is included. The owner records the
 * last verified account balance and when it was checked; LIVE fails closed if
 * either is missing or malformed, if the balance is below SMS_MIN_BALANCE_USD,
 * or if the check is older than SMS_BALANCE_MAX_AGE_HOURS.
 */
function smsBalanceEvidence_(properties, minBalanceUsd, now) {
  var checkedRaw = smsProperty_(properties, 'SMS_ACCOUNT_BALANCE_CHECKED_AT');
  var balanceRaw = smsProperty_(properties, 'SMS_ACCOUNT_BALANCE_USD');
  var balance = smsDecimalSetting_(properties, 'SMS_ACCOUNT_BALANCE_USD', -1, 0, 1000000,
    'SMS_ACCOUNT_BALANCE_USD');
  if (checkedRaw === '' || balanceRaw === '' || !balance.ok) {
    return {
      ok: false, reasonCode: 'SMS_BALANCE_NOT_VERIFIED',
      detail: 'LIVE SMS requires an owner-verified provider balance and check time.',
    };
  }
  if (balance.value < minBalanceUsd) {
    return {
      ok: false, reasonCode: 'SMS_BALANCE_BELOW_MINIMUM',
      detail: 'The verified SMS balance is below SMS_MIN_BALANCE_USD.',
    };
  }
  var checkedMs = Date.parse(checkedRaw);
  if (!isFinite(checkedMs)) {
    return {
      ok: false, reasonCode: 'SMS_BALANCE_NOT_VERIFIED',
      detail: 'SMS_ACCOUNT_BALANCE_CHECKED_AT must be a valid timestamp.',
    };
  }
  var nowMs = isSmsDateLike_(now) ? now.getTime() : Date.parse(now);
  if (!isFinite(nowMs)) { nowMs = Date.now(); }
  // A future check time cannot prove a fresh balance; allow only a small clock
  // skew before treating the evidence as invalid.
  if (checkedMs > nowMs + 5 * 60 * 1000) {
    return {
      ok: false, reasonCode: 'SMS_BALANCE_NOT_VERIFIED',
      detail: 'SMS_ACCOUNT_BALANCE_CHECKED_AT must not be in the future.',
    };
  }
  var maxAge = smsIntSetting_(properties, 'SMS_BALANCE_MAX_AGE_HOURS',
    SMS_DEFAULT_BALANCE_MAX_AGE_HOURS_, 1, 720, 'SMS_BALANCE_MAX_AGE_HOURS');
  if (!maxAge.ok) {
    return { ok: false, reasonCode: maxAge.reasonCode, detail: maxAge.detail };
  }
  if (nowMs - checkedMs > maxAge.value * 60 * 60 * 1000) {
    return {
      ok: false, reasonCode: 'SMS_BALANCE_STALE',
      detail: 'The verified SMS balance is older than SMS_BALANCE_MAX_AGE_HOURS.',
    };
  }
  return { ok: true, reasonCode: '', balanceUsd: balance.value, checkedAt: checkedRaw };
}

/** Parse HH:MM into minutes after local midnight. */
function parseSmsClockMinutes_(value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  var match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!match) { return null; }
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function parseSmsSendWindow_(startValue, endValue) {
  var start = parseSmsClockMinutes_(startValue);
  var end = parseSmsClockMinutes_(endValue);
  if (start === null || end === null || start >= end) {
    return { ok: false, reasonCode: 'SMS_WINDOW_INVALID' };
  }
  return {
    ok: true,
    reasonCode: '',
    start: String(startValue).trim(),
    end: String(endValue).trim(),
    startMinutes: start,
    endMinutes: end,
  };
}

function isSmsDateLike_(value) {
  return !!value && Object.prototype.toString.call(value) === '[object Date]' &&
    !isNaN(value.getTime());
}

/** Local minutes for an instant. Returns null when the host cannot resolve it. */
function smsLocalClockMinutes_(now, timeZone) {
  if (!isValidTimeZone_(timeZone)) { return null; }
  try {
    if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
      var text = Utilities.formatDate(now, timeZone, 'HH:mm');
      var minutes = parseSmsClockMinutes_(text);
      if (minutes !== null) { return minutes; }
    }
  } catch (_e) {
    // Fall through to Intl.
  }
  try {
    if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone, hour12: false, hour: '2-digit', minute: '2-digit',
      }).formatToParts(now);
      var hour = null;
      var minute = null;
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'hour') { hour = parseInt(parts[i].value, 10); }
        if (parts[i].type === 'minute') { minute = parseInt(parts[i].value, 10); }
      }
      if (hour !== null && minute !== null) {
        if (hour === 24) { hour = 0; }
        return hour * 60 + minute;
      }
    }
  } catch (_e2) {
    // Unavailable; LIVE must refuse rather than guess.
  }
  return null;
}

/**
 * Conditional A2P brand-class tree (§4.3, §9.2). Never reads or returns the EIN.
 */
function smsBrandClassTree_(properties) {
  var brandClass = smsProperty_(properties, 'SMS_BRAND_CLASS');
  var legalStatus = smsProperty_(properties, 'SMS_LEGAL_STATUS');
  var einRaw = smsProperty_(properties, 'SMS_EIN_VERIFIED');
  var einVerified = einRaw === 'true';
  var evidenceRef = smsProperty_(properties, 'SMS_EIN_EVIDENCE_REF');

  var ok = true;
  var detail = '';
  if (SMS_BRAND_CLASSES_.indexOf(brandClass) === -1) {
    ok = false; detail = 'SMS_BRAND_CLASS is not a recognized class.';
  } else if (SMS_LEGAL_STATUSES_.indexOf(legalStatus) === -1) {
    ok = false; detail = 'SMS_LEGAL_STATUS is not a recognized legal status.';
  } else if (einRaw !== 'true' && einRaw !== 'false') {
    ok = false; detail = 'SMS_EIN_VERIFIED must be true or false.';
  } else if (legalStatus === 'REGISTERED_ENTITY') {
    if (!einVerified) {
      ok = false; detail = 'A registered entity requires a verified EIN.';
    } else if (brandClass !== 'LOW_VOLUME_STANDARD' && brandClass !== 'STANDARD') {
      ok = false; detail = 'A registered entity with a verified EIN must use LOW_VOLUME_STANDARD or STANDARD.';
    }
  } else {
    if (!einVerified && brandClass !== 'SOLE_PROPRIETOR') {
      ok = false; detail = 'An individual sole proprietor without an EIN must use SOLE_PROPRIETOR.';
    } else if (einVerified && brandClass !== 'LOW_VOLUME_STANDARD' && brandClass !== 'STANDARD') {
      ok = false; detail = 'An individual sole proprietor with an EIN must use LOW_VOLUME_STANDARD or STANDARD.';
    }
  }

  if (ok && einVerified && evidenceRef === '') {
    ok = false; detail = 'A verified EIN requires an evidence reference.';
  }

  return {
    ok: ok,
    verified: ok,
    brandClass: brandClass,
    legalStatus: legalStatus,
    einVerified: einVerified,
    detail: detail,
    reasonCode: ok ? '' : 'SMS_BRAND_CLASS_INCONSISTENT',
  };
}

/**
 * Build a frozen, validated SMS configuration or a redacted refusal.
 *
 * @param {Array} settingsRows Settings tab rows.
 * @param {Object} scriptProperties Script Properties map.
 * @param {Date=} now Clock used only for the LIVE send window.
 * @param {Object=} options {tenantRows} for TEST recipient isolation.
 */
function buildSmsDeliverySettings_(settingsRows, scriptProperties, now, options) {
  options = options || {};
  var properties = scriptProperties || {};
  var settings = settingsRowsToMap_(settingsRows || []);
  var mode = resolveSmsMode_(properties);
  if (SMS_MODES_.indexOf(mode) === -1) {
    return smsRefusal_('SMS_MODE_INVALID', 'SMS_SEND_MODE must be DISABLED, TEST or LIVE.', { mode: SMS_MODE_DISABLED_ });
  }

  var environment = String(properties.APP_ENV === undefined ? '' : properties.APP_ENV).trim();
  if (environment !== 'DEV' && environment !== 'PROD') {
    return smsRefusal_('SMS_CONFIG_INVALID', 'APP_ENV must be DEV or PROD.', { mode: mode });
  }
  if (mode === SMS_MODE_LIVE_ && environment !== 'PROD') {
    return smsRefusal_('SMS_MODE_NOT_PERMITTED', 'LIVE SMS is permitted only in PROD.', { mode: mode });
  }
  if (mode === SMS_MODE_TEST_ && environment !== 'DEV') {
    return smsRefusal_('SMS_MODE_NOT_PERMITTED', 'TEST SMS is permitted only in DEV.', { mode: mode });
  }

  // The independent kill switch defaults to ON: SMS stays blocked until the
  // owner explicitly sets SMS_KILL_SWITCH=false.
  var killRaw = smsProperty_(properties, 'SMS_KILL_SWITCH');
  if (killRaw !== '' && killRaw !== 'false' && killRaw !== 'true') {
    return smsRefusal_('SMS_CONFIG_INVALID', 'SMS_KILL_SWITCH must be true or false.', { mode: mode });
  }
  var killSwitch = killRaw !== 'false';
  if (mode !== SMS_MODE_DISABLED_ && killSwitch) {
    return smsRefusal_('BLOCKED_KILL_SWITCH', 'The SMS kill switch is active.', { mode: mode, killSwitch: true });
  }

  var conflicts = [];
  if (mode === SMS_MODE_DISABLED_) {
    smsFlagAbsentOrFalse_(settings, properties, 'SMS_ENABLED', conflicts);
    smsFlagAbsentOrFalse_(settings, properties, 'SMS_LIVE_SEND_ENABLED', conflicts);
    smsFlagAbsentOrTrue_(settings, properties, 'SMS_DRY_RUN_DEFAULT', conflicts);
  } else if (mode === SMS_MODE_TEST_) {
    smsBooleanFlag_(settings, properties, 'SMS_ENABLED', 'true', mode, conflicts);
    smsBooleanFlag_(settings, properties, 'SMS_LIVE_SEND_ENABLED', 'false', mode, conflicts);
    smsBooleanFlag_(settings, properties, 'SMS_DRY_RUN_DEFAULT', 'true', mode, conflicts);
  } else {
    smsBooleanFlag_(settings, properties, 'SMS_ENABLED', 'true', mode, conflicts);
    smsBooleanFlag_(settings, properties, 'SMS_LIVE_SEND_ENABLED', 'true', mode, conflicts);
    smsBooleanFlag_(settings, properties, 'SMS_DRY_RUN_DEFAULT', 'false', mode, conflicts);
  }
  smsFlagAbsentOrFalse_(settings, properties, 'FEE_AUTO_POST_ENABLED', conflicts);
  smsFlagAbsentOrTrue_(settings, properties, 'REQUIRE_RECONCILIATION_READY', conflicts);
  smsFlagAbsentOrFalse_(settings, properties, 'OVERDUE_FEE_ONLY_ENABLED', conflicts);
  if (conflicts.length > 0) {
    return smsRefusal_('SMS_CONFIG_CONFLICT', 'SMS flags are inconsistent with SMS_SEND_MODE.', { mode: mode, conflicts: conflicts });
  }

  // Numeric caps, budget and inbound/status-sync configuration. The per-run,
  // per-day, per-month and monthly-budget maximums are the approved INC-08
  // operational ceilings; configuration may not raise them above these bounds.
  var numeric = {};
  var numericSpecs = [
    ['SMS_MAX_RECIPIENTS_PER_RUN', SMS_DEFAULT_MAX_RECIPIENTS_PER_RUN_, 1, 50, 'SMS_MAX_RECIPIENTS_PER_RUN'],
    ['SMS_MAX_SEGMENTS_PER_RUN', SMS_DEFAULT_MAX_SEGMENTS_PER_RUN_, 1, 100, 'SMS_MAX_SEGMENTS_PER_RUN'],
    ['SMS_MAX_RECIPIENTS_PER_DAY', SMS_DEFAULT_MAX_RECIPIENTS_PER_DAY_, 1, 75, 'SMS_MAX_RECIPIENTS_PER_DAY'],
    ['SMS_MAX_SEGMENTS_PER_DAY', SMS_DEFAULT_MAX_SEGMENTS_PER_DAY_, 1, 150, 'SMS_MAX_SEGMENTS_PER_DAY'],
    ['SMS_MAX_SEGMENTS_PER_MONTH', SMS_DEFAULT_MAX_SEGMENTS_PER_MONTH_, 1, 450, 'SMS_MAX_SEGMENTS_PER_MONTH'],
    ['SMS_RUN_TIME_BUDGET_MS', SMS_DEFAULT_TIME_BUDGET_MS_, 60000, 300000, 'SMS_RUN_TIME_BUDGET_MS'],
    ['SMS_TEST_MAX_PER_DAY', SMS_DEFAULT_TEST_MAX_PER_DAY_, 1, 5, 'SMS_TEST_MAX_PER_DAY'],
    ['SMS_INTER_MESSAGE_DELAY_MS', SMS_DEFAULT_INTER_MESSAGE_DELAY_MS_, 0, 5000, 'SMS_INTER_MESSAGE_DELAY_MS'],
    ['SMS_VALIDITY_PERIOD_SECONDS', SMS_DEFAULT_VALIDITY_PERIOD_SECONDS_, 60, 36000, 'SMS_VALIDITY_PERIOD_SECONDS'],
    ['SMS_INBOUND_OVERLAP_HOURS', SMS_DEFAULT_INBOUND_OVERLAP_HOURS_, 1, 168, 'SMS_INBOUND_OVERLAP_HOURS'],
    ['SMS_INBOUND_MAX_PAGES', SMS_DEFAULT_INBOUND_MAX_PAGES_, 1, 20, 'SMS_INBOUND_MAX_PAGES'],
    ['SMS_INBOUND_MAX_RECORDS', SMS_DEFAULT_INBOUND_MAX_RECORDS_, 50, 1000, 'SMS_INBOUND_MAX_RECORDS'],
    ['SMS_INBOUND_MAX_STALENESS_HOURS', SMS_DEFAULT_INBOUND_MAX_STALENESS_HOURS_, 1, 168, 'SMS_INBOUND_MAX_STALENESS_HOURS'],
    ['SMS_INBOUND_BACKFILL_DAYS', SMS_DEFAULT_INBOUND_BACKFILL_DAYS_, 7, 90, 'SMS_INBOUND_BACKFILL_DAYS'],
    ['SMS_STATUS_SYNC_MAX', SMS_DEFAULT_STATUS_SYNC_MAX_, 1, 200, 'SMS_STATUS_SYNC_MAX'],
    ['SMS_STATUS_SYNC_DAYS', SMS_DEFAULT_STATUS_SYNC_DAYS_, 1, 30, 'SMS_STATUS_SYNC_DAYS'],
  ];
  for (var n = 0; n < numericSpecs.length; n++) {
    var spec = numericSpecs[n];
    var parsedNumber = smsIntSetting_(properties, spec[0], spec[1], spec[2], spec[3], spec[4]);
    if (!parsedNumber.ok) {
      return smsRefusal_(parsedNumber.reasonCode, parsedNumber.detail, { mode: mode });
    }
    numeric[spec[0]] = parsedNumber.value;
  }

  var budget = {};
  var budgetSpecs = [
    ['SMS_MONTHLY_BUDGET_USD', SMS_DEFAULT_MONTHLY_BUDGET_USD_, 1, 15, 'SMS_MONTHLY_BUDGET_USD'],
    ['SMS_ESTIMATED_COST_PER_SEGMENT_USD', SMS_DEFAULT_ESTIMATED_COST_PER_SEGMENT_USD_, 0, 100, 'SMS_ESTIMATED_COST_PER_SEGMENT_USD'],
    ['SMS_MIN_BALANCE_USD', SMS_DEFAULT_MIN_BALANCE_USD_, 0, 1000000, 'SMS_MIN_BALANCE_USD'],
  ];
  for (var b = 0; b < budgetSpecs.length; b++) {
    var bspec = budgetSpecs[b];
    var parsedBudget = smsDecimalSetting_(properties, bspec[0], bspec[1], bspec[2], bspec[3], bspec[4]);
    if (!parsedBudget.ok) {
      return smsRefusal_(parsedBudget.reasonCode, parsedBudget.detail, { mode: mode });
    }
    budget[bspec[0]] = parsedBudget.value;
  }

  var enrollment = parseSmsEnrollment_(properties);
  if (!enrollment.ok) {
    return smsRefusal_(enrollment.reasonCode, enrollment.detail, { mode: mode });
  }
  var countryCodes = parseSmsCountryCodes_(smsProperty_(properties, 'SMS_ALLOWED_COUNTRY_CODES'));
  if (!countryCodes.ok) {
    return smsRefusal_(countryCodes.reasonCode, countryCodes.detail, { mode: mode });
  }
  var pilot = parseSmsPilotIds_(smsProperty_(properties, 'SMS_PILOT_TENANT_IDS'));
  if (!pilot.ok) {
    return smsRefusal_(pilot.reasonCode, pilot.detail, { mode: mode });
  }

  var timeZone = settings.timezone !== undefined && settings.timezone !== ''
    ? String(settings.timezone).trim() : smsProperty_(properties, 'APP_TIME_ZONE');

  var inbound = Object.freeze({
    overlapHours: numeric.SMS_INBOUND_OVERLAP_HOURS,
    maxPages: numeric.SMS_INBOUND_MAX_PAGES,
    maxRecords: numeric.SMS_INBOUND_MAX_RECORDS,
    maxStalenessHours: numeric.SMS_INBOUND_MAX_STALENESS_HOURS,
    backfillDays: numeric.SMS_INBOUND_BACKFILL_DAYS,
  });
  var statusSync = Object.freeze({
    max: numeric.SMS_STATUS_SYNC_MAX,
    days: numeric.SMS_STATUS_SYNC_DAYS,
  });
  var caps = Object.freeze({
    maxRecipientsPerRun: numeric.SMS_MAX_RECIPIENTS_PER_RUN,
    maxSegmentsPerRun: numeric.SMS_MAX_SEGMENTS_PER_RUN,
    maxRecipientsPerDay: numeric.SMS_MAX_RECIPIENTS_PER_DAY,
    maxSegmentsPerDay: numeric.SMS_MAX_SEGMENTS_PER_DAY,
    maxSegmentsPerMonth: numeric.SMS_MAX_SEGMENTS_PER_MONTH,
    monthlyBudgetUsd: budget.SMS_MONTHLY_BUDGET_USD,
    estimatedCostPerSegmentUsd: budget.SMS_ESTIMATED_COST_PER_SEGMENT_USD,
    minBalanceUsd: budget.SMS_MIN_BALANCE_USD,
  });

  var base = Object.freeze({
    ok: true,
    mode: mode,
    environment: environment,
    killSwitch: killSwitch,
    senderApprovedBy: '',
    copyApprovedBy: '',
    campaignApprovedBy: '',
    alertRecipient: '',
    testRecipients: Object.freeze([]),
    testMaxPerDay: numeric.SMS_TEST_MAX_PER_DAY,
    timeBudgetMs: numeric.SMS_RUN_TIME_BUDGET_MS,
    interMessageDelayMs: numeric.SMS_INTER_MESSAGE_DELAY_MS,
    validityPeriodSeconds: numeric.SMS_VALIDITY_PERIOD_SECONDS,
    window: null,
    timeZone: timeZone,
    allowedCountryCodes: Object.freeze(countryCodes.values.slice()),
    pilotTenantIds: Object.freeze(pilot.values.slice()),
    enrollmentRequired: enrollment.required,
    registrationVerified: false,
    balanceVerified: false,
    brandClass: '',
    legalStatus: '',
    einVerified: false,
    credentialsPresent: false,
    caps: caps,
    inbound: inbound,
    statusSync: statusSync,
  });

  if (mode === SMS_MODE_DISABLED_) {
    return base;
  }

  // TEST and LIVE require a time zone and an approved alert recipient.
  if (!isValidTimeZone_(timeZone)) {
    return smsRefusal_('SMS_CONFIG_INVALID', 'A valid property time zone is required.', { mode: mode });
  }
  var alertRecipient = smsProperty_(properties, 'SMS_ALERT_RECIPIENT') || smsProperty_(properties, 'ADMIN_EMAIL');
  if (!isStrictEmailAddress_(alertRecipient)) {
    return smsRefusal_('SMS_CONFIG_INVALID', 'An approved alert recipient is required.', { mode: mode });
  }

  // Credential presence (values are never returned). TWILIO_FROM is the
  // single-sender fallback and cannot be combined with a Messaging Service.
  var accountSid = smsProperty_(properties, 'TWILIO_ACCOUNT_SID');
  var apiKeySid = smsProperty_(properties, 'TWILIO_API_KEY_SID');
  var apiKeySecret = smsProperty_(properties, 'TWILIO_API_KEY_SECRET');
  var messagingSid = smsProperty_(properties, 'TWILIO_MESSAGING_SERVICE_SID');
  var fromNumber = smsProperty_(properties, 'TWILIO_FROM');
  if (accountSid === '' || apiKeySid === '' || apiKeySecret === '' || messagingSid === '') {
    return smsRefusal_('SMS_CONFIG_INVALID', 'Provider credentials are required for TEST and LIVE.', { mode: mode });
  }
  if (fromNumber !== '' && messagingSid !== '') {
    return smsRefusal_('SMS_CONFIG_INVALID', 'TWILIO_FROM and TWILIO_MESSAGING_SERVICE_SID cannot both be set.', { mode: mode });
  }

  if (mode === SMS_MODE_TEST_) {
    var recipients = parseSmsTestRecipients_(smsProperty_(properties, 'SMS_TEST_RECIPIENTS'));
    if (!recipients.ok) {
      return smsRefusal_(recipients.reasonCode, recipients.detail, { mode: mode });
    }
    if (recipients.values.length === 0) {
      return smsRefusal_('SMS_CONFIG_INVALID', 'TEST mode requires at least one allowlisted test recipient.', { mode: mode });
    }
    var tenantPhones = smsTenantPhones_(options);
    var tenantSet = {};
    for (var t = 0; t < tenantPhones.length; t++) { tenantSet[tenantPhones[t]] = true; }
    for (var r = 0; r < recipients.values.length; r++) {
      if (tenantSet[recipients.values[r]]) {
        return smsRefusal_('SMS_TEST_RECIPIENT_IS_TENANT',
          'A TEST recipient matches a tenant phone number.', { mode: mode });
      }
    }
    return Object.freeze({
      ok: true,
      mode: mode,
      environment: environment,
      killSwitch: killSwitch,
      senderApprovedBy: '',
      copyApprovedBy: '',
      campaignApprovedBy: '',
      alertRecipient: alertRecipient,
      testRecipients: Object.freeze(recipients.values.slice()),
      testMaxPerDay: numeric.SMS_TEST_MAX_PER_DAY,
      timeBudgetMs: numeric.SMS_RUN_TIME_BUDGET_MS,
      interMessageDelayMs: numeric.SMS_INTER_MESSAGE_DELAY_MS,
      validityPeriodSeconds: numeric.SMS_VALIDITY_PERIOD_SECONDS,
      window: null,
      timeZone: timeZone,
      allowedCountryCodes: Object.freeze(countryCodes.values.slice()),
      pilotTenantIds: Object.freeze(pilot.values.slice()),
      enrollmentRequired: enrollment.required,
      registrationVerified: false,
      balanceVerified: false,
      brandClass: '',
      legalStatus: '',
      einVerified: false,
      credentialsPresent: true,
      caps: caps,
      inbound: inbound,
      statusSync: statusSync,
    });
  }

  // LIVE: approvals, a verified brand class, business identity and a send window.
  var senderApprovedBy = smsProperty_(properties, 'SMS_SENDER_APPROVED_BY');
  var copyApprovedBy = smsProperty_(properties, 'SMS_COPY_APPROVED_BY');
  var campaignApprovedBy = smsProperty_(properties, 'SMS_CAMPAIGN_APPROVED_BY');
  if (!senderApprovedBy || !copyApprovedBy || !campaignApprovedBy) {
    return smsRefusal_('SMS_CONFIG_INVALID', 'Sender, copy and campaign approvals are required for LIVE.', { mode: mode });
  }
  var brand = smsBrandClassTree_(properties);
  if (!brand.ok) {
    return smsRefusal_(brand.reasonCode, brand.detail, { mode: mode });
  }
  var businessName = smsProperty_(properties, 'SMS_BUSINESS_NAME');
  if (businessName === '') {
    return smsRefusal_('SMS_CONFIG_INVALID', 'SMS_BUSINESS_NAME is required for LIVE.', { mode: mode });
  }
  var brandApprovedAt = smsProperty_(properties, 'SMS_BRAND_APPROVED_AT');
  if (brandApprovedAt === '') {
    return smsRefusal_('SMS_CONFIG_INVALID', 'SMS_BRAND_APPROVED_AT is required for LIVE.', { mode: mode });
  }

  // Enrollment and registration evidence are separate from brand approval.
  // LIVE refuses without a completed enrollment decision and a recorded
  // registration approval and reference. The composed notification preview
  // skips these send-path gates so an SMS evidence gap cannot suppress the
  // independent email channel; the SMS dispatch path always re-validates.
  var skipLiveSendGates = !!(options && options.skipLiveSendGates);
  if (!skipLiveSendGates) {
    if (!enrollment.required) {
      return smsRefusal_('SMS_ENROLLMENT_NOT_CONFIRMED',
        'LIVE SMS requires SMS_ENROLLMENT_REQUIRED=true; an exemption is not valid for LIVE.',
        { mode: mode });
    }
    var registrationApprovedAt = smsProperty_(properties, 'SMS_REGISTRATION_APPROVED_AT');
    if (registrationApprovedAt === '' || !isFinite(Date.parse(registrationApprovedAt))) {
      return smsRefusal_('SMS_REGISTRATION_NOT_VERIFIED',
        'SMS_REGISTRATION_APPROVED_AT must record the provider registration approval.',
        { mode: mode });
    }
    if (smsProperty_(properties, 'SMS_REGISTRATION_REFERENCE') === '') {
      return smsRefusal_('SMS_REGISTRATION_NOT_VERIFIED',
        'SMS_REGISTRATION_REFERENCE is required for LIVE.', { mode: mode });
    }
  }

  var window = parseSmsSendWindow_(
    smsProperty_(properties, 'SMS_SEND_WINDOW_START'),
    smsProperty_(properties, 'SMS_SEND_WINDOW_END')
  );
  if (!window.ok) {
    return smsRefusal_(window.reasonCode, 'A valid send window is required for LIVE.', { mode: mode });
  }
  var clockNow = isSmsDateLike_(now) ? now : new Date();
  var localMinutes = smsLocalClockMinutes_(clockNow, timeZone);
  if (localMinutes === null) {
    return smsRefusal_('SMS_OUTSIDE_SEND_WINDOW', 'The local time could not be resolved inside the send window.', { mode: mode });
  }
  if (localMinutes < window.startMinutes || localMinutes >= window.endMinutes) {
    return smsRefusal_('SMS_OUTSIDE_SEND_WINDOW', 'The current local time is outside the approved send window.', { mode: mode });
  }

  if (!skipLiveSendGates) {
    var balanceEvidence = smsBalanceEvidence_(properties, caps.minBalanceUsd, clockNow);
    if (!balanceEvidence.ok) {
      return smsRefusal_(balanceEvidence.reasonCode, balanceEvidence.detail, { mode: mode });
    }
  }

  return Object.freeze({
    ok: true,
    mode: mode,
    environment: environment,
    killSwitch: killSwitch,
    senderApprovedBy: senderApprovedBy,
    copyApprovedBy: copyApprovedBy,
    campaignApprovedBy: campaignApprovedBy,
    alertRecipient: alertRecipient,
    testRecipients: Object.freeze([]),
    testMaxPerDay: numeric.SMS_TEST_MAX_PER_DAY,
    timeBudgetMs: numeric.SMS_RUN_TIME_BUDGET_MS,
    interMessageDelayMs: numeric.SMS_INTER_MESSAGE_DELAY_MS,
    validityPeriodSeconds: numeric.SMS_VALIDITY_PERIOD_SECONDS,
    window: Object.freeze({
      start: window.start, end: window.end,
      startMinutes: window.startMinutes, endMinutes: window.endMinutes,
    }),
    timeZone: timeZone,
    allowedCountryCodes: Object.freeze(countryCodes.values.slice()),
    pilotTenantIds: Object.freeze(pilot.values.slice()),
    enrollmentRequired: enrollment.required,
    registrationVerified: !skipLiveSendGates,
    balanceVerified: !skipLiveSendGates,
    brandClass: brand.brandClass,
    legalStatus: brand.legalStatus,
    einVerified: brand.einVerified,
    credentialsPresent: true,
    caps: caps,
    inbound: inbound,
    statusSync: statusSync,
  });
}

/** Additive, secret-free SMS health block. No full validation; no secrets or PII. */
function readSmsHealth_() {
  var properties = {};
  try {
    properties = PropertiesService.getScriptProperties().getProperties() || {};
  } catch (_e) {
    properties = {};
  }
  return buildSmsHealth_(properties);
}

function buildSmsHealth_(properties) {
  var mode = resolveSmsMode_(properties);
  var killRaw = smsProperty_(properties, 'SMS_KILL_SWITCH');
  var brandClass = smsProperty_(properties, 'SMS_BRAND_CLASS');
  var tree = smsBrandClassTree_(properties);
  var caps = smsCapSummary_(properties);
  return {
    mode: mode,
    enabled: mode !== SMS_MODE_DISABLED_,
    killSwitch: killRaw !== 'false',
    killSwitchInvalid: killRaw !== '' && killRaw !== 'false' && killRaw !== 'true',
    brandClass: brandClass === '' ? 'NOT_CONFIGURED' : brandClass,
    brandClassVerified: brandClass !== '' && tree.ok,
    registrationConfigured: smsProperty_(properties, 'SMS_REGISTRATION_APPROVED_AT') !== '' &&
      smsProperty_(properties, 'SMS_REGISTRATION_REFERENCE') !== '',
    balanceConfigured: smsProperty_(properties, 'SMS_ACCOUNT_BALANCE_USD') !== '' &&
      smsProperty_(properties, 'SMS_ACCOUNT_BALANCE_CHECKED_AT') !== '',
    consentSync: 'NOT_CONFIGURED',
    caps: caps,
  };
}

/** Cap summary for health only: configured values or safe defaults, never throws. */
function smsCapSummary_(properties) {
  return {
    maxRecipientsPerRun: smsIntOrDefault_(properties, 'SMS_MAX_RECIPIENTS_PER_RUN', SMS_DEFAULT_MAX_RECIPIENTS_PER_RUN_),
    maxSegmentsPerRun: smsIntOrDefault_(properties, 'SMS_MAX_SEGMENTS_PER_RUN', SMS_DEFAULT_MAX_SEGMENTS_PER_RUN_),
    maxRecipientsPerDay: smsIntOrDefault_(properties, 'SMS_MAX_RECIPIENTS_PER_DAY', SMS_DEFAULT_MAX_RECIPIENTS_PER_DAY_),
    maxSegmentsPerDay: smsIntOrDefault_(properties, 'SMS_MAX_SEGMENTS_PER_DAY', SMS_DEFAULT_MAX_SEGMENTS_PER_DAY_),
    maxSegmentsPerMonth: smsIntOrDefault_(properties, 'SMS_MAX_SEGMENTS_PER_MONTH', SMS_DEFAULT_MAX_SEGMENTS_PER_MONTH_),
    monthlyBudgetUsd: smsDecimalOrDefault_(properties, 'SMS_MONTHLY_BUDGET_USD', SMS_DEFAULT_MONTHLY_BUDGET_USD_),
    minBalanceUsd: smsDecimalOrDefault_(properties, 'SMS_MIN_BALANCE_USD', SMS_DEFAULT_MIN_BALANCE_USD_),
  };
}

function smsIntOrDefault_(properties, key, fallback) {
  var parsed = smsIntSetting_(properties, key, fallback, 0, 1000000000, key);
  return parsed.ok ? parsed.value : fallback;
}

function smsDecimalOrDefault_(properties, key, fallback) {
  var parsed = smsDecimalSetting_(properties, key, fallback, 0, 1000000000, key);
  return parsed.ok ? parsed.value : fallback;
}
