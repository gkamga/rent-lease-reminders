/**
 * INC-07 MailApp adapter — the only application module that references MailApp.
 *
 * One validated plain-text message per call, one recipient, no CC/BCC, no
 * attachment, no retry loop and no input from the workbook. The dispatcher owns
 * locks and state; this module only submits a fully rendered payload.
 */

var EMAIL_ADAPTER_FORBIDDEN_KEYS_ = [
  'cc', 'bcc', 'attachments', 'inlineImages', 'htmlBody', 'from', 'fromName',
];
var EMAIL_ADAPTER_REQUIRED_KEYS_ = ['to', 'subject', 'body', 'name', 'replyTo'];

function emailAdapterError_(code, classification, message) {
  var error = new Error(message);
  error.emailErrorCode = code;
  error.emailClassification = classification;
  return error;
}

/** Validate exactly the adapter contract. Returns {ok, errors}. */
function validateEmailPayload_(payload) {
  var errors = [];
  if (!payload || typeof payload !== 'object') {
    return { ok: false, errors: ['payload must be an object'] };
  }
  for (var f = 0; f < EMAIL_ADAPTER_FORBIDDEN_KEYS_.length; f++) {
    var key = EMAIL_ADAPTER_FORBIDDEN_KEYS_[f];
    if (payload[key] !== undefined && payload[key] !== null &&
        !(Array.isArray(payload[key]) && payload[key].length === 0)) {
      errors.push('payload may not contain ' + key);
    }
  }
  for (var r = 0; r < EMAIL_ADAPTER_REQUIRED_KEYS_.length; r++) {
    if (payload[EMAIL_ADAPTER_REQUIRED_KEYS_[r]] === undefined ||
        payload[EMAIL_ADAPTER_REQUIRED_KEYS_[r]] === null) {
      errors.push('payload.' + EMAIL_ADAPTER_REQUIRED_KEYS_[r] + ' is required');
    }
  }
  if (!isStrictEmailAddress_(payload.to)) {
    errors.push('payload.to must be one strict email address');
  }
  if (!isStrictEmailAddress_(payload.replyTo)) {
    errors.push('payload.replyTo must be one strict email address');
  }
  if (!isValidEmailFromName_(payload.name)) {
    errors.push('payload.name must be a single line of at most 100 characters');
  }
  var subject = payload.subject;
  if (typeof subject !== 'string' || !subject.trim()) {
    errors.push('payload.subject must be non-empty text');
  } else if (/[\r\n]/.test(subject) || subject.length > EMAIL_ADAPTER_SUBJECT_MAX_) {
    errors.push('payload.subject must be a single line of at most ' + EMAIL_ADAPTER_SUBJECT_MAX_ + ' characters');
  }
  var body = payload.body;
  if (typeof body !== 'string' || !body.trim()) {
    errors.push('payload.body must be non-empty text');
  } else if (body.length > EMAIL_ADAPTER_BODY_MAX_ || body.indexOf('\u0000') !== -1) {
    errors.push('payload.body exceeds the adapter limit');
  }
  if (subject !== undefined && subject !== null && String(subject).indexOf('\u0000') !== -1) {
    errors.push('payload.subject contains a control character');
  }
  return { ok: errors.length === 0, errors: errors };
}

/** Map a provider exception to a pre-acceptance failure or an unknown outcome. */
function classifyEmailProviderError_(error) {
  var message = String(error && error.message ? error.message : error || '');
  if (/invalid|not a valid|no recipient|recipient address/i.test(message)) {
    return { classification: 'FAILED', code: 'EMAIL_PROVIDER_INVALID_RECIPIENT' };
  }
  if (/quota|too many|limit exceeded|daily.*(limit|exceeded)/i.test(message)) {
    return { classification: 'FAILED', code: 'EMAIL_PROVIDER_QUOTA_EXCEEDED' };
  }
  if (/authoriz|permission|scope|credential|login|access denied/i.test(message)) {
    return { classification: 'FAILED', code: 'EMAIL_PROVIDER_AUTH_FAILED' };
  }
  if (/argument|malformed|invalid parameter|service not available/i.test(message)) {
    return { classification: 'FAILED', code: 'EMAIL_PROVIDER_REJECTED' };
  }
  // The provider may have accepted the message before surfacing this error.
  return { classification: 'UNKNOWN_REVIEW', code: 'EMAIL_PROVIDER_OUTCOME_UNKNOWN' };
}

/**
 * Submit one email. Throws one classified error; never retries.
 * @return {{ok: boolean, accepted: boolean, providerId: string}}
 */
function submitEmail_(payload) {
  var validation = validateEmailPayload_(payload);
  if (!validation.ok) {
    throw emailAdapterError_('EMAIL_PAYLOAD_INVALID', 'FAILED', validation.errors.join('; '));
  }
  if (typeof MailApp === 'undefined' || typeof MailApp.sendEmail !== 'function') {
    throw emailAdapterError_('EMAIL_PROVIDER_UNAVAILABLE', 'FAILED', 'The MailApp provider is unavailable.');
  }

  try {
    MailApp.sendEmail({
      to: payload.to,
      subject: payload.subject,
      body: payload.body,
      name: payload.name,
      replyTo: payload.replyTo,
    });
  } catch (error) {
    var classified = classifyEmailProviderError_(error);
    throw emailAdapterError_(classified.code, classified.classification,
      'The email provider did not accept the message.');
  }

  // MailApp returns no message id. ACCEPTED means Google accepted the call,
  // not that the message reached the inbox.
  return { ok: true, accepted: true, providerId: '' };
}

/** Remaining recipient quota. Fails closed when the host cannot answer. */
function readRemainingDailyQuota_() {
  if (typeof MailApp === 'undefined' || typeof MailApp.getRemainingDailyQuota !== 'function') {
    return { ok: false, remaining: null, reasonCode: 'EMAIL_QUOTA_UNAVAILABLE' };
  }
  try {
    var remaining = MailApp.getRemainingDailyQuota();
    if (typeof remaining !== 'number' || !isFinite(remaining) || remaining < 0) {
      return { ok: false, remaining: null, reasonCode: 'EMAIL_QUOTA_UNAVAILABLE' };
    }
    return { ok: true, remaining: Math.floor(remaining), reasonCode: '' };
  } catch (_e) {
    return { ok: false, remaining: null, reasonCode: 'EMAIL_QUOTA_UNAVAILABLE' };
  }
}

/** Build the TEST envelope. The only permitted deviation from production copy. */
function buildTestEmailEnvelope_(subject, body) {
  return {
    subject: '[TEST] ' + String(subject === undefined || subject === null ? '' : subject),
    body: 'TEST MESSAGE — NO ACTION REQUIRED\n\n' +
      String(body === undefined || body === null ? '' : body),
  };
}
