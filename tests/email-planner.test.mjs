import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';
import { fixtureData, loadCsvRows, testProperties, liveProperties, emailSettingsRows, TZ } from './helpers/email-runtime.mjs';

/**
 * INC-07 D: pure planner — ordering, suppression precedence, TEST redirect,
 * pilot restriction, caps and quota/time disposition. No writes.
 */

const context = vm.createContext({ console });
for (const file of sourceFiles) {
  vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
}
const P = context;
const FIXTURE = fixtureData();
const OVERDUE_DATE = '2026-12-06';
const RUNTIME_DOMAIN = 'rent-manager' + '.com';

function preview(data = FIXTURE, runDate = OVERDUE_DATE) {
  return P.buildNotificationPreview_(data, runDate, {
    timeZone: TZ, nowIso: '2026-12-06T08:30:00-05:00',
    types: ['OVERDUE_RENT', 'UPCOMING_RENT', 'LEASE_RENEWAL'],
  });
}

function testConfig(overrides = {}) {
  return P.buildEmailDeliverySettings_(emailSettingsRows('TEST'),
    testProperties(overrides), new Date('2026-12-06T08:30:00-05:00'),
    { tenantRows: FIXTURE.Tenants });
}

function liveConfig(templates, tenantRows, overrides = {}) {
  return P.buildEmailDeliverySettings_(emailSettingsRows('LIVE'),
    liveProperties(overrides), new Date('2026-12-06T12:00:00-05:00'),
    { tenantRows: tenantRows });
}

function plan(data = FIXTURE, config = testConfig(), extra = {}) {
  return P.buildEmailWorkPlan_(preview(data), {
    config,
    tenantRows: data.Tenants,
    sendLogRows: data.SendLog,
    templates: data.Templates,
    reconciliationRows: data.Reconciliation,
    snapshottedAtMs: Date.parse('2026-12-06T08:30:00-05:00'),
    ...extra,
  });
}

function cloneFixture() { return JSON.parse(JSON.stringify(FIXTURE)); }

function cleanTemplates() {
  return loadCsvRows('Templates').map(row => ({
    ...row,
    subject: row.subject.replace(/test template/i, 'rent notice'),
    body: row.body.replace(/TEST TEMPLATE;?|This is a TEST TEMPLATE\./gi, ''),
    version: '2.0',
    approved_by: 'synthetic-owner',
  }));
}

function withRuntimeTenantEmails(data) {
  for (const tenant of data.Tenants) {
    const number = String(tenant.tenant_id).slice(2);
    tenant.email = `tenant${number}@` + RUNTIME_DOMAIN;
  }
  return data;
}

test('the planner maps only EMAIL decisions and sends nothing itself', () => {
  const result = plan();
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(result.items.length > 0);
  for (const item of result.items) {
    assert.equal(item.event_key.endsWith('|EMAIL'), true);
    assert.equal(item.notice_type, 'OVERDUE_RENT');
    assert.equal(item.is_test, true);
    assert.equal(item.recipient_raw, 'tester@example.test');
    assert.ok(item.subject.startsWith('[TEST] '));
    assert.ok(item.body.startsWith('TEST MESSAGE — NO ACTION REQUIRED'));
    assert.match(item.payload_digest, /^(?:[a-f0-9]{64}|fnv1a-[a-f0-9]{16})$/);
  }
  const smsKeys = result.items.filter(item => item.event_key.endsWith('|SMS'));
  assert.equal(smsKeys.length, 0);
});

test('planner counts match the eligible EMAIL decisions in the preview', () => {
  const previewResult = preview();
  const workflow = previewResult.workflows.OVERDUE_RENT;
  const eligible = workflow.decisions.filter(decision =>
    decision.channel === 'EMAIL' && decision.decision === 'SEND_IN_DRY_RUN');
  const result = plan();
  assert.equal(result.items.length, eligible.length);
  assert.equal(result.recipients, eligible.length);
});

test('a display-name address that INC-06 accepts is suppressed by strict validation', () => {
  const data = cloneFixture();
  const tenant = data.Tenants.find(row => row.tenant_id === 'T-001');
  tenant.email = 'Jordan<tenant001@example.com>';
  const result = plan(data);
  assert.ok(result.suppressed.some(item =>
    item.tenant_id === 'T-001' && item.reason_code === 'EMAIL_INVALID_CONTACT'));
  assert.equal(result.items.some(item => item.tenant_id === 'T-001'), false);
});

test('a prior ACCEPTED key holds the event and a duplicate key fails closed', () => {
  const data = cloneFixture();
  const first = plan(data).items[0];
  data.SendLog = data.SendLog.concat([{
    event_key: first.event_key, run_id: 'RUN-OLD', notice_type: first.notice_type,
    tenant_id: first.tenant_id, lease_id: first.lease_id, rent_period: first.rent_period,
    channel: 'EMAIL', recipient_masked: first.recipient_masked,
    amount_snapshot_cents: first.amount_cents, template_version: first.template_version,
    status: 'ACCEPTED', provider_id: '', error_code: '',
    attempted_at: '2026-11-06T09:00:00-05:00', updated_at: '2026-11-06T09:00:00-05:00',
  }]);
  const held = plan(data);
  assert.ok(held.suppressed.some(item =>
    item.event_key === first.event_key && item.reason_code === 'ALREADY_SUBMITTED'));
  assert.equal(held.items.some(item => item.event_key === first.event_key), false);

  data.SendLog.push({ ...data.SendLog[data.SendLog.length - 1], status: 'FAILED' });
  const duplicate = plan(data);
  assert.ok(duplicate.suppressed.some(item =>
    item.event_key === first.event_key && item.reason_code === 'DUPLICATE_SENDLOG_KEY'));
});

test('the batch cap moves overflow to HELD with EMAIL_RUN_CAP', () => {
  const config = testConfig({ EMAIL_MAX_RECIPIENTS_PER_RUN: '2' });
  const result = plan(FIXTURE, config);
  assert.equal(result.items.length, 2);
  assert.ok(result.held.some(item => item.reason_code === 'EMAIL_RUN_CAP'));
});

test('LIVE pilots restrict the plan and reserved tenant domains are suppressed', () => {
  const data = withRuntimeTenantEmails(cloneFixture());
  const templates = cleanTemplates();
  const config = liveConfig(templates, data.Tenants, { EMAIL_PILOT_TENANT_IDS: 'T-001' });
  assert.equal(config.ok, true, JSON.stringify(config));
  const result = P.buildEmailWorkPlan_(preview(data), {
    config, tenantRows: data.Tenants, sendLogRows: data.SendLog,
    templates, reconciliationRows: data.Reconciliation, snapshottedAtMs: Date.now(),
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].tenant_id, 'T-001');
  assert.ok(result.suppressed.some(item => item.reason_code === 'EMAIL_PILOT_EXCLUDED'));

  const reserved = cloneFixture();
  const reservedConfig = liveConfig(cleanTemplates(), reserved.Tenants, { EMAIL_PILOT_TENANT_IDS: 'T-001' });
  const reservedPlan = P.buildEmailWorkPlan_(preview(reserved), {
    config: reservedConfig, tenantRows: reserved.Tenants, sendLogRows: reserved.SendLog,
    templates: cleanTemplates(), reconciliationRows: reserved.Reconciliation, snapshottedAtMs: Date.now(),
  });
  assert.equal(reservedPlan.items.length, 0, 'reserved .test tenant contacts are never sent in LIVE');
  assert.ok(reservedPlan.suppressed.some(item => item.reason_code === 'EMAIL_INVALID_CONTACT'));
});

test('missing or conflicting email templates block the whole plan', () => {
  const missing = cloneFixture();
  missing.Templates = missing.Templates.filter(template =>
    !(template.notice_type === 'OVERDUE_RENT' && template.channel === 'EMAIL'));
  const result = plan(missing);
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, 'TEMPLATE_MISSING');

  const conflict = cloneFixture();
  const template = conflict.Templates.find(row =>
    row.notice_type === 'OVERDUE_RENT' && row.channel === 'EMAIL');
  conflict.Templates.push({ ...template, template_id: 'TMPL-99' });
  const conflictResult = plan(conflict);
  assert.equal(conflictResult.ok, false);
  assert.equal(conflictResult.reasonCode, 'TEMPLATE_CONFLICT');
});

test('quota preflight refuses the whole batch and never claims partial delivery', () => {
  const result = plan();
  const insufficient = P.applyEmailQuotaPreflight_(result, 3, 2);
  assert.equal(insufficient.ok, false);
  assert.equal(insufficient.reasonCode, 'EMAIL_QUOTA_INSUFFICIENT');
  assert.equal(insufficient.planned, result.recipients);

  const enough = P.applyEmailQuotaPreflight_(result, result.recipients + 2, 2);
  assert.equal(enough.ok, true);

  assert.equal(P.applyEmailQuotaPreflight_(result, null, 2).reasonCode, 'EMAIL_QUOTA_UNAVAILABLE');
  assert.equal(P.applyEmailQuotaPreflight_(result, Infinity, 2).reasonCode, 'EMAIL_QUOTA_UNAVAILABLE');
});

test('time budget and snapshot freshness helpers fail closed on bad numbers', () => {
  assert.equal(P.emailTimeBudgetExhausted_(1000, 2000, 500), true);
  assert.equal(P.emailTimeBudgetExhausted_(1000, 1400, 500), false);
  assert.equal(P.emailTimeBudgetExhausted_(NaN, 2000, 500), true);
  assert.equal(P.emailSnapshotStale_(1000, 2000, 500), true);
  assert.equal(P.emailSnapshotStale_(1000, 1400, 500), false);
  assert.equal(P.emailSnapshotStale_(undefined, 1400, 500), true);
});

test('run ids are deterministic per mode and date', () => {
  assert.equal(P.buildEmailRunId_('2026-12-06', 'OVERDUE_RENT', 'LIVE', 1),
    'RUN-20261206-OVERDUE_RENT-LIVE');
  assert.equal(P.buildEmailRunId_('2026-12-06', 'OVERDUE_RENT', 'LIVE', 2),
    'RUN-20261206-OVERDUE_RENT-LIVE' + '-R2');
  assert.equal(P.buildEmailRunId_('2026-12-06', 'TEST_SEND', 'TEST', 1),
    'RUN-20261206-TEST_SEND-TEST');
});
