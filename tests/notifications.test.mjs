import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles } from './helpers/apps-script.mjs';

/**
 * INC-06 notification decision engine tests.
 *
 * The first group is the functional acceptance gate: every one of the 300
 * channel-level fixture decisions and all three aggregate run rows must match.
 * The remaining groups pin the fail-closed edge cases, templates, idempotency,
 * dry-run evidence and owner gating.
 */

const OWNER = 'owner@foundation.test';
const FIXED_NOW = '2026-12-06T08:30:00-05:00';
const TZ = 'America/New_York';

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
        if (src[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; }
      } else { field += ch; }
    } else if (ch === '"') { quoted = true; }
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch === '\r') { /* skip */ }
    else { field += ch; }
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
  'RunLog', 'AuditLog', 'Settings', 'OutstandingRent'];

function fixtureData() {
  const data = {};
  for (const tab of FIXTURE_TABS) { data[tab] = loadCsvRows(tab); }
  return data;
}

function pureContext() {
  const sandbox = { console };
  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return context;
}

const PURE = pureContext();
const EXPECTED = loadCsvRows('ExpectedNotifications');
const EXPECTED_RUNS = loadCsvRows('ExpectedRuns');
const FIXTURE = fixtureData();

function preview(data = FIXTURE, runDate, options = {}) {
  return PURE.buildNotificationPreview_(data, runDate, {
    timeZone: TZ, nowIso: FIXED_NOW, ...options,
  });
}

function decisionsByKey(workflow) {
  const map = new Map();
  for (const decision of workflow.decisions) { map.set(decision.event_key, decision); }
  return map;
}

function decisionFor(workflow, channel, tenantId) {
  return workflow.decisions.find(decision =>
    decision.channel === channel &&
    (tenantId === undefined || decision.tenant_id === tenantId));
}

// ---------------------------------------------------------------------------
// Functional acceptance gate
// ---------------------------------------------------------------------------

const SCHEDULES = [
  ['2026-10-20', 'LEASE_RENEWAL'],
  ['2026-11-25', 'UPCOMING_RENT'],
  ['2026-12-06', 'OVERDUE_RENT'],
];

for (const [runDate, noticeType] of SCHEDULES) {
  test(`fixture oracle: ${noticeType} on ${runDate} matches all channel decisions`, () => {
    const result = preview(FIXTURE, runDate);
    assert.equal(result.success, true, JSON.stringify(result.errors));
    assert.deepEqual(Array.from(result.due_types), [noticeType]);
    const workflow = result.workflows[noticeType];
    assert.equal(workflow.decisions.length, 100);

    const actual = decisionsByKey(workflow);
    const expectedRows = EXPECTED.filter(row =>
      row.run_date === runDate && row.notice_type === noticeType);
    assert.equal(expectedRows.length, 100);

    for (const expected of expectedRows) {
      const decision = actual.get(expected.event_key);
      assert.ok(decision, `missing decision ${expected.event_key}`);
      assert.equal(decision.decision === 'SEND_IN_DRY_RUN' ? 'True' : 'False',
        expected.should_send, `${expected.event_key} should_send`);
      assert.equal(decision.reason_code, expected.reason_code,
        `${expected.event_key} reason_code`);
      assert.equal(String(decision.amount_snapshot_cents), expected.amount_snapshot_cents,
        `${expected.event_key} amount`);
      assert.equal(decision.rent_period_or_lease_end, expected.rent_period_or_lease_end,
        `${expected.event_key} reference`);
    }

    const expectedRun = EXPECTED_RUNS.find(row => row.run_date === runDate);
    assert.equal(String(workflow.counts.eligible_tenants), expectedRun.eligible_tenants);
    assert.equal(String(workflow.counts.email_sendable), expectedRun.email_sendable);
    assert.equal(String(workflow.counts.sms_sendable), expectedRun.sms_sendable);
    assert.equal(String(workflow.counts.total_sendable), expectedRun.total_sendable);
    assert.equal(String(workflow.counts.suppressed_channel_rows),
      expectedRun.expected_suppressed_channel_rows);
  });
}

test('fixture anchors: amounts, holds and channel independence', () => {
  const overdue = preview(FIXTURE, '2026-12-06').workflows.OVERDUE_RENT;
  const renewal = preview(FIXTURE, '2026-10-20').workflows.LEASE_RENEWAL;
  const upcoming = preview(FIXTURE, '2026-11-25').workflows.UPCOMING_RENT;

  assert.equal(decisionFor(overdue, 'EMAIL', 'T-001').amount_snapshot_cents, 45000);
  assert.equal(decisionFor(overdue, 'EMAIL', 'T-001').amount_breakdown.unpaid_rent_cents, 40000);
  assert.equal(decisionFor(overdue, 'EMAIL', 'T-001').amount_breakdown.unpaid_fee_cents, 5000);

  assert.equal(decisionFor(overdue, 'EMAIL', 'T-010').reason_code, 'OUTSTANDING_PAID');
  assert.equal(decisionFor(overdue, 'EMAIL', 'T-018').reason_code, 'OUTSTANDING_PAID');
  assert.equal(decisionFor(overdue, 'EMAIL', 'T-018').amount_snapshot_cents, 0);

  const prior = decisionFor(overdue, 'EMAIL', 'T-026');
  assert.equal(prior.reason_code, 'OUTSTANDING_PAID');
  assert.equal(prior.amount_snapshot_cents, 0);

  const t9 = decisionFor(overdue, 'EMAIL', 'T-009');
  assert.equal(t9.reason_code, 'ELIGIBLE');
  assert.equal(t9.amount_breakdown.unpaid_rent_cents, 160000);
  assert.equal(t9.amount_breakdown.unpaid_fee_cents, 0,
    'a recorded fee waiver is never re-added to the overdue notice');
  assert.equal(t9.amount_snapshot_cents, 160000);

  assert.equal(decisionFor(renewal, 'EMAIL', 'T-007').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(renewal, 'SMS', 'T-007').reason_code, 'ALREADY_SUBMITTED');
  assert.equal(decisionFor(renewal, 'EMAIL', 'T-003').reason_code, 'RENEWAL_CLOSED');
  assert.equal(decisionFor(renewal, 'EMAIL', 'T-006').reason_code, 'NOT_RENEWAL_DATE');

  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-015').reason_code, 'EMAIL_UNAVAILABLE_OR_DISABLED');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-015').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-019').reason_code, 'EMAIL_UNAVAILABLE_OR_DISABLED');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-019').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-016').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-016').reason_code, 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');
  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-044').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-044').reason_code, 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');

  for (const tenantId of ['T-048', 'T-049', 'T-050']) {
    assert.equal(decisionFor(renewal, 'EMAIL', tenantId).reason_code, 'INACTIVE');
    assert.equal(decisionFor(upcoming, 'EMAIL', tenantId).reason_code, 'INACTIVE');
    assert.equal(decisionFor(overdue, 'EMAIL', tenantId).reason_code, 'INACTIVE');
  }

  assert.equal(decisionFor(overdue, 'EMAIL', 'T-012').reason_code, 'ELIGIBLE',
    'the November-only hold does not suppress a December notice');
  assert.equal(decisionFor(renewal, 'EMAIL', 'T-001').template_id, 'TMPL-05');
  assert.equal(decisionFor(renewal, 'SMS', 'T-001').template_id, 'TMPL-06');
});

test('preview decisions expose property/unit and plain-language channel detail', () => {
  const upcoming = preview(FIXTURE, '2026-11-25').workflows.UPCOMING_RENT;

  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-015').property_unit,
    'DEMO WR Property 07 · Unit-015');
  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-015').reason_detail,
    'Missing email address.');
  assert.equal(decisionFor(upcoming, 'EMAIL', 'T-019').reason_detail,
    'Email reminders are turned off for this tenant.');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-016').reason_detail,
    'Tenant opted out of SMS.');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-044').reason_detail,
    'Missing phone number.');
  assert.equal(decisionFor(upcoming, 'SMS', 'T-015').decision, 'SEND_IN_DRY_RUN');
});

test('every decision carries one canonical event key and stable ordering', () => {
  const result = preview(FIXTURE, '2026-12-06');
  const decisions = result.workflows.OVERDUE_RENT.decisions;
  const keys = decisions.map(decision => decision.event_key);
  assert.equal(new Set(keys).size, keys.length, 'event keys are unique');
  for (const decision of decisions) {
    assert.ok(PURE.isValidEventKey_(decision.event_key), decision.event_key);
    assert.equal(decision.event_key,
      `${decision.notice_type}|${decision.tenant_id}|${decision.rent_period_or_lease_end}|${decision.channel}`);
  }
  const repeated = preview(FIXTURE, '2026-12-06');
  assert.equal(JSON.stringify(repeated), JSON.stringify(result),
    'the same snapshot produces byte-identical decisions');
});

// ---------------------------------------------------------------------------
// Synthetic workbook helpers for edge cases
// ---------------------------------------------------------------------------

function settingsRows(overrides = {}) {
  const values = {
    schema_version: '1.0',
    timezone: TZ,
    LIVE_SEND_ENABLED: 'false',
    EMAIL_ENABLED: 'false',
    SMS_ENABLED: 'false',
    FEE_AUTO_POST_ENABLED: 'false',
    DRY_RUN_DEFAULT: 'true',
    OVERDUE_FEE_ONLY_ENABLED: 'false',
    REQUIRE_RECONCILIATION_READY: 'true',
    RUN_WINDOW_LOCAL: '09:00',
    DEFAULT_CURRENCY: 'USD',
    ...overrides,
  };
  return Object.keys(values).map(key => ({ key, value: values[key] }));
}

function templateRows() {
  return [
    { template_id: 'TMPL-01', notice_type: 'UPCOMING_RENT', channel: 'EMAIL',
      subject: 'Upcoming {{rent_period}}', body: 'Hello {{tenant_name}}, {{monthly_rent}} due {{due_date}}.',
      version: '1.0-test', approved_by: 'OWN-001', active: 'True' },
    { template_id: 'TMPL-02', notice_type: 'UPCOMING_RENT', channel: 'SMS',
      subject: '', body: 'TEST {{tenant_name}} {{monthly_rent}} {{due_date}}',
      version: '1.0-test', approved_by: 'OWN-001', active: 'True' },
    { template_id: 'TMPL-03', notice_type: 'OVERDUE_RENT', channel: 'EMAIL',
      subject: 'Balance {{rent_period}}',
      body: 'Hello {{tenant_name}}, rent {{unpaid_rent}}, fee {{unpaid_fee}}, total {{period_balance}}, prior {{prior_balance}} as of {{as_of_date}}.',
      version: '1.0-test', approved_by: 'OWN-001', active: 'True' },
    { template_id: 'TMPL-04', notice_type: 'OVERDUE_RENT', channel: 'SMS',
      subject: '', body: 'TEST {{tenant_name}} {{period_balance}} due {{rent_period}}',
      version: '1.0-test', approved_by: 'OWN-001', active: 'True' },
    { template_id: 'TMPL-05', notice_type: 'LEASE_RENEWAL', channel: 'EMAIL',
      subject: 'Lease ending {{lease_end_date}}',
      body: 'Hello {{tenant_name}}, your lease ends {{lease_end_date}}.',
      version: '1.0-test', approved_by: 'OWN-001', active: 'True' },
    { template_id: 'TMPL-06', notice_type: 'LEASE_RENEWAL', channel: 'SMS',
      subject: '', body: 'TEST {{tenant_name}} lease ends {{lease_end_date}}',
      version: '1.0-test', approved_by: 'OWN-001', active: 'True' },
  ];
}

function tenantRow(overrides = {}) {
  return {
    tenant_id: 'T-001', name: 'Alpha Tenant', first_name: 'Alpha', last_name: 'Tenant',
    property: 'Test Property', property_id: 'PROP-TT-01', unit: 'Unit-1',
    email: 'tenant001@rent-fixture.test', phone_e164: '+14785550101',
    city: 'Warner Robins', state: 'GA', zip: '31088', active: 'True',
    email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
    preferred_channel: 'BOTH', updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function leaseRow(overrides = {}) {
  return {
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2027-01-20', rent_cents: '150000', tenant_rent_cents: '150000',
    due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: 'FP-FIX50',
    late_fee_cents: '0',
    updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function chargeRow(overrides = {}) {
  return {
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001',
    rent_period: '2026-12', category: 'RENT', amount_cents: '150000',
    due_date: '2026-12-01', policy_id: '', status: 'POSTED',
    created_at: '2026-11-01T10:00:00-05:00', created_by: OWNER,
    unique_key: 'L-001|2026-12|RENT', note: '',
    ...overrides,
  };
}

function readyRow(overrides = {}) {
  return {
    rent_period: '2026-12', status: 'READY', ledger_revision: '1',
    marked_ready_by: OWNER, marked_ready_at: '2026-12-06T08:00:00-05:00',
    invalidated_at: '', note: '',
    ...overrides,
  };
}

function feePolicyRow(overrides = {}) {
  return {
    policy_id: 'FP-FIX50', lease_id_or_scope: 'ALL_LEASES_TEST', type: 'FIXED',
    amount_or_rate: '5000', base: 'UNPAID_RENT', effective_from: '2026-01-01',
    grace_rule: 'Assess on 6th', approved_by: 'OWN-001', active: 'True', notes: '',
    ...overrides,
  };
}

function outstandingRow(overrides = {}) {
  return {
    outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001',
    rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-12-02',
    entered_by: OWNER, updated_at: '2026-12-02T12:00:00-05:00',
    ...overrides,
  };
}

function syntheticData(overrides = {}) {
  return {
    Landlords: [{ landlord_id: 'OWN-001', business_name: 'Test Rentals LLC',
      email: OWNER, phone_e164: '+14785550199' }],
    Tenants: [tenantRow()],
    Leases: [leaseRow()],
    Charges: [chargeRow()],
    Payments: [],
    Allocations: [],
    FeePolicies: [feePolicyRow()],
    Reconciliation: [readyRow()],
    Holds: [],
    OutstandingRent: [outstandingRow()],
    Templates: templateRows(),
    SendLog: [],
    RunLog: [],
    AuditLog: [],
    Settings: settingsRows(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Upcoming rent
// ---------------------------------------------------------------------------

test('UP-02: an inactive tenant is suppressed on both channels', () => {
  const result = preview(syntheticData({ Tenants: [tenantRow({ active: 'False' })] }), '2026-11-25');
  const workflow = result.workflows.UPCOMING_RENT;
  assert.equal(decisionFor(workflow, 'EMAIL').reason_code, 'INACTIVE');
  assert.equal(decisionFor(workflow, 'SMS').reason_code, 'INACTIVE');
  assert.equal(workflow.counts.total_sendable, 0);
});

test('UP-03/UP-04: channels are independent', () => {
  const noEmail = preview(syntheticData({ Tenants: [tenantRow({ email: '' })] }), '2026-11-25');
  assert.equal(decisionFor(noEmail.workflows.UPCOMING_RENT, 'EMAIL').reason_code,
    'EMAIL_UNAVAILABLE_OR_DISABLED');
  assert.equal(decisionFor(noEmail.workflows.UPCOMING_RENT, 'SMS').reason_code, 'ELIGIBLE');

  const noConsent = preview(syntheticData({
    Tenants: [tenantRow({ sms_consent: 'False' })],
  }), '2026-11-25');
  assert.equal(decisionFor(noConsent.workflows.UPCOMING_RENT, 'EMAIL').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(noConsent.workflows.UPCOMING_RENT, 'SMS').reason_code,
    'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');

  const optedOut = preview(syntheticData({
    Tenants: [tenantRow({ sms_opt_out: 'True' })],
  }), '2026-11-25');
  assert.equal(decisionFor(optedOut.workflows.UPCOMING_RENT, 'SMS').reason_code,
    'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');
});

test('UP-03: blank or malformed SMS consent never authorizes the SMS channel', () => {
  const blank = preview(syntheticData({
    Tenants: [tenantRow({ sms_consent: '' })],
  }), '2026-11-25');
  assert.equal(decisionFor(blank.workflows.UPCOMING_RENT, 'EMAIL').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(blank.workflows.UPCOMING_RENT, 'SMS').reason_code,
    'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');

  const malformed = preview(syntheticData({
    Tenants: [tenantRow({ sms_consent: 'YES' })],
  }), '2026-11-25');
  assert.equal(decisionFor(malformed.workflows.UPCOMING_RENT, 'SMS').reason_code,
    'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');
});

test('UP-06: upcoming rent no longer requires a POSTED next-period charge', () => {
  const email = decisionFor(preview(syntheticData({ Charges: [] }), '2026-11-25')
    .workflows.UPCOMING_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.amount_snapshot_cents, 150000, 'the covering lease rent is the amount');
  assert.equal(email.due_date, '2026-12-01');
});

test('UP-07: duplicate rent charges neither suppress nor inflate the lease-based amount', () => {
  const duplicate = preview(syntheticData({
    Charges: [chargeRow(), chargeRow({ charge_id: 'C-00002', unique_key: 'L-001|2026-12|RENT-2' })],
  }), '2026-11-25');
  const email = decisionFor(duplicate.workflows.UPCOMING_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.amount_snapshot_cents, 150000);
  assert.equal(duplicate.workflows.UPCOMING_RENT.warnings.some(
    warning => warning.type === 'DUPLICATE_RENT_CHARGE'), false);
});

test('UP-08 / PD-01: an ordinary upcoming reminder is not suppressed by a financial hold', () => {
  const data = syntheticData({
    Holds: [{ hold_id: 'HLD-001', tenant_id: 'T-001', rent_period_or_lease_id: '2026-12',
      reason: 'Dispute', active: 'True', created_at: '2026-11-12T10:00:00-05:00', cleared_at: '' }],
  });
  const workflow = preview(data, '2026-11-25').workflows.UPCOMING_RENT;
  const email = decisionFor(workflow, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.deepEqual(Array.from(email.hold_ids), ['HLD-001']);
  assert.equal(email.hold_applied, false);
  assert.ok(email.warnings.some(warning => warning.type === 'FINANCIAL_HOLD_NOT_APPLIED_TO_UPCOMING_REMINDER'));
});

test('UP-09: an accepted event key blocks only its own channel', () => {
  const data = syntheticData({
    SendLog: [{ event_key: 'UPCOMING_RENT|T-001|2026-12|EMAIL', notice_type: 'UPCOMING_RENT',
      tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', channel: 'EMAIL',
      status: 'ACCEPTED', attempted_at: '2026-11-25T09:00:00-05:00', updated_at: '2026-11-25T09:00:00-05:00' }],
  });
  const workflow = preview(data, '2026-11-25').workflows.UPCOMING_RENT;
  assert.equal(decisionFor(workflow, 'EMAIL').reason_code, 'ALREADY_SUBMITTED');
  assert.equal(decisionFor(workflow, 'SMS').reason_code, 'ELIGIBLE');
});

test('UP-10: the lease rent is authoritative even when a charge differs', () => {
  const data = syntheticData({
    Charges: [chargeRow({ amount_cents: '149000' })],
  });
  const email = decisionFor(preview(data, '2026-11-25').workflows.UPCOMING_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.amount_snapshot_cents, 150000);
  assert.equal(email.warnings.some(warning => warning.type === 'RENT_CHARGE_MISMATCH'), false);
});

test('UP-11: an active tenant with no covering lease is NO_ELIGIBLE_LEASE', () => {
  const data = syntheticData({
    Leases: [leaseRow({ end_date: '2026-10-31' })],
    Charges: [chargeRow({ rent_period: '2026-10' })],
  });
  assert.equal(decisionFor(preview(data, '2026-11-25').workflows.UPCOMING_RENT, 'EMAIL').reason_code,
    'NO_ELIGIBLE_LEASE');
});

test('UP-12: one tenant cannot alter another tenant decision', () => {
  const data = syntheticData({
    Tenants: [
      tenantRow(),
      tenantRow({ tenant_id: 'T-002', name: 'Beta Tenant', email: 'not-an-email' }),
    ],
    Leases: [leaseRow(), leaseRow({ lease_id: 'L-002', tenant_id: 'T-002' })],
    Charges: [chargeRow(), chargeRow({
      charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', unique_key: 'L-002|2026-12|RENT',
    })],
  });
  const workflow = preview(data, '2026-11-25').workflows.UPCOMING_RENT;
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-001').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-002').reason_code, 'EMAIL_UNAVAILABLE_OR_DISABLED');
  assert.equal(decisionFor(workflow, 'SMS', 'T-002').reason_code, 'ELIGIBLE');
});

test('UP-13 / F1: a superseded predecessor never supplies the upcoming amount', () => {
  const data = syntheticData({
    Leases: [
      leaseRow({ lease_id: 'L-001', end_date: '2026-12-31', rent_cents: '150000',
        superseded_by_lease_id: 'L-002' }),
      leaseRow({ lease_id: 'L-002', start_date: '2026-12-01', end_date: '2027-12-31',
        rent_cents: '160000', tenant_rent_cents: '160000', superseded_by_lease_id: '' }),
    ],
    Charges: [chargeRow({ lease_id: 'L-001', unique_key: 'L-001|2026-12|RENT' })],
  });
  const email = decisionFor(preview(data, '2026-11-25').workflows.UPCOMING_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.lease_id, 'L-002');
  assert.equal(email.amount_snapshot_cents, 160000, 'the covering lease Tenant Rent is authoritative');
});

test('UP-14 / F1: extra charges under other leases never suppress or inflate the notice', () => {
  const data = syntheticData({
    Leases: [
      leaseRow({ lease_id: 'L-001', superseded_by_lease_id: 'L-002' }),
      leaseRow({ lease_id: 'L-002', start_date: '2026-12-01', end_date: '2027-12-31',
        superseded_by_lease_id: '' }),
    ],
    Charges: [
      chargeRow({ lease_id: 'L-001', unique_key: 'L-001|2026-12|RENT' }),
      chargeRow({ charge_id: 'C-00002', lease_id: 'L-003', unique_key: 'L-003|2026-12|RENT' }),
    ],
  });
  const email = decisionFor(preview(data, '2026-11-25').workflows.UPCOMING_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.amount_snapshot_cents, 150000);
});

test('UP-16: a lease with no valid Tenant Rent is suppressed, never guessed', () => {
  // INC-10 (FR-03): the upcoming amount is Tenant Rent. An unrecorded or
  // malformed Tenant Rent is TENANT_RENT_UNKNOWN; an explicit zero is a fully
  // subsidized tenant (NO_TENANT_RENT). Neither invents an amount.
  for (const tenantRent of ['', '-150000', '1500.5', 'not-cents']) {
    const email = decisionFor(preview(syntheticData({
      Leases: [leaseRow({ tenant_rent_cents: tenantRent })],
      Charges: [],
    }), '2026-11-25').workflows.UPCOMING_RENT, 'EMAIL');
    assert.equal(email.reason_code, 'TENANT_RENT_UNKNOWN', `tenant_rent=${JSON.stringify(tenantRent)}`);
    assert.equal(email.amount_snapshot_cents, 0, 'no amount is invented');
    assert.match(email.reason_detail, /no recorded Tenant Rent/);
  }

  const zero = decisionFor(preview(syntheticData({
    Leases: [leaseRow({ tenant_rent_cents: '0' })],
    Charges: [],
  }), '2026-11-25').workflows.UPCOMING_RENT, 'EMAIL');
  assert.equal(zero.reason_code, 'NO_TENANT_RENT', 'fully subsidized tenant receives no demand');
  assert.equal(zero.amount_snapshot_cents, 0);
});

test('UP-17: 2026-12-26 previews 2027-01 from lease rent with no charges or SMS consent', () => {
  const data = syntheticData({
    Charges: [],
    Tenants: [tenantRow({ sms_consent: 'False' })],
  });
  const result = preview(data, '2026-12-26');
  assert.equal(result.success, true, JSON.stringify(result.errors));
  assert.deepEqual(Array.from(result.due_types), ['UPCOMING_RENT']);
  const workflow = result.workflows.UPCOMING_RENT;
  assert.equal(workflow.target_period, '2027-01');

  const email = decisionFor(workflow, 'EMAIL', 'T-001');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.rent_period_or_lease_end, '2027-01');
  assert.equal(email.amount_snapshot_cents, 150000);
  assert.equal(email.due_date, '2027-01-01');

  assert.equal(decisionFor(workflow, 'SMS', 'T-001').reason_code,
    'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');
});

// ---------------------------------------------------------------------------
// Overdue rent
// ---------------------------------------------------------------------------

test('OV-01: a positive snapshot + configured fee is eligible regardless of reconciliation', () => {
  const data = syntheticData({
    Leases: [leaseRow({ late_fee_cents: '5000' })],
    Reconciliation: [readyRow({ status: 'OPEN' })],
  });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE', 'reconciliation no longer gates overdue');
  assert.equal(email.amount_snapshot_cents, 45000);
  assert.equal(email.amount_breakdown.unpaid_rent_cents, 40000);
  assert.equal(email.amount_breakdown.unpaid_fee_cents, 5000);
});

test('OV-02: an unpaid tenant with no configured Late Fee Amount is rent-only, never a fee', () => {
  // The lease keeps a legacy policy link; INC-10 provides no fallback to it.
  const data = syntheticData({ Leases: [leaseRow({ late_fee_policy_id: 'FP-FIX50', late_fee_cents: '0' })] });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.equal(email.amount_snapshot_cents, 40000);
  assert.equal(email.amount_breakdown.unpaid_fee_cents, 0);
  assert.ok(email.warnings.some(warning => warning.type === 'LATE_FEE_NOT_CONFIGURED'));
});

test('OV-03: a missing snapshot produces no overdue reminder and no warning', () => {
  const data = syntheticData({ OutstandingRent: [] });
  const workflow = preview(data, '2026-12-06').workflows.OVERDUE_RENT;
  const email = decisionFor(workflow, 'EMAIL');
  assert.equal(email.reason_code, 'NO_OUTSTANDING_BALANCE');
  assert.equal(email.decision, 'SUPPRESS',
    'a tenant with no unpaid-rent entry is not reported late');
  assert.equal(email.amount_snapshot_cents, 0);
  assert.equal(workflow.warnings.length, 0);
});

test('OV-03b: a previous-month entry never carries into the current month', () => {
  const data = syntheticData({
    OutstandingRent: [outstandingRow({
      rent_period: '2026-11', as_of_date: '2026-11-20',
    })],
  });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'NO_OUTSTANDING_BALANCE');
  assert.equal(email.decision, 'SUPPRESS');
  assert.equal(email.amount_snapshot_cents, 0);
});

test('OV-04: a stale snapshot is held', () => {
  const data = syntheticData({ OutstandingRent: [outstandingRow({ as_of_date: '2026-11-20' })] });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'OUTSTANDING_BALANCE_STALE');
  assert.equal(email.decision, 'HOLD');
  assert.equal(email.amount_snapshot_cents, 0);
});

test('OV-05: a paid snapshot suppresses even when prior ledger debt exists', () => {
  const data = syntheticData({
    OutstandingRent: [outstandingRow({ amount_cents: '0' })],
    Charges: [chargeRow(), chargeRow({ charge_id: 'C-00002', rent_period: '2026-11',
      due_date: '2026-11-01', unique_key: 'L-001|2026-11|RENT' })],
  });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'OUTSTANDING_PAID');
  assert.equal(email.amount_snapshot_cents, 0);
});

test('OV-06: a tenant-scoped hold suppresses only that tenant', () => {
  const data = syntheticData({
    Tenants: [tenantRow(), tenantRow({ tenant_id: 'T-002', name: 'Beta Tenant' })],
    Leases: [leaseRow(), leaseRow({ lease_id: 'L-002', tenant_id: 'T-002' })],
    OutstandingRent: [
      outstandingRow(),
      outstandingRow({ outstanding_id: 'OST-00002', tenant_id: 'T-002', lease_id: 'L-002' }),
    ],
    Holds: [{ hold_id: 'HLD-001', tenant_id: 'T-002', rent_period_or_lease_id: '2026-12',
      reason: 'Dispute', active: 'True', created_at: '2026-11-12T10:00:00-05:00', cleared_at: '' }],
  });
  const workflow = preview(data, '2026-12-06').workflows.OVERDUE_RENT;
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-001').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-002').reason_code, 'TENANT_HOLD');
});

test('OV-07: SendLog statuses are classified without blind retry', () => {
  function withStatus(status) {
    return syntheticData({
      SendLog: [{ event_key: 'OVERDUE_RENT|T-001|2026-12|EMAIL', notice_type: 'OVERDUE_RENT',
        tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', channel: 'EMAIL',
        status, attempted_at: '2026-12-06T09:00:00-05:00', updated_at: '2026-12-06T09:00:00-05:00' }],
    });
  }
  assert.equal(decisionFor(preview(withStatus('ACCEPTED'), '2026-12-06').workflows.OVERDUE_RENT,
    'EMAIL').reason_code, 'ALREADY_SUBMITTED');
  assert.equal(decisionFor(preview(withStatus('FAILED'), '2026-12-06').workflows.OVERDUE_RENT,
    'EMAIL').reason_code, 'PRIOR_FAILED_OWNER_RETRY_REQUIRED');
  assert.equal(decisionFor(preview(withStatus('SUPPRESSED'), '2026-12-06').workflows.OVERDUE_RENT,
    'EMAIL').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(preview(withStatus('SOMETHING_ELSE'), '2026-12-06').workflows.OVERDUE_RENT,
    'EMAIL').reason_code, 'SENDLOG_STATUS_UNKNOWN');
});

test('OV-08: a hold on another period has no effect', () => {
  const data = syntheticData({
    Holds: [{ hold_id: 'HLD-001', tenant_id: 'T-001', rent_period_or_lease_id: '2026-11',
      reason: 'November only', active: 'True', created_at: '2026-11-12T10:00:00-05:00', cleared_at: '' }],
  });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
});

// ---------------------------------------------------------------------------
// Lease renewal
// ---------------------------------------------------------------------------

test('RN-07: an invalid lease end date is explicit and fails closed', () => {
  const data = syntheticData({
    Tenants: [tenantRow(), tenantRow({ tenant_id: 'T-002', name: 'Beta Tenant' })],
    Leases: [leaseRow(), leaseRow({ lease_id: 'L-002', tenant_id: 'T-002', end_date: '2027-02-30' })],
  });
  const workflow = preview(data, '2026-10-20').workflows.LEASE_RENEWAL;
  assert.equal(workflow.decisions.length, 4);
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-002').reason_code, 'INVALID_LEASE_END_DATE');
});

test('RN-08 / PD-01: a renewal reminder is not suppressed by a lease-scoped hold', () => {
  const data = syntheticData({
    Holds: [{ hold_id: 'HLD-001', tenant_id: 'T-001', rent_period_or_lease_id: 'L-001',
      reason: 'Dispute', active: 'True', created_at: '2026-11-12T10:00:00-05:00', cleared_at: '' }],
  });
  const email = decisionFor(preview(data, '2026-10-20').workflows.LEASE_RENEWAL, 'EMAIL');
  assert.equal(email.reason_code, 'ELIGIBLE');
  assert.deepEqual(Array.from(email.hold_ids), ['HLD-001']);
  assert.equal(email.hold_applied, false);
  assert.ok(email.warnings.some(warning => warning.type === 'FINANCIAL_HOLD_NOT_APPLIED_TO_RENEWAL_REMINDER'));
});

test('RN-09 / PD-12: a corrected end date makes a new key but holds a repeat for review', () => {
  const data = syntheticData({
    SendLog: [{ event_key: 'LEASE_RENEWAL|L-001|2026-11-30|EMAIL', notice_type: 'LEASE_RENEWAL',
      tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-11-30', channel: 'EMAIL',
      status: 'ACCEPTED', attempted_at: '2026-11-20T09:00:00-05:00',
      updated_at: '2026-11-20T09:00:00-05:00' }],
  });
  const workflow = preview(data, '2026-10-20').workflows.LEASE_RENEWAL;
  const email = decisionFor(workflow, 'EMAIL');
  assert.equal(email.event_key, 'LEASE_RENEWAL|L-001|2027-01-20|EMAIL');
  assert.equal(email.reason_code, 'CORRECTED_END_DATE_OWNER_REVIEW');
  assert.equal(email.decision, 'HOLD');
  assert.ok(email.warnings.some(warning => warning.type === 'CORRECTED_END_DATE_OWNER_REVIEW'));
  assert.equal(decisionFor(workflow, 'SMS').reason_code, 'ELIGIBLE');
});

test('PD-13: FUTURE leases are excluded from renewal candidates', () => {
  const data = syntheticData({
    Leases: [
      leaseRow(),
      leaseRow({ lease_id: 'L-002', start_date: '2027-02-01', end_date: '2028-01-31',
        status: 'FUTURE', renewal_status: 'SIGNED' }),
    ],
  });
  const workflow = preview(data, '2026-10-20').workflows.LEASE_RENEWAL;
  assert.equal(workflow.decisions.length, 2, 'only the ACTIVE lease is considered');
  assert.ok(workflow.decisions.every(decision => decision.lease_id === 'L-001'));
});

test('RN-11: the three-calendar-month date is the only eligible run date', () => {
  // End 31 May 2027 clamps to 28 February 2027, not 2 March.
  const data = syntheticData({ Leases: [leaseRow({ end_date: '2027-05-31' })] });

  const exact = preview(data, '2027-02-28');
  assert.deepEqual(Array.from(exact.due_types), ['LEASE_RENEWAL']);
  assert.equal(decisionFor(exact.workflows.LEASE_RENEWAL, 'EMAIL', 'T-001').reason_code,
    'ELIGIBLE');

  assert.equal(Array.from(preview(data, '2027-02-27').due_types).includes('LEASE_RENEWAL'),
    false, 'not eligible before the reminder date');
  assert.equal(Array.from(preview(data, '2027-03-01').due_types).includes('LEASE_RENEWAL'),
    false, 'no retroactive reminder after the reminder date');
});

test('RN-12: declined, terminated, superseded and already-ended leases are not reminded', () => {
  const tenants = [
    tenantRow(),
    tenantRow({ tenant_id: 'T-002' }),
    tenantRow({ tenant_id: 'T-003' }),
    tenantRow({ tenant_id: 'T-004' }),
    tenantRow({ tenant_id: 'T-005' }),
  ];
  const end = '2027-05-31';
  const data = syntheticData({
    Tenants: tenants,
    Leases: [
      leaseRow({ end_date: end, renewal_status: 'PENDING' }),
      leaseRow({ lease_id: 'L-002', tenant_id: 'T-002', end_date: end, renewal_status: 'DECLINED' }),
      leaseRow({ lease_id: 'L-003', tenant_id: 'T-003', end_date: end, renewal_status: 'TERMINATED' }),
      leaseRow({ lease_id: 'L-004', tenant_id: 'T-004', end_date: end,
        renewal_status: 'PENDING', superseded_by_lease_id: 'L-005' }),
      leaseRow({ lease_id: 'L-005', tenant_id: 'T-005', end_date: '2026-01-31',
        renewal_status: 'PENDING' }),
    ],
  });
  const workflow = preview(data, '2027-02-28').workflows.LEASE_RENEWAL;

  assert.equal(decisionFor(workflow, 'EMAIL', 'T-001').reason_code, 'ELIGIBLE');
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-002').reason_code, 'RENEWAL_CLOSED');
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-003').reason_code, 'RENEWAL_CLOSED');
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-004').reason_code, 'RENEWAL_CLOSED');
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-005').reason_code, 'INVALID_LEASE_END_DATE');
});

test('RN-13: a previously recorded renewal send is never repeated', () => {
  const data = syntheticData({
    Leases: [leaseRow({ end_date: '2027-05-31' })],
    SendLog: [{
      event_key: 'LEASE_RENEWAL|L-001|2027-05-31|EMAIL', notice_type: 'LEASE_RENEWAL',
      tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2027-05-31', channel: 'EMAIL',
      status: 'ACCEPTED', attempted_at: '2026-12-01T09:00:00-05:00',
      updated_at: '2026-12-01T09:00:00-05:00',
    }],
  });
  const workflow = preview(data, '2027-02-28').workflows.LEASE_RENEWAL;
  assert.equal(decisionFor(workflow, 'EMAIL', 'T-001').reason_code, 'ALREADY_SUBMITTED');
  assert.equal(decisionFor(workflow, 'SMS', 'T-001').reason_code, 'ELIGIBLE',
    'the channels keep independent event keys');
});

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

test('TPL-01: the allowlisted placeholders are substituted exactly', () => {
  const selected = PURE.selectNotificationTemplate_(templateRows(), 'UPCOMING_RENT', 'EMAIL');
  const rendered = PURE.renderNotificationTemplate_(selected.template, {
    tenant_name: 'Alpha Tenant', rent_period: '2026-12', monthly_rent: '$1500.00',
    due_date: '2026-12-01',
  });
  assert.equal(rendered.ok, true);
  assert.equal(rendered.subject, 'Upcoming 2026-12');
  assert.equal(rendered.body, 'Hello Alpha Tenant, $1500.00 due 2026-12-01.');
});

test('TPL-02: an unknown or malformed placeholder is TEMPLATE_INVALID', () => {
  const unknown = PURE.renderNotificationTemplate_(
    { subject: '', body: 'Hello {{unknown_field}}', channel: 'EMAIL' }, {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reasonCode, 'TEMPLATE_INVALID');

  const malformed = PURE.renderNotificationTemplate_(
    { subject: '', body: 'Hello {{tenant_name', channel: 'EMAIL' }, {});
  assert.equal(malformed.ok, false);
  assert.equal(malformed.reasonCode, 'TEMPLATE_INVALID');
});

test('TPL-03/TPL-04: selection fails closed on missing, inactive or duplicate copy', () => {
  assert.equal(PURE.selectNotificationTemplate_([], 'UPCOMING_RENT', 'EMAIL').reasonCode,
    'TEMPLATE_MISSING');
  assert.equal(PURE.selectNotificationTemplate_(
    [templateRows()[0]], 'UPCOMING_RENT', 'SMS').reasonCode, 'TEMPLATE_MISSING');
  assert.equal(PURE.selectNotificationTemplate_(
    [{ ...templateRows()[0], active: 'False' }], 'UPCOMING_RENT', 'EMAIL').reasonCode,
    'TEMPLATE_MISSING');
  assert.equal(PURE.selectNotificationTemplate_(
    [templateRows()[0], { ...templateRows()[0], template_id: 'TMPL-99' }],
    'UPCOMING_RENT', 'EMAIL').reasonCode, 'TEMPLATE_CONFLICT');
  assert.equal(PURE.selectNotificationTemplate_(
    [{ ...templateRows()[0], approved_by: '' }], 'UPCOMING_RENT', 'EMAIL').reasonCode,
    'TEMPLATE_NOT_APPROVED');
});

test('TPL-06: a long SMS reports segmentation without truncation', () => {
  const body = 'A'.repeat(200);
  const rendered = PURE.renderNotificationTemplate_(
    { subject: '', body, channel: 'SMS' }, {});
  assert.equal(rendered.ok, true);
  assert.equal(rendered.body.length, 200);
  assert.ok(rendered.warnings.some(warning => warning.type === 'SMS_SEGMENTATION'));
});

test('TPL-08: prior balance is never merged into the snapshot overdue amount', () => {
  const data = syntheticData({
    Leases: [leaseRow({ late_fee_cents: '5000' })],
    Charges: [chargeRow(), chargeRow({ charge_id: 'C-00002', rent_period: '2026-11',
      due_date: '2026-11-01', unique_key: 'L-001|2026-11|RENT' })],
  });
  const email = decisionFor(preview(data, '2026-12-06').workflows.OVERDUE_RENT, 'EMAIL');
  assert.ok(email.body_preview.includes('total $450.00'),
    'total is the accountant snapshot rent plus the computed fee only');
  assert.ok(email.body_preview.includes('prior $0.00'),
    'prior balance stays separate and is never merged into the overdue amount');
});

test('TPL-09: evidence masks recipients', () => {
  assert.equal(PURE.maskNotificationRecipient_('EMAIL', 'tenant001@rent-fixture.test'),
    'te***@rent-fixture.test');
  assert.equal(PURE.maskNotificationRecipient_('SMS', '+14785550101'), '***0101');
});

// ---------------------------------------------------------------------------
// Idempotency and state machine
// ---------------------------------------------------------------------------

test('ID-01/ID-03: dry-run ids are deterministic and force adds a sequence', () => {
  assert.equal(PURE.buildDryRunRunId_('2026-12-06', 'OVERDUE_RENT', 1),
    'RUN-20261206-OVERDUE_RENT-DRY');
  assert.equal(PURE.buildDryRunRunId_('2026-12-06', 'OVERDUE_RENT', 2),
    'RUN-20261206-OVERDUE_RENT-DRY' + '-R2');
});

test('ID-04/ID-05: reservation is single-winner and transitions are guarded', () => {
  const first = PURE.planReservation_([], 'OVERDUE_RENT|T-001|2026-12|EMAIL', 'RUN-1',
    'OVERDUE_RENT', 'T-001', 'L-001', '2026-12', 'EMAIL', 'te***@rent-fixture.test',
    1000, '1.0', OWNER, FIXED_NOW);
  assert.equal(first.reserved, true);
  assert.equal(first.row.status, 'RESERVED');
  const second = PURE.planReservation_([first.row], 'OVERDUE_RENT|T-001|2026-12|EMAIL',
    'RUN-1', 'OVERDUE_RENT', 'T-001', 'L-001', '2026-12', 'EMAIL', '', 1000, '1.0', OWNER, FIXED_NOW);
  assert.equal(second.reserved, false);
  assert.equal(second.reasonCode, 'ALREADY_SUBMITTED');

  assert.equal(PURE.evaluateSendStateTransition_('', 'RESERVED').allowed, true);
  assert.equal(PURE.evaluateSendStateTransition_('RESERVED', 'SUBMITTING').allowed, true);
  assert.equal(PURE.evaluateSendStateTransition_('SUBMITTING', 'ACCEPTED').allowed, true);
  assert.equal(PURE.evaluateSendStateTransition_('SUBMITTING', 'UNKNOWN_REVIEW').allowed, true);
  assert.equal(PURE.evaluateSendStateTransition_('ACCEPTED', 'DELIVERED').allowed, true);
  assert.equal(PURE.evaluateSendStateTransition_('RESERVED', 'ACCEPTED').allowed, false);
  assert.equal(PURE.evaluateSendStateTransition_('ACCEPTED', 'FAILED').allowed, false);
  assert.equal(PURE.evaluateSendStateTransition_('SUBMITTING', 'UNKNOWN_REVIEW').requiresOwnerReview, true);
});

test('ID-09: duplicate SendLog rows for one key fail closed', () => {
  const classification = PURE.classifyEventKeySendLog_([
    { event_key: 'K', status: 'ACCEPTED' },
    { event_key: 'K', status: 'FAILED' },
  ], 'K');
  assert.equal(classification.duplicate, true);
  assert.equal(classification.reasonCode, 'DUPLICATE_SENDLOG_KEY');
  assert.equal(classification.blocking, true);
});

// ---------------------------------------------------------------------------
// Dry-run evidence, workbook integration and security
// ---------------------------------------------------------------------------

class MockSheet {
  constructor(name) { this.name = name; this.rows = []; }
  getName() { return this.name; }
  getLastRow() {
    let last = 1;
    for (let r = 0; r < this.rows.length; r++) {
      if ((this.rows[r] || []).some(value => value !== '' && value !== null && value !== undefined)) {
        last = r + 1;
      }
    }
    return last;
  }
  getLastColumn() {
    let last = 0;
    for (const row of this.rows) { last = Math.max(last, (row || []).length); }
    return last;
  }
  getRange(row, col, numRows, numCols) { return new MockRange(this, row, col, numRows || 1, numCols || 1); }
  getDataRange() {
    return new MockRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
  }
}

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet; this.row = row; this.col = col;
    this.numRows = numRows; this.numCols = numCols;
  }
  getValues() {
    const result = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr = [];
      for (let c = 0; c < this.numCols; c++) {
        const rowIndex = this.row + r - 1;
        const colIndex = this.col + c - 1;
        const row = this.sheet.rows[rowIndex];
        rowArr.push(row !== undefined && row[colIndex] !== undefined ? row[colIndex] : '');
      }
      result.push(rowArr);
    }
    return result;
  }
  setValues(data) {
    this.sheet.shared.writes++;
    this.sheet.shared.events.push('write');
    for (let r = 0; r < data.length; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.rows.length <= rowIndex) { this.sheet.rows.push([]); }
      for (let c = 0; c < data[r].length; c++) {
        this.sheet.rows[rowIndex][this.col + c - 1] = data[r][c];
      }
    }
  }
  clearContent() {}
  setFontWeight() {}
  setNumberFormat() {}
}

class MockSpreadsheet {
  constructor(name, shared) {
    this.name = name; this.shared = shared; this.sheets = {};
  }
  getId() { return 'mock-notifications'; }
  getName() { return this.name; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) { const sheet = new MockSheet(name); sheet.shared = this.shared; this.sheets[name] = sheet; return sheet; }
  getSheets() { return Object.values(this.sheets); }
  getSpreadsheetTimeZone() { return TZ; }
}

function createWorkbookRuntime(options = {}) {
  const shared = { writes: 0, events: [] };
  const ss = new MockSpreadsheet('notifications-test', shared);
  const properties = {
    APP_ENV: 'DEV', ADMIN_EMAIL: options.adminEmail || OWNER,
    APP_TIME_ZONE: TZ, ...(options.properties || {}),
  };
  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { shared.events.push('lock'); return true; },
        releaseLock: () => shared.events.push('release'),
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => { shared.events.push('open'); return ss; },
      openById: () => { shared.events.push('open'); return ss; },
      flush: () => shared.events.push('flush'),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...properties }),
        getProperty: key => (properties[key] !== undefined ? properties[key] : null),
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail() { return options.active || OWNER; } }),
      getEffectiveUser: () => ({ getEmail: () => options.effective || OWNER }),
      getScriptTimeZone: () => TZ,
    },
    ...(options.triggers ? {
      ScriptApp: {
        EventType: { CLOCK: 'CLOCK' },
        getProjectTriggers: () => options.triggers,
      },
    } : {}),
    Utilities: { sleep: () => {} },
    Logger: { log: () => {} },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({}) }) },
    console,
  };
  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  for (const tabName of context.getAllTabNames_()) {
    const sheet = ss.insertSheet(tabName);
    const columns = context.getAllTabColumns_(tabName);
    sheet.rows = [columns.slice()];
    for (const row of (options.tabs || FIXTURE)[tabName] || []) {
      sheet.rows.push(columns.map(column => (row[column] !== undefined ? row[column] : '')));
    }
  }
  return { context, ss, shared };
}

function rowsOf(ss, tabName) {
  const sheet = ss.getSheetByName(tabName);
  if (!sheet) { return []; }
  const headers = sheet.rows[0] || [];
  return sheet.rows.slice(1).map(row => {
    const object = {};
    headers.forEach((header, index) => { object[header] = row[index] === undefined ? '' : row[index]; });
    return object;
  });
}

test('RUN-01/RUN-04/RUN-05: a recorded dry run writes only RunLog and AuditLog', () => {
  const { context, ss, shared } = createWorkbookRuntime();
  const sendLogBefore = rowsOf(ss, 'SendLog').length;
  const runLogBefore = rowsOf(ss, 'RunLog').length;
  const auditBefore = rowsOf(ss, 'AuditLog').length;

  const result = context.runNotificationDryRun('2026-12-06');
  assert.equal(result.success, true, JSON.stringify(result.errors));
  assert.equal(result.workflows.OVERDUE_RENT.counts.total_sendable, 57);
  assert.equal(rowsOf(ss, 'SendLog').length, sendLogBefore, 'no SendLog writes in a dry run');
  assert.equal(rowsOf(ss, 'RunLog').length, runLogBefore + 1);
  assert.equal(rowsOf(ss, 'AuditLog').length, auditBefore + 1);
  assert.ok(shared.writes > 0);

  const run = rowsOf(ss, 'RunLog').find(row => row.run_id === 'RUN-20261206-OVERDUE_RENT-DRY');
  assert.ok(run);
  assert.equal(run.status, 'DRY_RUN_COMPLETE');
  assert.equal(String(run.sent_count), '0');
  assert.equal(String(run.eligible_count), '32');
  assert.equal(String(run.held_count), '43');

  const audit = rowsOf(ss, 'AuditLog').find(row => row.action === 'NOTIFICATION_DRY_RUN');
  assert.ok(audit);
  assert.equal(audit.entity_type, 'NOTIFICATION_RUN');
  assert.ok(audit.after_redacted.includes('OVERDUE_RENT'));
  assert.equal(audit.after_redacted.includes('tenant001@rent-fixture.test'), false,
    'raw email addresses never reach evidence');
  assert.equal(audit.after_redacted.includes('+14785550101'), false,
    'raw phone numbers never reach evidence');

  const repeated = context.runNotificationDryRun('2026-12-06');
  assert.equal(rowsOf(ss, 'RunLog').length, runLogBefore + 1, 'idempotent evidence');
  assert.equal(repeated.already_recorded.OVERDUE_RENT, 'RUN-20261206-OVERDUE_RENT-DRY');

  const forced = context.runNotificationDryRun('2026-12-06', { force: true, reason: 'Owner re-check' });
  assert.equal(rowsOf(ss, 'RunLog').length, runLogBefore + 2);
  assert.equal(forced.recorded.OVERDUE_RENT, 'RUN-20261206-OVERDUE_RENT-DRY' + '-R2');
});

test('concurrent-safe evidence: writes are flushed before the lock is released', () => {
  const { context, shared } = createWorkbookRuntime();
  context.runNotificationDryRun('2026-12-06');

  const firstWrite = shared.events.indexOf('write');
  const flush = shared.events.indexOf('flush');
  const release = shared.events.indexOf('release');
  assert.ok(firstWrite !== -1, 'the run writes evidence');
  assert.ok(flush > firstWrite,
    `flush must follow the evidence writes: ${JSON.stringify(shared.events)}`);
  assert.ok(release > flush,
    `flush must happen while the lock is still held: ${JSON.stringify(shared.events)}`);
});

test('recorded runs acquire the lock before the first workbook read', () => {
  const { context, shared } = createWorkbookRuntime();
  context.runNotificationDryRun('2026-12-06');

  const lock = shared.events.indexOf('lock');
  const firstOpen = shared.events.indexOf('open');
  assert.ok(lock !== -1, 'the recorded run takes the script lock');
  assert.ok(firstOpen > lock,
    `the snapshot must be read inside the lock: ${JSON.stringify(shared.events.slice(0, 6))}`);
});

test('forced dry runs require a reason and still cannot send', () => {
  const { context, ss } = createWorkbookRuntime();
  const runLogBefore = rowsOf(ss, 'RunLog').length;
  const result = context.runNotificationDryRun('2026-12-06', { force: true });
  assert.equal(result.success, false);
  assert.equal(result.error_code, 'FORCE_REASON_REQUIRED');
  assert.equal(rowsOf(ss, 'RunLog').length, runLogBefore);
});

test('free-text force reasons are redacted in audit evidence', () => {
  const { context, ss } = createWorkbookRuntime();
  context.runNotificationDryRun('2026-12-06', {
    force: true,
    reason: 'Owner check tenant001@rent-fixture.test +14785550101',
  });
  const audits = rowsOf(ss, 'AuditLog').filter(row => row.action === 'NOTIFICATION_DRY_RUN');
  const forced = audits[audits.length - 1];
  assert.ok(forced);
  assert.equal(forced.after_redacted.includes('tenant001@rent-fixture.test'), false);
  assert.equal(forced.after_redacted.includes('+14785550101'), false);
  assert.equal(String(forced.reason).includes('tenant001@rent-fixture.test'), false);
  assert.equal(String(forced.reason).includes('+14785550101'), false);
  assert.ok(forced.after_redacted.includes('[redacted-email]'));
  assert.ok(forced.after_redacted.includes('[redacted-phone]'));
});

test('RUN-02: no due workflow records DRY_RUN_NO_WORKFLOW, never a silent run', () => {
  const { context, ss } = createWorkbookRuntime();
  const auditBefore = rowsOf(ss, 'AuditLog').length;
  const result = context.runNotificationDryRun('2026-11-22');
  assert.equal(result.success, true);
  assert.deepEqual(Array.from(result.due_types), []);
  const run = rowsOf(ss, 'RunLog').find(row => row.run_id === 'RUN-20261122-NONE-DRY');
  assert.ok(run);
  assert.equal(run.status, 'DRY_RUN_NO_WORKFLOW');
  assert.equal(rowsOf(ss, 'AuditLog').length, auditBefore + 1);
});

test('RUN-03: a live-delivery flag refuses the run and records DRY_RUN_FAILED', () => {
  const tabs = fixtureData();
  tabs.Settings = tabs.Settings.map(row =>
    row.key === 'LIVE_SEND_ENABLED' ? { ...row, value: 'true' } : row);
  const { context, ss } = createWorkbookRuntime({ tabs });
  const result = context.runNotificationDryRun('2026-12-06');
  assert.equal(result.success, false);
  assert.equal(result.error_code, 'CONFIG_CONFLICT');
  const run = rowsOf(ss, 'RunLog').find(row => row.status === 'DRY_RUN_FAILED');
  assert.ok(run);
  assert.equal(rowsOf(ss, 'SendLog').length, fixtureData().SendLog.length);
});

test('a missing or invalid time zone fails closed', () => {
  const tabs = fixtureData();
  tabs.Settings = tabs.Settings.filter(row => row.key !== 'timezone');
  createWorkbookRuntime({ tabs, properties: { APP_TIME_ZONE: '' } });
  // The script time zone is America/New_York in this runtime, so the workbook
  // preview stays valid. The pure resolver has no such fallback by default.
  assert.equal(PURE.buildNotificationPreview_(tabs, '2026-12-06', {
    timeZone: '', scriptProperties: {},
  }).error_code, 'TIME_ZONE_UNAVAILABLE');
});

test('previewNotifications is read-only and returns the oracle counts', () => {
  const { context, ss, shared } = createWorkbookRuntime();
  shared.writes = 0;
  const result = context.previewNotifications('2026-12-06');
  assert.equal(result.success, true);
  assert.equal(result.workflows.OVERDUE_RENT.counts.total_sendable, 57);
  assert.equal(shared.writes, 0, 'the preview never writes');
  assert.equal(rowsOf(ss, 'RunLog').length, fixtureData().RunLog.length);
});

test('SEC-01/SEC-02: notification RPCs are owner-only', () => {
  const nonOwner = createWorkbookRuntime({ active: 'intruder@example.test', effective: 'intruder@example.test' });
  assert.throws(() => nonOwner.context.previewNotifications('2026-12-06'), /Access denied/);
  assert.throws(() => nonOwner.context.runNotificationDryRun('2026-12-06'), /Access denied/);
  assert.throws(() => nonOwner.context.getNotificationScheduleStatus('2026-12-06'), /Access denied/);

  const effectiveOnly = createWorkbookRuntime({ active: 'intruder@example.test', effective: OWNER });
  assert.throws(() => effectiveOnly.context.previewNotifications('2026-12-06'), /Access denied/,
    'the effective user alone never proves caller identity');

  const scheduled = createWorkbookRuntime({ active: 'intruder@example.test', effective: OWNER });
  assert.doesNotThrow(() => scheduled.context.dailyDispatcher_(),
    'the trigger-safe gate checks the effective owner');

  const scheduledNonOwner = createWorkbookRuntime({
    active: 'intruder@example.test', effective: 'intruder@example.test',
  });
  assert.throws(() => scheduledNonOwner.context.dailyDispatcher_(), /Access denied/);
});

test('SEC-03: the dry-run path touches no provider, trigger or URL API', () => {
  const { context } = createWorkbookRuntime();
  assert.doesNotThrow(() => context.previewNotifications('2026-12-06'));
  assert.equal(typeof context.MailApp, 'undefined');
  assert.equal(typeof context.UrlFetchApp, 'undefined');
  assert.equal(typeof context.ScriptApp, 'undefined',
    'preview and evidence paths never consult ScriptApp');
  // TriggerInstaller.gs is loaded but dormant; only its private entry points
  // reference ScriptApp, and the static boundary is pinned in
  // tests/trigger-installer.test.mjs.
  assert.equal(typeof context.installDailyScheduler_, 'function');
  assert.equal(typeof context.dailyDispatcher_, 'function');
});

test('getNotificationScheduleStatus reports due and missed evidence read-only', () => {
  const tabs = JSON.parse(JSON.stringify(FIXTURE));
  tabs.AuditLog = (tabs.AuditLog || []).concat([{
    audit_id: 'AUD-90001', at: '2026-09-01T08:00:00-04:00',
    actor: OWNER, action: 'SCHEDULER_ACTIVATED', entity_type: 'SCHEDULER',
    entity_id: 'DAILY', reason: '', before_redacted: '',
    after_redacted: JSON.stringify({
      v: 1, event: 'ACTIVATED', handler: 'dispatchScheduledChannels_',
      trigger_id: 'trigger-1', time_zone: TZ, hour: 9,
      first_expected_date: '2026-09-01', activated_at: '2026-09-01T08:00:00-04:00',
    }),
  }]);
  const { context, shared } = createWorkbookRuntime({
    tabs,
    triggers: [{
      getHandlerFunction: () => 'dispatchScheduledChannels_',
      getEventType: () => 'CLOCK',
      getUniqueId: () => 'trigger-1',
    }],
  });
  shared.writes = 0;
  const status = context.getNotificationScheduleStatus('2026-12-06');
  assert.equal(status.success, true);
  assert.deepEqual(Array.from(status.due_types), ['OVERDUE_RENT']);
  assert.equal(status.workflows[0].evidence_status, 'NOT_RECORDED');
  assert.ok(status.missed.some(item => item.notice_type === 'UPCOMING_RENT'));
  assert.equal(status.next_dates.UPCOMING_RENT, '2026-12-26');
  assert.equal(status.next_dates.OVERDUE_RENT, '2026-12-06');
  assert.match(status.next_dates.LEASE_RENEWAL, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Object.prototype.hasOwnProperty.call(status, 'latest_run'));
  assert.equal(shared.writes, 0);
});

test('buildNotificationPreview_ is JSON-safe', () => {
  const result = preview(FIXTURE, '2026-12-06');
  assert.doesNotThrow(() => JSON.stringify(result));
  assert.equal(result.success, true);
});

test('getRecentReminders reports masked, read-only reminder history', () => {
  const { context, ss, shared } = createWorkbookRuntime();
  const sendLogBefore = rowsOf(ss, 'SendLog').length;
  const runLogBefore = rowsOf(ss, 'RunLog').length;
  shared.writes = 0;

  const history = context.getRecentReminders(4);
  assert.equal(history.success, true, JSON.stringify(history.errors));
  assert.ok(history.events.length <= 4);
  for (const event of history.events) {
    assert.equal(Object.prototype.hasOwnProperty.call(event, 'recipient'), false,
      'raw recipients are never returned');
    assert.equal(Object.prototype.hasOwnProperty.call(event, 'recipient_masked'), false,
      'the history does not expose even masked contact data');
    assert.ok(event.event_key);
    assert.ok(event.status);
  }
  assert.ok(history.runs.length <= 5);
  assert.equal(rowsOf(ss, 'SendLog').length, sendLogBefore);
  assert.equal(rowsOf(ss, 'RunLog').length, runLogBefore);
  assert.equal(shared.writes, 0, 'history is read-only');
});
