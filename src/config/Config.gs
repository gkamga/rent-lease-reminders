/** Pure configuration parser; Script Properties supply strings, never .env. */
function parseFoundationConfig_(properties) {
  if (!['DEV', 'PROD'].includes(properties.APP_ENV)) {
    throw new Error('Application configuration is unavailable.');
  }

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
  return Object.freeze({ environment: properties.APP_ENV });
}
