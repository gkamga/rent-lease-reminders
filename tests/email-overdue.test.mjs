import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';
import {
  createEmailRuntime, fixtureData, loadCsvRows, liveProperties, emailSettingsRows, TZ,
} from './helpers/email-runtime.mjs';

/**
 * INC-07 H: overdue/financial guard. The accepted READY, hold, fee and amount
 * rules are consumed unchanged; INC-07 adds only a pre-send recheck.
 */

const context = vm.createContext({ console });
for (const file of sourceFiles) {
  vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
}
const P = context;
const RUN_DATE = '2026-12-06';
const BASE_MS = Date.parse('2026-12-06T09:00:00-05:00');
const RUNTIME_DOMAIN = 'rent-manager' + '.com';
const FINANCIAL_TABS = ['Charges', 'Payments', 'Allocations', 'Reconciliation',
  'Holds', 'FeePolicies', 'Templates', 'Settings'];

const FIXTURE = fixtureData();

function testConfig() {
  return P.buildEmailDeliverySettings_(emailSettingsRows('TEST'),
    { APP_ENV: 'DEV', ADMIN_EMAIL: 'owner@foundation.test', APP_TIME_ZONE: TZ,
      EMAIL_SEND_MODE: 'TEST', EMAIL_ENABLED: 'true', LIVE_SEND_ENABLED: 'false',
      DRY_RUN_DEFAULT: 'true', SMS_ENABLED: 'false', FEE_AUTO_POST_ENABLED: 'false',
      EMAIL_FROM_NAME: 'Synthetic Rent Manager', EMAIL_REPLY_TO: 'owner@foundation.test',
      EMAIL_ALERT_RECIPIENT: 'owner@foundation.test',
      EMAIL_TEST_RECIPIENTS: 'tester@example.test' },
    new Date(BASE_MS), { tenantRows: FIXTURE.Tenants });
}

function planFor(data) {
  const preview = P.buildNotificationPreview_(data, RUN_DATE, {
    timeZone: TZ, nowIso: '2026-12-06T08:30:00-05:00', types: ['OVERDUE_RENT'],
  });
  return P.buildEmailWorkPlan_(preview, {
    config: testConfig(), tenantRows: data.Tenants, sendLogRows: data.SendLog,
    templates: data.Templates, reconciliationRows: data.Reconciliation,
    snapshottedAtMs: BASE_MS,
  });
}

function clone() { return JSON.parse(JSON.stringify(FIXTURE)); }

test('an OPEN reconciliation no longer blocks the snapshot overdue plan', () => {
  const data = clone();
  data.Reconciliation.find(row => row.rent_period === '2026-12').status = 'OPEN';
  const result = planFor(data);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(result.items.some(item => item.tenant_id === 'T-001'),
    'a tenant with a confirmed snapshot stays eligible despite OPEN reconciliation');
});

test('a tenant-scoped hold blocks the overdue email for that tenant only', () => {
  const data = clone();
  data.Holds.push({
    hold_id: 'HLD-999', tenant_id: 'T-001', rent_period_or_lease_id: '2026-12',
    reason: 'Synthetic disagreement', active: 'True',
    created_at: '2026-11-30T10:00:00-05:00', cleared_at: '',
  });
  const result = planFor(data);
  assert.equal(result.items.some(item => item.tenant_id === 'T-001'), false);
  assert.ok(result.held.some(item =>
    item.tenant_id === 'T-001' && item.reason_code === 'TENANT_HOLD'));
});

test('the amount snapshot comes from the accepted decision unchanged', () => {
  const preview = P.buildNotificationPreview_(FIXTURE, RUN_DATE, {
    timeZone: TZ, nowIso: '2026-12-06T08:30:00-05:00', types: ['OVERDUE_RENT'],
  });
  const decision = preview.workflows.OVERDUE_RENT.decisions.find(entry =>
    entry.channel === 'EMAIL' && entry.tenant_id === 'T-001');
  const result = planFor(FIXTURE);
  const item = result.items.find(entry => entry.tenant_id === 'T-001');
  assert.equal(item.amount_cents, decision.amount_snapshot_cents);
  assert.equal(item.amount_cents, 45000);
  assert.equal(item.ledger_revision, '108');
});

test('the planner never writes a SUPPRESSED or HELD SendLog row', () => {
  const data = clone();
  data.Holds.push({
    hold_id: 'HLD-999', tenant_id: 'T-001', rent_period_or_lease_id: '2026-12',
    reason: 'Synthetic disagreement', active: 'True',
    created_at: '2026-11-30T10:00:00-05:00', cleared_at: '',
  });
  const env = createEmailRuntime({ properties: liveProperties(), tabs: data });
  const beforeRows = env.rowsOf('SendLog').length;
  const beforeWrites = env.shared.writes;
  const preview = env.context.buildNotificationPreview_(data, RUN_DATE, {
    timeZone: TZ, nowIso: '2026-12-06T08:30:00-05:00', types: ['OVERDUE_RENT'],
  });
  const plan = env.context.buildEmailWorkPlan_(preview, {
    config: testConfig(), tenantRows: data.Tenants, sendLogRows: data.SendLog,
    templates: data.Templates, reconciliationRows: data.Reconciliation,
    snapshottedAtMs: BASE_MS,
  });
  assert.equal(plan.ok, true);
  assert.ok(plan.held.some(item => item.reason_code === 'TENANT_HOLD'));
  assert.equal(env.rowsOf('SendLog').length, beforeRows);
  assert.equal(env.shared.writes, beforeWrites, 'planning performs no Sheet writes');
});

test('a LIVE dispatch never mutates Charges, Payments, Allocations, Reconciliation, Holds, FeePolicies, Templates or Settings', () => {
  const data = JSON.parse(JSON.stringify(FIXTURE));
  for (const tenant of data.Tenants) {
    tenant.email = `tenant${String(tenant.tenant_id).slice(2)}@` + RUNTIME_DOMAIN;
  }
  data.Templates = loadCsvRows('Templates').map(row => ({
    ...row,
    subject: row.subject.replace(/test template/i, 'rent notice'),
    body: row.body.replace(/TEST TEMPLATE;?|This is a TEST TEMPLATE\./gi, ''),
    version: '2.0',
    approved_by: 'synthetic-owner',
  }));
  data.Settings = emailSettingsRows('LIVE');

  const env = createEmailRuntime({
    properties: liveProperties({ EMAIL_MAX_RECIPIENTS_PER_RUN: '3' }),
    tabs: data,
    quota: 100,
    now: BASE_MS,
  });
  const before = {};
  for (const tab of FINANCIAL_TABS) { before[tab] = env.rowsOf(tab); }

  const result = env.context.runEmailDispatchForDate_(RUN_DATE, 'OWNER', {
    now: new Date(BASE_MS), clock: () => BASE_MS,
  });
  assert.equal(result.status, 'COMPLETE', JSON.stringify(result));
  assert.equal(result.counts.accepted, 3);

  for (const tab of FINANCIAL_TABS) {
    assert.deepEqual(env.rowsOf(tab), before[tab], `${tab} must remain unchanged`);
  }
  assert.equal(env.rowsOf('SendLog').filter(row =>
    row.notice_type === 'OVERDUE_RENT' && row.rent_period === '2026-12').length, 3);
});

test('the 300-decision oracle still runs with INC-07 loaded', () => {
  const expected = loadCsvRows('ExpectedNotifications');
  let checked = 0;
  for (const [runDate, noticeType] of [
    ['2026-11-20', 'LEASE_RENEWAL'], ['2026-11-25', 'UPCOMING_RENT'],
    ['2026-12-06', 'OVERDUE_RENT'],
  ]) {
    const preview = P.buildNotificationPreview_(FIXTURE, runDate, {
      timeZone: TZ, nowIso: '2026-12-06T08:30:00-05:00',
    });
    assert.equal(preview.success, true);
    assert.deepEqual(Array.from(preview.due_types), [noticeType]);
    const workflow = preview.workflows[noticeType];
    const expectedRows = expected.filter(row =>
      row.run_date === runDate && row.notice_type === noticeType);
    for (const row of expectedRows) {
      const decision = workflow.decisions.find(entry => entry.event_key === row.event_key);
      assert.ok(decision, row.event_key);
      assert.equal(decision.decision === 'SEND_IN_DRY_RUN' ? 'True' : 'False', row.should_send);
      assert.equal(decision.reason_code, row.reason_code);
      checked++;
    }
  }
  assert.equal(checked, 300);
});
