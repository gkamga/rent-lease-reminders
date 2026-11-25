import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmailRuntime, fixtureData, OWNER, TZ } from './helpers/email-runtime.mjs';

/**
 * INC-08 PR-C SMS status tracking tests.
 *
 * The provider is a fake transport. No UrlFetchApp exists in the runtime and
 * every poll asserts the request is made outside the script lock.
 */

const ACCOUNT_SID = 'AC' + 'a'.repeat(32);
const KEY_SID = 'SK' + 'b'.repeat(32);
const KEY_MATERIAL = 'status-secret-0123456789abcdef';
const MESSAGING_SID = 'MG' + 'd'.repeat(32);
const MESSAGE_SID = 'SM' + 'e'.repeat(32);
const NOW_MS = new Date('2026-11-25T10:00:00-05:00').getTime();
const ATTEMPTED = '2026-11-25T09:00:00-05:00';

const SEND_WINDOW = { start: '08:00', end: '18:00' };

function smsSettingsRows(mode = 'LIVE') {
  const flags = mode === 'DISABLED'
    ? { SMS_ENABLED: 'false', SMS_LIVE_SEND_ENABLED: 'false', SMS_DRY_RUN_DEFAULT: 'true' }
    : mode === 'TEST'
      ? { SMS_ENABLED: 'true', SMS_LIVE_SEND_ENABLED: 'false', SMS_DRY_RUN_DEFAULT: 'true' }
      : { SMS_ENABLED: 'true', SMS_LIVE_SEND_ENABLED: 'true', SMS_DRY_RUN_DEFAULT: 'false' };
  return [
    { key: 'timezone', value: TZ, updated_at: '', updated_by: '' },
    { key: 'FEE_AUTO_POST_ENABLED', value: 'false', updated_at: '', updated_by: '' },
    { key: 'REQUIRE_RECONCILIATION_READY', value: 'true', updated_at: '', updated_by: '' },
    { key: 'OVERDUE_FEE_ONLY_ENABLED', value: 'false', updated_at: '', updated_by: '' },
    ...Object.keys(flags).map(key => ({
      key, value: flags[key], updated_at: '', updated_by: '',
    })),
  ];
}

/** A complete, valid LIVE SMS configuration: the poll must apply the same
 * matrix as dispatch, including approvals, brand class and the send window. */
function properties(extra = {}) {
  return {
    APP_ENV: 'PROD',
    ADMIN_EMAIL: OWNER,
    APP_TIME_ZONE: TZ,
    SMS_SEND_MODE: 'LIVE',
    SMS_ENABLED: 'true',
    SMS_LIVE_SEND_ENABLED: 'true',
    SMS_DRY_RUN_DEFAULT: 'false',
    SMS_KILL_SWITCH: 'false',
    SMS_SENDER_APPROVED_BY: 'synthetic-owner',
    SMS_COPY_APPROVED_BY: 'synthetic-owner',
    SMS_CAMPAIGN_APPROVED_BY: 'synthetic-owner',
    SMS_BUSINESS_NAME: 'Synthetic Rent Manager',
    SMS_BRAND_APPROVED_AT: '2026-01-01',
    SMS_REGISTRATION_APPROVED_AT: '2026-01-01',
    SMS_REGISTRATION_REFERENCE: 'SYNTHETIC-REGISTRATION-001',
    SMS_ACCOUNT_BALANCE_USD: '25',
    SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-25T09:00:00-05:00',
    SMS_BRAND_CLASS: 'SOLE_PROPRIETOR',
    SMS_LEGAL_STATUS: 'INDIVIDUAL_SOLE_PROPRIETOR',
    SMS_EIN_VERIFIED: 'false',
    SMS_SEND_WINDOW_START: SEND_WINDOW.start,
    SMS_SEND_WINDOW_END: SEND_WINDOW.end,
    TWILIO_ACCOUNT_SID: ACCOUNT_SID,
    TWILIO_API_KEY_SID: KEY_SID,
    TWILIO_API_KEY_SECRET: KEY_MATERIAL,
    TWILIO_MESSAGING_SERVICE_SID: MESSAGING_SID,
    SMS_STATUS_SYNC_MAX: '100',
    SMS_STATUS_SYNC_DAYS: '7',
    ...extra,
  };
}

function sendLogRow(overrides = {}) {
  return {
    event_key: 'UPCOMING_RENT|T-001|2026-12|SMS',
    run_id: 'RUN-20261125-UPCOMING-SMS',
    notice_type: 'UPCOMING_RENT',
    tenant_id: 'T-001',
    lease_id: 'L-001',
    rent_period: '2026-12',
    channel: 'SMS',
    recipient_masked: '***0101',
    amount_snapshot_cents: '150000',
    template_version: '2.0',
    status: 'ACCEPTED',
    provider_id: MESSAGE_SID,
    error_code: '',
    attempted_at: ATTEMPTED,
    updated_at: ATTEMPTED,
    ...overrides,
  };
}

function workbook(sendRows = [sendLogRow()], mode = 'LIVE') {
  return { ...fixtureData(), Settings: smsSettingsRows(mode), SendLog: sendRows };
}

function runtime(extraProperties = {}, sendRows) {
  const props = properties(extraProperties);
  const data = workbook(sendRows, props.SMS_SEND_MODE);
  const rt = createEmailRuntime({
    properties: props, tabs: data, now: NOW_MS,
  });
  return { rt, data };
}

function response(payload, status = 200) {
  return { status, bodyText: JSON.stringify(payload) };
}

function pollTransport(builder) {
  const calls = [];
  return {
    calls,
    transport(request) {
      calls.push(request);
      return builder(request);
    },
  };
}

// ---- Response classification ---------------------------------------------

test('provider status resources map to application delivery states', () => {
  const { rt } = runtime();
  const delivered = rt.context.classifySmsStatusResponse_(200,
    JSON.stringify({ status: 'delivered', num_segments: '1' }));
  assert.equal(delivered.ok, true);
  assert.equal(delivered.application_status, 'DELIVERED');

  const pending = rt.context.classifySmsStatusResponse_(200, JSON.stringify({ status: 'queued' }));
  assert.equal(pending.application_status, 'ACCEPTED');

  const failed = rt.context.classifySmsStatusResponse_(200,
    JSON.stringify({ status: 'failed', error_code: '30003' }));
  assert.equal(failed.application_status, 'UNDELIVERED');
  assert.equal(failed.reason_code, 'TWILIO_DELIVERY_FAILURE');
});

test('a 21610 status resource is a confirmed opt-out', () => {
  const { rt } = runtime();
  const classified = rt.context.classifySmsStatusResponse_(200,
    JSON.stringify({ status: 'undelivered', error_code: '21610' }));

  assert.equal(classified.ok, true);
  assert.equal(classified.suppression, true);
  assert.equal(classified.application_status, 'UNDELIVERED');
  assert.equal(classified.reason_code, 'TWILIO_21610');
});

test('non-200 status responses are bounded failures without a transition', () => {
  const { rt } = runtime();
  assert.equal(rt.context.classifySmsStatusResponse_(404, '{}').reason_code,
    'TWILIO_STATUS_NOT_FOUND');
  assert.equal(rt.context.classifySmsStatusResponse_(401, '{}').reason_code,
    'TWILIO_AUTH_FAILED');
  assert.equal(rt.context.classifySmsStatusResponse_(503, '{}').reason_code,
    'TWILIO_PROVIDER_ERROR');
  const malformed = rt.context.classifySmsStatusResponse_(200, 'not-json');
  assert.equal(malformed.ok, false);
  assert.equal(malformed.reason_code, 'TWILIO_STATUS_INCOMPLETE');
});

// ---- Locked transitions ---------------------------------------------------

test('ACCEPTED becomes DELIVERED with an audit row and is never reopened', () => {
  const { rt } = runtime();
  const classified = rt.context.classifySmsStatusResponse_(200,
    JSON.stringify({ status: 'delivered' }));

  const first = rt.context.applySmsProviderStatusUnderLock_(sendLogRow().event_key, classified);
  assert.equal(first.updated, true);
  assert.equal(rt.rowsOf('SendLog')[0].status, 'DELIVERED');
  assert.ok(rt.rowsOf('AuditLog').some(row => row.action === 'SMS_DELIVERY_STATUS_UPDATED'));

  const second = rt.context.applySmsProviderStatusUnderLock_(sendLogRow().event_key, classified);
  assert.equal(second.updated, false);
  assert.equal(second.reasonCode, 'NOT_ACCEPTED');
});

// ---- Polling --------------------------------------------------------------

test('a poll transitions one event outside the lock and does not retry', () => {
  const { rt } = runtime();
  const fake = pollTransport(() => response({ status: 'delivered' }));
  const result = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport(request) {
      assert.equal(rt.shared.lockHeld, false, 'status request must not hold the lock');
      return fake.transport(request);
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.checked, 1);
  assert.equal(result.updated, 1);
  assert.equal(fake.calls.length, 1);
  assert.ok(fake.calls[0].url.endsWith('/Messages/' + MESSAGE_SID + '.json'));
  assert.equal(rt.rowsOf('SendLog')[0].status, 'DELIVERED');
});

test('a confirmed status opt-out is sticky, locked and audited', () => {
  const { rt } = runtime();
  const result = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport: () => response({ status: 'undelivered', error_code: '21610' }),
  });

  assert.equal(result.suppressed, 1);
  const row = rt.rowsOf('SendLog')[0];
  assert.equal(row.status, 'UNDELIVERED');
  assert.equal(row.error_code, 'TWILIO_21610');
  const tenant = rt.rowsOf('Tenants').find(entry => entry.tenant_id === row.tenant_id);
  assert.equal(tenant.sms_opt_out, 'True');
  assert.equal(tenant.sms_consent, 'True');
  assert.ok(rt.rowsOf('AuditLog').some(entry =>
    entry.action === 'TENANT_SMS_OPT_OUT_PROVIDER_SUPPRESSION'));
});

test('a confirmed opt-out fails closed on duplicate tenant rows', () => {
  const props = properties();
  const data = workbook();
  const baseTenant = data.Tenants.find(entry => entry.tenant_id === 'T-001');
  data.Tenants = data.Tenants
    .filter(entry => entry.tenant_id !== 'T-001')
    .concat([
      { ...baseTenant, sms_opt_out: 'False' },
      { ...baseTenant, sms_opt_out: 'False' },
    ]);
  const rt = createEmailRuntime({ properties: props, tabs: data, now: NOW_MS });

  const result = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport: () => response({ status: 'undelivered', error_code: '21610' }),
  });
  assert.equal(result.updated, 1);

  const duplicates = rt.rowsOf('Tenants').filter(entry => entry.tenant_id === 'T-001');
  assert.equal(duplicates.length, 2);
  assert.ok(duplicates.every(entry => String(entry.sms_opt_out) !== 'True'),
    'an ambiguous tenant must not have one row silently opted out');
  assert.ok(rt.rowsOf('AuditLog').some(entry =>
    entry.action === 'TENANT_SMS_OPT_OUT_CONFLICT'),
  'the conflict is recorded for owner review');
});

test('status sync still runs when the verified balance is stale', () => {
  const props = properties({
    SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-20T09:00:00-05:00',
  });
  const rt = createEmailRuntime({ properties: props, tabs: workbook(), now: NOW_MS });

  const result = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport: () => response({ status: 'delivered' }),
  });
  assert.equal(result.success, true);
  assert.equal(result.updated, 1,
    'a read-only status poll must not be blocked by a send-path balance gate');
});

test('only ACCEPTED SMS rows with a SID inside the day window are polled', () => {
  const rows = [
    sendLogRow(),
    sendLogRow({ event_key: 'UPCOMING_RENT|T-002|2026-12|SMS', status: 'DELIVERED' }),
    sendLogRow({ event_key: 'UPCOMING_RENT|T-003|2026-12|EMAIL', channel: 'EMAIL' }),
    sendLogRow({ event_key: 'UPCOMING_RENT|T-004|2026-12|SMS', attempted_at: '2026-10-01T09:00:00-04:00' }),
    sendLogRow({ event_key: 'UPCOMING_RENT|T-005|2026-12|SMS', provider_id: '' }),
  ];
  const { rt } = runtime({ SMS_STATUS_SYNC_DAYS: '7' }, rows);
  const calls = [];
  const result = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport(request) { calls.push(request); return response({ status: 'delivered' }); },
  });

  assert.equal(result.checked, 1);
  assert.equal(calls.length, 1);
});

test('the requested poll size is clamped to the configured maximum', () => {
  const rows = [
    sendLogRow(),
    sendLogRow({ event_key: 'UPCOMING_RENT|T-002|2026-12|SMS',
      provider_id: 'SM' + 'f'.repeat(32) }),
  ];
  const { rt } = runtime({ SMS_STATUS_SYNC_MAX: '1' }, rows);
  const calls = [];
  const result = rt.context.pollSmsDeliveryStatusInternal_(100, {
    nowMs: NOW_MS,
    transport(request) { calls.push(request); return response({ status: 'delivered' }); },
  });

  assert.equal(result.checked, 1);
  assert.equal(result.bounds.max, 1);
  assert.equal(calls.length, 1);
});

test('a thrown or 5xx status request changes nothing and is not retried', () => {
  const { rt } = runtime();
  const calls = [];
  const thrown = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport() { calls.push('thrown'); throw new Error('timeout'); },
  });
  assert.equal(calls.length, 1);
  assert.equal(thrown.updated, 0);
  assert.equal(rt.rowsOf('SendLog')[0].status, 'ACCEPTED');

  const calls2 = [];
  const failed = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport() { calls2.push('5xx'); return response({ message: 'unavailable' }, 503); },
  });
  assert.equal(calls2.length, 1);
  assert.equal(failed.updated, 0);
  assert.equal(rt.rowsOf('SendLog')[0].status, 'ACCEPTED');
});

// ---- Dashboard data -------------------------------------------------------

test('delivery status is redacted and reports counts, runs and exceptions', () => {
  const rows = [
    sendLogRow(),
    sendLogRow({ event_key: 'UPCOMING_RENT|T-002|2026-12|SMS', status: 'FAILED',
      error_code: 'TWILIO_INVALID_RECIPIENT' }),
  ];
  const { rt } = runtime({}, rows);
  const status = rt.context.getSmsDeliveryStatus_('2026-11-25');

  assert.equal(status.success, true);
  assert.equal(status.scheduler_installed, false);
  assert.equal(status.rows.length, 2);
  assert.equal(status.rows[0].provider_id, 'SM***eeee');
  assert.ok(!JSON.stringify(status).includes('+1478'));
  assert.equal(status.counts.ACCEPTED, 1);
  assert.equal(status.counts.FAILED, 1);
  assert.equal(status.exceptions.length, 1);
  assert.equal(status.exceptions[0].status, 'FAILED');
  assert.equal(status.status_sync.ok, true);
});

test('the status request is a pinned GET with no request body', () => {
  const { rt } = runtime();
  const resolved = rt.context.readSmsProviderConfig_(rt.properties);
  assert.equal(resolved.ok, true);

  const built = rt.context.buildSmsStatusRequest_(resolved.config, MESSAGE_SID);
  assert.equal(built.ok, true, built.errors.join('; '));
  assert.equal(built.request.method, 'get');
  assert.equal(built.request.payload, undefined);
  assert.ok(built.request.url.endsWith('/Messages/' + MESSAGE_SID + '.json'));
  assert.equal(built.request.headers.Authorization.indexOf('Basic ') === 0, true);

  const invalid = rt.context.buildSmsStatusRequest_(resolved.config, 'not-a-sid');
  assert.equal(invalid.ok, false);
});

// ---- Refusal matrix (no request, no mutation) -----------------------------

/** Poll after asserting a fail-closed refusal wrote nothing. */
function pollRefused(rt, transport) {
  const beforeSend = JSON.stringify(rt.rowsOf('SendLog'));
  const beforeTenants = JSON.stringify(rt.rowsOf('Tenants'));
  const beforeAudit = rt.rowsOf('AuditLog').length;
  const beforeWrites = rt.shared.writes;
  const result = rt.context.pollSmsDeliveryStatusInternal_(10, { nowMs: NOW_MS, transport });

  assert.equal(result.success, false);
  assert.equal(result.checked, 0);
  assert.equal(result.updated, 0);
  assert.equal(result.suppressed, 0);
  assert.equal(JSON.stringify(rt.rowsOf('SendLog')), beforeSend,
    'a refused poll must not mutate SendLog');
  assert.equal(JSON.stringify(rt.rowsOf('Tenants')), beforeTenants,
    'a refused poll must not mutate consent');
  assert.equal(rt.rowsOf('AuditLog').length, beforeAudit,
    'a refused poll must not append audit evidence');
  assert.equal(rt.shared.writes, beforeWrites, 'a refused poll must not write');
  return result;
}

test('polling refuses a disabled mode or an unsafe kill switch without a request', () => {
  let calls = 0;
  const transport = () => { calls++; return response({ status: 'delivered' }); };

  const disabled = runtime({
    SMS_SEND_MODE: 'DISABLED', SMS_ENABLED: 'false',
    SMS_LIVE_SEND_ENABLED: 'false', SMS_DRY_RUN_DEFAULT: 'true',
  });
  assert.equal(pollRefused(disabled.rt, transport).error_code, 'SMS_MODE_DISABLED');

  const killed = runtime({ SMS_KILL_SWITCH: 'true' });
  assert.equal(pollRefused(killed.rt, transport).error_code, 'BLOCKED_KILL_SWITCH');

  const invalid = runtime({ SMS_KILL_SWITCH: 'maybe' });
  assert.equal(pollRefused(invalid.rt, transport).error_code, 'SMS_CONFIG_INVALID');
  assert.equal(calls, 0);
});

test('polling refuses an invalid environment/mode pairing without a request', () => {
  let calls = 0;
  const transport = () => { calls++; return response({ status: 'delivered' }); };

  const devLive = runtime({ APP_ENV: 'DEV' });
  assert.equal(pollRefused(devLive.rt, transport).error_code, 'SMS_MODE_NOT_PERMITTED');

  const prodTest = runtime({ SMS_SEND_MODE: 'TEST' });
  assert.equal(pollRefused(prodTest.rt, transport).error_code, 'SMS_MODE_NOT_PERMITTED');
  assert.equal(calls, 0);
});

test('polling refuses contradictory flags, missing approvals and an outside window', () => {
  let calls = 0;
  const transport = () => { calls++; return response({ status: 'delivered' }); };

  const conflict = runtime({ SMS_DRY_RUN_DEFAULT: 'true' });
  assert.equal(pollRefused(conflict.rt, transport).error_code, 'SMS_CONFIG_CONFLICT');

  const noApproval = runtime({ SMS_SENDER_APPROVED_BY: '' });
  assert.equal(pollRefused(noApproval.rt, transport).error_code, 'SMS_CONFIG_INVALID');

  const outside = runtime({ SMS_SEND_WINDOW_START: '12:00', SMS_SEND_WINDOW_END: '13:00' });
  assert.equal(pollRefused(outside.rt, transport).error_code, 'SMS_OUTSIDE_SEND_WINDOW');
  assert.equal(calls, 0);
});

test('delivery health reports the actual scheduler installation state', () => {
  const { rt } = runtime();
  assert.equal(rt.context.getSmsDeliveryStatus_('2026-11-25').scheduler_installed, false,
    'no ScriptApp in this runtime means not installed');

  rt.context.ScriptApp = {
    EventType: { CLOCK: 'CLOCK' },
    getProjectTriggers: () => [{
      getHandlerFunction: () => 'dispatchScheduledChannels_',
      getEventType: () => 'CLOCK',
    }],
  };
  const installed = rt.context.getSmsDeliveryStatus_('2026-11-25');
  assert.equal(installed.scheduler_installed, true);
  assert.equal(installed.scheduler_handler, 'dispatchScheduledChannels_');

  rt.context.ScriptApp = {
    EventType: { CLOCK: 'CLOCK' },
    getProjectTriggers: () => { throw new Error('inspection unavailable'); },
  };
  assert.equal(rt.context.getSmsDeliveryStatus_('2026-11-25').scheduler_installed, false,
    'an unreadable trigger list fails closed as not installed');
});

test('SMS status audit evidence masks the provider SID but SendLog keeps it', () => {
  const { rt } = runtime();
  const result = rt.context.pollSmsDeliveryStatusInternal_(10, {
    nowMs: NOW_MS,
    transport: () => response({ status: 'delivered' }),
  });
  assert.equal(result.updated, 1);

  // The operational SendLog row retains the full SID for provider correlation.
  assert.equal(rt.rowsOf('SendLog')[0].provider_id, MESSAGE_SID);

  const audit = rt.rowsOf('AuditLog')
    .find(row => row.action === 'SMS_DELIVERY_STATUS_UPDATED');
  assert.ok(audit, 'the status change is audited');
  const evidence = `${audit.before_redacted}\n${audit.after_redacted}`;
  assert.equal(evidence.includes(MESSAGE_SID), false,
    'audit evidence must not carry the full provider SID');
  assert.ok(evidence.includes('SM***eeee'),
    'audit evidence carries the masked provider SID');
});
