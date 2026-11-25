import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { runtime } from './helpers/apps-script.mjs';

const ACCOUNT_SID = 'AC' + 'a'.repeat(32);
const KEY_SID = 'SK' + 'b'.repeat(32);
const KEY_MATERIAL = 'poc-secret-0123456789abcdef';
const SENDER = '+14785550100';
const VIRTUAL_PHONE = '+14785550199';
const MESSAGE_SID = 'SM' + 'd'.repeat(32);

const validProperties = {
  TWILIO_ACCOUNT_SID: ACCOUNT_SID,
  TWILIO_API_KEY_SID: KEY_SID,
  TWILIO_API_KEY_SECRET: KEY_MATERIAL,
  TWILIO_FROM: SENDER,
  SMS_TEST_RECIPIENTS: VIRTUAL_PHONE,
};

function adapterContext(properties = validProperties) {
  return runtime({ properties }).context;
}

function config(context, properties = validProperties) {
  const resolved = context.readTwilioAdapterConfig_(properties);
  assert.equal(resolved.ok, true, resolved.errors.join('; '));
  return resolved.config;
}

function messageBody(overrides) {
  return Object.assign({ to: VIRTUAL_PHONE, body: 'Rent reminder test.' }, overrides || {});
}

function fakeTransport(response) {
  const calls = [];
  return {
    calls,
    transport(request) {
      calls.push(request);
      if (response instanceof Error) { throw response; }
      return typeof response === 'function' ? response(request) : response;
    },
  };
}

function jsonResponse(status, payload) {
  return { status, bodyText: JSON.stringify(payload) };
}

// ---- Configuration -------------------------------------------------------

test('adapter config accepts an AC/SK secret and exactly one sender', () => {
  const context = adapterContext();
  const resolved = context.readTwilioAdapterConfig_(validProperties);

  assert.equal(resolved.ok, true);
  assert.equal(resolved.config.sender.type, 'FROM');
  assert.equal(resolved.config.sender.value, SENDER);
  assert.equal(resolved.config.accountSidMasked, 'AC***aaaa');
  assert.equal(resolved.config.apiKeySidMasked, 'SK***bbbb');
  assert.equal(resolved.config.sender.masked, '***0100');

  const messaging = context.readTwilioAdapterConfig_(Object.assign({}, validProperties, {
    TWILIO_FROM: '',
    TWILIO_MESSAGING_SERVICE_SID: 'MG' + 'c'.repeat(32),
  }));
  assert.equal(messaging.ok, true);
  assert.equal(messaging.config.sender.type, 'MESSAGING_SERVICE');
  assert.equal(messaging.config.sender.masked, 'MG***cccc');
});

test('adapter config fails closed on missing, malformed or contradictory values', () => {
  const context = adapterContext();
  const empty = context.readTwilioAdapterConfig_({});
  assert.equal(empty.ok, false);
  assert.equal(empty.reasonCode, 'TWILIO_CONFIG_INVALID');
  assert.ok(empty.errors.length >= 4);

  const bothSenders = context.readTwilioAdapterConfig_(Object.assign({}, validProperties, {
    TWILIO_MESSAGING_SERVICE_SID: 'MG' + 'c'.repeat(32),
  }));
  assert.equal(bothSenders.ok, false);
  assert.ok(bothSenders.errors.some((e) => e.indexOf('exactly one') !== -1));

  const badFrom = context.readTwilioAdapterConfig_(Object.assign({}, validProperties, {
    TWILIO_FROM: '555-0100',
  }));
  assert.equal(badFrom.ok, false);
  assert.ok(badFrom.errors.some((e) => e.indexOf('E.164') !== -1));

  const badSid = context.readTwilioAdapterConfig_(Object.assign({}, validProperties, {
    TWILIO_ACCOUNT_SID: 'AC-short',
  }));
  assert.equal(badSid.ok, false);
});

test('adapter config errors never echo the API key secret', () => {
  const context = adapterContext();
  const keyMaterial = 'test-material-0123456789';
  const resolved = context.readTwilioAdapterConfig_({
    TWILIO_ACCOUNT_SID: 'bad',
    TWILIO_API_KEY_SID: '',
    TWILIO_API_KEY_SECRET: keyMaterial,
    TWILIO_FROM: 'not-a-number',
  });
  assert.equal(resolved.ok, false);
  assert.equal(JSON.stringify(resolved).indexOf(keyMaterial), -1);
});

test('the POC configuration requires exactly one allowlisted Virtual Phone', () => {
  const context = adapterContext();
  const ok = context.readSmsPocConfiguration_(validProperties);
  assert.equal(ok.ok, true);
  assert.equal(ok.to, VIRTUAL_PHONE);
  assert.equal(ok.toMasked, '***0199');

  const two = context.readSmsPocConfiguration_(Object.assign({}, validProperties, {
    SMS_TEST_RECIPIENTS: VIRTUAL_PHONE + ',+14785550198',
  }));
  assert.equal(two.ok, false);
  assert.ok(two.errors.some((e) => e.indexOf('exactly one') !== -1));

  const self = context.readSmsPocConfiguration_(Object.assign({}, validProperties, {
    SMS_TEST_RECIPIENTS: SENDER,
  }));
  assert.equal(self.ok, false);
  assert.ok(self.errors.some((e) => e.indexOf('differ from the sender') !== -1));

  const built = context.buildSmsPocRequest_(validProperties, 'POC message');
  assert.equal(built.ok, true);
  assert.equal(built.recipient_masked, '***0199');
  assert.equal(built.sender_masked, '***0100');
  assert.ok(built.request.payload.indexOf('To=%2B14785550199') !== -1);
});

// ---- Request construction -----------------------------------------------

test('request building pins the host, method, auth header and form payload', () => {
  const context = adapterContext();
  const built = context.buildTwilioMessageRequest_(config(context), messageBody({
    validityPeriodSeconds: 3600,
  }));

  assert.equal(built.ok, true);
  assert.equal(built.request.url,
    'https://api.twilio.com/2010-04-01/Accounts/' + ACCOUNT_SID + '/Messages.json');
  assert.equal(built.request.method, 'post');
  assert.equal(built.request.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(built.request.headers.Authorization,
    'Basic ' + Buffer.from(KEY_SID + ':' + KEY_MATERIAL).toString('base64'));
  assert.ok(built.request.payload.indexOf('To=%2B14785550199') !== -1);
  assert.ok(built.request.payload.indexOf('From=%2B14785550100') !== -1);
  assert.ok(built.request.payload.indexOf('Body=Rent%20reminder%20test.') !== -1);
  assert.ok(built.request.payload.indexOf('ValidityPeriod=3600') !== -1);
  assert.equal(built.request.url.indexOf(KEY_MATERIAL), -1);
  assert.equal(built.request.payload.indexOf(KEY_MATERIAL), -1);
  assert.equal(built.request.recipientMasked, '***0199');
});

test('a Messaging Service request uses MessagingServiceSid instead of From', () => {
  const context = adapterContext();
  const messagingProperties = Object.assign({}, validProperties, {
    TWILIO_FROM: '',
    TWILIO_MESSAGING_SERVICE_SID: 'MG' + 'c'.repeat(32),
  });
  const built = context.buildTwilioMessageRequest_(
    config(context, messagingProperties), messageBody());
  assert.ok(built.request.payload.indexOf('MessagingServiceSid=MG' + 'c'.repeat(32)) !== -1);
  assert.equal(built.request.payload.indexOf('&From='), -1);
});

test('message validation rejects a bad recipient, empty body and oversized body', () => {
  const context = adapterContext();
  const cfg = config(context);

  for (const invalid of [
    { to: '5550100', body: 'x' },
    { to: VIRTUAL_PHONE, body: '' },
    { to: VIRTUAL_PHONE, body: 'x'.repeat(context.SMS_ADAPTER_BODY_MAX_ + 1) },
    { to: VIRTUAL_PHONE, body: 'x\u0000y' },
    { to: VIRTUAL_PHONE, body: 'x', validityPeriodSeconds: 0 },
    { to: VIRTUAL_PHONE, body: 'x', validityPeriodSeconds: 36001 },
    { to: VIRTUAL_PHONE, body: 'x', validityPeriodSeconds: 1.5 },
  ]) {
    assert.equal(context.buildTwilioMessageRequest_(cfg, invalid).ok, false,
      JSON.stringify(invalid).slice(0, 80));
  }
});

test('segment estimation covers GSM-7, extended and UCS-2 boundaries', () => {
  const context = adapterContext();
  const single = context.smsAdapterSegmentInfo_('a'.repeat(160));
  assert.equal(single.encoding, 'GSM-7');
  assert.equal(single.units, 160);
  assert.equal(single.segments, 1);
  assert.equal(context.smsAdapterSegmentInfo_('a'.repeat(161)).segments, 2);
  assert.equal(context.smsAdapterSegmentInfo_('€').units, 2);
  const emoji = context.smsAdapterSegmentInfo_('😀'.repeat(35));
  assert.equal(emoji.encoding, 'UCS-2');
  assert.equal(emoji.units, 70);
  assert.equal(emoji.segments, 1);
  assert.equal(context.smsAdapterSegmentInfo_('😀'.repeat(36)).segments, 2);
});

// ---- Submission and response parsing ------------------------------------

test('a 201 response is ACCEPTED with SID, status and redacted recipient', () => {
  const context = adapterContext();
  const transport = fakeTransport(jsonResponse(201, {
    sid: MESSAGE_SID, status: 'queued', num_segments: '1', price: '-0.0075',
  }));
  const result = context.submitSms_(config(context), messageBody(), { transport: transport.transport });

  assert.equal(result.ok, true);
  assert.equal(result.accepted, true);
  assert.equal(result.classification, 'ACCEPTED');
  assert.equal(result.application_status, 'ACCEPTED');
  assert.equal(result.provider_id, MESSAGE_SID);
  assert.equal(result.provider_status, 'queued');
  assert.equal(result.http_status, 201);
  assert.equal(result.num_segments, 1);
  assert.equal(result.price, '-0.0075');
  assert.equal(result.recipient_masked, '***0199');
  assert.equal(result.segments_estimate, 1);
  assert.equal(result.encoding, 'GSM-7');
  assert.equal(result.opt_out_blocked, false);
  assert.equal(transport.calls.length, 1, 'no retry');

  const serialized = JSON.stringify(result);
  assert.equal(serialized.indexOf(KEY_MATERIAL), -1, 'no secret in the result');
  assert.equal(serialized.indexOf(VIRTUAL_PHONE), -1, 'no complete phone number in the result');
});

test('a delivered status maps to DELIVERED and a failed status to UNDELIVERED', () => {
  const context = adapterContext();
  const cfg = config(context);
  const delivered = context.submitSms_(cfg, messageBody(), {
    transport: fakeTransport(jsonResponse(201, { sid: MESSAGE_SID, status: 'delivered' })).transport,
  });
  assert.equal(delivered.application_status, 'DELIVERED');
  const failed = context.submitSms_(cfg, messageBody(), {
    transport: fakeTransport(jsonResponse(201, { sid: MESSAGE_SID, status: 'failed' })).transport,
  });
  assert.equal(failed.application_status, 'UNDELIVERED');
});

test('21610 is classified as an opt-out block and never mutates consent', () => {
  const context = adapterContext();
  // The fake runtime throws on any SpreadsheetApp access, so completing this
  // test proves the adapter did not read or write a workbook.
  const transport = fakeTransport(jsonResponse(400, {
    code: 21610,
    message: 'The message From/To pair violates the when sending SMS.',
    status: 400,
  }));
  const result = context.submitSms_(config(context), messageBody(), { transport: transport.transport });

  assert.equal(result.ok, false);
  assert.equal(result.accepted, false);
  assert.equal(result.classification, 'OPT_OUT_BLOCKED');
  assert.equal(result.reason_code, 'TWILIO_21610');
  assert.equal(result.application_status, 'FAILED');
  assert.equal(result.opt_out_blocked, true);
  assert.equal(result.error_code, '21610');
  assert.equal(transport.calls.length, 1, 'an opt-out block is never retried');
});

test('recipient, sender and registration error codes are classified', () => {
  const context = adapterContext();
  const cfg = config(context);
  const cases = [
    [21211, 'TWILIO_INVALID_RECIPIENT'],
    [21614, 'TWILIO_INVALID_RECIPIENT'],
    [21606, 'TWILIO_INVALID_SENDER'],
    [30034, 'TWILIO_REGISTRATION_FAILURE'],
    [30007, 'TWILIO_DELIVERY_FAILURE'],
  ];
  for (const [code, reason] of cases) {
    const result = context.submitSms_(cfg, messageBody(), {
      transport: fakeTransport(jsonResponse(400, { code, message: 'provider detail', status: 400 })).transport,
    });
    assert.equal(result.classification, 'FAILED', String(code));
    assert.equal(result.reason_code, reason, String(code));
    assert.equal(result.opt_out_blocked, false, String(code));
  }
});

test('HTTP auth, rate-limit, 4xx, 5xx and 404 failures are classified distinctly', () => {
  const context = adapterContext();
  const cfg = config(context);
  const cases = [
    [401, 'TWILIO_AUTH_FAILED'],
    [403, 'TWILIO_AUTH_FAILED'],
    [429, 'TWILIO_RATE_LIMITED'],
    [404, 'TWILIO_RESOURCE_NOT_FOUND'],
    [400, 'TWILIO_REJECTED'],
    [500, 'TWILIO_PROVIDER_ERROR'],
    [503, 'TWILIO_PROVIDER_ERROR'],
  ];
  for (const [status, reason] of cases) {
    const transport = fakeTransport({ status, bodyText: 'provider unavailable' });
    const result = context.submitSms_(cfg, messageBody(), { transport: transport.transport });
    assert.equal(result.classification, 'FAILED', String(status));
    assert.equal(result.reason_code, reason, String(status));
    assert.equal(transport.calls.length, 1, 'no retry for ' + status);
  }
});

test('a timeout is UNKNOWN_REVIEW and is never retried automatically', () => {
  const context = adapterContext();
  const transport = fakeTransport(new Error('Request timed out after 30s'));
  const result = context.submitSms_(config(context), messageBody(), { transport: transport.transport });

  assert.equal(result.ok, false);
  assert.equal(result.accepted, false);
  assert.equal(result.classification, 'UNKNOWN_REVIEW');
  assert.equal(result.reason_code, 'TWILIO_TIMEOUT_UNKNOWN');
  assert.equal(result.application_status, 'UNKNOWN_REVIEW');
  assert.equal(transport.calls.length, 1);
});

test('a missing external-request authorization is a definite pre-send failure', () => {
  const context = adapterContext();
  const transport = fakeTransport(new Error(
    'You do not have permission to call UrlFetchApp.fetch. Required permissions: ' +
    'https://www.googleapis.com/auth/script.external_request'));
  const result = context.submitSms_(config(context), messageBody(), { transport: transport.transport });

  assert.equal(result.ok, false);
  assert.equal(result.classification, 'FAILED');
  assert.equal(result.reason_code, 'TWILIO_TRANSPORT_UNAVAILABLE');
  assert.equal(result.accepted, false);
  assert.equal(transport.calls.length, 1, 'no retry');
});

test('an ambiguous transport error is UNKNOWN_REVIEW and is never retried', () => {
  const context = adapterContext();
  const transport = fakeTransport(new Error('socket hang up'));
  const result = context.submitSms_(config(context), messageBody(), { transport: transport.transport });
  assert.equal(result.classification, 'UNKNOWN_REVIEW');
  assert.equal(result.reason_code, 'TWILIO_OUTCOME_UNKNOWN');
  assert.equal(transport.calls.length, 1);
});

test('a malformed 2xx body is UNKNOWN_REVIEW, not a false acceptance', () => {
  const context = adapterContext();
  const result = context.submitSms_(config(context), messageBody(), {
    transport: fakeTransport({ status: 201, bodyText: '<html>oops</html>' }).transport,
  });
  assert.equal(result.classification, 'UNKNOWN_REVIEW');
  assert.equal(result.reason_code, 'TWILIO_RESPONSE_MALFORMED');
  assert.equal(result.accepted, false);
});

test('a 2xx response without a SID or status is UNKNOWN_REVIEW', () => {
  const context = adapterContext();
  const result = context.submitSms_(config(context), messageBody(), {
    transport: fakeTransport(jsonResponse(201, { status: 'queued' })).transport,
  });
  assert.equal(result.classification, 'UNKNOWN_REVIEW');
  assert.equal(result.reason_code, 'TWILIO_RESPONSE_INCOMPLETE');
});

test('provider error text is redacted before it reaches the result', () => {
  const context = adapterContext();
  const result = context.submitSms_(config(context), messageBody(), {
    transport: fakeTransport(jsonResponse(400, {
      code: 21211,
      message: "The 'To' number " + VIRTUAL_PHONE + ' is not a valid phone number.',
      status: 400,
    })).transport,
  });
  assert.equal(result.classification, 'FAILED');
  assert.equal(result.error_message.indexOf(VIRTUAL_PHONE), -1);
  assert.ok(result.error_message.indexOf('***0199') !== -1);
});

test('the default transport fails closed when UrlFetchApp is unavailable', () => {
  const context = adapterContext();
  // The fake runtime's UrlFetchApp throws on any access; the capability
  // check must convert that into a definite pre-send failure, not a request.
  const result = context.submitSms_(config(context), messageBody());
  assert.equal(result.classification, 'FAILED');
  assert.equal(result.reason_code, 'TWILIO_TRANSPORT_UNAVAILABLE');
  assert.equal(result.accepted, false);
});

test('the default transport rejects any URL outside the pinned Twilio endpoint', () => {
  const context = adapterContext();
  assert.equal(context.isTwilioMessagesUrl_(
    'https://api.twilio.com/2010-04-01/Accounts/' + ACCOUNT_SID + '/Messages.json'), true);
  assert.equal(context.isTwilioMessagesUrl_(
    'http://api.twilio.com/2010-04-01/Accounts/' + ACCOUNT_SID + '/Messages.json'), false);
  assert.equal(context.isTwilioMessagesUrl_(
    'https://evil.example.test/2010-04-01/Accounts/' + ACCOUNT_SID + '/Messages.json'), false);

  assert.throws(() => context.smsHttpTransport_({
    url: 'https://evil.example.test/2010-04-01/Accounts/' + ACCOUNT_SID + '/Messages.json',
    method: 'post', headers: {}, payload: '',
  }), /pinned Twilio/);
});
