import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEmailRuntime, fixtureData, emailSettingsRows, testProperties,
  plain, TZ,
} from './helpers/email-runtime.mjs';

/**
 * INC-07 owner RPCs: TEST sends, representative dispatch, status/preview,
 * retry and unknown resolution. Every provider call is the in-process double.
 */

function testData() {
  const data = JSON.parse(JSON.stringify(fixtureData()));
  data.Settings = emailSettingsRows('TEST');
  return data;
}

function env(options = {}) {
  return createEmailRuntime({
    properties: testProperties(options.properties || {}),
    tabs: options.tabs || testData(),
    quota: options.quota === undefined ? 100 : options.quota,
  });
}

function sendLogCount(runtime) { return runtime.rowsOf('SendLog').length; }

test('TEST sends require the exact confirmation phrase and add no SendLog row', () => {
  const runtime = env();
  const before = sendLogCount(runtime);
  const refused = runtime.context.sendTestEmail('OVERDUE_RENT', 'send test email');
  assert.equal(refused.success, false);
  assert.equal(refused.error_code, 'CONFIRMATION_REQUIRED');
  assert.equal(runtime.shared.sends.length, 0);

  const result = runtime.context.sendTestEmail('OVERDUE_RENT', 'SEND TEST EMAIL');
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.outcome, 'ACCEPTED_BY_GOOGLE');
  assert.equal(runtime.shared.sends.length, 1);
  assert.equal(runtime.shared.sends[0].to, 'tester@example.test');
  assert.ok(String(runtime.shared.sends[0].subject).startsWith('[TEST] '));
  assert.ok(String(runtime.shared.sends[0].body).startsWith('TEST MESSAGE — NO ACTION REQUIRED'));
  assert.equal(sendLogCount(runtime), before, 'TEST never writes SendLog');
  assert.ok(runtime.rowsOf('AuditLog').some(row => row.action === 'TEST_EMAIL_SENT'));
  const run = runtime.rowsOf('RunLog').find(row => row.job_name === 'TEST_SEND');
  assert.equal(run.status, 'TEST_SEND_COMPLETE');
  assert.equal(String(run.sent_count), '1');
  assert.equal(JSON.stringify(runtime.rowsOf('AuditLog')).includes('tester@example.test'), false,
    'the raw tester address is never evidence');
});

test('TEST sends enforce the daily cap and the notice-type allowlist', () => {
  const runtime = env();
  const today = runtime.context.localDateString_(new Date(), TZ);
  const seeded = runtime.rowsOf('RunLog');
  for (let i = 0; i < 5; i++) {
    seeded.push({
      run_id: `RUN-OLD-TEST-${i}`, job_name: 'TEST_SEND', scheduled_for: today,
      started_at: '', ended_at: '', status: 'TEST_SEND_COMPLETE',
      eligible_count: 1, sent_count: 1, held_count: 0, failed_count: 0, error_summary: '',
    });
  }
  runtime.setTabRows('RunLog', seeded);
  const capped = runtime.context.sendTestEmail('OVERDUE_RENT', 'SEND TEST EMAIL');
  assert.equal(capped.success, false);
  assert.equal(capped.error_code, 'EMAIL_TEST_LIMIT_REACHED');

  const invalid = runtime.context.sendTestEmail('NOT_A_TYPE', 'SEND TEST EMAIL');
  assert.equal(invalid.success, false);
  assert.equal(invalid.error_code, 'INVALID_NOTICE_TYPE');
});

test('a TEST recipient that overlaps a tenant contact is refused everywhere', () => {
  const runtime = env({ properties: { EMAIL_TEST_RECIPIENTS: 'tenant001@rent-fixture.test' } });
  const status = runtime.context.getEmailDeliveryStatus();
  assert.equal(status.configuration_ok, false);
  assert.equal(status.configuration_reason, 'EMAIL_TEST_RECIPIENT_IS_TENANT');
  const result = runtime.context.sendTestEmail('OVERDUE_RENT', 'SEND TEST EMAIL');
  assert.equal(result.success, false);
  assert.equal(result.error_code, 'EMAIL_TEST_RECIPIENT_IS_TENANT');
  assert.equal(runtime.shared.sends.length, 0);
});

test('the representative test dispatch sends at most one per due workflow and no SendLog', () => {
  const runtime = env();
  const before = sendLogCount(runtime);
  const result = runtime.context.runTestEmailDispatch('2026-12-06', 3, 'RUN TEST DISPATCH');
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.counts.sent, 1, 'only OVERDUE_RENT is due on this date');
  assert.equal(runtime.shared.sends.length, 1);
  assert.equal(runtime.shared.sends[0].to, 'tester@example.test');
  assert.equal(sendLogCount(runtime), before);
  assert.ok(runtime.rowsOf('AuditLog').some(row => row.action === 'TEST_EMAIL_SENT'));

  const wrongPhrase = runtime.context.runTestEmailDispatch('2026-12-06', 3, 'run test dispatch');
  assert.equal(wrongPhrase.success, false);
  assert.equal(wrongPhrase.error_code, 'CONFIRMATION_REQUIRED');
});

test('TEST trigger behavior stays a dry run and sends nothing', () => {
  const runtime = env();
  const before = sendLogCount(runtime);
  const result = runtime.context.dailyDispatcher_();
  assert.equal(result.mode, 'DRY_RUN');
  assert.equal(runtime.shared.sends.length, 0);
  assert.equal(sendLogCount(runtime), before);
});

test('delivery status is masked and does not read quota in DISABLED mode', () => {
  const runtime = createEmailRuntime({
    properties: { APP_ENV: 'DEV', ADMIN_EMAIL: 'owner@foundation.test', APP_TIME_ZONE: TZ },
    tabs: { ...JSON.parse(JSON.stringify(fixtureData())), Settings: emailSettingsRows('DISABLED') },
  });
  const status = runtime.context.getEmailDeliveryStatus();
  assert.equal(status.mode, 'DISABLED');
  assert.equal(status.kill_switch, false);
  assert.equal(status.quota.remaining, null);
  assert.equal(status.configuration_ok, true);
  assert.equal(status.scheduler_installed, false);
  const text = JSON.stringify(status);
  assert.equal(text.includes('tenant001@rent-fixture.test'), false);
});

test('the read-only email preview writes and sends nothing', () => {
  const runtime = env();
  const before = sendLogCount(runtime);
  const writes = runtime.shared.writes;
  const preview = runtime.context.previewEmailDispatch('2026-12-06');
  assert.equal(preview.success, true, JSON.stringify(preview));
  assert.ok(preview.items.length > 0);
  assert.equal(preview.items.every(item => item.is_test === true), true);
  assert.equal(preview.items.every(item => item.recipient_masked.includes('***')), true);
  assert.equal(sendLogCount(runtime), before);
  assert.equal(runtime.shared.writes, writes);
  assert.equal(runtime.shared.sends.length, 0);
});

test('retry refuses payload drift and revalidates eligibility', () => {
  const runtime = env();
  const preview = runtime.context.previewEmailDispatch('2026-12-06');
  const item = preview.items[0];
  const sendRows = runtime.rowsOf('SendLog');
  sendRows.push({
    event_key: item.event_key, run_id: 'RUN-OLD', notice_type: item.notice_type,
    tenant_id: item.tenant_id, lease_id: '', rent_period: '2026-12', channel: 'EMAIL',
    recipient_masked: item.recipient_masked, amount_snapshot_cents: item.amount_snapshot_cents,
    template_version: item.template_version, status: 'FAILED', provider_id: '',
    error_code: 'EMAIL_PROVIDER_REJECTED', attempted_at: '2026-12-06T09:00:00-05:00',
    updated_at: '2026-12-06T09:00:00-05:00',
  });
  runtime.setTabRows('SendLog', sendRows);

  const drift = runtime.context.retryFailedEmailEvent(
    item.event_key, 'not-the-digest', 'owner retry', 'RETRY FAILED EMAIL');
  assert.equal(drift.success, false);
  assert.equal(drift.error_code, 'RETRY_PAYLOAD_CHANGED');
  assert.equal(runtime.shared.sends.length, 0);

  const retried = runtime.context.retryFailedEmailEvent(
    item.event_key, item.payload_digest, 'owner retry', 'RETRY FAILED EMAIL');
  assert.equal(retried.success, true, JSON.stringify(retried));
  assert.equal(retried.outcome, 'ACCEPTED_BY_GOOGLE');
  assert.equal(runtime.shared.sends.length, 1);
  assert.equal(runtime.shared.sends[0].to, 'tester@example.test',
    'DEV verification still redirects to the allowlist');
  const row = runtime.rowsOf('SendLog').find(entry => entry.event_key === item.event_key);
  assert.equal(row.status, 'ACCEPTED');
  assert.ok(runtime.rowsOf('AuditLog').some(entry => entry.action === 'EMAIL_EVENT_RETRY_AUTHORIZED'));
});

test('unknown outcomes require owner evidence and never resend', () => {
  const runtime = env();
  const key = 'OVERDUE_RENT|T-001|2026-12|EMAIL';
  runtime.setTabRows('SendLog', runtime.rowsOf('SendLog').concat([{
    event_key: key, run_id: 'RUN-OLD', notice_type: 'OVERDUE_RENT', tenant_id: 'T-001',
    lease_id: 'L-001', rent_period: '2026-12', channel: 'EMAIL',
    recipient_masked: 'te***@rent-fixture.test', amount_snapshot_cents: 45000,
    template_version: '1.0-fixture', status: 'UNKNOWN_REVIEW', provider_id: '',
    error_code: 'EMAIL_PROVIDER_OUTCOME_UNKNOWN', attempted_at: '2026-12-06T09:00:00-05:00',
    updated_at: '2026-12-06T09:00:00-05:00',
  }]));

  const noEvidence = runtime.context.resolveUnknownEmailEvent(
    key, 'CONFIRMED_SENT', '', 'reason', 'RESOLVE UNKNOWN EMAIL');
  assert.equal(noEvidence.success, false);
  assert.equal(noEvidence.error_code, 'EVIDENCE_REQUIRED');

  const resolved = runtime.context.resolveUnknownEmailEvent(
    key, 'CONFIRMED_SENT', 'checked Gmail Sent at 09:12', 'present in Sent',
    'RESOLVE UNKNOWN EMAIL');
  assert.equal(resolved.success, true, JSON.stringify(resolved));
  assert.equal(resolved.status, 'ACCEPTED');
  assert.equal(runtime.shared.sends.length, 0, 'resolution never resends');
  const row = runtime.rowsOf('SendLog').find(entry => entry.event_key === key);
  assert.equal(row.status, 'ACCEPTED');
  assert.ok(runtime.rowsOf('AuditLog').some(entry => entry.action === 'EMAIL_UNKNOWN_RESOLVED'));
});

test('LIVE-only RPCs remain unavailable in DISABLED mode', () => {
  const runtime = createEmailRuntime({
    properties: { APP_ENV: 'DEV', ADMIN_EMAIL: 'owner@foundation.test', APP_TIME_ZONE: TZ },
    tabs: { ...JSON.parse(JSON.stringify(fixtureData())), Settings: emailSettingsRows('DISABLED') },
  });
  const retry = runtime.context.retryFailedEmailEvent(
    'OVERDUE_RENT|T-001|2026-12|EMAIL', 'x', 'reason', 'RETRY FAILED EMAIL');
  assert.equal(retry.success, false);
  assert.equal(retry.error_code, 'EMAIL_MODE_NOT_LIVE');
  const resolve = runtime.context.resolveUnknownEmailEvent(
    'OVERDUE_RENT|T-001|2026-12|EMAIL', 'CONFIRMED_SENT', 'evidence', 'reason',
    'RESOLVE UNKNOWN EMAIL');
  assert.equal(resolve.success, false);
  assert.equal(resolve.error_code, 'EMAIL_MODE_NOT_LIVE');
  assert.equal(runtime.shared.sends.length, 0);
});

test('owner RPCs deny non-owners', () => {
  const intruder = createEmailRuntime({
    properties: testProperties(),
    tabs: testData(),
    active: 'intruder@foundation.test',
    effective: 'intruder@foundation.test',
  });
  assert.throws(() => intruder.context.getEmailDeliveryStatus(), /Access denied/);
  assert.throws(() => intruder.context.previewEmailDispatch(), /Access denied/);
  assert.throws(() => intruder.context.sendTestEmail('OVERDUE_RENT', 'SEND TEST EMAIL'),
    /Access denied/);
  assert.throws(() => intruder.context.runTestEmailDispatch('2026-12-06', 1, 'RUN TEST DISPATCH'),
    /Access denied/);
  assert.throws(() => intruder.context.retryFailedEmailEvent('K', 'd', 'r', 'RETRY FAILED EMAIL'),
    /Access denied/);
  assert.throws(() => intruder.context.resolveUnknownEmailEvent('K', 'CONFIRMED_SENT', 'e', 'r',
    'RESOLVE UNKNOWN EMAIL'), /Access denied/);
  assert.equal(plain(intruder.shared.sends).length, 0);
});
