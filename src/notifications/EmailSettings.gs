/**
 * INC-07 email delivery configuration, mode matrix and strict contact policy.
 *
 * Pure and fail-closed. Every email-capable entry point validates the mode and
 * flags before it reads a workbook or contacts a provider. The accepted INC-06
 * validator in Settings.gs is untouched; this module adds the controlled
 * DISABLED/TEST/LIVE gate required by PD-19.
 */

var EMAIL_MODE_DISABLED_ = 'DISABLED';
var EMAIL_MODE_TEST_ = 'TEST';
var EMAIL_MODE_LIVE_ = 'LIVE';
var EMAIL_MODES_ = [EMAIL_MODE_DISABLED_, EMAIL_MODE_TEST_, EMAIL_MODE_LIVE_];

var EMAIL_STALE_ATTEMPT_MS_ = 15 * 60 * 1000;
var EMAIL_SNAPSHOT_FRESHNESS_MS_ = 120 * 1000;
var EMAIL_DEFAULT_TIME_BUDGET_MS_ = 240000;
var EMAIL_DEFAULT_MIN_QUOTA_RESERVE_ = 2;
var EMAIL_DEFAULT_MAX_RECIPIENTS_ = 50;
var EMAIL_DEFAULT_TEST_MAX_PER_DAY_ = 5;
var EMAIL_TEST_RECIPIENT_LIMIT_ = 3;
var EMAIL_PILOT_TENANT_LIMIT_ = 5;
var EMAIL_ADAPTER_SUBJECT_MAX_ = 260;
var EMAIL_ADAPTER_BODY_MAX_ = 6000;
var EMAIL_FROM_NAME_MAX_ = 100;

var EMAIL_RESERVED_TEST_DOMAINS_ = ['example.com', 'example.org', 'example.net'];
var EMAIL_RESERVED_TEST_SUFFIXES_ = ['.test', '.invalid', '.example'];

/**
 * Strict direct-recipient validation. The whole stored value must be one bare
 * address: no display name, list, comment or header text.
 */
function parseStrictEmailAddress_(value) {
  if (typeof value !== 'string') {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  // CR/LF anywhere, including a trailing newline, is header-injection material.
  if (/[\r\n]/.test(value)) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  var text = value.trim();
  if (!text) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  if (text.length > 254) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_TOO_LONG', address: '', normalized: '' };
  }
  // Controls, spaces, angle brackets, list separators, quotes and backslashes
  // are rejected before any structural parsing.
  if (/[\x00-\x20\x7f<>",;\\]/.test(text)) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  if (/[^\x21-\x7e]/.test(text)) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_NON_ASCII', address: '', normalized: '' };
  }
  var at = text.indexOf('@');
  if (at <= 0 || at !== text.lastIndexOf('@')) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  var local = text.slice(0, at);
  var domain = text.slice(at + 1);
  if (local.length < 1 || local.length > 64 ||
      local.charAt(0) === '.' || local.charAt(local.length - 1) === '.' ||
      local.indexOf('..') !== -1) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  if (!isValidStrictEmailDomain_(domain)) {
    return { ok: false, reasonCode: 'EMAIL_ADDRESS_INVALID', address: '', normalized: '' };
  }
  return {
    ok: true,
    reasonCode: '',
    address: text,
    local: local,
    domain: domain.toLowerCase(),
    normalized: local + '@' + domain.toLowerCase(),
  };
}

function isValidStrictEmailDomain_(domain) {
  if (!domain || domain.length > 253) { return false; }
  if (domain.charAt(0) === '.' || domain.charAt(domain.length - 1) === '.' ||
      domain.indexOf('..') !== -1 || domain.indexOf('.') === -1) {
    return false;
  }
  var labels = domain.split('.');
  for (var i = 0; i < labels.length; i++) {
    var label = labels[i];
    if (!label || label.length > 63) { return false; }
    if (!/^[A-Za-z0-9-]+$/.test(label)) { return false; }
    if (label.charAt(0) === '-' || label.charAt(label.length - 1) === '-') { return false; }
  }
  var finalLabel = labels[labels.length - 1];
  if (/^[A-Za-z]{2,63}$/.test(finalLabel)) { return true; }
  return /^xn--[A-Za-z0-9-]{2,59}$/i.test(finalLabel);
}

function isStrictEmailAddress_(value) {
  return parseStrictEmailAddress_(value).ok;
}

function isReservedTestEmailAddress_(value) {
  var parsed = parseStrictEmailAddress_(value);
  if (!parsed.ok) { return false; }
  if (EMAIL_RESERVED_TEST_DOMAINS_.indexOf(parsed.domain) !== -1) { return true; }
  for (var i = 0; i < EMAIL_RESERVED_TEST_SUFFIXES_.length; i++) {
    var suffix = EMAIL_RESERVED_TEST_SUFFIXES_[i];
    if (parsed.domain.length > suffix.length &&
        parsed.domain.slice(-suffix.length) === suffix) {
      return true;
    }
  }
  return false;
}

function normalizeEmailForComparison_(value) {
  var parsed = parseStrictEmailAddress_(value);
  return parsed.ok ? parsed.normalized : '';
}

/** Sender display name: single line, bounded, no header injection. */
function isValidEmailFromName_(value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  if (!text || text.length > EMAIL_FROM_NAME_MAX_) { return false; }
  return !/[\r\n\x00-\x1f\x7f]/.test(text);
}

/** Resolve the authoritative mode without defaulting to a permissive value. */
function resolveEmailMode_(properties) {
  var raw = properties && properties.EMAIL_SEND_MODE !== undefined
    ? String(properties.EMAIL_SEND_MODE).trim() : '';
  if (!raw) { return EMAIL_MODE_DISABLED_; }
  return raw;
}

function emailRefusal_(reasonCode, detail, extra) {
  var result = {
    ok: false,
    mode: extra && extra.mode ? extra.mode : EMAIL_MODE_DISABLED_,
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

function emailProperty_(properties, key) {
  if (!properties || properties[key] === undefined || properties[key] === null) { return ''; }
  return String(properties[key]).trim();
}

/** Read one flag from the Settings tab and Script Properties; disagreement fails closed. */
function emailFlagValues_(settings, properties, key) {
  var values = [];
  if (properties && properties[key] !== undefined && properties[key] !== null) {
    // An explicitly empty Script Property is malformed, not absent. Treating it
    // as absent would let a cleared flag silently widen the mode.
    values.push({ source: 'SCRIPT_PROPERTY', value: String(properties[key]).trim() });
  }
  var settingsValue = settings && settings[key] !== undefined ? String(settings[key]).trim() : '';
  if (settingsValue !== '') { values.push({ source: 'SETTINGS', value: settingsValue }); }
  return values;
}

function emailFlagConflict_(values) {
  if (values.length < 2) { return null; }
  var first = values[0].value;
  for (var i = 1; i < values.length; i++) {
    if (values[i].value !== first) {
      return { first: values[0], other: values[i] };
    }
  }
  return null;
}

function emailBooleanFlag_(settings, properties, key, expected, mode, conflicts) {
  var values = emailFlagValues_(settings, properties, key);
  var conflict = emailFlagConflict_(values);
  if (conflict) {
    conflicts.push({
      key: key,
      source: 'CONFLICT',
      value: conflict.first.value + '/' + conflict.other.value,
    });
    return false;
  }
  if (values.length === 0) {
    // An absent flag is safe only when the expected value is the conservative
    // default (false for delivery, true for dry-run/reconciliation).
    return expected === 'true';
  }
  var actual = values[0].value;
  if (actual !== expected) {
    conflicts.push({ key: key, source: values[0].source, value: actual, mode: mode });
    return false;
  }
  return true;
}

function emailFlagAbsentOrFalse_(settings, properties, key, conflicts) {
  var values = emailFlagValues_(settings, properties, key);
  var conflict = emailFlagConflict_(values);
  if (conflict) {
    conflicts.push({
      key: key,
      source: 'CONFLICT',
      value: conflict.first.value + '/' + conflict.other.value,
    });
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

function emailFlagAbsentOrTrue_(settings, properties, key, conflicts) {
  var values = emailFlagValues_(settings, properties, key);
  var conflict = emailFlagConflict_(values);
  if (conflict) {
    conflicts.push({
      key: key,
      source: 'CONFLICT',
      value: conflict.first.value + '/' + conflict.other.value,
    });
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

/** Parse HH:MM into minutes after local midnight. */
function parseEmailClockMinutes_(value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  var match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!match) { return null; }
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function parseEmailSendWindow_(startValue, endValue) {
  var start = parseEmailClockMinutes_(startValue);
  var end = parseEmailClockMinutes_(endValue);
  if (start === null || end === null || start >= end) {
    return { ok: false, reasonCode: 'EMAIL_WINDOW_INVALID' };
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

/** Cross-realm Date check: values may cross a vm/Apps Script boundary. */
function isEmailDateLike_(value) {
  return !!value && Object.prototype.toString.call(value) === '[object Date]' &&
    !isNaN(value.getTime());
}

/** Local minutes for an instant. Returns null when the host cannot resolve it. */
function emailLocalClockMinutes_(now, timeZone) {
  if (!isValidTimeZone_(timeZone)) { return null; }
  try {
    if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
      var text = Utilities.formatDate(now, timeZone, 'HH:mm');
      var minutes = parseEmailClockMinutes_(text);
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

function emailIntSetting_(properties, key, fallback, minimum, maximum, label) {
  var raw = emailProperty_(properties, key);
  if (!raw) { return { ok: true, value: fallback }; }
  if (!/^\d+$/.test(raw)) {
    return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', detail: label + ' must be an integer.' };
  }
  var value = parseInt(raw, 10);
  if (value < minimum || value > maximum) {
    return {
      ok: false, reasonCode: 'EMAIL_CONFIG_INVALID',
      detail: label + ' must be between ' + minimum + ' and ' + maximum + '.',
    };
  }
  return { ok: true, value: value };
}

function parseEmailRecipientList_(raw, limit, label) {
  var text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) { return { ok: true, values: [] }; }
  var parts = text.split(',');
  if (parts.length > limit) {
    return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', detail: label + ' allows at most ' + limit + '.' };
  }
  var values = [];
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var parsed = parseStrictEmailAddress_(parts[i].trim());
    if (!parsed.ok) {
      return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', detail: label + ' contains an invalid address.' };
    }
    if (seen[parsed.normalized]) {
      return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', detail: label + ' contains a duplicate address.' };
    }
    seen[parsed.normalized] = true;
    values.push(parsed.address);
  }
  return { ok: true, values: values };
}

function parseEmailPilotIds_(raw) {
  var text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) { return { ok: true, values: [] }; }
  var parts = text.split(',');
  if (parts.length > EMAIL_PILOT_TENANT_LIMIT_) {
    return {
      ok: false, reasonCode: 'EMAIL_CONFIG_INVALID',
      detail: 'EMAIL_PILOT_TENANT_IDS allows at most ' + EMAIL_PILOT_TENANT_LIMIT_ + '.',
    };
  }
  var values = [];
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var id = parts[i].trim();
    if (!/^T-\d{3}$/.test(id)) {
      return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', detail: 'EMAIL_PILOT_TENANT_IDS contains an invalid tenant id.' };
    }
    if (seen[id]) {
      return { ok: false, reasonCode: 'EMAIL_CONFIG_INVALID', detail: 'EMAIL_PILOT_TENANT_IDS contains a duplicate tenant id.' };
    }
    seen[id] = true;
    values.push(id);
  }
  return { ok: true, values: values };
}

function emailTenantEmails_(options) {
  var emails = [];
  var seen = {};
  var rows = options && options.tenantRows ? options.tenantRows : [];
  for (var i = 0; i < rows.length; i++) {
    var normalized = normalizeEmailForComparison_(rows[i] && rows[i].email);
    if (normalized && !seen[normalized]) {
      seen[normalized] = true;
      emails.push(normalized);
    }
  }
  return emails;
}

/**
 * Build a frozen, validated email configuration or a redacted refusal.
 *
 * @param {Array} settingsRows Settings tab rows.
 * @param {Object} scriptProperties Script Properties map.
 * @param {Date=} now Clock used only for the LIVE send window.
 * @param {Object=} options {tenantRows} for TEST recipient isolation.
 */
function buildEmailDeliverySettings_(settingsRows, scriptProperties, now, options) {
  options = options || {};
  var properties = scriptProperties || {};
  var settings = settingsRowsToMap_(settingsRows || []);
  var mode = resolveEmailMode_(properties);
  if (EMAIL_MODES_.indexOf(mode) === -1) {
    return emailRefusal_('EMAIL_MODE_INVALID', 'EMAIL_SEND_MODE must be DISABLED, TEST or LIVE.', { mode: EMAIL_MODE_DISABLED_ });
  }

  var environment = String(properties.APP_ENV === undefined ? '' : properties.APP_ENV).trim();
  if (environment !== 'DEV' && environment !== 'PROD') {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'APP_ENV must be DEV or PROD.', { mode: mode });
  }
  if (mode === EMAIL_MODE_LIVE_ && environment !== 'PROD') {
    return emailRefusal_('EMAIL_MODE_NOT_PERMITTED', 'LIVE email is permitted only in PROD.', { mode: mode });
  }
  if (mode === EMAIL_MODE_TEST_ && environment !== 'DEV') {
    return emailRefusal_('EMAIL_MODE_NOT_PERMITTED', 'TEST email is permitted only in DEV.', { mode: mode });
  }

  var killSwitchRaw = emailProperty_(properties, 'EMAIL_KILL_SWITCH');
  if (killSwitchRaw === 'true') {
    return emailRefusal_('BLOCKED_KILL_SWITCH', 'The email kill switch is active.', { mode: mode, killSwitch: true });
  }
  if (killSwitchRaw !== '' && killSwitchRaw !== 'false') {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'EMAIL_KILL_SWITCH must be true or false.', { mode: mode });
  }

  var conflicts = [];
  if (mode === EMAIL_MODE_DISABLED_) {
    emailBooleanFlag_(settings, properties, 'EMAIL_ENABLED', 'false', mode, conflicts);
    emailBooleanFlag_(settings, properties, 'LIVE_SEND_ENABLED', 'false', mode, conflicts);
    emailBooleanFlag_(settings, properties, 'DRY_RUN_DEFAULT', 'true', mode, conflicts);
  } else if (mode === EMAIL_MODE_TEST_) {
    emailBooleanFlag_(settings, properties, 'EMAIL_ENABLED', 'true', mode, conflicts);
    emailBooleanFlag_(settings, properties, 'LIVE_SEND_ENABLED', 'false', mode, conflicts);
    emailBooleanFlag_(settings, properties, 'DRY_RUN_DEFAULT', 'true', mode, conflicts);
  } else {
    emailBooleanFlag_(settings, properties, 'EMAIL_ENABLED', 'true', mode, conflicts);
    emailBooleanFlag_(settings, properties, 'LIVE_SEND_ENABLED', 'true', mode, conflicts);
    emailBooleanFlag_(settings, properties, 'DRY_RUN_DEFAULT', 'false', mode, conflicts);
  }
  // SMS_ENABLED is the SMS channel's flag and is validated against SMS_SEND_MODE
  // by the SMS settings module; a valid SMS mode is not an email conflict (PD-40).
  emailFlagAbsentOrFalse_(settings, properties, 'FEE_AUTO_POST_ENABLED', conflicts);
  emailFlagAbsentOrTrue_(settings, properties, 'REQUIRE_RECONCILIATION_READY', conflicts);
  emailFlagAbsentOrFalse_(settings, properties, 'OVERDUE_FEE_ONLY_ENABLED', conflicts);

  if (conflicts.length > 0) {
    return emailRefusal_('EMAIL_CONFIG_CONFLICT', 'Email flags are inconsistent with EMAIL_SEND_MODE.', {
      mode: mode,
      conflicts: conflicts,
    });
  }

  var numeric = {};
  var numericSpecs = [
    ['EMAIL_MIN_QUOTA_RESERVE', EMAIL_DEFAULT_MIN_QUOTA_RESERVE_, 2, 20, 'EMAIL_MIN_QUOTA_RESERVE'],
    ['EMAIL_MAX_RECIPIENTS_PER_RUN', EMAIL_DEFAULT_MAX_RECIPIENTS_, 1, 50, 'EMAIL_MAX_RECIPIENTS_PER_RUN'],
    ['EMAIL_RUN_TIME_BUDGET_MS', EMAIL_DEFAULT_TIME_BUDGET_MS_, 60000, 300000, 'EMAIL_RUN_TIME_BUDGET_MS'],
    ['EMAIL_TEST_MAX_PER_DAY', EMAIL_DEFAULT_TEST_MAX_PER_DAY_, 1, 5, 'EMAIL_TEST_MAX_PER_DAY'],
  ];
  for (var n = 0; n < numericSpecs.length; n++) {
    var spec = numericSpecs[n];
    var parsedNumber = emailIntSetting_(properties, spec[0], spec[1], spec[2], spec[3], spec[4]);
    if (!parsedNumber.ok) {
      return emailRefusal_(parsedNumber.reasonCode, parsedNumber.detail, { mode: mode });
    }
    numeric[spec[0]] = parsedNumber.value;
  }

  var pilot = parseEmailPilotIds_(emailProperty_(properties, 'EMAIL_PILOT_TENANT_IDS'));
  if (!pilot.ok) {
    return emailRefusal_(pilot.reasonCode, pilot.detail, { mode: mode });
  }

  var timeZone = settings.timezone !== undefined && settings.timezone !== ''
    ? String(settings.timezone).trim()
    : emailProperty_(properties, 'APP_TIME_ZONE');
  var admin = emailProperty_(properties, 'ADMIN_EMAIL');
  var alertRecipient = emailProperty_(properties, 'EMAIL_ALERT_RECIPIENT') || admin;

  var config = Object.freeze({
    ok: true,
    mode: mode,
    environment: environment,
    killSwitch: false,
    senderName: '',
    replyTo: '',
    alertRecipient: '',
    testRecipients: Object.freeze([]),
    testMaxPerDay: numeric.EMAIL_TEST_MAX_PER_DAY,
    quotaReserve: numeric.EMAIL_MIN_QUOTA_RESERVE,
    maxRecipientsPerRun: numeric.EMAIL_MAX_RECIPIENTS_PER_RUN,
    timeBudgetMs: numeric.EMAIL_RUN_TIME_BUDGET_MS,
    window: null,
    timeZone: timeZone,
    pilotTenantIds: Object.freeze(pilot.values.slice()),
    staleAttemptMs: EMAIL_STALE_ATTEMPT_MS_,
    snapshotFreshnessMs: EMAIL_SNAPSHOT_FRESHNESS_MS_,
  });

  if (mode === EMAIL_MODE_DISABLED_) {
    return config;
  }

  if (!isValidTimeZone_(timeZone)) {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'A valid property time zone is required.', { mode: mode });
  }
  if (!isStrictEmailAddress_(alertRecipient)) {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'An approved alert recipient is required.', { mode: mode });
  }

  var senderName = emailProperty_(properties, 'EMAIL_FROM_NAME');
  if (!isValidEmailFromName_(senderName)) {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'EMAIL_FROM_NAME is required and must be a single line of at most 100 characters.', { mode: mode });
  }
  var replyTo = emailProperty_(properties, 'EMAIL_REPLY_TO') || admin;
  if (!isStrictEmailAddress_(replyTo)) {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'EMAIL_REPLY_TO must be a strict email address.', { mode: mode });
  }

  if (mode === EMAIL_MODE_TEST_) {
    var recipients = parseEmailRecipientList_(
      emailProperty_(properties, 'EMAIL_TEST_RECIPIENTS'), EMAIL_TEST_RECIPIENT_LIMIT_, 'EMAIL_TEST_RECIPIENTS'
    );
    if (!recipients.ok) {
      return emailRefusal_(recipients.reasonCode, recipients.detail, { mode: mode });
    }
    if (recipients.values.length === 0) {
      return emailRefusal_('EMAIL_CONFIG_INVALID', 'TEST mode requires at least one allowlisted test recipient.', { mode: mode });
    }
    var tenantEmails = emailTenantEmails_(options);
    var tenantSet = {};
    for (var t = 0; t < tenantEmails.length; t++) { tenantSet[tenantEmails[t]] = true; }
    for (var r = 0; r < recipients.values.length; r++) {
      if (tenantSet[normalizeEmailForComparison_(recipients.values[r])]) {
        return emailRefusal_('EMAIL_TEST_RECIPIENT_IS_TENANT',
          'A TEST recipient matches a tenant contact.', { mode: mode });
      }
    }
    return Object.freeze({
      ok: true,
      mode: mode,
      environment: environment,
      killSwitch: false,
      senderName: senderName,
      replyTo: replyTo,
      alertRecipient: alertRecipient,
      testRecipients: Object.freeze(recipients.values.slice()),
      testMaxPerDay: numeric.EMAIL_TEST_MAX_PER_DAY,
      quotaReserve: numeric.EMAIL_MIN_QUOTA_RESERVE,
      maxRecipientsPerRun: numeric.EMAIL_MAX_RECIPIENTS_PER_RUN,
      timeBudgetMs: numeric.EMAIL_RUN_TIME_BUDGET_MS,
      window: null,
      timeZone: timeZone,
      pilotTenantIds: Object.freeze(pilot.values.slice()),
      staleAttemptMs: EMAIL_STALE_ATTEMPT_MS_,
      snapshotFreshnessMs: EMAIL_SNAPSHOT_FRESHNESS_MS_,
    });
  }

  // LIVE
  if (!emailProperty_(properties, 'EMAIL_SENDER_APPROVED_BY')) {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'PRE-06 sender approval is required for LIVE.', { mode: mode });
  }
  if (!emailProperty_(properties, 'EMAIL_COPY_APPROVED_BY')) {
    return emailRefusal_('EMAIL_CONFIG_INVALID', 'PRE-09 copy approval is required for LIVE.', { mode: mode });
  }
  var window = parseEmailSendWindow_(
    emailProperty_(properties, 'EMAIL_SEND_WINDOW_START'),
    emailProperty_(properties, 'EMAIL_SEND_WINDOW_END')
  );
  if (!window.ok) {
    return emailRefusal_(window.reasonCode, 'A valid send window is required for LIVE.', { mode: mode });
  }
  var clockNow = isEmailDateLike_(now) ? now : new Date();
  var localMinutes = emailLocalClockMinutes_(clockNow, timeZone);
  if (localMinutes === null) {
    return emailRefusal_('EMAIL_OUTSIDE_SEND_WINDOW', 'The local time could not be resolved inside the send window.', { mode: mode });
  }
  if (localMinutes < window.startMinutes || localMinutes >= window.endMinutes) {
    return emailRefusal_('EMAIL_OUTSIDE_SEND_WINDOW', 'The current local time is outside the approved send window.', { mode: mode });
  }

  return Object.freeze({
    ok: true,
    mode: mode,
    environment: environment,
    killSwitch: false,
    senderName: senderName,
    replyTo: replyTo,
    alertRecipient: alertRecipient,
    testRecipients: Object.freeze([]),
    testMaxPerDay: numeric.EMAIL_TEST_MAX_PER_DAY,
    quotaReserve: numeric.EMAIL_MIN_QUOTA_RESERVE,
    maxRecipientsPerRun: numeric.EMAIL_MAX_RECIPIENTS_PER_RUN,
    timeBudgetMs: numeric.EMAIL_RUN_TIME_BUDGET_MS,
    window: Object.freeze({
      start: window.start, end: window.end,
      startMinutes: window.startMinutes, endMinutes: window.endMinutes,
    }),
    timeZone: timeZone,
    pilotTenantIds: Object.freeze(pilot.values.slice()),
    staleAttemptMs: EMAIL_STALE_ATTEMPT_MS_,
    snapshotFreshnessMs: EMAIL_SNAPSHOT_FRESHNESS_MS_,
  });
}

/**
 * INC-06-compatible settings shape for the read-only preview. When no email
 * mode is configured the accepted baseline validator is used unchanged; when a
 * mode is configured the email-aware validator owns the decision so INC-06's
 * dry-run evidence and the 300-decision oracle stay identical.
 */
function buildNotificationSettingsForMode_(settingsRows, scriptProperties, tenantRows, now) {
  var properties = scriptProperties || {};
  var emailMode = resolveEmailMode_(properties);
  var smsMode = resolveSmsMode_(properties);
  // Time-sensitive gates (send window, balance freshness) must validate against
  // the run's injected clock, not the wall clock, so a dry-run or scheduled run
  // is deterministic and reproducible.
  var validationNow = isSmsDateLike_(now) ? new Date(now.getTime()) : new Date(now);
  if (!isFinite(validationNow.getTime())) {
    validationNow = new Date();
  }

  // Both channels unconfigured: the accepted INC-06 validator is authoritative
  // and the 300-decision oracle stays byte-identical.
  if (emailMode === EMAIL_MODE_DISABLED_ && smsMode === SMS_MODE_DISABLED_) {
    return buildNotificationSettings_(settingsRows, properties);
  }

  var map = settingsRowsToMap_(settingsRows || []);
  var timeZone = map.timezone !== undefined && map.timezone !== ''
    ? String(map.timezone).trim() : emailProperty_(properties, 'APP_TIME_ZONE');
  var base = {
    settings: map,
    timeZone: timeZone,
    requireReconciliationReady: true,
    overdueFeeOnlyEnabled: false,
    dryRunDefault: true,
    runWindowLocal: map.RUN_WINDOW_LOCAL || '',
    currency: map.DEFAULT_CURRENCY || 'USD',
  };

  var conflicts = [];
  var ok = true;

  if (emailMode !== EMAIL_MODE_DISABLED_) {
    var emailConfig = buildEmailDeliverySettings_(settingsRows || [], properties, validationNow,
      { tenantRows: tenantRows || [] });
    if (!emailConfig.ok) {
      ok = false;
      conflicts = conflicts.concat(emailConfig.conflicts && emailConfig.conflicts.length > 0
        ? emailConfig.conflicts
        : [{ key: 'EMAIL_SEND_MODE', source: 'CONFIG', value: emailConfig.reasonCode }]);
    } else {
      base.dryRunDefault = emailConfig.mode !== EMAIL_MODE_LIVE_;
    }
  } else {
    // Email is DISABLED. Preserve every INC-06 email rejection except the SMS
    // flag, which the SMS validator owns (PD-40 cross-channel independence).
    var emailOnlyConflicts = buildNotificationSettings_(settingsRows, properties).conflicts
      .filter(function (conflict) { return conflict.key !== 'SMS_ENABLED'; });
    if (emailOnlyConflicts.length > 0) {
      ok = false;
      conflicts = conflicts.concat(emailOnlyConflicts);
    }
  }

  if (smsMode !== SMS_MODE_DISABLED_) {
    var smsConfig = buildSmsDeliverySettings_(settingsRows || [], properties, validationNow,
      { tenantRows: tenantRows || [], skipLiveSendGates: true });
    if (!smsConfig.ok) {
      ok = false;
      conflicts = conflicts.concat(smsConfig.conflicts && smsConfig.conflicts.length > 0
        ? smsConfig.conflicts
        : [{ key: 'SMS_SEND_MODE', source: 'CONFIG', value: smsConfig.reasonCode }]);
    }
  } else {
    // SMS is DISABLED while email may still be TEST/LIVE: reject contradictory
    // SMS flags from the Settings tab (and Script Properties) so an
    // email-enabled preview cannot silently accept an unsafe SMS flag.
    var smsDisabledConflicts = smsEnabledModeConflicts_(map, properties);
    if (smsDisabledConflicts.length > 0) {
      ok = false;
      conflicts = conflicts.concat(smsDisabledConflicts);
    }
  }

  return {
    ok: ok,
    conflicts: conflicts,
    settings: base.settings,
    timeZone: base.timeZone,
    requireReconciliationReady: true,
    overdueFeeOnlyEnabled: false,
    dryRunDefault: base.dryRunDefault,
    runWindowLocal: base.runWindowLocal,
    currency: base.currency,
  };
}

/** Fresh safety flags for the kill switch and mode recheck before each send. */
function readEmailSafetyFlags_() {
  var properties = {};
  try {
    properties = PropertiesService.getScriptProperties().getProperties() || {};
  } catch (_e) {
    properties = {};
  }
  var killRaw = emailProperty_(properties, 'EMAIL_KILL_SWITCH');
  return {
    mode: resolveEmailMode_(properties),
    killSwitch: killRaw === 'true',
    killSwitchInvalid: killRaw !== '' && killRaw !== 'false' && killRaw !== 'true',
    environment: String(properties.APP_ENV || ''),
  };
}
