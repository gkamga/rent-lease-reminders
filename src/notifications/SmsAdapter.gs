/**
 * INC-08 POC: isolated Twilio Programmable Messaging adapter.
 *
 * This is the only module allowed to reference UrlFetchApp or api.twilio.com.
 * It builds and validates one Create Message request, submits it through an
 * injectable transport, parses the provider response and returns a redacted
 * result. It never retries, reads a workbook, mutates consent, or writes
 * evidence. Authentication uses Script Properties only; no secret is returned
 * in a result or an error.
 *
 * POC scope only. SMS_SEND_MODE stays DISABLED, appsscript.json adds no
 * script.external_request scope, and no test calls the default transport.
 * The single real Virtual Phone test is a separate, owner-authorized
 * procedure (docs/INC-08-TWILIO-POC-TEST-PROCEDURE.md).
 */

var SMS_ADAPTER_API_BASE_ = 'https://api.twilio.com/2010-04-01/Accounts/';
var SMS_ADAPTER_BODY_MAX_ = 1600;
var SMS_ADAPTER_VALIDITY_MAX_SECONDS_ = 36000;
var SMS_ADAPTER_BASE64_CHARS_ =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ' +
  'abcdefghijklmnopqrstuvwxyz' +
  '0123456789' +
  '+/';
var SMS_ADAPTER_GSM7_BASIC_ =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001BÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
var SMS_ADAPTER_GSM7_EXTENDED_ = '^{}\\[~]|€';

/** Build one classified adapter error. Never carries a secret. */
function smsAdapterError_(code, classification, detail) {
  var error = new Error(detail || code);
  error.smsErrorCode = code;
  error.smsClassification = classification;
  return error;
}

/** Read one trimmed Script Property value. */
function smsAdapterProperty_(properties, key) {
  if (!properties || properties[key] === undefined || properties[key] === null) {
    return '';
  }
  return String(properties[key]).trim();
}

/** Mask a Twilio SID for evidence: prefix, three stars, last four. */
function smsAdapterMaskSid_(sid) {
  var text = String(sid === undefined || sid === null ? '' : sid).trim();
  if (text.length < 8) {
    return text ? '***' : '';
  }
  return text.slice(0, 2) + '***' + text.slice(-4);
}

/**
 * Base64-encode printable ASCII credentials for the Basic auth header.
 * Credentials are validated as printable ASCII before this is called.
 */
function smsAdapterBase64Ascii_(text) {
  var input = String(text === undefined || text === null ? '' : text);
  var output = '';
  for (var i = 0; i < input.length; i += 3) {
    var c1 = input.charCodeAt(i);
    var c2 = i + 1 < input.length ? input.charCodeAt(i + 1) : -1;
    var c3 = i + 2 < input.length ? input.charCodeAt(i + 2) : -1;
    var e1 = c1 >> 2;
    var e2 = ((c1 & 3) << 4) | (c2 === -1 ? 0 : (c2 >> 4));
    var e3 = c2 === -1 ? 64 : (((c2 & 15) << 2) | (c3 === -1 ? 0 : (c3 >> 6)));
    var e4 = c3 === -1 ? 64 : (c3 & 63);
    output += SMS_ADAPTER_BASE64_CHARS_.charAt(e1) +
      SMS_ADAPTER_BASE64_CHARS_.charAt(e2) +
      (e3 === 64 ? '=' : SMS_ADAPTER_BASE64_CHARS_.charAt(e3)) +
      (e4 === 64 ? '=' : SMS_ADAPTER_BASE64_CHARS_.charAt(e4));
  }
  return output;
}

/** Redact phone-like values and control characters from provider text. */
function smsAdapterRedactText_(text) {
  var value = String(text === undefined || text === null ? '' : text);
  value = value.replace(/\+?\d[\d\s().-]{7,}\d/g, function (match) {
    var digits = match.replace(/\D/g, '');
    return digits.length >= 7 ? '***' + digits.slice(-4) : match;
  });
  value = value.replace(/[\u0000-\u001F\u007F]/g, ' ');
  return value.slice(0, 200);
}

/** Estimate GSM-7/UCS-2 encoding and segment count for one body. */
function smsAdapterSegmentInfo_(body) {
  var text = String(body === undefined || body === null ? '' : body);
  var septets = 0;
  var gsm = true;
  for (var i = 0; i < text.length; i++) {
    var ch = text.charAt(i);
    if (SMS_ADAPTER_GSM7_BASIC_.indexOf(ch) !== -1) {
      septets += 1;
    } else if (SMS_ADAPTER_GSM7_EXTENDED_.indexOf(ch) !== -1) {
      septets += 2;
    } else {
      gsm = false;
      break;
    }
  }
  if (gsm) {
    return {
      encoding: 'GSM-7',
      units: septets,
      segments: septets <= 160 ? 1 : Math.ceil(septets / 153),
    };
  }
  var units = text.length;
  return {
    encoding: 'UCS-2',
    units: units,
    segments: units <= 70 ? 1 : Math.ceil(units / 67),
  };
}

/**
 * Resolve Twilio credentials from Script Properties.
 * Returns {ok, errors, reasonCode, config}. The config keeps the secret for
 * the Authorization header; callers must never return or log it.
 */
function readTwilioAdapterConfig_(properties) {
  var accountSid = smsAdapterProperty_(properties, 'TWILIO_ACCOUNT_SID');
  var apiKeySid = smsAdapterProperty_(properties, 'TWILIO_API_KEY_SID');
  var apiKeySecret = smsAdapterProperty_(properties, 'TWILIO_API_KEY_SECRET');
  var from = smsAdapterProperty_(properties, 'TWILIO_FROM');
  var messagingServiceSid = smsAdapterProperty_(properties, 'TWILIO_MESSAGING_SERVICE_SID');
  var errors = [];

  if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid)) {
    errors.push('TWILIO_ACCOUNT_SID must be an AC-prefixed 34-character SID.');
  }
  if (!/^SK[0-9a-fA-F]{32}$/.test(apiKeySid)) {
    errors.push('TWILIO_API_KEY_SID must be an SK-prefixed 34-character SID.');
  }
  if (!/^[\x21-\x7E]{16,}$/.test(apiKeySecret)) {
    errors.push('TWILIO_API_KEY_SECRET must be at least 16 printable ASCII characters.');
  }
  if (from !== '' && messagingServiceSid !== '') {
    errors.push('Set exactly one of TWILIO_FROM and TWILIO_MESSAGING_SERVICE_SID.');
  }
  if (from === '' && messagingServiceSid === '') {
    errors.push('A sender is required: TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID.');
  }
  if (from !== '' && !isValidE164_(from)) {
    errors.push('TWILIO_FROM must be an E.164 phone number.');
  }
  if (messagingServiceSid !== '' && !/^MG[0-9a-fA-F]{32}$/.test(messagingServiceSid)) {
    errors.push('TWILIO_MESSAGING_SERVICE_SID must be an MG-prefixed 34-character SID.');
  }

  if (errors.length > 0) {
    return {
      ok: false,
      reasonCode: 'TWILIO_CONFIG_INVALID',
      errors: errors,
      detail: errors.join(' '),
      config: null,
    };
  }

  var sender = messagingServiceSid !== ''
    ? {
      type: 'MESSAGING_SERVICE',
      value: messagingServiceSid,
      masked: smsAdapterMaskSid_(messagingServiceSid),
    }
    : {
      type: 'FROM',
      value: from,
      masked: maskNotificationRecipient_('SMS', from),
    };

  return {
    ok: true,
    reasonCode: '',
    errors: [],
    config: {
      accountSid: accountSid,
      apiKeySid: apiKeySid,
      apiKeySecret: apiKeySecret,
      sender: sender,
      accountSidMasked: smsAdapterMaskSid_(accountSid),
      apiKeySidMasked: smsAdapterMaskSid_(apiKeySid),
    },
  };
}

/** Provider-neutral alias for non-adapter modules; this module owns the name. */
function readSmsProviderConfig_(properties) {
  return readTwilioAdapterConfig_(properties);
}

/**
 * Resolve the POC configuration: Twilio credentials plus exactly one
 * allowlisted Virtual Phone recipient. It builds a request; it never sends.
 */
function readSmsPocConfiguration_(properties) {
  var resolved = readTwilioAdapterConfig_(properties);
  if (!resolved.ok) {
    return resolved;
  }

  var recipients = smsAdapterProperty_(properties, 'SMS_TEST_RECIPIENTS')
    .split(',')
    .map(function (value) { return String(value).trim(); })
    .filter(function (value) { return value !== ''; });
  var errors = [];
  if (recipients.length !== 1) {
    errors.push('POC requires exactly one SMS_TEST_RECIPIENTS value (the Virtual Phone).');
  } else if (!isValidE164_(recipients[0])) {
    errors.push('SMS_TEST_RECIPIENTS must be one E.164 phone number.');
  } else if (resolved.config.sender.type === 'FROM' &&
             recipients[0] === resolved.config.sender.value) {
    errors.push('The POC recipient must differ from the sender.');
  }

  if (errors.length > 0) {
    return {
      ok: false,
      reasonCode: 'TWILIO_POC_CONFIG_INVALID',
      errors: errors,
      detail: errors.join(' '),
      config: null,
      to: '',
      toMasked: '',
    };
  }

  return {
    ok: true,
    reasonCode: '',
    errors: [],
    config: resolved.config,
    to: recipients[0],
    toMasked: maskNotificationRecipient_('SMS', recipients[0]),
  };
}

/** Validate the adapter's one-message contract. */
function validateSmsAdapterMessage_(message) {
  var errors = [];
  if (!message || typeof message !== 'object') {
    return { ok: false, errors: ['message must be an object'], to: '', body: '', validityPeriodSeconds: null };
  }

  var to = String(message.to === undefined || message.to === null ? '' : message.to).trim();
  if (!isValidE164_(to)) {
    errors.push('to must be one E.164 phone number.');
  }

  var body = message.body;
  if (typeof body !== 'string' || body.trim() === '') {
    errors.push('body must be non-empty text.');
  } else if (body.length > SMS_ADAPTER_BODY_MAX_) {
    errors.push('body exceeds ' + SMS_ADAPTER_BODY_MAX_ + ' characters.');
  } else if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(body)) {
    errors.push('body contains a control character.');
  }

  var validity = null;
  if (message.validityPeriodSeconds !== undefined && message.validityPeriodSeconds !== null) {
    var numeric = Number(message.validityPeriodSeconds);
    if (!isFinite(numeric) || Math.floor(numeric) !== numeric ||
        numeric < 1 || numeric > SMS_ADAPTER_VALIDITY_MAX_SECONDS_) {
      errors.push('validityPeriodSeconds must be an integer between 1 and ' +
        SMS_ADAPTER_VALIDITY_MAX_SECONDS_ + '.');
    } else {
      validity = numeric;
    }
  }

  return {
    ok: errors.length === 0,
    errors: errors,
    to: to,
    body: typeof body === 'string' ? body : '',
    validityPeriodSeconds: validity,
  };
}

/** True only for the pinned Twilio Create Message endpoint. */
function isTwilioMessagesUrl_(url) {
  return /^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/AC[0-9a-fA-F]{32}\/Messages\.json$/
    .test(String(url === undefined || url === null ? '' : url));
}

/** True only for the pinned Twilio Message status resource. */
function isTwilioMessageStatusUrl_(url) {
  return /^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/AC[0-9a-fA-F]{32}\/Messages\/SM[0-9a-fA-F]{32}\.json$/
    .test(String(url === undefined || url === null ? '' : url));
}

/**
 * Build a bounded status request for one message SID. Read-only; no retry.
 */
function buildSmsStatusRequest_(config, sid) {
  var messageSid = String(sid === undefined || sid === null ? '' : sid).trim();
  if (!config || !config.accountSid || !config.apiKeySid || !config.apiKeySecret) {
    return { ok: false, errors: ['a resolved adapter configuration is required'], request: null };
  }
  if (!/^SM[0-9a-fA-F]{32}$/.test(messageSid)) {
    return { ok: false, errors: ['provider_id is not a message SID'], request: null };
  }
  var request = {
    url: SMS_ADAPTER_API_BASE_ + config.accountSid + '/Messages/' + messageSid + '.json',
    method: 'get',
    headers: {
      Authorization: 'Basic ' + smsAdapterBase64Ascii_(config.apiKeySid + ':' + config.apiKeySecret),
    },
  };
  if (!isTwilioMessageStatusUrl_(request.url)) {
    return { ok: false, errors: ['status URL is not the pinned endpoint'], request: null };
  }
  return { ok: true, errors: [], request: request };
}

/**
 * Parse one Message status resource. Never throws and never returns a secret.
 */
function classifyTwilioStatusResponse_(status, bodyText) {
  var httpStatus = Number(status);
  var parsed = null;
  try {
    parsed = JSON.parse(String(bodyText === undefined || bodyText === null ? '' : bodyText));
  } catch (_e) {
    parsed = null;
  }
  var providerStatus = parsed && parsed.status ? String(parsed.status) : '';
  var errorCode = parsed && parsed.error_code !== undefined && parsed.error_code !== null
    ? String(parsed.error_code) : '';
  var base = {
    http_status: isFinite(httpStatus) ? httpStatus : null,
    provider_status: providerStatus,
    error_code: errorCode,
    error_message: smsAdapterRedactText_(parsed && (parsed.error_message || parsed.message)
      ? String(parsed.error_message || parsed.message) : ''),
    num_segments: parsed && parsed.num_segments !== undefined && parsed.num_segments !== null
      ? Number(parsed.num_segments) : null,
    price: parsed && parsed.price !== undefined && parsed.price !== null
      ? String(parsed.price) : null,
    suppression: false,
  };

  if (httpStatus !== 200) {
    var reasonCode = httpStatus === 404 ? 'TWILIO_STATUS_NOT_FOUND'
      : (httpStatus === 401 || httpStatus === 403 ? 'TWILIO_AUTH_FAILED'
        : (httpStatus === 429 ? 'TWILIO_RATE_LIMITED'
          : (httpStatus >= 500 ? 'TWILIO_PROVIDER_ERROR' : 'TWILIO_STATUS_HTTP_UNEXPECTED')));
    base.ok = false;
    base.reason_code = reasonCode;
    base.application_status = '';
    return base;
  }
  if (!parsed || !providerStatus) {
    base.ok = false;
    base.reason_code = 'TWILIO_STATUS_INCOMPLETE';
    base.application_status = '';
    return base;
  }

  var mapped = mapTwilioMessageStatus_(providerStatus);
  if (errorCode === '21610') {
    base.ok = true;
    base.suppression = true;
    base.reason_code = 'TWILIO_21610';
    base.application_status = 'UNDELIVERED';
    return base;
  }
  if (errorCode) {
    var classified = classifyTwilioErrorCode_(errorCode);
    base.ok = true;
    base.reason_code = classified.reasonCode;
    base.application_status = classified.classification === 'FAILED' ||
      classified.classification === 'OPT_OUT_BLOCKED' ? 'UNDELIVERED' : mapped;
    return base;
  }
  base.ok = true;
  base.reason_code = '';
  base.application_status = mapped;
  return base;
}

/**
 * Build the form-encoded Create Message request. The secret appears only in
 * the Authorization header and is never part of the URL or payload.
 */
function buildTwilioMessageRequest_(config, message) {
  var checked = validateSmsAdapterMessage_(message);
  if (!checked.ok) {
    return { ok: false, errors: checked.errors, request: null };
  }
  if (!config || !config.accountSid || !config.apiKeySid || !config.apiKeySecret ||
      !config.sender || !config.sender.type || !config.sender.value) {
    return { ok: false, errors: ['a resolved Twilio configuration is required'], request: null };
  }

  var payload = 'To=' + encodeURIComponent(checked.to) +
    '&Body=' + encodeURIComponent(checked.body);
  if (config.sender.type === 'MESSAGING_SERVICE') {
    payload += '&MessagingServiceSid=' + encodeURIComponent(config.sender.value);
  } else {
    payload += '&From=' + encodeURIComponent(config.sender.value);
  }
  if (checked.validityPeriodSeconds !== null) {
    payload += '&ValidityPeriod=' + checked.validityPeriodSeconds;
  }

  return {
    ok: true,
    errors: [],
    request: {
      url: SMS_ADAPTER_API_BASE_ + config.accountSid + '/Messages.json',
      method: 'post',
      headers: {
        Authorization: 'Basic ' + smsAdapterBase64Ascii_(config.apiKeySid + ':' + config.apiKeySecret),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      payload: payload,
      recipientMasked: maskNotificationRecipient_('SMS', checked.to),
    },
  };
}

/**
 * Default transport. The only UrlFetchApp reference in the application.
 * A missing transport is a definite pre-send failure; a thrown network error
 * is ambiguous and is classified by the caller.
 */
function smsHttpTransport_(request) {
  if (!request || (!isTwilioMessagesUrl_(request.url) && !isTwilioMessageStatusUrl_(request.url))) {
    throw smsAdapterError_('TWILIO_URL_REJECTED', 'FAILED',
      'The request URL is not a pinned Twilio Messages endpoint.');
  }

  var fetchFunction = null;
  try {
    fetchFunction = typeof UrlFetchApp !== 'undefined' && UrlFetchApp
      ? UrlFetchApp.fetch : null;
  } catch (_e) {
    fetchFunction = null;
  }
  if (typeof fetchFunction !== 'function') {
    throw smsAdapterError_('TWILIO_TRANSPORT_UNAVAILABLE', 'FAILED',
      'The UrlFetchApp transport is unavailable; authorize script.external_request first.');
  }

  var options = {
    method: request.method,
    headers: request.headers,
    muteHttpExceptions: true,
    followRedirects: false,
    validateHttpsCertificates: true,
  };
  if (request.payload !== undefined && request.payload !== null) {
    options.payload = request.payload;
  }
  var response = fetchFunction(request.url, options);
  return {
    status: response.getResponseCode(),
    bodyText: response.getContentText(),
  };
}

/** Map a Twilio error code to a stable application reason. */
function classifyTwilioErrorCode_(code) {
  var value = String(code === undefined || code === null ? '' : code);
  if (value === '21610') {
    return { classification: 'OPT_OUT_BLOCKED', reasonCode: 'TWILIO_21610', optOutBlocked: true };
  }
  if (value === '21211' || value === '21608' || value === '21612' || value === '21614') {
    return { classification: 'FAILED', reasonCode: 'TWILIO_INVALID_RECIPIENT', optOutBlocked: false };
  }
  if (value === '21606' || value === '21607') {
    return { classification: 'FAILED', reasonCode: 'TWILIO_INVALID_SENDER', optOutBlocked: false };
  }
  if (value === '30034') {
    return { classification: 'FAILED', reasonCode: 'TWILIO_REGISTRATION_FAILURE', optOutBlocked: false };
  }
  if (/^3000[3-8]$/.test(value)) {
    return { classification: 'FAILED', reasonCode: 'TWILIO_DELIVERY_FAILURE', optOutBlocked: false };
  }
  return {
    classification: 'FAILED',
    reasonCode: value ? 'TWILIO_ERROR_' + value : 'TWILIO_REJECTED',
    optOutBlocked: false,
  };
}

/** Map a Twilio message status to the application delivery status. */
function mapTwilioMessageStatus_(status) {
  var value = String(status === undefined || status === null ? '' : status).toLowerCase();
  if (value === 'delivered') { return 'DELIVERED'; }
  if (value === 'undelivered' || value === 'failed' || value === 'canceled') {
    return 'UNDELIVERED';
  }
  return 'ACCEPTED';
}

/** Parse and classify one Create Message HTTP response. Never throws. */
function classifyTwilioSubmission_(status, bodyText) {
  var httpStatus = Number(status);
  var parsed = null;
  try {
    parsed = JSON.parse(String(bodyText === undefined || bodyText === null ? '' : bodyText));
  } catch (_e) {
    parsed = null;
  }

  var errorCode = parsed && parsed.error_code !== undefined && parsed.error_code !== null
    ? String(parsed.error_code)
    : (parsed && parsed.code !== undefined && parsed.code !== null ? String(parsed.code) : '');
  var errorMessage = parsed && parsed.error_message
    ? String(parsed.error_message)
    : (parsed && parsed.message ? String(parsed.message) : '');
  var sid = parsed && parsed.sid ? String(parsed.sid) : '';
  var providerStatus = parsed && parsed.status ? String(parsed.status) : '';
  var numSegments = parsed && parsed.num_segments !== undefined && parsed.num_segments !== null
    ? Number(parsed.num_segments) : null;
  var price = parsed && parsed.price !== undefined && parsed.price !== null
    ? String(parsed.price) : null;

  var base = {
    provider_id: sid,
    provider_status: providerStatus,
    error_code: errorCode,
    error_message: smsAdapterRedactText_(errorMessage),
    num_segments: isFinite(numSegments) ? numSegments : null,
    price: price,
    http_status: isFinite(httpStatus) ? httpStatus : null,
  };

  if (httpStatus === 200 || httpStatus === 201) {
    if (!parsed) {
      return smsAdapterClassified_('UNKNOWN_REVIEW', 'TWILIO_RESPONSE_MALFORMED', base);
    }
    if (errorCode) {
      var acceptedError = classifyTwilioErrorCode_(errorCode);
      return smsAdapterClassified_(
        acceptedError.classification, acceptedError.reasonCode, base, acceptedError.optOutBlocked);
    }
    if (!sid || !providerStatus) {
      return smsAdapterClassified_('UNKNOWN_REVIEW', 'TWILIO_RESPONSE_INCOMPLETE', base);
    }
    return smsAdapterClassified_('ACCEPTED', '', base, false,
      mapTwilioMessageStatus_(providerStatus));
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return smsAdapterClassified_('FAILED', 'TWILIO_AUTH_FAILED', base);
  }
  if (httpStatus === 429) {
    return smsAdapterClassified_('FAILED', 'TWILIO_RATE_LIMITED', base);
  }
  if (httpStatus >= 500) {
    return smsAdapterClassified_('FAILED', 'TWILIO_PROVIDER_ERROR', base);
  }
  if (errorCode) {
    var mapped = classifyTwilioErrorCode_(errorCode);
    return smsAdapterClassified_(mapped.classification, mapped.reasonCode, base, mapped.optOutBlocked);
  }
  if (httpStatus === 404) {
    return smsAdapterClassified_('FAILED', 'TWILIO_RESOURCE_NOT_FOUND', base);
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    return smsAdapterClassified_('FAILED', 'TWILIO_REJECTED', base);
  }
  return smsAdapterClassified_('UNKNOWN_REVIEW', 'TWILIO_HTTP_UNEXPECTED', base);
}

/** Assemble one classified result object. */
function smsAdapterClassified_(classification, reasonCode, fields, optOutBlocked, applicationStatus) {
  var values = fields || {};
  var result = {
    ok: classification === 'ACCEPTED',
    accepted: classification === 'ACCEPTED',
    classification: classification,
    reason_code: reasonCode || '',
    application_status: applicationStatus ||
      (classification === 'UNKNOWN_REVIEW' ? 'UNKNOWN_REVIEW' : 'FAILED'),
    provider_id: values.provider_id || '',
    provider_status: values.provider_status || '',
    error_code: values.error_code || '',
    error_message: values.error_message || '',
    num_segments: values.num_segments === undefined ? null : values.num_segments,
    price: values.price === undefined ? null : values.price,
    http_status: values.http_status === undefined ? null : values.http_status,
    recipient_masked: values.recipient_masked || '',
    segments_estimate: values.segments_estimate === undefined ? null : values.segments_estimate,
    encoding: values.encoding || '',
    opt_out_blocked: optOutBlocked === true,
  };
  return result;
}

/** Classify a thrown transport error as a definite failure or an unknown outcome. */
function classifySmsTransportError_(error) {
  if (error && error.smsErrorCode) {
    return {
      classification: error.smsClassification || 'FAILED',
      reasonCode: error.smsErrorCode,
    };
  }
  var message = String(error && error.message ? error.message : error || '');
  if (/do not have permission to call UrlFetchApp|Authorization is required|script\.external_request/i.test(message)) {
    return { classification: 'FAILED', reasonCode: 'TWILIO_TRANSPORT_UNAVAILABLE' };
  }
  if (/timed?\s*out|timeout|deadline|ESOCKETTIMEDOUT|ETIMEDOUT/i.test(message)) {
    return { classification: 'UNKNOWN_REVIEW', reasonCode: 'TWILIO_TIMEOUT_UNKNOWN' };
  }
  return { classification: 'UNKNOWN_REVIEW', reasonCode: 'TWILIO_OUTCOME_UNKNOWN' };
}

/** Provider-neutral alias so status orchestration stays outside this module. */
function classifySmsStatusResponse_(status, bodyText) {
  return classifyTwilioStatusResponse_(status, bodyText);
}

/**
 * Submit one SMS through an injectable transport. No retry: the transport is
 * called at most once. Returns a redacted result that never contains the
 * secret or a complete phone number.
 */
function submitSms_(config, message, options) {
  options = options || {};
  var built = buildTwilioMessageRequest_(config, message);
  if (!built.ok) {
    var invalidTo = message && isValidE164_(String(message.to === undefined || message.to === null ? '' : message.to).trim());
    return smsAdapterClassified_('FAILED', 'TWILIO_PAYLOAD_INVALID', {
      error_message: smsAdapterRedactText_(built.errors.join('; ')),
      recipient_masked: invalidTo ? maskNotificationRecipient_('SMS', message.to) : '',
    });
  }

  var segments = smsAdapterSegmentInfo_(message.body);
  var extras = {
    recipient_masked: built.request.recipientMasked,
    segments_estimate: segments.segments,
    encoding: segments.encoding,
  };

  var transport = options.transport || smsHttpTransport_;
  var response = null;
  try {
    response = transport(built.request);
  } catch (error) {
    var transportResult = classifySmsTransportError_(error);
    return smsAdapterClassified_(transportResult.classification, transportResult.reasonCode, extras);
  }

  if (!response || typeof response.status !== 'number') {
    return smsAdapterClassified_('UNKNOWN_REVIEW', 'TWILIO_TRANSPORT_MALFORMED', extras);
  }

  var classified = classifyTwilioSubmission_(response.status, response.bodyText);
  classified.recipient_masked = extras.recipient_masked;
  classified.segments_estimate = segments.segments;
  classified.encoding = segments.encoding;
  return classified;
}

/**
 * Build (but never send) the POC request for the single allowlisted Virtual
 * Phone. Useful for an owner-authorized manual test and for tests. The
 * returned request contains the Authorization header: never log it.
 */
function buildSmsPocRequest_(properties, body) {
  var poc = readSmsPocConfiguration_(properties);
  if (!poc.ok) {
    return {
      ok: false,
      errors: poc.errors,
      reasonCode: poc.reasonCode,
      request: null,
      recipient_masked: '',
      sender_masked: '',
    };
  }
  var built = buildTwilioMessageRequest_(poc.config, { to: poc.to, body: body });
  if (!built.ok) {
    return {
      ok: false,
      errors: built.errors,
      reasonCode: 'TWILIO_PAYLOAD_INVALID',
      request: null,
      recipient_masked: poc.toMasked,
      sender_masked: poc.config.sender.masked,
    };
  }
  return {
    ok: true,
    errors: [],
    reasonCode: '',
    request: built.request,
    recipient_masked: poc.toMasked,
    sender_masked: poc.config.sender.masked,
  };
}
