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

  // INC-08: parse the independent SMS mode. Absent or empty means DISABLED.
  // This rule must match resolveSmsMode_ in SmsSettings.gs.
  const smsModeRaw = properties.SMS_SEND_MODE === undefined
    ? '' : String(properties.SMS_SEND_MODE).trim();
  const smsMode = smsModeRaw || 'DISABLED';
  if (!['DISABLED', 'TEST', 'LIVE'].includes(smsMode)) {
    throw new Error('Application configuration is unavailable.');
  }
  if (smsMode === 'LIVE' && properties.APP_ENV !== 'PROD') {
    throw new Error('LIVE SMS is permitted only in PROD.');
  }
  if (smsMode === 'TEST' && properties.APP_ENV !== 'DEV') {
    throw new Error('TEST SMS is permitted only in DEV.');
  }

  // Email live-delivery and fee flags still fail closed when email is DISABLED.
  // SMS_ENABLED is no longer an email conflict (PD-40); the SMS flags are
  // validated against SMS_SEND_MODE below.
  if (emailMode === 'DISABLED') {
    for (const key of ['LIVE_SEND_ENABLED', 'EMAIL_ENABLED', 'FEE_AUTO_POST_ENABLED']) {
      if (properties[key] !== undefined && properties[key] !== 'false') {
        throw new Error('Live delivery and automatic fees are disabled in INC-00.');
      }
    }
    if (properties.DRY_RUN_DEFAULT !== undefined && properties.DRY_RUN_DEFAULT !== 'true') {
      throw new Error('Dry-run mode is required in INC-00.');
    }
  } else {
    // INC-07: only the exact approved email flag combinations are accepted.
    if (emailMode === 'LIVE' && properties.APP_ENV !== 'PROD') {
      throw new Error('LIVE email is permitted only in PROD.');
    }
    if (emailMode === 'TEST' && properties.APP_ENV !== 'DEV') {
      throw new Error('TEST email is permitted only in DEV.');
    }
    const expectedEmail = emailMode === 'LIVE'
      ? { EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'true', DRY_RUN_DEFAULT: 'false', FEE_AUTO_POST_ENABLED: 'false' }
      : { EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'false', DRY_RUN_DEFAULT: 'true', FEE_AUTO_POST_ENABLED: 'false' };
    for (const [key, value] of Object.entries(expectedEmail)) {
      if (properties[key] === undefined || properties[key] !== value) {
        throw new Error('Application configuration is unavailable.');
      }
    }
  }

  // INC-08: SMS flag consistency against the validated SMS mode, independent of
  // the email channel. DISABLED accepts absent-or-conservative values; TEST and
  // LIVE require the exact combination.
  if (smsMode === 'DISABLED') {
    if (properties.SMS_ENABLED !== undefined && properties.SMS_ENABLED !== 'false') {
      throw new Error('SMS delivery flags are inconsistent with SMS_SEND_MODE.');
    }
    if (properties.SMS_LIVE_SEND_ENABLED !== undefined && properties.SMS_LIVE_SEND_ENABLED !== 'false') {
      throw new Error('SMS delivery flags are inconsistent with SMS_SEND_MODE.');
    }
    if (properties.SMS_DRY_RUN_DEFAULT !== undefined && properties.SMS_DRY_RUN_DEFAULT !== 'true') {
      throw new Error('SMS delivery flags are inconsistent with SMS_SEND_MODE.');
    }
  } else {
    const expectedSms = smsMode === 'LIVE'
      ? { SMS_ENABLED: 'true', SMS_LIVE_SEND_ENABLED: 'true', SMS_DRY_RUN_DEFAULT: 'false' }
      : { SMS_ENABLED: 'true', SMS_LIVE_SEND_ENABLED: 'false', SMS_DRY_RUN_DEFAULT: 'true' };
    for (const [key, value] of Object.entries(expectedSms)) {
      if (properties[key] === undefined || properties[key] !== value) {
        throw new Error('SMS delivery flags are inconsistent with SMS_SEND_MODE.');
      }
    }
  }

  // The kill switch is enforced by the SMS settings/dispatch path so the owner
  // can still open the app and see the banner while it is active.
  return Object.freeze({ environment: properties.APP_ENV, emailMode, smsMode });
}
