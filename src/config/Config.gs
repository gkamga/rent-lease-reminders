/** Pure configuration parser; Script Properties supply strings, never .env. */
function parseFoundationConfig_(properties) {
  if (!['DEV', 'PROD'].includes(properties.APP_ENV)) {
    throw new Error('Application configuration is unavailable.');
  }

  // INC-00 behavior is preserved exactly when no email mode is configured.
  const emailModeRaw = properties.EMAIL_SEND_MODE === undefined
    ? '' : String(properties.EMAIL_SEND_MODE).trim();
  const emailMode = emailModeRaw || 'DISABLED';
  if (!['DISABLED', 'TEST', 'LIVE'].includes(emailMode)) {
    throw new Error('Application configuration is unavailable.');
  }

  if (emailMode === 'DISABLED') {
    // INC-00 has no delivery implementation. Unsafe or malformed flags fail closed.
    for (const key of [
      'LIVE_SEND_ENABLED', 'EMAIL_ENABLED', 'SMS_ENABLED', 'FEE_AUTO_POST_ENABLED',
    ]) {
      if (properties[key] !== undefined && properties[key] !== 'false') {
        throw new Error('Live delivery and automatic fees are disabled in INC-00.');
      }
    }
    if (properties.DRY_RUN_DEFAULT !== undefined && properties.DRY_RUN_DEFAULT !== 'true') {
      throw new Error('Dry-run mode is required in INC-00.');
    }
    return Object.freeze({ environment: properties.APP_ENV, emailMode: 'DISABLED' });
  }

  // INC-07: only the exact approved flag combinations are accepted.
  if (emailMode === 'LIVE' && properties.APP_ENV !== 'PROD') {
    throw new Error('LIVE email is permitted only in PROD.');
  }
  if (emailMode === 'TEST' && properties.APP_ENV !== 'DEV') {
    throw new Error('TEST email is permitted only in DEV.');
  }
  const expected = emailMode === 'LIVE'
    ? {
      EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'true', DRY_RUN_DEFAULT: 'false',
      SMS_ENABLED: 'false', FEE_AUTO_POST_ENABLED: 'false',
    }
    : {
      EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'false', DRY_RUN_DEFAULT: 'true',
      SMS_ENABLED: 'false', FEE_AUTO_POST_ENABLED: 'false',
    };
  for (const [key, value] of Object.entries(expected)) {
    if (properties[key] === undefined || properties[key] !== value) {
      throw new Error('Application configuration is unavailable.');
    }
  }
  // The kill switch is enforced by the email settings/dispatch path so the
  // owner can still open the app and see the banner while it is active.
  return Object.freeze({ environment: properties.APP_ENV, emailMode });
}
