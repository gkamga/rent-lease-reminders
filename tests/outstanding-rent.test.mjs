import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { root, sourceFiles, owner } from './helpers/apps-script.mjs';

/**
 * Simplified MVP 1.1: accountant-confirmed outstanding rent, the snapshot-based
 * overdue eligibility, occupancy suppression and the four-metric dashboard.
 */

const OWNER = owner;
const TZ = 'America/New_York';
const FIXED_NOW = '2026-12-06T08:30:00-05:00';

// ---------------------------------------------------------------------------
// CSV fixture loader (mirrors notifications.test.mjs so the canonical fixture
// supplies realistic Tenants/Leases/FeePolicies/Templates).
// ---------------------------------------------------------------------------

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
  'RunLog', 'AuditLog', 'Settings'];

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

function preview(data, runDate = '2026-12-06', options = {}) {
  return PURE.buildNotificationPreview_(data, runDate, {
    timeZone: TZ, nowIso: FIXED_NOW, ...options,
  });
}

function decisionFor(workflow, tenantId, channel = 'EMAIL') {
  return workflow.decisions.find(d => d.tenant_id === tenantId && d.channel === channel);
}

// ---------------------------------------------------------------------------
// Pure helper tests
// ---------------------------------------------------------------------------

test('latestOutstandingRentByTenant_ keeps the newest snapshot per tenant', () => {
  const rows = [
    { tenant_id: 'T-001', rent_period: '2026-12', amount_cents: '100', updated_at: '2026-12-02T09:00:00Z' },
    { tenant_id: 'T-001', rent_period: '2026-12', amount_cents: '250', updated_at: '2026-12-03T09:00:00Z' },
    { tenant_id: 'T-002', rent_period: '2026-12', amount_cents: '500', updated_at: '2026-12-01T09:00:00Z' },
    { tenant_id: 'T-001', rent_period: '2026-11', amount_cents: '999', updated_at: '2026-11-05T09:00:00Z' },
  ];
  const map = PURE.latestOutstandingRentByTenant_(rows, '2026-12');
  assert.equal(map['T-001'].amount_cents, '250');
  assert.equal(map['T-002'].amount_cents, '500');
  assert.equal(Object.keys(map).length, 2);
});

test('latestOutstandingRentByTenant_ compares timestamps as instants, with a stable tie-break', () => {
  const rows = [
    // 08:30-05:00 = 13:30Z, later than 10:00Z even though its text sorts first.
    { outstanding_id: 'OST-00001', tenant_id: 'T-001', rent_period: '2026-12', amount_cents: '100', updated_at: '2026-12-06T08:30:00-05:00' },
    { outstanding_id: 'OST-00002', tenant_id: 'T-001', rent_period: '2026-12', amount_cents: '200', updated_at: '2026-12-06T10:00:00Z' },
  ];
  assert.equal(PURE.latestOutstandingRentByTenant_(rows, '2026-12')['T-001'].amount_cents, '100');

  const tied = [
    { outstanding_id: 'OST-00001', tenant_id: 'T-002', rent_period: '2026-12', amount_cents: '111', updated_at: '2026-12-06T10:00:00Z' },
    { outstanding_id: 'OST-00003', tenant_id: 'T-002', rent_period: '2026-12', amount_cents: '333', updated_at: '2026-12-06T10:00:00Z' },
  ];
  assert.equal(PURE.latestOutstandingRentByTenant_(tied, '2026-12')['T-002'].amount_cents, '333',
    'equal timestamps break the tie deterministically by id');
});

test('outstandingSnapshotAssessment_ classifies missing/paid/stale/current/invalid', () => {
  const assess = (row, period, runDate) =>
    PURE.outstandingSnapshotAssessment_(row, period, runDate);
  assert.equal(assess(null, '2026-12', '2026-12-06').status, 'MISSING');
  assert.equal(assess({ amount_cents: '0', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'PAID');
  assert.equal(assess({ amount_cents: '5000', as_of_date: '2026-11-20' }, '2026-12', '2026-12-06').status, 'STALE');
  assert.equal(assess({ amount_cents: '5000', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'CURRENT');
  assert.equal(assess({ amount_cents: '5000', as_of_date: '2026-12-10' }, '2026-12', '2026-12-06').status, 'STALE');
  // A corrupt cell is unknown, never $0 and never a truncated amount.
  assert.equal(assess({ amount_cents: '', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'INVALID');
  assert.equal(assess({ amount_cents: 'abc', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'INVALID');
  assert.equal(assess({ amount_cents: '1,500', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'INVALID');
  assert.equal(assess({ amount_cents: '-500', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'INVALID');
  assert.equal(assess({ amount_cents: '50.00', as_of_date: '2026-12-02' }, '2026-12', '2026-12-06').status, 'INVALID');
});

test('overdueFeeForLease_ uses the per-lease Late Fee Amount, zero means none', () => {
  const lease = { lease_id: 'L-001', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '5000' };
  const noLink = { lease_id: 'L-003', rent_cents: '100000', tenant_rent_cents: '100000', late_fee_cents: '0' };
  const legacy = { lease_id: 'L-004', rent_cents: '100000', tenant_rent_cents: '100000', late_fee_policy_id: 'FP-FIX50' };

  const fixed = PURE.overdueFeeForLease_(lease, [], '2026-12');
  assert.equal(fixed.fee_cents, 5000);
  assert.equal(fixed.authorized, true);
  assert.equal(fixed.source, 'LEASE_LATE_FEE');

  assert.equal(PURE.overdueFeeForLease_(noLink, [], '2026-12').fee_cents, 0);
  assert.equal(PURE.overdueFeeForLease_(noLink, [], '2026-12').authorized, false);
  // A legacy policy link is never used for a new notification.
  assert.equal(PURE.overdueFeeForLease_(legacy, [], '2026-12').fee_cents, 0);
});

test('overdueFeeForLease_ honors a recorded waiver for the period', () => {
  const lease = { lease_id: 'L-009', rent_cents: '160000', tenant_rent_cents: '160000', late_fee_cents: '5000' };
  const credited = [
    { lease_id: 'L-009', rent_period: '2026-12', category: 'LATE_FEE', status: 'POSTED', amount_cents: '5000' },
    { lease_id: 'L-009', rent_period: '2026-12', category: 'ADJUSTMENT', status: 'POSTED', amount_cents: '-5000' },
  ];
  const netted = PURE.overdueFeeForLease_(lease, credited, '2026-12');
  assert.equal(netted.fee_cents, 0);
  assert.equal(netted.waived, true);

  const waivedStatus = [
    { lease_id: 'L-009', rent_period: '2026-12', category: 'LATE_FEE', status: 'WAIVED', amount_cents: '5000' },
  ];
  assert.equal(PURE.overdueFeeForLease_(lease, waivedStatus, '2026-12').fee_cents, 0);

  // A credit recorded for a different period never suppresses the fee.
  const otherPeriod = [
    { lease_id: 'L-009', rent_period: '2026-11', category: 'LATE_FEE', status: 'POSTED', amount_cents: '5000' },
    { lease_id: 'L-009', rent_period: '2026-11', category: 'ADJUSTMENT', status: 'POSTED', amount_cents: '-5000' },
  ];
  assert.equal(PURE.overdueFeeForLease_(lease, otherPeriod, '2026-12').fee_cents, 5000);
});

test('overdueFeeForLease_ uses the recorded posted fee net of a partial credit', () => {
  const lease = { lease_id: 'L-009', rent_cents: '160000', tenant_rent_cents: '160000', late_fee_cents: '5000' };
  const partial = [
    { lease_id: 'L-009', rent_period: '2026-12', category: 'LATE_FEE', status: 'POSTED', amount_cents: '5000' },
    { lease_id: 'L-009', rent_period: '2026-12', category: 'ADJUSTMENT', status: 'POSTED', amount_cents: '-2000' },
  ];
  const result = PURE.overdueFeeForLease_(lease, partial, '2026-12');
  assert.equal(result.fee_cents, 3000, 'the recorded net fee wins over the configured amount');
  assert.equal(result.source, 'LEDGER');
});

test('overdueFeeForLease_ never falls back to a legacy policy', () => {
  const lease = { lease_id: 'L-001', rent_cents: '150000', late_fee_policy_id: 'FP-FIX50', late_fee_cents: '0' };
  const result = PURE.overdueFeeForLease_(lease, [], '2026-12');
  assert.equal(result.fee_cents, 0);
  assert.equal(result.authorized, false);
});

// ---------------------------------------------------------------------------
// Overdue eligibility (snapshot-driven)
// ---------------------------------------------------------------------------

function overdueFixture(overrides = {}) {
  const data = fixtureData();
  data.OutstandingRent = overrides.outstanding || [];
  if (overrides.vacant) {
    data.Tenants = data.Tenants.map(t =>
      overrides.vacant.indexOf(t.tenant_id) !== -1
        ? { ...t, occupancy: 'VACANT' } : t);
  }
  return data;
}

test('overdue: positive fresh snapshot + applicable fee is eligible', () => {
  const data = overdueFixture({
    outstanding: [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ],
  });
  const result = preview(data);
  const wf = result.workflows.OVERDUE_RENT;
  const email = decisionFor(wf, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'SEND_IN_DRY_RUN', JSON.stringify(email));
  assert.equal(wf.counts.eligible_tenants, 1,
    'only the tenant with a positive current-month entry is eligible');
  assert.equal(email.amount_snapshot_cents, 45000);
  assert.equal(email.amount_breakdown.unpaid_rent_cents, 40000);
  assert.equal(email.amount_breakdown.unpaid_fee_cents, 5000);
  assert.equal(email.as_of_date, '2026-12-02',
    'the notice carries the accountant as-of date, not the run date');
  assert.ok(email.body_preview.includes('2026-12-02'),
    'the rendered body states the snapshot as-of date');
});

test('overdue: missing snapshot produces no reminder and no warning', () => {
  const data = overdueFixture({ outstanding: [] });
  const wf = preview(data).workflows.OVERDUE_RENT;
  const email = decisionFor(wf, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'SUPPRESS');
  assert.equal(email.reason_code, 'NO_OUTSTANDING_BALANCE');
  assert.equal(email.amount_snapshot_cents, 0);
  assert.equal(wf.warnings.length, 0);
});

test('overdue: $0 snapshot suppresses the reminder', () => {
  const data = overdueFixture({
    outstanding: [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '0', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ],
  });
  const email = decisionFor(preview(data).workflows.OVERDUE_RENT, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'SUPPRESS');
  assert.equal(email.reason_code, 'OUTSTANDING_PAID');
});

test('overdue: stale positive snapshot is held', () => {
  const data = overdueFixture({
    outstanding: [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-11-20', entered_by: OWNER, updated_at: '2026-11-20T09:00:00Z' },
    ],
  });
  const email = decisionFor(preview(data).workflows.OVERDUE_RENT, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'HOLD');
  assert.equal(email.reason_code, 'OUTSTANDING_BALANCE_STALE');
});

test('overdue: invalid snapshot amount is held, never treated as paid', () => {
  const data = overdueFixture({
    outstanding: [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '1,500', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ],
  });
  const email = decisionFor(preview(data).workflows.OVERDUE_RENT, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'HOLD');
  assert.equal(email.reason_code, 'OUTSTANDING_BALANCE_INVALID');
  assert.equal(email.amount_snapshot_cents, 0);
});

test('overdue: vacant unit is suppressed even with a positive snapshot', () => {
  const data = overdueFixture({
    vacant: ['T-001'],
    outstanding: [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ],
  });
  const email = decisionFor(preview(data).workflows.OVERDUE_RENT, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'SUPPRESS');
  assert.equal(email.reason_code, 'UNIT_VACANT');
});

test('overdue: missing SMS consent suppresses SMS but not email', () => {
  const data = overdueFixture({
    outstanding: [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ],
  });
  data.Tenants = data.Tenants.map(t =>
    t.tenant_id === 'T-001' ? { ...t, sms_consent: 'False' } : t);
  const wf = preview(data).workflows.OVERDUE_RENT;
  assert.equal(decisionFor(wf, 'T-001', 'EMAIL').decision, 'SEND_IN_DRY_RUN');
  assert.equal(decisionFor(wf, 'T-001', 'SMS').reason_code, 'SMS_NO_CONSENT_OPTOUT_OR_NUMBER');
});

// ---------------------------------------------------------------------------
// Mock spreadsheet + service / dashboard tests
// ---------------------------------------------------------------------------

class MockSheet {
  constructor(name, shared) { this.name = name; this.rows = []; this.shared = shared; }
  getName() { return this.name; }
  getLastRow() {
    let last = 1;
    for (let r = 0; r < this.rows.length; r++) {
      if ((this.rows[r] || []).some(v => v !== '' && v !== null && v !== undefined)) {last = r + 1;}
    }
    return last;
  }
  getLastColumn() {
    let last = 0;
    for (const row of this.rows) {last = Math.max(last, (row || []).length);}
    return last;
  }
  getRange(row, col, numRows, numCols) { return new MockRange(this, row, col, numRows || 1, numCols || 1); }
}

class MockRange {
  constructor(sheet, row, col, numRows, numCols) { this.sheet = sheet; this.row = row; this.col = col; this.numRows = numRows; this.numCols = numCols; }
  getValues() {
    const result = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr = [];
      for (let c = 0; c < this.numCols; c++) {
        const row = this.sheet.rows[this.row + r - 1];
        rowArr.push(row !== undefined && row[this.col + c - 1] !== undefined ? row[this.col + c - 1] : '');
      }
      result.push(rowArr);
    }
    return result;
  }
  setValues(data) {
    this.sheet.shared.writes++;
    for (let r = 0; r < data.length; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.rows.length <= rowIndex) {this.sheet.rows.push([]);}
      for (let c = 0; c < data[r].length; c++) {this.sheet.rows[rowIndex][this.col + c - 1] = data[r][c];}
    }
  }
  clearContent() {}
  setFontWeight() {}
  setNumberFormat() {}
}

class MockSpreadsheet {
  constructor(shared) { this.shared = shared; this.sheets = {}; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) { const s = new MockSheet(name, this.shared); this.sheets[name] = s; return s; }
  getActiveSpreadsheet() { return this; }
}

function seedSheet(ss, tabName, columns, rows) {
  const sheet = ss.insertSheet(tabName);
  sheet.rows = [columns, ...rows.map(r => columns.map(c => (r[c] === undefined ? '' : r[c])))];
}

function serviceRuntime(seed) {
  const shared = { writes: 0 };
  const ss = new MockSpreadsheet(shared);
  seed(ss);
  const sandbox = {
    console,
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      create: () => new MockSpreadsheet(shared),
      openById: () => ss,
      flush: () => {},
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ }),
        getProperty: () => null,
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => OWNER }),
      getEffectiveUser: () => ({ getEmail: () => OWNER }),
      getScriptTimeZone: () => TZ,
    },
    Utilities: { sleep: () => {}, formatDate: () => '' },
    Logger: { log: () => {} },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({}) }) },
  };
  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });}
  return { context, ss, shared };
}

const TENANT_COLS = ['tenant_id', 'name', 'first_name', 'last_name', 'property', 'property_id',
  'unit', 'email', 'phone_e164', 'city', 'state', 'zip', 'active', 'email_allowed', 'sms_consent',
  'sms_opt_out', 'preferred_channel', 'occupancy', 'updated_at'];
const LEASE_COLS = ['lease_id', 'tenant_id', 'start_date', 'end_date', 'rent_cents',
  'tenant_rent_cents', 'due_day', 'status', 'renewal_status', 'superseded_by_lease_id',
  'late_fee_policy_id', 'late_fee_cents', 'updated_at'];
const CHARGE_COLS = ['charge_id', 'lease_id', 'tenant_id', 'rent_period', 'category',
  'amount_cents', 'due_date', 'policy_id', 'status', 'created_at', 'created_by',
  'unique_key', 'note'];
const TEMPLATE_COLS = ['template_id', 'notice_type', 'channel', 'subject', 'body', 'version',
  'approved_by', 'active'];

function seedTemplates(ss) {
  seedSheet(ss, 'Templates', TEMPLATE_COLS, [
    { template_id: 'TMPL-03', notice_type: 'OVERDUE_RENT', channel: 'EMAIL',
      subject: 'Outstanding balance', body: 'Unpaid {{unpaid_rent}}; fee {{unpaid_fee}}; total {{total_due}}.',
      version: '1.0', approved_by: OWNER, active: 'True' },
    { template_id: 'TMPL-04', notice_type: 'OVERDUE_RENT', channel: 'SMS',
      subject: '', body: 'Unpaid {{unpaid_rent}}; total {{total_due}}.',
      version: '1.0', approved_by: OWNER, active: 'True' },
    { template_id: 'TMPL-01', notice_type: 'UPCOMING_RENT', channel: 'EMAIL',
      subject: 'Upcoming rent {{rent_period}}', body: 'Rent {{monthly_rent}} is due {{due_date}}.',
      version: '1.0', approved_by: OWNER, active: 'True' },
    { template_id: 'TMPL-02', notice_type: 'UPCOMING_RENT', channel: 'SMS',
      subject: '', body: 'Rent {{monthly_rent}} is due {{due_date}}.',
      version: '1.0', approved_by: OWNER, active: 'True' },
  ]);
}

function baseSeed(ss) {
  seedSheet(ss, 'Tenants', TENANT_COLS, [
    { tenant_id: 'T-001', name: 'Jordan Example', property: 'Prop 01', property_id: 'PROP-AA-01', unit: 'Unit-001', email: 'tenant001@rent-fixture.test', phone_e164: '+14785550101', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', occupancy: 'OCCUPIED', updated_at: '2026-11-01T00:00:00Z' },
    { tenant_id: 'T-002', name: 'Taylor Sample', property: 'Prop 02', property_id: 'PROP-AA-02', unit: 'Unit-002', email: 'tenant002@rent-fixture.test', phone_e164: '+14785550102', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', occupancy: 'VACANT', updated_at: '2026-11-01T00:00:00Z' },
  ]);
  seedSheet(ss, 'Leases', LEASE_COLS, [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-20', rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: 'FP-FIX50', late_fee_cents: '5000', updated_at: '2026-11-01T00:00:00Z' },
    { lease_id: 'L-002', tenant_id: 'T-002', start_date: '2026-01-01', end_date: '2027-01-20', rent_cents: '185000', tenant_rent_cents: '185000', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: 'FP-PCT5', late_fee_cents: '0', updated_at: '2026-11-01T00:00:00Z' },
  ]);
  seedSheet(ss, 'FeePolicies', ['policy_id', 'lease_id_or_scope', 'type', 'amount_or_rate', 'base', 'effective_from', 'grace_rule', 'approved_by', 'active', 'notes'], [
    { policy_id: 'FP-FIX50', type: 'FIXED', amount_or_rate: '5000', active: 'True', effective_from: '2026-01-01' },
    { policy_id: 'FP-PCT5', type: 'PERCENT', amount_or_rate: '0.05', active: 'True', effective_from: '2026-01-01' },
  ]);
}

test('saveOutstandingRent_ creates and corrects a snapshot (latest wins)', () => {
  const { context } = serviceRuntime(baseSeed);
  const save = context.saveOutstandingRent_;

  const created = save({ tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: 40000, as_of_date: '2026-12-02' });
  assert.equal(created.success, true, JSON.stringify(created));
  assert.match(created.outstanding_id, /^OST-\d{5}$/);

  // Correction replaces (same tenant + period, no second row).
  const corrected = save({ tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: 50000, as_of_date: '2026-12-03' });
  assert.equal(corrected.success, true);
  assert.equal(corrected.outstanding_id, created.outstanding_id);

  const list = context.listOutstandingRent_({ period: '2026-12' });
  assert.equal(list.count, 1);
  assert.equal(list.snapshots[0].amount_cents, 50000);
  assert.equal(list.snapshots[0].as_of_date, '2026-12-03');
});

test('saveOutstandingRent_ allows $0 and rejects invalid input', () => {
  const { context } = serviceRuntime(baseSeed);
  const save = context.saveOutstandingRent_;

  const zero = save({ tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: 0, as_of_date: '2026-12-02' });
  assert.equal(zero.success, true);

  assert.equal(save({ tenant_id: 'T-001', rent_period: '2026-12', amount_cents: -5, as_of_date: '2026-12-02' }).success, false);
  assert.equal(save({ tenant_id: 'T-001', rent_period: '2026-12', amount_cents: 500, as_of_date: 'not-a-date' }).success, false);
  assert.equal(save({ tenant_id: 'T-999', rent_period: '2026-12', amount_cents: 500, as_of_date: '2026-12-02' }).success, false);
  assert.equal(save({ tenant_id: 'T-001', rent_period: '2026-13', amount_cents: 500, as_of_date: '2026-12-02' }).success, false);
  assert.equal(save({ tenant_id: 'T-001', lease_id: 'not-a-lease', rent_period: '2026-12', amount_cents: 500, as_of_date: '2026-12-02' }).success, false);
  assert.equal(save({ tenant_id: 'T-001', lease_id: 'L-002', rent_period: '2026-12', amount_cents: 500, as_of_date: '2026-12-02' }).success, false,
    'a lease belonging to another tenant is rejected');
});

test('saveOutstandingRent_ is owner-gated', () => {
  const shared = { writes: 0 };
  const ss = new MockSpreadsheet(shared);
  baseSeed(ss);
  const sandbox = {
    console,
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, create: () => new MockSpreadsheet(shared), openById: () => ss, flush: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, APP_TIME_ZONE: TZ }), getProperty: () => null }) },
    Session: {
      getActiveUser: () => ({ getEmail: () => 'intruder@rent-fixture.test' }),
      getEffectiveUser: () => ({ getEmail: () => OWNER }),
      getScriptTimeZone: () => TZ,
    },
    Utilities: { sleep: () => {}, formatDate: () => '' },
    Logger: { log: () => {} },
    HtmlService: { createTemplateFromFile: () => ({ evaluate: () => ({}) }) },
  };
  const context = vm.createContext(sandbox);
  for (const file of sourceFiles) {vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });}
  assert.throws(() => context.saveOutstandingRent_({ tenant_id: 'T-001', rent_period: '2026-12', amount_cents: 500, as_of_date: '2026-12-02' }), /Access denied/);
});

test('acceptance D: correcting a positive balance to $0 suppresses the overdue reminder', () => {
  const { context } = serviceRuntime(ss => {
    baseSeed(ss);
    seedSheet(ss, 'Charges', CHARGE_COLS, []);
    seedTemplates(ss);
  });

  const saved = context.saveOutstandingRent_({
    tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12',
    amount_cents: 40000, as_of_date: '2026-12-02',
  });
  assert.equal(saved.success, true, JSON.stringify(saved.errors));

  const before = preview(context.readLedgerSnapshot_()).workflows.OVERDUE_RENT;
  const beforeEmail = decisionFor(before, 'T-001', 'EMAIL');
  assert.equal(beforeEmail.decision, 'SEND_IN_DRY_RUN');
  assert.equal(beforeEmail.amount_snapshot_cents, 45000);

  const corrected = context.saveOutstandingRent_({
    tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12',
    amount_cents: 0, as_of_date: '2026-12-03',
  });
  assert.equal(corrected.success, true);
  const after = preview(context.readLedgerSnapshot_()).workflows.OVERDUE_RENT;
  const afterEmail = decisionFor(after, 'T-001', 'EMAIL');
  assert.equal(afterEmail.reason_code, 'OUTSTANDING_PAID');
  assert.equal(afterEmail.decision, 'SUPPRESS');
  assert.equal(afterEmail.amount_snapshot_cents, 0);
});

test('acceptance H: upcoming rent uses lease rent with no charges and no outstanding-rent entries', () => {
  const { context } = serviceRuntime(ss => {
    baseSeed(ss);
    seedSheet(ss, 'Charges', CHARGE_COLS, []);
    seedTemplates(ss);
  });

  const data = context.readLedgerSnapshot_();
  assert.equal((data.OutstandingRent || []).length, 0);
  assert.equal((data.Charges || []).length, 0);
  const upcoming = preview(data, '2026-12-26').workflows.UPCOMING_RENT;
  const email = decisionFor(upcoming, 'T-001', 'EMAIL');
  assert.equal(email.decision, 'SEND_IN_DRY_RUN', JSON.stringify(email));
  assert.equal(email.rent_period_or_lease_end, '2027-01');
  assert.equal(email.amount_snapshot_cents, 150000);
  assert.equal((data.Charges || []).length, 0, 'the preview writes no rent charge');
});

test('countVacantUnits_ counts vacant tenants and property records with no tenant', () => {
  const tenants = [
    { tenant_id: 'T-001', property_id: 'PROP-1', occupancy: 'OCCUPIED' },
    { tenant_id: 'T-002', property_id: 'PROP-1', occupancy: 'VACANT' },
  ];
  const properties = [
    { property_id: 'PROP-1' }, { property_id: 'PROP-2' }, { property_id: 'PROP-3' },
  ];
  // T-002 is vacant; PROP-2 and PROP-3 have no tenant row at all.
  assert.equal(PURE.countVacantUnits_(tenants, properties), 3);
  assert.equal(PURE.countVacantUnits_([], []), 0);
  assert.equal(PURE.countVacantUnits_(
    [{ tenant_id: 'T-001', property_id: 'PROP-1', occupancy: 'OCCUPIED' }],
    [{ property_id: 'PROP-1' }]
  ), 0);
});

test('countVacantUnits_ collapses duplicate unit rows and follows the latest row', () => {
  const properties = [{ property_id: 'PROP-1' }];
  // Two rows for the same unit, both marked Vacant: one unit, not two.
  assert.equal(PURE.countVacantUnits_([
    { tenant_id: 'T-1', property_id: 'PROP-1', unit: 'Unit-1', occupancy: 'VACANT', updated_at: '2026-11-01T00:00:00Z' },
    { tenant_id: 'T-2', property_id: 'PROP-1', unit: 'Unit-1', occupancy: 'VACANT', updated_at: '2026-11-02T00:00:00Z' },
  ], properties), 1);

  // The previous tenant moved out and a newer tenant now occupies the unit.
  assert.equal(PURE.countVacantUnits_([
    { tenant_id: 'T-1', property_id: 'PROP-1', unit: 'Unit-1', occupancy: 'VACANT', updated_at: '2026-11-01T00:00:00Z' },
    { tenant_id: 'T-2', property_id: 'PROP-1', unit: 'Unit-1', occupancy: 'OCCUPIED', updated_at: '2026-11-05T00:00:00Z' },
  ], properties), 0);

  // A newer vacated row wins over an older occupied row for the same unit.
  assert.equal(PURE.countVacantUnits_([
    { tenant_id: 'T-1', property_id: 'PROP-1', unit: 'Unit-1', occupancy: 'OCCUPIED', updated_at: '2026-11-01T00:00:00Z' },
    { tenant_id: 'T-2', property_id: 'PROP-1', unit: 'Unit-1', occupancy: 'VACANT', updated_at: '2026-11-05T00:00:00Z' },
  ], properties), 1);

  // A duplicated property record is still one unit.
  assert.equal(PURE.countVacantUnits_([], [
    { property_id: 'PROP-9' }, { property_id: 'PROP-9' },
  ]), 1);
});

test('the dashboard expiration predicate excludes closed, superseded and out-of-window leases', () => {
  const today = '2026-12-06';
  const upper = PURE.dashboardExpiringWindowUpper_(today);
  assert.equal(upper, '2027-03-06', 'three calendar months ahead, inclusive');

  const base = {
    status: 'ACTIVE', renewal_status: 'PENDING', superseded_by_lease_id: '',
  };
  const leases = [
    { lease_id: 'L-1', ...base, end_date: '2027-01-20' }, // in window
    { lease_id: 'L-2', ...base, end_date: '2027-02-01', renewal_status: 'RENEWED' },
    { lease_id: 'L-3', ...base, end_date: '2027-02-01', renewal_status: 'DECLINED' },
    { lease_id: 'L-4', ...base, end_date: '2027-05-01' }, // beyond the window
    { lease_id: 'L-5', ...base, end_date: '2027-01-01', status: 'EXPIRED' },
    { lease_id: 'L-6', ...base, end_date: '2027-02-01', renewal_status: 'SIGNED' },
    { lease_id: 'L-7', ...base, end_date: '2027-02-01', renewal_status: 'TERMINATED' },
    { lease_id: 'L-8', ...base, end_date: '2027-02-01', superseded_by_lease_id: 'L-9' },
    { lease_id: 'L-9', ...base, end_date: '2027-03-06' }, // exactly the inclusive upper bound
    { lease_id: 'L-10', ...base, end_date: today },      // expired on the reference date
    { lease_id: 'L-11', ...base, end_date: '2027-03-07' }, // first day beyond the window
  ];

  const included = leases
    .filter(lease => PURE.isLeaseInDashboardExpirationWindow_(lease, today, upper))
    .map(lease => lease.lease_id);
  assert.deepEqual(included, ['L-1', 'L-9']);

  const built = PURE.buildDashboardExpiringLeases_(leases, [], today);
  assert.equal(built.within_window_count, 2);
  assert.equal(built.leases.length, 2);
  assert.equal(built.leases.every(lease => lease.renewal_action_needed), true,
    'every lease in the window needs a renewal decision, so the counts agree');
});

test('getDashboard_ exposes the landlord-facing primary metrics', () => {
  const { context } = serviceRuntime(ss => {
    baseSeed(ss);
    seedSheet(ss, 'OutstandingRent', ['outstanding_id', 'tenant_id', 'lease_id', 'rent_period', 'amount_cents', 'as_of_date', 'entered_by', 'updated_at'], [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ]);
  });

  const dash = context.getDashboard_('2026-12', { today: '2026-12-06' });
  assert.equal(dash.success, true, JSON.stringify(dash.errors));
  const m = dash.primaryMetrics;
  assert.deepEqual(Object.keys(m).sort(),
    ['active_properties', 'active_tenants', 'ambiguous_lease_count', 'applicable_lease_count',
      'expiring_leases', 'late_tenants', 'monthly_tenant_rent_cents', 'tenant_rent_missing_count',
      'total_monthly_rent_cents', 'total_outstanding_rent_cents', 'total_rent_missing_count',
      'vacant_units']);
  // T-001 owes 40000; the late fee is never added to the dashboard total.
  assert.equal(m.total_outstanding_rent_cents, 40000);
  assert.equal(m.late_tenants, 1);
  assert.equal(m.vacant_units, 1); // T-002 is marked Vacant.
  assert.equal(m.expiring_leases, 2); // L-001 and L-002 end 2027-01-20.
  assert.equal(m.active_properties, 0, 'baseSeed has no Properties rows');
  assert.equal(m.active_tenants, 2);
  assert.equal(m.total_monthly_rent_cents, 335000); // 150000 + 185000
  assert.equal(m.monthly_tenant_rent_cents, 335000); // conventional tenants
  assert.equal(m.tenant_rent_missing_count, 0);
  assert.equal(dash.outstanding_rent_status.status, 'CURRENT');
  assert.equal(dash.outstanding_rent_status.needs_update, false);
});

test('dashboard flags stale balances without dropping them or adding an extra metric', () => {
  const { context } = serviceRuntime(ss => {
    baseSeed(ss);
    seedSheet(ss, 'OutstandingRent', ['outstanding_id', 'tenant_id', 'lease_id', 'rent_period', 'amount_cents', 'as_of_date', 'entered_by', 'updated_at'], [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '40000', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
      { outstanding_id: 'OST-00002', tenant_id: 'T-002', lease_id: 'L-002', rent_period: '2026-12', amount_cents: '30000', as_of_date: '2026-11-20', entered_by: OWNER, updated_at: '2026-11-20T09:00:00Z' },
    ]);
  });

  const dash = context.getDashboard_('2026-12', { today: '2026-12-06' });
  assert.deepEqual(Object.keys(dash.primaryMetrics).sort(),
    ['active_properties', 'active_tenants', 'ambiguous_lease_count', 'applicable_lease_count',
      'expiring_leases', 'late_tenants', 'monthly_tenant_rent_cents', 'tenant_rent_missing_count',
      'total_monthly_rent_cents', 'total_outstanding_rent_cents', 'total_rent_missing_count',
      'vacant_units'],
    'the freshness indication is not an extra metric; ambiguous_lease_count marks an incomplete rent total');
  // Both latest recorded amounts remain visible; the stale one is not silently
  // relabelled as a confirmed current balance.
  assert.equal(dash.primaryMetrics.total_outstanding_rent_cents, 70000);
  assert.equal(dash.primaryMetrics.late_tenants, 2);
  assert.equal(dash.outstanding_rent_status.status, 'NEEDS_UPDATE');
  assert.equal(dash.outstanding_rent_status.needs_update, true);
  assert.equal(dash.outstanding_rent_status.stale_count, 1);
  assert.equal(dash.outstanding_rent_status.invalid_count, 0);
  assert.match(dash.outstanding_rent_status.message, /needs? updating/i);
  assert.match(dash.outstanding_rent_status.message, /not confirmed as current/i);
  assert.match(dash.outstanding_rent_status.message, /December 2026/);
  assert.doesNotMatch(dash.outstanding_rent_status.message, /stale balance/i);
});

test('dashboard flags an invalid amount but never a missing balance', () => {
  const invalid = serviceRuntime(ss => {
    baseSeed(ss);
    seedSheet(ss, 'OutstandingRent', ['outstanding_id', 'tenant_id', 'lease_id', 'rent_period', 'amount_cents', 'as_of_date', 'entered_by', 'updated_at'], [
      { outstanding_id: 'OST-00001', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-12', amount_cents: '1,500', as_of_date: '2026-12-02', entered_by: OWNER, updated_at: '2026-12-02T09:00:00Z' },
    ]);
  });
  const invalidDash = invalid.context.getDashboard_('2026-12', { today: '2026-12-06' });
  assert.equal(invalidDash.primaryMetrics.total_outstanding_rent_cents, 0,
    'a corrupt amount is never truncated into a total');
  assert.equal(invalidDash.outstanding_rent_status.invalid_count, 1);
  assert.equal(invalidDash.outstanding_rent_status.needs_update, true);

  // No OutstandingRent entries at all: the landlord enters only unpaid rent,
  // so nobody is reported late and no missing-balance warning is raised.
  const missing = serviceRuntime(ss => { baseSeed(ss); });
  const missingDash = missing.context.getDashboard_('2026-12', { today: '2026-12-06' });
  assert.equal(missingDash.primaryMetrics.total_outstanding_rent_cents, 0);
  assert.equal(missingDash.primaryMetrics.late_tenants, 0);
  assert.equal(missingDash.outstanding_rent_status.missing_count, 0);
  assert.equal(missingDash.outstanding_rent_status.needs_update, false);
  assert.equal(missingDash.outstanding_rent_status.status, 'NO_BALANCES');
  assert.equal(missingDash.outstanding_rent_status.message,
    'No rent balances recorded for December 2026 yet.',
    'a missing entry produces one plain informational note, not a per-tenant warning');
});

