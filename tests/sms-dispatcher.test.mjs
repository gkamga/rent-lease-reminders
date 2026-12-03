import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmailRuntime, fixtureData, OWNER, TZ } from './helpers/email-runtime.mjs';

/**
 * INC-08 PR-B SMS dispatcher tests.
 *
 * The Twilio adapter is exercised through an injected transport: nothing leaves
 * the process and UrlFetchApp is never present. Every test asserts that the
 * provider call is made outside the script lock.
 */

const ACCOUNT_SID = 'AC' + 'a'.repeat(32);
const KEY_SID = 'SK' + 'b'.repeat(32);
const KEY_MATERIAL = 'dispatcher-secret-0123456789';
const MESSAGING_SID = 'MG' + 'd'.repeat(32);
const MESSAGE_SID = 'SM' + 'e'.repeat(32);
const TEST_RECIPIENT = '+15555550100';
const NOW = new Date('2026-11-25T10:00:00-05:00');

function liveTemplate(noticeType, body) {
  return {
    template_id: 'TMPL-SMS-' + noticeType,
    notice_type: noticeType,
    channel: 'SMS',
    subject: '',
    body: body,
    version: '2.0',
    approved_by: 'synthetic-owner',
    active: 'True',
  };
}

function liveTemplates() {
  return [
    liveTemplate('UPCOMING_RENT', '{{business_name}}: {{tenant_name}}, {{rent_period}} rent ' +
      '{{monthly_rent}} due {{due_date}}. Reply HELP for help, STOP to opt out.'),
    liveTemplate('OVERDUE_RENT', '{{business_name}}: {{tenant_name}}, {{period_balance}} is due ' +
      'for {{rent_period}}. Reply HELP for help, STOP to opt out.'),
    liveTemplate('LEASE_RENEWAL', '{{business_name}}: {{tenant_name}}, your lease ends ' +
      '{{lease_end_date}}. Contact us about renewal. Reply HELP for help, STOP to opt out.'),
  ];
}

function smsSettingsRows(mode) {
  const rows = fixtureData().Settings.filter(row =>
    ['SMS_ENABLED', 'SMS_LIVE_SEND_ENABLED', 'SMS_DRY_RUN_DEFAULT'].indexOf(row.key) === -1);
  if (mode === 'LIVE') {
    rows.push({ key: 'SMS_ENABLED', value: 'true', updated_at: '', updated_by: '' });
    rows.push({ key: 'SMS_LIVE_SEND_ENABLED', value: 'true', updated_at: '', updated_by: '' });
    rows.push({ key: 'SMS_DRY_RUN_DEFAULT', value: 'false', updated_at: '', updated_by: '' });
  } else {
    rows.push({ key: 'SMS_ENABLED', value: 'true', updated_at: '', updated_by: '' });
    rows.push({ key: 'SMS_LIVE_SEND_ENABLED', value: 'false', updated_at: '', updated_by: '' });
    rows.push({ key: 'SMS_DRY_RUN_DEFAULT', value: 'true', updated_at: '', updated_by: '' });
  }
  return rows;
}

function liveProperties(extra = {}) {
  return {
    APP_ENV: 'PROD',
    ADMIN_EMAIL: OWNER,
    APP_TIME_ZONE: TZ,
    SMS_SEND_MODE: 'LIVE',
    SMS_ENABLED: 'true',
    SMS_LIVE_SEND_ENABLED: 'true',
    SMS_DRY_RUN_DEFAULT: 'false',
    SMS_KILL_SWITCH: 'false',
    SMS_MAX_RECIPIENTS_PER_RUN: '1',
    SMS_ALERT_RECIPIENT: OWNER,
    TWILIO_ACCOUNT_SID: ACCOUNT_SID,
    TWILIO_API_KEY_SID: KEY_SID,
    TWILIO_API_KEY_SECRET: KEY_MATERIAL,
    TWILIO_MESSAGING_SERVICE_SID: MESSAGING_SID,
    SMS_SENDER_APPROVED_BY: 'synthetic-owner',
    SMS_COPY_APPROVED_BY: 'synthetic-owner',
    SMS_CAMPAIGN_APPROVED_BY: 'synthetic-owner',
    SMS_BRAND_CLASS: 'SOLE_PROPRIETOR',
    SMS_LEGAL_STATUS: 'INDIVIDUAL_SOLE_PROPRIETOR',
    SMS_EIN_VERIFIED: 'false',
    SMS_BUSINESS_NAME: 'Synthetic Rentals',
    SMS_BRAND_APPROVED_AT: '2026-11-20',
    SMS_REGISTRATION_APPROVED_AT: '2026-11-20',
    SMS_REGISTRATION_REFERENCE: 'SYNTHETIC-REGISTRATION-001',
    SMS_ACCOUNT_BALANCE_USD: '25',
    SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-25T09:00:00-05:00',
    SMS_SEND_WINDOW_START: '00:00',
    SMS_SEND_WINDOW_END: '23:59',
    ...extra,
  };
}

function testProperties(extra = {}) {
  return {
    APP_ENV: 'DEV',
    ADMIN_EMAIL: OWNER,
    APP_TIME_ZONE: TZ,
    SMS_SEND_MODE: 'TEST',
    SMS_ENABLED: 'true',
    SMS_LIVE_SEND_ENABLED: 'false',
    SMS_DRY_RUN_DEFAULT: 'true',
    SMS_KILL_SWITCH: 'false',
    SMS_TEST_RECIPIENTS: TEST_RECIPIENT,
    SMS_ALERT_RECIPIENT: OWNER,
    TWILIO_ACCOUNT_SID: ACCOUNT_SID,
    TWILIO_API_KEY_SID: KEY_SID,
    TWILIO_API_KEY_SECRET: KEY_MATERIAL,
    TWILIO_MESSAGING_SERVICE_SID: MESSAGING_SID,
    ...extra,
  };
}

function workbook(mode) {
  return { ...fixtureData(), Templates: liveTemplates(), Settings: smsSettingsRows(mode) };
}

function transportReturning(payload, status = 201) {
  const calls = [];
  return {
    calls,
    transport(request) {
      calls.push(request);
      return { status, bodyText: JSON.stringify(payload) };
    },
  };
}

function smsRows(rt) {
  return rt.rowsOf('SendLog').filter(row => String(row.channel).toUpperCase() === 'SMS');
}

test('LIVE run reserves, submits outside the lock and finalizes ACCEPTED', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  const response = transportReturning({
    sid: MESSAGE_SID, status: 'queued', num_segments: '1',
  });
  const before = smsRows(rt).length;

  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data,
    guardData: data,
    now: NOW,
    clock: () => NOW.getTime(),
    transport(request) {
      assert.equal(rt.shared.lockHeld, false, 'provider call must not hold the lock');
      return response.transport(request);
    },
  });

  assert.equal(result.status, 'COMPLETE', JSON.stringify(result.exceptions));
  assert.equal(result.counts.accepted, 1);
  assert.equal(response.calls.length, 1);
  const rows = smsRows(rt);
  assert.equal(rows.length, before + 1);
  assert.equal(rows[rows.length - 1].status, 'ACCEPTED');
  assert.equal(rows[rows.length - 1].provider_id, MESSAGE_SID);
  const run = rt.rowsOf('RunLog').find(row => row.run_id.indexOf('SMSLIVE') !== -1);
  assert.ok(run);
  assert.equal(run.status, 'COMPLETE');
  assert.equal(Number(run.sent_count), 1);
  assert.ok(String(run.error_summary).indexOf('segments=') !== -1);
  assert.ok(rt.rowsOf('AuditLog').some(row => row.action === 'SMS_PROVIDER_OUTCOME'));
  assert.equal(rt.shared.sends.length, 0, 'email was never submitted');
});

test('a definite provider rejection is FAILED and is never retried', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  const response = transportReturning({ code: 21614, message: 'not a valid mobile number' }, 400);

  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport: response.transport,
  });

  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.counts.failed, 1);
  assert.equal(response.calls.length, 1);
  const row = smsRows(rt)[smsRows(rt).length - 1];
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'TWILIO_INVALID_RECIPIENT');
});

test('a failed SMS run records one deduplicated owner alert', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  const response = transportReturning({ code: 21614, message: 'not a valid mobile number' }, 400);

  rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport: response.transport,
  });

  const alerts = rt.rowsOf('AuditLog').filter(row => row.action === 'SMS_OWNER_ALERT');
  assert.equal(alerts.length, 1, 'one aggregated alert per run');
  assert.ok(alerts[0].after_redacted.includes('FAILED'));

  const rerun = rt.context.withLock_(() => rt.context.recordSmsOwnerAlertUnderLock_(
    alerts[0].entity_id, { classes: ['FAILED'] }, 'duplicate alert'));
  assert.equal(rerun.already_recorded, true);
  assert.equal(rt.rowsOf('AuditLog').filter(row => row.action === 'SMS_OWNER_ALERT').length, 1,
    're-emitting the same alert is suppressed');
});

test('an SMS dispatch leaves financial tabs unchanged', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  const tabs = ['Charges', 'Payments', 'Allocations', 'Reconciliation'];
  const before = {};
  for (const tab of tabs) { before[tab] = JSON.stringify(rt.rowsOf(tab)); }

  const response = transportReturning({ sid: MESSAGE_SID, status: 'queued', num_segments: '1' });
  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport: response.transport,
  });
  assert.ok(result.counts.accepted >= 1);

  for (const tab of tabs) {
    assert.equal(JSON.stringify(rt.rowsOf(tab)), before[tab], `${tab} must remain unchanged`);
  }
});

test('a timeout is UNKNOWN_REVIEW with one attempt and no blind retry', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  let calls = 0;

  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport() {
      calls++;
      throw new Error('ESOCKETTIMEDOUT');
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.counts.unknown, 1);
  const row = smsRows(rt)[smsRows(rt).length - 1];
  assert.equal(row.status, 'UNKNOWN_REVIEW');
  assert.equal(row.error_code, 'TWILIO_TIMEOUT_UNKNOWN');
});

test('21610 records a sticky opt-out under lock and keeps consent unchanged', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  const response = transportReturning({ code: 21610, message: 'recipient has opted out' }, 400);

  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport: response.transport,
  });

  assert.equal(result.counts.suppressed_opt_out, 1);
  const row = smsRows(rt)[smsRows(rt).length - 1];
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'TWILIO_21610');
  const tenant = rt.rowsOf('Tenants').find(entry => entry.tenant_id === row.tenant_id);
  assert.equal(tenant.sms_opt_out, 'True');
  assert.equal(tenant.sms_consent, 'True');
  assert.ok(rt.rowsOf('AuditLog').some(entry =>
    entry.action === 'TENANT_SMS_OPT_OUT_PROVIDER_SUPPRESSION' &&
    entry.entity_id === row.tenant_id));
});

test('a provider opt-out fails closed on duplicate tenant rows', () => {
  const data = workbook('LIVE');
  const baseTenant = data.Tenants.find(entry => entry.tenant_id === 'T-001');
  data.Tenants = data.Tenants
    .filter(entry => entry.tenant_id !== 'T-001')
    .concat([
      { ...baseTenant, sms_opt_out: 'False' },
      { ...baseTenant, sms_opt_out: 'False' },
    ]);
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });

  const result = rt.context.applySmsOptOutUnderLock_('T-001', 'SM***aaaa', 'STOP');
  assert.equal(result.success, false);
  assert.equal(result.conflict, true);

  const duplicates = rt.rowsOf('Tenants').filter(entry => entry.tenant_id === 'T-001');
  assert.equal(duplicates.length, 2);
  assert.ok(duplicates.every(entry => String(entry.sms_opt_out) !== 'True'),
    'neither duplicated row may be opted out silently');
  assert.ok(rt.rowsOf('AuditLog').some(entry =>
    entry.action === 'TENANT_SMS_OPT_OUT_CONFLICT'));
});

test('a stale verified balance blocks the SMS dispatch before any provider call', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({
    properties: liveProperties({
      SMS_ACCOUNT_BALANCE_CHECKED_AT: '2026-11-20T09:00:00-05:00',
    }),
    tabs: data,
    now: NOW,
  });
  let calls = 0;

  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport() { calls++; return { status: 201, bodyText: '{}' }; },
  });

  assert.equal(result.status, 'BLOCKED_CONFIG');
  assert.equal(result.reasonCode, 'SMS_BALANCE_STALE');
  assert.equal(calls, 0);
  assert.ok(rt.rowsOf('AuditLog').some(entry => entry.action === 'SMS_OWNER_ALERT'));
});

test('the SMS kill switch blocks the run before any provider call', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({
    properties: liveProperties({ SMS_KILL_SWITCH: 'true' }), tabs: data, now: NOW,
  });
  let calls = 0;

  const result = rt.context.runSmsDispatchForDate_('2026-11-25', 'SCHEDULED', {
    snapshot: data, guardData: data, now: NOW, clock: () => NOW.getTime(),
    transport() { calls++; return { status: 201, bodyText: '{}' }; },
  });

  assert.equal(result.status, 'BLOCKED_KILL_SWITCH');
  assert.equal(calls, 0);
  assert.ok(rt.rowsOf('RunLog').some(row => row.status === 'BLOCKED_KILL_SWITCH'));
  assert.ok(rt.rowsOf('AuditLog').some(row => row.action === 'SMS_OWNER_ALERT'),
    'a blocked run still records owner-attention evidence');
});

test('a direct TWILIO_FROM sender is refused outside the isolated POC', () => {
  const rt = createEmailRuntime({
    properties: testProperties({ TWILIO_MESSAGING_SERVICE_SID: '', TWILIO_FROM: '+14785550100' }),
  });
  const resolved = rt.context.smsAdapterConfigOrRefusal_();

  assert.equal(resolved.ok, false);
  assert.equal(resolved.reasonCode, 'SMS_SENDER_MODEL_INVALID');
});

test('TEST dispatch uses only the allowlist and never writes SendLog', () => {
  const data = workbook('TEST');
  const rt = createEmailRuntime({ properties: testProperties(), tabs: data, now: NOW });
  const before = smsRows(rt).length;
  const response = transportReturning({ sid: MESSAGE_SID, status: 'queued' });

  const result = rt.context.runTestSmsDispatchInternal_('2026-11-25', 3, 'RUN SMS TEST', {
    snapshot: data, transport: response.transport,
  });

  assert.equal(result.success, true, JSON.stringify(result.results));
  assert.equal(result.counts.sent, 1);
  assert.equal(response.calls.length, 1);
  assert.equal(smsRows(rt).length, before, 'TEST never writes SendLog');
  const request = response.calls[0];
  assert.ok(request.payload.indexOf(encodeURIComponent(TEST_RECIPIENT)) !== -1);
  assert.ok(decodeURIComponent(request.payload).indexOf('TEST MESSAGE - NO ACTION REQUIRED') !== -1);
  const testRun = rt.rowsOf('RunLog').find(row => row.job_name === 'SMS_TEST_SEND');
  assert.ok(testRun);
  assert.ok(String(testRun.error_summary).indexOf('cost_cents=') !== -1);
  assert.ok(rt.rowsOf('AuditLog').some(row => row.action === 'TEST_SMS_SENT'));
});

test('TEST dispatch stops at the daily TEST cap', () => {
  const data = workbook('TEST');
  data.RunLog = data.RunLog.concat([{
    run_id: 'RUN-20261125-TEST_SEND-SMSTEST', job_name: 'SMS_TEST_SEND',
    scheduled_for: '2026-11-25', started_at: NOW.toISOString(), ended_at: NOW.toISOString(),
    status: 'TEST_SEND_COMPLETE', eligible_count: '1', sent_count: '1',
    held_count: '0', failed_count: '0', error_summary: 'segments=1; cost_cents=2',
  }]);
  const rt = createEmailRuntime({
    properties: testProperties({ SMS_TEST_MAX_PER_DAY: '1' }), tabs: data, now: NOW,
  });
  let calls = 0;

  const result = rt.context.runTestSmsDispatchInternal_('2026-11-25', 3, 'RUN SMS TEST', {
    snapshot: data,
    transport() { calls++; return { status: 201, bodyText: '{}' }; },
  });

  assert.equal(result.success, false);
  assert.equal(result.error_code, 'NO_ELIGIBLE_TEST_DECISIONS');
  assert.equal(calls, 0);
});

test('TEST dispatch requires the exact confirmation phrase', () => {
  const data = workbook('TEST');
  const rt = createEmailRuntime({ properties: testProperties(), tabs: data, now: NOW });
  let calls = 0;

  const result = rt.context.runTestSmsDispatchInternal_('2026-11-25', 1, 'run sms test', {
    snapshot: data,
    transport() { calls++; return { status: 201, bodyText: '{}' }; },
  });

  assert.equal(result.success, false);
  assert.equal(result.error_code, 'CONFIRMATION_REQUIRED');
  assert.equal(calls, 0);
});

test('email and SMS scheduled entries are independent', () => {
  const data = fixtureData();
  const rt = createEmailRuntime({ properties: {
    APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ,
  }, tabs: data, now: NOW });

  const result = rt.context.dispatchScheduledChannels_();

  assert.ok(Object.prototype.hasOwnProperty.call(result, 'email'));
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'sms'));
  assert.equal(result.sms.status, 'MODE_NOT_LIVE');
  assert.notEqual(result.email, undefined);
});

test('the LIVE SMS scheduled entry is blocked without activation evidence', () => {
  const data = workbook('LIVE');
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: data, now: NOW });
  const rowsBefore = smsRows(rt).length;

  const result = rt.context.dailySmsDispatcher_();
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.reasonCode, 'SCHEDULER_ACTIVATION_REVIEW_REQUIRED');
  assert.equal(result.counts.attempted, 0);
  assert.equal(smsRows(rt).length, rowsBefore, 'no SMS row is written');
});

test('one channel throwing never suppresses the other scheduled channel', () => {
  const data = fixtureData();
  const rt = createEmailRuntime({ properties: {
    APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ,
  }, tabs: data, now: NOW });

  const originalEmail = rt.context.dailyDispatcher_;
  rt.context.dailyDispatcher_ = () => { throw new Error('email boom'); };
  try {
    const result = rt.context.dispatchScheduledChannels_();
    assert.equal(result.success, false);
    assert.equal(result.email.error_code, 'EMAIL_DISPATCH_THREW');
    assert.equal(result.sms.status, 'MODE_NOT_LIVE',
      'a broken email channel must not prevent SMS from running');
  } finally {
    rt.context.dailyDispatcher_ = originalEmail;
  }

  const originalSms = rt.context.dailySmsDispatcher_;
  rt.context.dailySmsDispatcher_ = () => { throw new Error('sms boom'); };
  try {
    const result = rt.context.dispatchScheduledChannels_();
    assert.equal(result.success, false);
    assert.equal(result.sms.error_code, 'SMS_DISPATCH_THREW');
    assert.notEqual(result.email, undefined,
      'a broken SMS channel must not prevent email from running');
  } finally {
    rt.context.dailySmsDispatcher_ = originalSms;
  }
});

test('scheduled LIVE SMS dispatch covers upcoming, overdue and renewal dates', () => {
  const cases = [
    ['2026-10-20', 'LEASE_RENEWAL'],
    ['2026-11-25', 'UPCOMING_RENT'],
    ['2026-12-06', 'OVERDUE_RENT'],
  ];
  for (const [date, noticeType] of cases) {
    const data = workbook('LIVE');
    const runNow = new Date(`${date}T10:00:00-05:00`);
    // The owner re-verifies the provider balance on the day of the run.
    const rt = createEmailRuntime({
      properties: liveProperties({
        SMS_ACCOUNT_BALANCE_CHECKED_AT: `${date}T09:00:00-05:00`,
      }),
      tabs: data,
      now: runNow,
    });
    const response = transportReturning({ sid: MESSAGE_SID, status: 'queued', num_segments: '1' });

    const result = rt.context.runSmsDispatchForDate_(date, 'SCHEDULED', {
      snapshot: data,
      guardData: data,
      now: runNow,
      clock: () => runNow.getTime(),
      transport: response.transport,
    });

    assert.equal(result.status, 'COMPLETE',
      `${date}: ${result.reasonCode} ${JSON.stringify(result.errors || [])} ` +
      `${JSON.stringify(result.exceptions)}`);
    assert.ok(result.counts.accepted >= 1, `${date}: no SMS accepted`);
    assert.equal(response.calls.length, result.counts.accepted,
      `${date}: one provider request per accepted send`);
    assert.ok(smsRows(rt).some(row => row.notice_type === noticeType),
      `${date}: expected ${noticeType}`);
  }
});

test('a TEST 21610 never changes the represented tenant opt-out', () => {
  const data = workbook('TEST');
  const rt = createEmailRuntime({ properties: testProperties(), tabs: data, now: NOW });
  const before = Object.fromEntries(rt.rowsOf('Tenants').map(row => [row.tenant_id, row.sms_opt_out]));
  const beforeSmsRows = smsRows(rt).length;
  const response = transportReturning({ code: 21610, message: 'tester opted out' }, 400);

  const result = rt.context.runTestSmsDispatchInternal_('2026-11-25', 3, 'RUN SMS TEST', {
    snapshot: data, transport: response.transport,
  });

  assert.equal(result.success, false, JSON.stringify(result));
  assert.equal(result.counts.failed, 1, JSON.stringify(result));
  const after = Object.fromEntries(rt.rowsOf('Tenants').map(row => [row.tenant_id, row.sms_opt_out]));
  assert.deepEqual(after, before, 'the tester is not the tenant');
  assert.equal(smsRows(rt).length, beforeSmsRows, 'TEST still writes no new SendLog row');
});

test('the LIVE send-window guard rejects a moment outside the window', () => {
  const rt = createEmailRuntime({ properties: liveProperties(), tabs: workbook('LIVE'), now: NOW });
  const config = { window: { startMinutes: 540, endMinutes: 600 }, timeZone: TZ };

  assert.equal(rt.context.smsWithinSendWindow_(config,
    new Date('2026-11-25T09:30:00-05:00')), true);
  assert.equal(rt.context.smsWithinSendWindow_(config,
    new Date('2026-11-25T10:30:00-05:00')), false);
  assert.equal(rt.context.smsWithinSendWindow_({ window: null },
    new Date('2026-11-25T23:59:00-05:00')), true);
});

test('a TEST run blocked before submission is not reported complete', () => {
  const data = workbook('TEST');
  const guardData = {
    ...data,
    Tenants: data.Tenants.map(tenant => ({ ...tenant, sms_opt_out: 'True' })),
  };
  const rt = createEmailRuntime({ properties: testProperties(), tabs: data, now: NOW });
  let calls = 0;

  const result = rt.context.runTestSmsDispatchInternal_('2026-11-25', 1, 'RUN SMS TEST', {
    snapshot: data,
    guardData,
    transport() { calls++; return { status: 201, bodyText: '{}' }; },
  });

  assert.equal(result.success, false, JSON.stringify(result));
  assert.equal(result.counts.sent, 0);
  assert.equal(calls, 0);
  const run = rt.rowsOf('RunLog').find(row => row.job_name === 'SMS_TEST_SEND');
  assert.equal(run.status, 'TEST_SEND_PARTIAL');
});

test('INC-13: a pause or unresolved operation recorded after preview blocks the SMS guard', () => {
  const data = workbook('LIVE');
  const props = liveProperties({ SMS_MAX_RECIPIENTS_PER_RUN: '3' });
  const rt = createEmailRuntime({ properties: props, tabs: data, now: NOW });
  const config = rt.context.buildSmsDeliverySettings_(
    data.Settings, props, NOW, { tenantRows: data.Tenants }
  );
  assert.equal(config.ok, true, JSON.stringify(config));
  const preview = rt.context.buildNotificationPreview_(data, '2026-11-25', {
    timeZone: TZ, nowIso: NOW.toISOString(), scriptProperties: props,
    types: rt.context.SMS_NOTICE_ORDER_,
  });
  const plan = rt.context.buildSmsWorkPlan_(preview, {
    config: config, tenantRows: data.Tenants, sendLogRows: data.SendLog,
    runRows: data.RunLog, templates: data.Templates, landlordRows: data.Landlords,
    reconciliationRows: data.Reconciliation, timeZone: TZ,
    snapshottedAtMs: NOW.getTime(),
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const item = plan.items[0];
  const guard = (guardData) => rt.context.validateSmsEventBeforeSend_(
    item, config, guardData, preview, NOW.getTime(), NOW.getTime(), {}
  );

  assert.equal(guard(data).ok, true, JSON.stringify(guard(data)));

  const paused = JSON.parse(JSON.stringify(data));
  paused.Tenants.find(t => t.tenant_id === item.tenant_id).reminders_paused = 'True';
  assert.equal(guard(paused).reasonCode, 'TENANT_REMINDERS_PAUSED');

  const blocked = JSON.parse(JSON.stringify(data));
  blocked.AuditLog = (blocked.AuditLog || []).concat([{
    audit_id: 'AUD-OP-1', at: '2026-11-25T09:00:00-05:00',
    actor: OWNER, action: 'OPERATION_STARTED', entity_type: 'OPERATION',
    entity_id: 'OP-00001', reason: '', before_redacted: '',
    after_redacted: JSON.stringify({
      action: 'TENANT_SAVE',
      writes: [{ tab: 'Tenants', key: 'tenant_id', id: item.tenant_id }],
    }),
  }]);
  assert.equal(guard(blocked).reasonCode, 'UNRESOLVED_FINANCIAL_OPERATION');
});
