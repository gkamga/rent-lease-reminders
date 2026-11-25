import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-08 PR-A SMS templates and planner tests.
 *
 * Pure only: the context has no SpreadsheetApp, PropertiesService, MailApp or
 * UrlFetchApp, so any host or provider access fails the test.
 */

const OWNER = 'owner@foundation.test';
const TZ = 'America/New_York';
const TEST_RECIPIENT = '+15555550100';
const ACCOUNT_SID = 'AC' + 'a'.repeat(32);
const KEY_SID = 'SK' + 'b'.repeat(32);
const KEY_MATERIAL = 'planner-secret-0123456789';
const MESSAGING_SID = 'MG' + 'd'.repeat(32);

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else { quoted = false; }
      } else { field += ch; }
    } else if (ch === '"') { quoted = true; }
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') { field += ch; }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function loadCsvRows(name) {
  const raw = parseCsv(readFileSync(join(root, 'test-data/csv', `${name}.csv`), 'utf8'));
  const headers = raw[0];
  return raw.slice(1).filter(row => row.some(value => value !== '')).map(row => {
    const object = {};
    headers.forEach((header, index) => { object[header] = row[index] === undefined ? '' : row[index]; });
    return object;
  });
}

const FIXTURE_TABS = ['Landlords', 'Properties', 'Tenants', 'Leases', 'Charges', 'Payments',
  'Allocations', 'FeePolicies', 'Reconciliation', 'Holds', 'Templates', 'SendLog',
  'RunLog', 'AuditLog', 'Settings'];

function fixtureData() {
  const data = {};
  for (const tab of FIXTURE_TABS) { data[tab] = loadCsvRows(tab); }
  return data;
}

function pureContext() {
  const context = vm.createContext({ console });
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return context;
}

const PURE = pureContext();
const FIXTURE = fixtureData();
const FIXED_NOW = '2026-11-25T10:00:00-05:00';

function preview(data = FIXTURE, runDate = '2026-11-25', types = ['UPCOMING_RENT']) {
  return PURE.buildNotificationPreview_(data, runDate, {
    timeZone: TZ, nowIso: FIXED_NOW, types,
  });
}

function smsTemplate(overrides = {}) {
  return {
    template_id: 'TMPL-SMS-LIVE',
    notice_type: 'UPCOMING_RENT',
    channel: 'SMS',
    subject: '',
    body: '{{business_name}}: {{tenant_name}}, {{rent_period}} rent ' +
      '{{monthly_rent}} due {{due_date}}. Reply HELP for help, STOP to opt out.',
    version: '2.0',
    approved_by: 'synthetic-owner',
    active: 'True',
    ...overrides,
  };
}

const BASE_PROPERTIES = {
  APP_ENV: 'DEV',
  ADMIN_EMAIL: OWNER,
  APP_TIME_ZONE: TZ,
  SMS_SEND_MODE: 'TEST',
  SMS_ENABLED: 'true',
  SMS_LIVE_SEND_ENABLED: 'false',
  SMS_DRY_RUN_DEFAULT: 'true',
  SMS_KILL_SWITCH: 'false',
  TWILIO_ACCOUNT_SID: ACCOUNT_SID,
  TWILIO_API_KEY_SID: KEY_SID,
  TWILIO_API_KEY_SECRET: KEY_MATERIAL,
  TWILIO_MESSAGING_SERVICE_SID: MESSAGING_SID,
  SMS_TEST_RECIPIENTS: TEST_RECIPIENT,
};

function testConfig(extra = {}, options = {}) {
  const properties = { ...BASE_PROPERTIES, ...extra };
  const config = PURE.buildSmsDeliverySettings_([], properties,
    new Date('2026-11-25T10:00:00-05:00'), options);
  assert.equal(config.ok, true, (config.conflicts || []).map(c => c.key).join(',') || config.detail);
  return config;
}

function liveConfig(extra = {}) {
  return testConfig({
    APP_ENV: 'PROD',
    SMS_SEND_MODE: 'LIVE',
    SMS_ENABLED: 'true',
    SMS_LIVE_SEND_ENABLED: 'true',
    SMS_DRY_RUN_DEFAULT: 'false',
    SMS_TEST_RECIPIENTS: '',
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
  });
}

function liveTemplates() {
  return [
    smsTemplate({ notice_type: 'UPCOMING_RENT' }),
    smsTemplate({
      template_id: 'TMPL-SMS-OVERDUE', notice_type: 'OVERDUE_RENT',
      body: '{{business_name}}: {{tenant_name}}, {{period_balance}} is due for ' +
        '{{rent_period}}. Reply HELP for help, STOP to opt out.',
    }),
    smsTemplate({
      template_id: 'TMPL-SMS-RENEWAL', notice_type: 'LEASE_RENEWAL',
      body: '{{business_name}}: {{tenant_name}}, your lease ends {{lease_end_date}}. ' +
        'Contact us about renewal. Reply HELP for help, STOP to opt out.',
    }),
  ];
}

function minimalDecision(tenantId, overrides = {}) {
  return {
    event_key: 'UPCOMING_RENT|' + tenantId + '|2026-12|SMS',
    notice_type: 'UPCOMING_RENT',
    tenant_id: tenantId,
    lease_id: 'L-' + tenantId.slice(2),
    rent_period_or_lease_end: '2026-12',
    channel: 'SMS',
    decision: 'SEND_IN_DRY_RUN',
    reason_code: 'ELIGIBLE',
    recipient: '+14785550101',
    recipient_masked: '***0101',
    amount_snapshot_cents: 150000,
    amount_breakdown: { unpaid_rent_cents: 150000, unpaid_fee_cents: 0, prior_balance_cents: 0 },
    template_version: '1.0-fixture',
    body_preview: 'TEST: Hello Synthetic, rent is due 2026-12-01. Reply STOP to opt out.',
    ...overrides,
  };
}

function minimalPreview(decisions) {
  return {
    success: true,
    run_date: '2026-11-25',
    workflows: { UPCOMING_RENT: { decisions } },
  };
}

function minimalTenant(tenantId, overrides = {}) {
  return {
    tenant_id: tenantId, name: 'Synthetic ' + tenantId, active: 'True',
    phone_e164: '+14785550101', sms_consent: 'True', sms_opt_out: 'False',
    ...overrides,
  };
}

const TEST_TEMPLATES = [{
  template_id: 'TMPL-TEST', notice_type: 'UPCOMING_RENT', channel: 'SMS', subject: '',
  body: 'TEST: Hello {{tenant_name}}, rent is due {{due_date}}. Reply STOP to opt out.',
  version: '1.0-fixture', approved_by: 'synthetic-owner', active: 'True',
}];

// ---- Template validation -------------------------------------------------

test('TEST accepts the fixture SMS copy but warns about HELP and identity', () => {
  const template = FIXTURE.Templates.find(row => row.channel === 'SMS' &&
    row.notice_type === 'UPCOMING_RENT');
  const result = PURE.validateSmsTemplateForMode_(template, 'TEST');

  assert.equal(result.ok, true, result.reasonCode);
  const types = result.warnings.map(warning => warning.type);
  assert.ok(types.includes('SMS_HELP_DISCLOSURE_MISSING'));
  assert.ok(types.includes('SMS_IDENTITY_MISSING'));
  assert.equal(result.segmentation.encoding, 'GSM-7');
});

test('LIVE refuses fixture copy that lacks a HELP disclosure', () => {
  const template = FIXTURE.Templates.find(row => row.channel === 'SMS' &&
    row.notice_type === 'UPCOMING_RENT');
  const result = PURE.validateSmsTemplateForMode_(template, 'LIVE');

  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, 'SMS_TEMPLATE_NO_HELP_DISCLOSURE');
});

test('LIVE accepts approved copy with identity, HELP, STOP and one segment', () => {
  const result = PURE.validateSmsTemplateForMode_(smsTemplate(), 'LIVE');

  assert.equal(result.ok, true, result.reasonCode);
  assert.equal(result.segmentation.segments, 1);
  assert.equal(result.warnings.length, 0);
});

test('a template without STOP is refused in both modes', () => {
  for (const mode of ['TEST', 'LIVE']) {
    const result = PURE.validateSmsTemplateForMode_(
      smsTemplate({ body: '{{business_name}}: rent is due. Reply HELP for help.' }), mode);
    assert.equal(result.ok, false);
    assert.equal(result.reasonCode, 'SMS_TEMPLATE_NO_OPT_OUT_DISCLOSURE');
  }
});

test('a template without recorded approval is refused', () => {
  const result = PURE.validateSmsTemplateForMode_(
    smsTemplate({ approved_by: '' }), 'TEST');
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, 'SMS_TEMPLATE_NOT_APPROVED');
});

test('two active SMS templates for one notice type conflict', () => {
  const result = PURE.selectSmsTemplateForMode_(
    [TEST_TEMPLATES[0], { ...TEST_TEMPLATES[0], template_id: 'TMPL-TEST-2' }],
    'UPCOMING_RENT', 'TEST');
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, 'SMS_TEMPLATE_CONFLICT');
});

// ---- Planning ------------------------------------------------------------

test('TEST plan redirects every recipient and preserves the canonical event key', () => {
  const config = testConfig({}, { tenantRows: FIXTURE.Tenants });
  const pre = preview(FIXTURE, '2026-11-25', ['UPCOMING_RENT']);
  assert.equal(pre.success, true, JSON.stringify(pre.errors));
  const expected = pre.workflows.UPCOMING_RENT.decisions.filter(
    decision => decision.channel === 'SMS' && decision.decision === 'SEND_IN_DRY_RUN');

  const plan = PURE.buildSmsWorkPlan_(pre, {
    config: config,
    tenantRows: FIXTURE.Tenants,
    templates: FIXTURE.Templates,
    sendLogRows: FIXTURE.SendLog,
    runRows: FIXTURE.RunLog,
    landlordRows: FIXTURE.Landlords,
    timeZone: TZ,
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.ok(plan.items.length > 0);
  assert.ok(plan.items.length <= expected.length);
  for (const item of plan.items) {
    assert.equal(item.recipient_raw, TEST_RECIPIENT);
    assert.equal(item.is_test, true);
    assert.ok(item.body.startsWith('TEST MESSAGE - NO ACTION REQUIRED'));
    assert.ok(item.original_recipient_masked.startsWith('***'));
    assert.ok(expected.some(decision => decision.event_key === item.event_key));
  }
});

test('LIVE plan suppresses inactive, unauthorized and opted-out tenants deterministically', () => {
  const data = { ...FIXTURE, Templates: liveTemplates() };
  const pre = preview(data, '2026-11-25', ['UPCOMING_RENT']);
  assert.equal(pre.success, true, JSON.stringify(pre.errors));
  const eligible = pre.workflows.UPCOMING_RENT.decisions.filter(
    decision => decision.channel === 'SMS' && decision.decision === 'SEND_IN_DRY_RUN');
  assert.ok(eligible.length >= 2);

  const inactiveId = eligible[0].tenant_id;
  const optOutId = eligible[1].tenant_id;
  const consentOffId = eligible[2].tenant_id;
  const tenants = FIXTURE.Tenants.map(tenant => {
    if (tenant.tenant_id === inactiveId) { return { ...tenant, active: 'False' }; }
    if (tenant.tenant_id === optOutId) { return { ...tenant, sms_opt_out: 'True' }; }
    if (tenant.tenant_id === consentOffId) { return { ...tenant, sms_consent: 'False' }; }
    return tenant;
  });

  const plan = PURE.buildSmsWorkPlan_(pre, {
    config: liveConfig(),
    tenantRows: tenants,
    templates: data.Templates,
    sendLogRows: FIXTURE.SendLog,
    runRows: FIXTURE.RunLog,
    landlordRows: FIXTURE.Landlords,
    timeZone: TZ,
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  const reasons = plan.suppressed.map(entry => entry.tenant_id + ':' + entry.reason_code);
  assert.ok(reasons.includes(inactiveId + ':SMS_INACTIVE_TENANT'));
  assert.ok(reasons.includes(optOutId + ':SMS_NO_CONSENT_OPTOUT_OR_NUMBER'));
  assert.ok(reasons.includes(consentOffId + ':SMS_NO_CONSENT_OPTOUT_OR_NUMBER'));
  assert.ok(!plan.items.some(item => item.tenant_id === inactiveId));
  assert.ok(!plan.items.some(item => item.tenant_id === optOutId));
});

test('per-run recipient cap holds overflow with a deterministic reason', () => {
  const config = testConfig({ SMS_MAX_RECIPIENTS_PER_RUN: '1' });
  const pre = minimalPreview([minimalDecision('T-001'), minimalDecision('T-002')]);
  const plan = PURE.buildSmsWorkPlan_(pre, {
    config,
    tenantRows: [minimalTenant('T-001'), minimalTenant('T-002')],
    templates: TEST_TEMPLATES,
    timeZone: TZ,
    usage: { dayRecipients: 0, daySegments: 0, dayTestSends: 0, monthSegments: 0, monthCostCents: 0 },
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.held.length, 1);
  assert.equal(plan.held[0].reason_code, 'SMS_RUN_CAP');
});

test('monthly segment cap holds the item that would exceed it', () => {
  const config = testConfig({ SMS_MAX_SEGMENTS_PER_MONTH: '100' });
  const pre = minimalPreview([minimalDecision('T-001')]);
  const plan = PURE.buildSmsWorkPlan_(pre, {
    config,
    tenantRows: [minimalTenant('T-001')],
    templates: TEST_TEMPLATES,
    timeZone: TZ,
    usage: { dayRecipients: 0, daySegments: 0, dayTestSends: 0, monthSegments: 100, monthCostCents: 0 },
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.equal(plan.items.length, 0);
  assert.equal(plan.held[0].reason_code, 'SMS_MONTHLY_SEGMENT_CAP');
});

test('monthly budget cap uses integer cents and holds the overflow', () => {
  const config = testConfig({
    SMS_MONTHLY_BUDGET_USD: '1',
    SMS_ESTIMATED_COST_PER_SEGMENT_USD: '0.015',
  });
  const pre = minimalPreview([minimalDecision('T-001')]);
  const plan = PURE.buildSmsWorkPlan_(pre, {
    config,
    tenantRows: [minimalTenant('T-001')],
    templates: TEST_TEMPLATES,
    timeZone: TZ,
    usage: { dayRecipients: 0, daySegments: 0, dayTestSends: 0, monthSegments: 0, monthCostCents: 100 },
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.equal(plan.items.length, 0);
  assert.equal(plan.held[0].reason_code, 'SMS_MONTHLY_BUDGET_CAP');
});

test('TEST daily cap counts prior SMS test evidence', () => {
  const config = testConfig({ SMS_TEST_MAX_PER_DAY: '1' });
  const pre = minimalPreview([minimalDecision('T-001')]);
  const plan = PURE.buildSmsWorkPlan_(pre, {
    config,
    tenantRows: [minimalTenant('T-001')],
    templates: TEST_TEMPLATES,
    timeZone: TZ,
    usage: { dayRecipients: 0, daySegments: 0, dayTestSends: 1, monthSegments: 0, monthCostCents: 0 },
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.equal(plan.items.length, 0);
  assert.equal(plan.held[0].reason_code, 'SMS_TEST_DAILY_CAP');
});

test('usage counts only SMS attempt evidence and parses SMS run summaries', () => {
  const usage = PURE.computeSmsUsage_({
    day: '2026-11-25',
    timeZone: TZ,
    sendLogRows: [
      { channel: 'SMS', status: 'ACCEPTED', attempted_at: '2026-11-25T09:00:00-05:00' },
      { channel: 'SMS', status: 'FAILED', attempted_at: '2026-11-25T09:01:00-05:00' },
      { channel: 'SMS', status: 'HELD', attempted_at: '2026-11-25T09:02:00-05:00' },
      { channel: 'EMAIL', status: 'ACCEPTED', attempted_at: '2026-11-25T09:03:00-05:00' },
    ],
    runRows: [
      { run_id: 'RUN-20261125-UPCOMING-SMS', job_name: 'UPCOMING_RENT',
        scheduled_for: '2026-11-25', sent_count: '2', error_summary: 'segments=4; cost_cents=8' },
      { run_id: 'RUN-20261125-UPCOMING_RENT-LIVE', job_name: 'UPCOMING_RENT',
        scheduled_for: '2026-11-25', sent_count: '9', error_summary: 'segments=99' },
      { run_id: 'RUN-20261125-TEST_SEND-TEST', job_name: 'SMS_TEST_SEND',
        scheduled_for: '2026-11-25', sent_count: '1', error_summary: 'segments=2; cost_cents=4' },
    ],
  });

  assert.equal(usage.dayRecipients, 2);
  assert.equal(usage.daySegments, 6);
  assert.equal(usage.dayTestSends, 1);
  assert.equal(usage.monthSegments, 6);
  assert.equal(usage.monthCostCents, 12);
});

test('LIVE plan refuses a template that lacks landlord identity at render time', () => {
  const data = { ...FIXTURE, Landlords: [{ ...FIXTURE.Landlords[0], business_name: '' }],
    Templates: liveTemplates() };
  const pre = preview(data, '2026-11-25', ['UPCOMING_RENT']);
  const plan = PURE.buildSmsWorkPlan_(pre, {
    config: liveConfig(),
    tenantRows: data.Tenants,
    templates: data.Templates,
    sendLogRows: data.SendLog,
    runRows: data.RunLog,
    landlordRows: data.Landlords,
    timeZone: TZ,
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.equal(plan.items.length, 0);
  assert.ok(plan.reasonCounts.SMS_TEMPLATE_IDENTITY_MISSING > 0);
});

test('the fixture decision oracle remains 300/300 with the planner loaded', () => {
  const schedules = [['2026-11-20', 'LEASE_RENEWAL'], ['2026-11-25', 'UPCOMING_RENT'],
    ['2026-12-06', 'OVERDUE_RENT']];
  let total = 0;
  for (const [runDate, noticeType] of schedules) {
    const result = preview(FIXTURE, runDate, [noticeType]);
    assert.equal(result.success, true);
    total += result.workflows[noticeType].decisions.length;
  }
  assert.equal(total, 300);
});

test('a prior FAILED SMS event key is held and never retried', () => {
  const config = liveConfig();
  const decision = minimalDecision('T-001', {
    body_preview: 'Synthetic Rentals: Synthetic T-001, rent due 2026-12-01. ' +
      'Reply HELP for help, STOP to opt out.',
  });
  const template = {
    template_id: 'TMPL-SMS-LIVE', notice_type: 'UPCOMING_RENT', channel: 'SMS',
    subject: '', version: '2.0', approved_by: 'synthetic-owner', active: 'True',
    body: '{{business_name}}: {{tenant_name}}, rent due {{due_date}}. ' +
      'Reply HELP for help, STOP to opt out.',
  };
  const plan = PURE.buildSmsWorkPlan_(minimalPreview([decision]), {
    config,
    tenantRows: [minimalTenant('T-001')],
    templates: [template],
    landlordRows: [{ business_name: 'Synthetic Rentals' }],
    sendLogRows: [{ event_key: decision.event_key, channel: 'SMS', status: 'FAILED' }],
    timeZone: TZ,
    usage: { dayRecipients: 0, daySegments: 0, dayTestSends: 0, monthSegments: 0, monthCostCents: 0 },
  });

  assert.equal(plan.ok, true, plan.reasonCode);
  assert.equal(plan.items.length, 0);
  assert.equal(plan.held[0].reason_code, 'PRIOR_FAILED_OWNER_RETRY_REQUIRED');
});
