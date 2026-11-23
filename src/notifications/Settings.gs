/**
 * INC-06 read-only Settings normalization with fail-closed flag policy.
 *
 * Script Properties supply strings; the Settings tab is also owner-editable and
 * can be changed without the application. Both sources are read and any value
 * that would enable live delivery or automatic fee posting refuses the run.
 */

var NOTIFICATION_LIVE_FLAG_KEYS_ = [
  'LIVE_SEND_ENABLED', 'EMAIL_ENABLED', 'FEE_AUTO_POST_ENABLED',
];

/** Convert Settings tab rows to a deterministic key -> trimmed string map. */
function settingsRowsToMap_(settingsRows) {
  var map = {};
  for (var i = 0; i < (settingsRows || []).length; i++) {
    var row = settingsRows[i];
    var key = row && row.key !== undefined && row.key !== null ? String(row.key).trim() : '';
    if (!key) {continue;}
    map[key] = row.value === undefined || row.value === null ? '' : String(row.value).trim();
  }
  return map;
}

function isExplicitFalse_(value) {
  return value !== undefined && value !== null && String(value).trim() === 'false';
}

function isExplicitTrue_(value) {
  return value !== undefined && value !== null && String(value).trim() === 'true';
}

/**
 * Normalize notification settings and report every conflict.
 *
 * A live-delivery or auto-post flag is acceptable only when it is absent or
 * exactly "false". DRY_RUN_DEFAULT must be absent or exactly "true";
 * REQUIRE_RECONCILIATION_READY must be absent or exactly "true";
 * OVERDUE_FEE_ONLY_ENABLED must be absent or exactly "false".
 */
function buildNotificationSettings_(settingsRows, scriptProperties) {
  var settings = settingsRowsToMap_(settingsRows);
  var properties = scriptProperties || {};
  var conflicts = [];

  for (var i = 0; i < NOTIFICATION_LIVE_FLAG_KEYS_.length; i++) {
    var key = NOTIFICATION_LIVE_FLAG_KEYS_[i];
    var propertyValue = properties[key];
    var settingsValue = settings[key];
    if (propertyValue !== undefined && propertyValue !== null && !isExplicitFalse_(propertyValue)) {
      conflicts.push({ key: key, source: 'SCRIPT_PROPERTY', value: String(propertyValue) });
    }
    if (settingsValue !== undefined && settingsValue !== '' && !isExplicitFalse_(settingsValue)) {
      conflicts.push({ key: key, source: 'SETTINGS', value: String(settingsValue) });
    }
  }

  var dryRunValue = settings.DRY_RUN_DEFAULT !== undefined
    ? settings.DRY_RUN_DEFAULT : properties.DRY_RUN_DEFAULT;
  if (dryRunValue !== undefined && dryRunValue !== null && dryRunValue !== '' &&
      !isExplicitTrue_(dryRunValue)) {
    conflicts.push({ key: 'DRY_RUN_DEFAULT', source: 'CONFIG', value: String(dryRunValue) });
  }

  var requireReadyValue = settings.REQUIRE_RECONCILIATION_READY !== undefined
    ? settings.REQUIRE_RECONCILIATION_READY : properties.REQUIRE_RECONCILIATION_READY;
  if (requireReadyValue !== undefined && requireReadyValue !== null &&
      requireReadyValue !== '' && !isExplicitTrue_(requireReadyValue)) {
    conflicts.push({
      key: 'REQUIRE_RECONCILIATION_READY', source: 'SETTINGS', value: String(requireReadyValue),
    });
  }

  var feeOnlyValue = settings.OVERDUE_FEE_ONLY_ENABLED;
  if (feeOnlyValue !== undefined && feeOnlyValue !== '' && !isExplicitFalse_(feeOnlyValue)) {
    conflicts.push({
      key: 'OVERDUE_FEE_ONLY_ENABLED', source: 'SETTINGS', value: String(feeOnlyValue),
    });
  }

  // INC-08 (PD-40): SMS_ENABLED is the SMS channel's flag, not an email
  // conflict. It is rejected here only when SMS is unconfigured; a configured
  // SMS mode owns the flag and is validated by the SMS settings module.
  var smsConflicts = smsEnabledModeConflicts_(settings, properties);
  for (var s = 0; s < smsConflicts.length; s++) {
    conflicts.push(smsConflicts[s]);
  }

  var timeZone = settings.timezone !== undefined && settings.timezone !== ''
    ? settings.timezone
    : (properties.APP_TIME_ZONE !== undefined ? String(properties.APP_TIME_ZONE).trim() : '');

  return {
    ok: conflicts.length === 0,
    conflicts: conflicts,
    settings: settings,
    timeZone: timeZone,
    requireReconciliationReady: true,
    overdueFeeOnlyEnabled: false,
    dryRunDefault: true,
    runWindowLocal: settings.RUN_WINDOW_LOCAL || '',
    currency: settings.DEFAULT_CURRENCY || 'USD',
  };
}

/**
 * DISABLED-mode SMS flag consistency for the INC-06 baseline validator and the
 * composed preview. When SMS is configured (TEST/LIVE), the flags are owned by
 * the SMS settings module and are not treated as email conflicts. When SMS is
 * DISABLED, SMS_ENABLED and SMS_LIVE_SEND_ENABLED must be absent or exactly
 * "false", and SMS_DRY_RUN_DEFAULT must be absent or exactly "true", in both
 * Script Properties and the Settings tab.
 */
function smsEnabledModeConflicts_(settings, properties) {
  if (resolveSmsMode_(properties) !== SMS_MODE_DISABLED_) { return []; }
  var conflicts = [];
  var absentOrFalseKeys = ['SMS_ENABLED', 'SMS_LIVE_SEND_ENABLED'];
  for (var i = 0; i < absentOrFalseKeys.length; i++) {
    conflicts = conflicts.concat(
      smsDisabledFlagConflicts_(settings, properties, absentOrFalseKeys[i], false)
    );
  }
  conflicts = conflicts.concat(
    smsDisabledFlagConflicts_(settings, properties, 'SMS_DRY_RUN_DEFAULT', true)
  );
  return conflicts;
}

/** Collect Script-Property and Settings-tab conflicts for one DISABLED SMS flag. */
function smsDisabledFlagConflicts_(settings, properties, key, conservativeIsTrue) {
  var conflicts = [];
  var accepts = conservativeIsTrue ? isExplicitTrue_ : isExplicitFalse_;
  var propertyValue = properties[key];
  if (propertyValue !== undefined && propertyValue !== null && !accepts(propertyValue)) {
    conflicts.push({ key: key, source: 'SCRIPT_PROPERTY', value: String(propertyValue) });
  }
  var settingsValue = settings[key];
  if (settingsValue !== undefined && settingsValue !== '' && !accepts(settingsValue)) {
    conflicts.push({ key: key, source: 'SETTINGS', value: String(settingsValue) });
  }
  return conflicts;
}
