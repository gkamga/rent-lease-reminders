import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEmailRuntime, fixtureData, loadCsvRows, liveProperties, emailSettingsRows,
} from './helpers/email-runtime.mjs';

/**
 * INC-07 G: failure injection — stale recovery, duplicate rows, quota errors,
 * classified provider failures and no automatic retry.
 */

const RUN_DATE = '2026-12-06';
const BASE_MS = Date.parse('2026-12-06T09:00:00-05:00');
const OLD = '2026-12-06T08:30:00Z';
const RUNTIME_DOMAIN = 'rent-manager' + '.com';

function cleanTemplates() {
  return loadCsvRows('Templates').map(row => ({
    ...row,
    subject: row.subject.replace(/test template/i, 'rent notice'),
    body: row.body.replace(/TEST TEMPLATE;?|This is a TEST TEMPLATE\./gi, ''),
    version: '2.0',
    approved_by: 'synthetic-owner',
  }));
}

function liveData() {
  const data = JSON.parse(JSON.stringify(fixtureData()));
  for (const tenant of data.Tenants) {
    tenant.email = `tenant${String(tenant.tenant_id).slice(2)}@` + RUNTIME_DOMAIN;
  }
  data.Templates = cleanTemplates();
  data.Settings = emailSettingsRows('LIVE');
  return data;
}

function sendRow(overrides = {}) {
  return {
    event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL',
    run_id: 'RUN-OLD',
    notice_type: 'OVERDUE_RENT',
    tenant_id: 'T-001',
    lease_id: 'L-001',
    rent_period: '2026-12',
    channel: 'EMAIL',
    recipient_masked: 'te***@tenant.test',
    amount_snapshot_cents: 45000,
    template_version: '2.0',
    status: 'RESERVED',
    provider_id: '',
    error_code: '',
    attempted_at: OLD,
    updated_at: OLD,
    ...overrides,
  };
}

function envFor(data) {
  return createEmailRuntime({
    properties: liveProperties({ EMAIL_MAX_RECIPIENTS_PER_RUN: '3' }),
    tabs: data,
    quota: 100,
    now: BASE_MS,
  });
}

function dispatch(env) {
  return env.context.runEmailDispatchForDate_(RUN_DATE, 'OWNER', {
    now: new Date(BASE_MS),
    clock: () => BASE_MS,
  });
}

test('the recovery sweep never sends and classifies both stale states', () => {
  const data = liveData();
  data.SendLog.push(
    sendRow({ event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL', status: 'RESERVED' }),
    sendRow({ event_key: 'OVERDUE_RENT|T-002|2026-12|EMAIL', tenant_id: 'T-002',
      lease_id: 'L-002', status: 'SUBMITTING' }),
  );
  data.RunLog.push({
    run_id: 'RUN-STALE', job_name: 'OVERDUE_RENT', scheduled_for: '2026-12-05',
    started_at: OLD, ended_at: '', status: 'RUNNING', eligible_count: 0,
    sent_count: 0, held_count: 0, failed_count: 0, error_summary: '',
  });
  const env = envFor(data);
  const swept = env.context.sweepStaleEmailAttemptsUnderLock_(BASE_MS, {
    staleAttemptMs: 15 * 60 * 1000,
  });
  assert.equal(env.shared.sends.length, 0, 'the sweep never contacts a provider');

  const rows = env.rowsOf('SendLog');
  assert.equal(rows.find(row => row.event_key === 'OVERDUE_RENT|T-001|2026-12|EMAIL').status,
    'FAILED');
  assert.equal(rows.find(row => row.event_key === 'OVERDUE_RENT|T-002|2026-12|EMAIL').status,
    'UNKNOWN_REVIEW');
  assert.equal(rows.find(row => row.event_key === 'OVERDUE_RENT|T-002|2026-12|EMAIL').error_code,
    'SUBMISSION_OUTCOME_UNKNOWN');
  assert.equal(env.rowsOf('RunLog').find(row => row.run_id === 'RUN-STALE').status, 'INTERRUPTED');
  assert.ok(swept.swept.length >= 3);
  assert.ok(env.rowsOf('AuditLog').some(row => row.action === 'EMAIL_STALE_RESERVATION_SWEPT'));
});

test('a stale reservation blocks an automatic resend during the next dispatch', () => {
  const data = liveData();
  data.SendLog.push(sendRow({ status: 'RESERVED' }));
  const env = envFor(data);
  const result = dispatch(env);
  const row = env.rowsOf('SendLog').find(item => item.event_key === 'OVERDUE_RENT|T-001|2026-12|EMAIL');
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'ABANDONED_BEFORE_SUBMISSION');
  assert.ok(result.suppressed_by_plan.some(item =>
    item.event_key === 'OVERDUE_RENT|T-001|2026-12|EMAIL'));
  assert.equal(env.shared.sends.some(sent => String(sent.to).includes('tenant001@')), false,
    'the swept key is never automatically resent');
});

test('duplicate SendLog rows fail closed without a new send or row', () => {
  const data = liveData();
  data.SendLog.push(
    sendRow({ status: 'ACCEPTED' }),
    sendRow({ status: 'FAILED' }),
  );
  const env = envFor(data);
  const before = env.rowsOf('SendLog').filter(row =>
    row.event_key === 'OVERDUE_RENT|T-001|2026-12|EMAIL').length;
  dispatch(env);
  const after = env.rowsOf('SendLog').filter(row =>
    row.event_key === 'OVERDUE_RENT|T-001|2026-12|EMAIL').length;
  assert.equal(before, 2);
  assert.equal(after, 2, 'the app never rewrites or deletes a duplicate row');
  assert.equal(env.shared.sends.some(sent => String(sent.to).includes('tenant001@')), false);
});

test('a quota read failure fails the whole run closed', () => {
  const data = liveData();
  const env = envFor(data);
  env.shared.quotaError = true;
  const before = env.rowsOf('SendLog').length;
  const result = dispatch(env);
  assert.equal(result.status, 'BLOCKED_QUOTA');
  assert.equal(result.reasonCode, 'EMAIL_QUOTA_UNAVAILABLE');
  assert.equal(env.rowsOf('SendLog').length, before);
  assert.equal(env.shared.sends.filter(sent =>
    !String(sent.subject).startsWith('[Rent Manager]')).length, 0);
});

test('a recognized provider rejection is FAILED and is never retried automatically', () => {
  const data = liveData();
  const env = envFor(data);
  env.shared.mailBehavior = (options) => {
    if (String(options.subject).startsWith('[Rent Manager]')) { return undefined; }
    throw new Error('Invalid recipient address');
  };
  const result = dispatch(env);
  assert.equal(result.counts.failed, 3);
  assert.equal(result.counts.unknown, 0);
  const failed = env.rowsOf('SendLog').filter(row =>
    row.status === 'FAILED' && row.error_code === 'EMAIL_PROVIDER_INVALID_RECIPIENT');
  assert.equal(failed.length, 3);
  assert.equal(env.shared.sends.filter(sent =>
    !String(sent.subject).startsWith('[Rent Manager]')).length, 3,
  'one attempt per event, no retry loop');
  assert.ok(env.rowsOf('AuditLog').some(row => row.action === 'EMAIL_OWNER_ALERT_SENT'));
});

test('a duplicate trigger cannot create a second accepted send', () => {
  const data = liveData();
  const env = envFor(data);
  dispatch(env);
  const before = env.rowsOf('SendLog').filter(row => row.status === 'ACCEPTED').length;
  const sends = env.shared.sends.length;
  dispatch(env);
  assert.equal(env.rowsOf('SendLog').filter(row => row.status === 'ACCEPTED').length, before);
  assert.equal(env.shared.sends.length, sends);
});

test('the stale sweep leaves terminal rows untouched', () => {
  const data = liveData();
  data.SendLog.push(
    sendRow({ event_key: 'K1', status: 'ACCEPTED' }),
    sendRow({ event_key: 'K2', status: 'FAILED' }),
    sendRow({ event_key: 'K3', status: 'UNKNOWN_REVIEW' }),
  );
  const env = envFor(data);
  env.context.sweepStaleEmailAttemptsUnderLock_(BASE_MS, { staleAttemptMs: 15 * 60 * 1000 });
  const rows = env.rowsOf('SendLog');
  assert.equal(rows.find(row => row.event_key === 'K1').status, 'ACCEPTED');
  assert.equal(rows.find(row => row.event_key === 'K2').status, 'FAILED');
  assert.equal(rows.find(row => row.event_key === 'K3').status, 'UNKNOWN_REVIEW');
});
