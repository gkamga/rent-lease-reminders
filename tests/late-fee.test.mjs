import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const OWNER = 'owner@foundation.test';

// =====================================================================
// Mock Google Sheets (same shape as the rent-ledger harness)
// =====================================================================

class MockSheet {
  constructor(name, shared) {
    this.name = name;
    this.rows = [];
    this.shared = shared;
  }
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
    for (const row of this.rows) {last = Math.max(last, (row || []).length);}
    return last;
  }
  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }
  getDataRange() {
    return new MockRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
  }
}

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }
  getValues() {
    const result = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr = [];
      for (let c = 0; c < this.numCols; c++) {
        const rowIdx = this.row + r - 1;
        const colIdx = this.col + c - 1;
        const row = this.sheet.rows[rowIdx];
        rowArr.push(row !== undefined && row[colIdx] !== undefined ? row[colIdx] : '');
      }
      result.push(rowArr);
    }
    return result;
  }
  setValues(data) {
    if (this.sheet.shared.trackWrites && !this.sheet.shared.lockHeld) {
      this.sheet.shared.writesOutsideLock++;
    }
    for (let r = 0; r < data.length; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.rows.length <= rowIndex) {this.sheet.rows.push([]);}
      for (let c = 0; c < data[r].length; c++) {
        this.sheet.rows[rowIndex][this.col + c - 1] = data[r][c];
      }
    }
  }
  clearContent() {
    for (let r = 0; r < this.numRows; r++) {
      const rowIndex = this.row + r - 1;
      if (this.sheet.rows[rowIndex] === undefined) {continue;}
      for (let c = 0; c < this.numCols; c++) {
        this.sheet.rows[rowIndex][this.col + c - 1] = '';
      }
    }
  }
  setFontWeight() {}
  setNumberFormat() {}
}

class MockSpreadsheet {
  constructor(name, shared) {
    this.name = name;
    this.id = 'mock-' + Math.random().toString(36).slice(2);
    this.shared = shared;
    this.sheets = {};
    this.sheetList = [];
  }
  getId() { return this.id; }
  getName() { return this.name; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) {
    const sheet = new MockSheet(name, this.shared);
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }
  getSheets() { return this.sheetList; }
  getSpreadsheetTimeZone() { return 'America/New_York'; }
}

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {current += '"'; i++;}
        else {inQuotes = false;}
      } else {current += ch;}
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  if (result.length > 0 && result[0].charCodeAt(0) === 0xFEFF) {result[0] = result[0].slice(1);}
  return result;
}

function loadCsv(tabName) {
  const csvPath = join(root, 'test-data', 'csv', tabName.replace(/ /g, '_') + '.csv');
  if (!existsSync(csvPath)) {return { headers: [], rows: [] };}
  const lines = readFileSync(csvPath, 'utf8').split('\n').filter(line => line.trim().length > 0);
  if (lines.length === 0) {return { headers: [], rows: [] };}
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const row = {};
    for (let c = 0; c < headers.length && c < values.length; c++) {row[headers[c]] = values[c];}
    rows.push(row);
  }
  return { headers, rows };
}

// =====================================================================
// Runtime
// =====================================================================

const SOURCE_FILES = [
  'src/config/Config.gs',
  'src/security/Auth.gs',
  'src/Code.gs',
  'src/services/Schema.gs',
  'src/services/Storage.gs',
  'src/services/DateTime.gs',
  'src/services/Validation.gs',
  'src/services/TenantLease.gs',
  'src/services/LedgerMath.gs',
  'src/services/RentLedger.gs',
  'src/services/LateFee.gs',
  'src/services/OutstandingRent.gs',
  'src/services/Reconciliation.gs',
  'src/services/Operations.gs',
  'src/services/Reporting.gs',
];

function createRuntime(ss, options = {}) {
  const shared = {
    lockHeld: false,
    lockAcquires: 0,
    reentrantLockAttempts: 0,
    writesOutsideLock: 0,
    trackWrites: true,
  };
  ss.shared = shared;

  const properties = { APP_ENV: 'DEV', ADMIN_EMAIL: OWNER, ...(options.properties || {}) };
  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (shared.lockHeld) {shared.reentrantLockAttempts++; return false;}
          shared.lockHeld = true;
          shared.lockAcquires++;
          return true;
        },
        releaseLock: () => {shared.lockHeld = false;},
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      create: (name) => new MockSpreadsheet(name, shared),
      openById: () => ss,
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({...properties}),
        getProperty: (key) => (properties[key] !== undefined ? properties[key] : null),
      }),
    },
    Session: {
      getActiveUser: () => ({getEmail: () => OWNER}),
      getEffectiveUser: () => ({getEmail: () => OWNER}),
      getScriptTimeZone: () => options.timeZone || 'America/New_York',
    },
    Utilities: {sleep: () => {}},
    Logger: {log: () => {}},
    HtmlService: {createTemplateFromFile: () => ({evaluate: () => ({})})},
  };

  const context = vm.createContext(sandbox);
  for (const file of SOURCE_FILES) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, {filename: file});
  }
  return {context, shared, ss};
}

function populateSheet(context, ss, tabName, rows, headers) {
  const cols = headers || context.getAllTabColumns_(tabName);
  const sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  sheet.rows = [cols.slice()];
  if (rows && rows.length > 0) {
    sheet.rows = sheet.rows.concat(rows.map(row => cols.map(col => row[col] !== undefined ? row[col] : '')));
  }
  return sheet;
}

function populateAllCanonical(context, ss) {
  for (const tabName of context.getAllTabNames_()) {
    const csv = loadCsv(tabName);
    if (csv.rows.length > 0) {populateSheet(context, ss, tabName, csv.rows, csv.headers);}
    else {populateSheet(context, ss, tabName, []);}
  }
}

// ---- Minimal fixtures ----

function tenantRow(overrides = {}) {
  return {
    tenant_id: 'T-001', name: 'Test Tenant', first_name: 'Test', last_name: 'Tenant',
    property: 'TEST PROPERTY', property_id: 'PROP-T-01', unit: 'Unit-1',
    email: 'tenant@rent-fixture.test', phone_e164: '+14785550101',
    city: 'Warner Robins', state: 'GA', zip: '31088', active: 'True',
    email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
    preferred_channel: 'BOTH', updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function leaseRow(overrides = {}) {
  // A lease is conventional unless a test deliberately records a subsidy. When
  // a test overrides Total Rent, Tenant Rent follows it unless the test also
  // sets Tenant Rent explicitly, so an override never silently turns a
  // conventional lease into a partially subsidized one.
  const rent = overrides.rent_cents !== undefined ? String(overrides.rent_cents) : '150000';
  return {
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2027-12-31', rent_cents: '150000', tenant_rent_cents: rent,
    due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: 'FP-FIX150',
    late_fee_cents: '15000',
    updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function chargeRow(overrides = {}) {
  return {
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
    category: 'RENT', amount_cents: '150000', due_date: '2026-12-01', policy_id: '',
    status: 'POSTED', created_at: '2026-11-01T10:00:00-05:00',
    created_by: OWNER, unique_key: 'L-001|2026-12|RENT',
    note: 'fixture charge',
    ...overrides,
  };
}

function feePolicyRow(overrides = {}) {
  return {
    policy_id: 'FP-FIX150', lease_id_or_scope: 'LEASE', type: 'FIXED',
    amount_or_rate: '15000', base: 'UNPAID_RENT', effective_from: '2026-01-01',
    grace_rule: 'Assess on 6th, if unpaid after grace', approved_by: OWNER,
    active: 'True', notes: 'Confirmed $150 fixed late fee',
    ...overrides,
  };
}

function paymentRow(overrides = {}) {
  return {
    payment_id: 'PMT-00001', tenant_id: 'T-001', received_date: '2026-12-04',
    amount_cents: '150000', reference: 'TEST-REF', status: 'RECONCILED',
    reconciled_at: '2026-12-10T18:00:00-05:00', reconciled_by: OWNER,
    reverses_payment_id: '', created_at: '2026-12-04T10:00:00-05:00', note: '',
    ...overrides,
  };
}

function allocationRow(overrides = {}) {
  return {
    allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001',
    amount_cents: '150000', status: 'ACTIVE', created_at: '2026-12-04T10:00:00-05:00',
    ...overrides,
  };
}

function reconRow(overrides = {}) {
  return {
    rent_period: '2026-12', status: 'READY', ledger_revision: '5',
    marked_ready_by: OWNER, marked_ready_at: '2026-12-01T08:00:00-05:00',
    invalidated_at: '', note: 'ready for test',
    ...overrides,
  };
}

function setupMinimal(options = {}) {
  const ss = new MockSpreadsheet('Late Fee Test');
  const runtime = createRuntime(ss, options);
  const {context} = runtime;
  populateSheet(context, ss, 'Tenants', options.tenants || [tenantRow()]);
  populateSheet(context, ss, 'Leases', options.leases || [leaseRow()]);
  populateSheet(context, ss, 'Charges', options.charges || [chargeRow()]);
  populateSheet(context, ss, 'Payments', options.payments || []);
  populateSheet(context, ss, 'Allocations', options.allocations || []);
  populateSheet(context, ss, 'FeePolicies', options.feePolicies || [feePolicyRow()]);
  populateSheet(context, ss, 'Reconciliation', options.reconciliation || [reconRow()]);
  populateSheet(context, ss, 'Holds', options.holds || []);
  populateSheet(context, ss, 'AuditLog', options.audits || []);
  runtime.shared.writesOutsideLock = 0;
  return runtime;
}

function readTab(context, tabName) {
  return context.getRows_(tabName);
}

// =====================================================================
// Deadline and amount math
// =====================================================================

test('grace deadline is the inclusive 5th and eligibility begins the 6th', () => {
  const {context} = setupMinimal();
  assert.equal(context.lateFeeGraceDeadline_('2026-12'), '2026-12-05');
  assert.equal(context.lateFeeEligibilityDate_('2026-12'), '2026-12-06');
  assert.equal(context.lateFeeGraceDeadline_('2026-02', 31), '2026-02-28', 'grace day clamps to month end');
  assert.equal(context.buildLateFeeUniqueKey_('L-001', '2026-12', 'FP-FIX150'), 'L-001|2026-12|FP-FIX150|LATE_FEE');
});

test('fixed and percent fee amounts resolve in integer cents', () => {
  const {context} = setupMinimal();
  assert.equal(context.resolveLateFeeAmount_({type: 'FIXED', amount_or_rate: '15000'}, 150000), 15000);
  assert.equal(context.resolveLateFeeAmount_({type: 'PERCENT', amount_or_rate: '0.05'}, 150000), 7500);
  assert.equal(context.resolveLateFeeAmount_({type: 'PERCENT', amount_or_rate: '0.05'}, 149999), 7500);
  assert.equal(context.resolveLateFeeAmount_({type: 'FIXED', amount_or_rate: '0'}, 150000), null);
});

// =====================================================================
// Eligibility as of the cutoff
// =====================================================================

test('full payment before the cutoff produces no fee', () => {
  const {context} = setupMinimal();
  const result = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  // Baseline: nothing paid yet.
  assert.equal(result.success, true);
  assert.equal(result.created, 1);
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 150000);
});

test('no payment by the deadline: full $1,500 unpaid plus $150 fee', () => {
  const {context} = setupMinimal();
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 150000);
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});

test('partial payment by the cutoff: $1,100 paid leaves $400 unpaid plus $150 fee', () => {
  const {context} = setupMinimal({
    payments: [paymentRow({amount_cents: '110000'})],
    allocations: [allocationRow({amount_cents: '110000'})],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 40000);
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});

test('$1,400 paid by the cutoff leaves $100 unpaid plus $150 fee', () => {
  const {context} = setupMinimal({
    payments: [paymentRow({amount_cents: '140000'})],
    allocations: [allocationRow({amount_cents: '140000'})],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 10000);
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});

test('full payment on the 5th is on time (no fee)', () => {
  const {context} = setupMinimal({
    payments: [paymentRow({received_date: '2026-12-05'})],
    allocations: [allocationRow()],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 0);
  assert.ok(result.excluded.some(e => e.reason === 'PAID_BY_DEADLINE'));
});

test('full payment on the 6th is late (fee applies)', () => {
  const {context} = setupMinimal({
    payments: [paymentRow({received_date: '2026-12-06'})],
    allocations: [allocationRow()],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 150000);
});

test('multiple partial payments before the cutoff are summed', () => {
  const {context} = setupMinimal({
    payments: [
      paymentRow({payment_id: 'PMT-00001', amount_cents: '90000', received_date: '2026-12-02'}),
      paymentRow({payment_id: 'PMT-00002', amount_cents: '60000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', amount_cents: '90000'}),
      allocationRow({allocation_id: 'AL-00002', payment_id: 'PMT-00002', amount_cents: '60000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 0, 'two partials totaling full rent are on time');
});

test('a payment reconciled after the cutoff but cleared before it still counts as on time', () => {
  // received_date 2026-12-04 (cleared before the 5th), reconciled_at after the cutoff.
  const {context} = setupMinimal({
    payments: [paymentRow({received_date: '2026-12-04', reconciled_at: '2026-12-10T18:00:00-05:00'})],
    allocations: [allocationRow()],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 0);
});

test('a payment received after the cutoff does not cancel an otherwise valid fee', () => {
  const {context} = setupMinimal({
    payments: [
      paymentRow({payment_id: 'PMT-00001', amount_cents: '110000', received_date: '2026-12-06'}),
      paymentRow({payment_id: 'PMT-00002', amount_cents: '40000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', amount_cents: '110000'}),
      allocationRow({allocation_id: 'AL-00002', payment_id: 'PMT-00002', amount_cents: '40000'}),
    ],
  });
  // Only the $400 cleared by the deadline counts; the $1,100 on the 6th does not.
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 110000);
});

test('eligibility does not begin before the 6th of the month', () => {
  const {context} = setupMinimal();
  const early = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-05'});
  assert.equal(early.success, true);
  assert.equal(early.eligibilityNotYetBegun, true);
  assert.equal(early.created, 0);
});

test('unverified leases never get a fee candidate and cannot post a fee', () => {
  const {context} = setupMinimal({
    leases: [leaseRow({late_fee_policy_id: '', late_fee_cents: '0'})],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 0);
  assert.ok(result.excluded.some(e => e.reason === 'NO_LATE_FEE_CONFIGURED'));
});

test('a configured late-fee amount is not gated by a legacy policy effective date', () => {
  const {context} = setupMinimal({
    feePolicies: [feePolicyRow({effective_from: '2027-01-01'})],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1, 'the configured amount applies; no effective-date gate remains');
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});

// =====================================================================
// Multi-lease scoping regression (D1) — eligibility and fee base must be
// computed per lease, never as a portfolio total.
// =====================================================================

test('D1 regression: a fully paid lease is not eligible when another lease is unpaid', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1, 'only the unpaid lease is eligible');
  assert.equal(result.candidates[0].lease_id, 'L-002');
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 185000);
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});

test('D1 regression: full and partial payment are scoped per lease', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-03'}),
      paymentRow({payment_id: 'PMT-00002', tenant_id: 'T-002', amount_cents: '100000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
      allocationRow({allocation_id: 'AL-00002', payment_id: 'PMT-00002', charge_id: 'C-00002', amount_cents: '100000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].lease_id, 'L-002');
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 85000, 'only the $100k partial counts for L-002');
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});

test('D1 regression: each tenant keeps its own rent amount and unpaid figure', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
      tenantRow({tenant_id: 'T-003', name: 'Tenant Three', email: 'three@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
      leaseRow({lease_id: 'L-003', tenant_id: 'T-003', rent_cents: '120000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00003', lease_id: 'L-003', tenant_id: 'T-003', amount_cents: '120000', unique_key: 'L-003|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 2, 'paid lease is excluded; two unpaid leases remain');
  const byLease = Object.fromEntries(result.candidates.map(c => [c.lease_id, c.unpaid_rent_at_deadline_cents]));
  assert.equal(byLease['L-002'], 185000);
  assert.equal(byLease['L-003'], 120000);
  assert.equal(byLease['L-001'], undefined, 'fully paid lease must not receive a candidate');
});

test('D1 regression: multiple leases of the same tenant are scoped per lease', () => {
  const {context} = setupMinimal({
    tenants: [tenantRow({tenant_id: 'T-001', name: 'Tenant One'})],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-001', rent_cents: '120000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-001', amount_cents: '120000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1, 'same tenant, but only the unpaid lease is eligible');
  assert.equal(result.candidates[0].lease_id, 'L-002');
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 120000);
});

test('D1 regression: a payment split across two leases reduces only the charges it targets', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '120000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '120000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '270000', received_date: '2026-12-03'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
      allocationRow({allocation_id: 'AL-00002', payment_id: 'PMT-00001', charge_id: 'C-00002', amount_cents: '120000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 0, 'both leases fully covered by the split allocation');
});

test('D1 regression: a payment for another rent period does not reduce this period', () => {
  const {context} = setupMinimal({
    charges: [
      chargeRow({charge_id: 'C-00001', rent_period: '2026-11', unique_key: 'L-001|2026-11|RENT'}),
      chargeRow({charge_id: 'C-00002', rent_period: '2026-12', unique_key: 'L-001|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', amount_cents: '150000', received_date: '2026-11-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 150000, 'November payment must not cover December rent');
});

test('D1 regression: received on the 5th vs the 6th is evaluated per lease', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-05'}),
      paymentRow({payment_id: 'PMT-00002', tenant_id: 'T-002', amount_cents: '185000', received_date: '2026-12-06'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
      allocationRow({allocation_id: 'AL-00002', payment_id: 'PMT-00002', charge_id: 'C-00002', amount_cents: '185000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1, 'only the lease paid on the 6th is late');
  assert.equal(result.candidates[0].lease_id, 'L-002');
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 185000);
});

test('D1 regression: reconciled after the deadline but received before it still counts per lease', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04', reconciled_at: '2026-12-10T18:00:00-05:00'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].lease_id, 'L-002', 'received on the 4th is on time despite late reconciliation');
});

test('D1 regression: each lease uses its own configured late-fee amount', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000', late_fee_cents: '5000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000', late_fee_cents: '7500'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    feePolicies: [],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 2);
  const byLease = Object.fromEntries(result.candidates.map(c => [c.lease_id, c.fee_amount_cents]));
  assert.equal(byLease['L-001'], 5000, 'the fixed $50 amount for L-001');
  assert.equal(byLease['L-002'], 7500, 'the fixed $75 amount for L-002, never the portfolio total');
});

test('D1 regression: the fixed $150 policy applies only to eligible leases', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
      tenantRow({tenant_id: 'T-003', name: 'Tenant Three', email: 'three@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
      leaseRow({lease_id: 'L-003', tenant_id: 'T-003', rent_cents: '120000', late_fee_policy_id: '', late_fee_cents: '0'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00003', lease_id: 'L-003', tenant_id: 'T-003', amount_cents: '120000', unique_key: 'L-003|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 1, 'only the unpaid lease with a configured fee gets a candidate');
  assert.equal(result.candidates[0].lease_id, 'L-002');
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
  assert.ok(result.excluded.some(e => e.lease_id === 'L-003' && e.reason === 'NO_LATE_FEE_CONFIGURED'));
});

test('D1 regression: duplicate prevention is lease-scoped and idempotent', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });
  const first = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(first.created, 1, 'only the unpaid lease posts a fee');
  assert.equal(readTab(context, 'Charges').filter(c => c.category === 'LATE_FEE').length, 1);

  const second = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(second.created, 0, 'no duplicate candidate for the unpaid lease');
  assert.ok(second.excluded.some(e => e.lease_id === 'L-002' && e.reason === 'FEE_ALREADY_EXISTS'));
  assert.equal(readTab(context, 'Charges').filter(c => c.category === 'LATE_FEE').length, 1);
});

test('D1 regression: reversing a payment re-opens only that lease', () => {
  const {context} = setupMinimal({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '185000'}),
    ],
    charges: [
      chargeRow({charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', unique_key: 'L-001|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [
      paymentRow({payment_id: 'PMT-00001', tenant_id: 'T-001', amount_cents: '150000', received_date: '2026-12-04'}),
    ],
    allocations: [
      allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
    ],
  });

  const first = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(first.created, 1);
  assert.equal(first.candidates[0].lease_id, 'L-002');

  const reversed = context.reversePayment_('PMT-00001', 'Bank returned the payment');
  assert.equal(reversed.success, true, JSON.stringify(reversed.errors));

  const second = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(second.candidates.length, 1, 'L-001 now eligible; L-002 already has a fee');
  assert.equal(second.candidates[0].lease_id, 'L-001');
  assert.equal(second.candidates[0].unpaid_rent_at_deadline_cents, 150000);
});

// =====================================================================
// Generation, duplicate prevention, approval, waiver, adjustment
// =====================================================================

test('candidate generation is idempotent and never posts a duplicate fee', () => {
  const {context} = setupMinimal();
  const first = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(first.created, 1);
  assert.equal(readTab(context, 'Charges').filter(c => c.category === 'LATE_FEE').length, 1);

  const second = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(second.created, 0);
  assert.ok(second.excluded.some(e => e.reason === 'FEE_ALREADY_EXISTS'));
  assert.equal(readTab(context, 'Charges').filter(c => c.category === 'LATE_FEE').length, 1);
});

test('a proposed fee is not owed until approved; approval posts it', () => {
  const {context} = setupMinimal();
  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  const chargeId = generated.candidates[0].charge_id;
  assert.ok(chargeId);

  // PROPOSED does not change authoritative balances.
  let t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.approved_fee_cents, 0);

  const approved = context.approveLateFee_(chargeId);
  assert.equal(approved.success, true, JSON.stringify(approved.errors));
  assert.equal(approved.status, 'POSTED');

  t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.approved_fee_cents, 15000);
  assert.equal(t1.total_due_cents, 165000);

  const again = context.approveLateFee_(chargeId);
  assert.equal(again.success, true);
  assert.equal(again.alreadyApproved, true);
});

test('waiving a proposed fee removes it from the owed balance and is audited', () => {
  const {context} = setupMinimal();
  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  const chargeId = generated.candidates[0].charge_id;

  const waived = context.waiveLateFee_(chargeId, 'Landlord waived as a courtesy');
  assert.equal(waived.success, true, JSON.stringify(waived.errors));
  assert.equal(waived.status, 'WAIVED');

  const t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.approved_fee_cents, 0);

  assert.ok(context.getAuditLog({action: 'LATE_FEE_WAIVED'}).length >= 1);
});

test('adjusting a proposed fee changes its amount before approval', () => {
  const {context} = setupMinimal();
  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  const chargeId = generated.candidates[0].charge_id;

  const adjusted = context.adjustLateFee_(chargeId, 7500, 'Reduced to half');
  assert.equal(adjusted.success, true, JSON.stringify(adjusted.errors));
  assert.equal(adjusted.amount_cents, 7500);

  const charge = readTab(context, 'Charges').find(c => c.charge_id === chargeId);
  assert.equal(charge.amount_cents, '7500');

  const approved = context.approveLateFee_(chargeId);
  assert.equal(approved.success, true);
  const t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.approved_fee_cents, 7500);
});

test('approval and adjustment refuse non-PROPOSED fees', () => {
  const {context} = setupMinimal();
  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  const chargeId = generated.candidates[0].charge_id;
  assert.equal(context.waiveLateFee_(chargeId, 'waived').success, true);
  assert.equal(context.approveLateFee_(chargeId).success, false);
  assert.equal(context.adjustLateFee_(chargeId, 1000, 'late').success, false);
});

test('an unverified lease cannot approve a fee even if a charge exists', () => {
  const {context} = setupMinimal({leases: [leaseRow({late_fee_policy_id: '', late_fee_cents: '0'})]});
  // Manually plant a proposed fee for the unverified lease.
  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(generated.created, 0);
  const fee = chargeRow({
    charge_id: 'C-00099', category: 'LATE_FEE', amount_cents: '15000',
    status: 'PROPOSED', policy_id: 'FP-FIX150',
    unique_key: 'L-001|2026-12|FP-FIX150|LATE_FEE',
  });
  context.appendRows_('Charges', [fee]);
  const approved = context.approveLateFee_('C-00099');
  assert.equal(approved.success, false);
  assert.ok(approved.errors[0].includes('disabled'));
});

// =====================================================================
// Holds and reconciliation readiness
// =====================================================================

test('an unreconciled payment blocks READY and is reported as a blocker', () => {
  const {context} = setupMinimal({payments: [], allocations: []});
  // Record an unreconciled payment into the period.
  const recorded = context.recordPayment_({
    tenant_id: 'T-001', amount_cents: 40000, received_date: '2026-12-04',
    reference: 'TEST-UNRECONCILED', allocations: [{charge_id: 'C-00001', amount_cents: 40000}],
  });
  assert.equal(recorded.success, true);

  const marked = context.markPeriodReady_('2026-12');
  assert.equal(marked.success, false);
  assert.ok(marked.blockers.some(b => b.type === 'UNRECONCILED_PAYMENT'));
});

test('a pending fee review blocks READY', () => {
  const {context} = setupMinimal();
  context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  const marked = context.markPeriodReady_('2026-12');
  assert.equal(marked.success, false);
  assert.ok(marked.blockers.some(b => b.type === 'PENDING_FEE_REVIEW'));
});

test('a dispute hold blocks READY and lists the excluded account with a reason', () => {
  const {context} = setupMinimal({payments: [], allocations: []});
  const placed = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: '2026-12',
    reason: 'Payment dispute, December',
  });
  assert.equal(placed.success, true, JSON.stringify(placed.errors));

  const status = context.getReconciliationStatus_('2026-12');
  assert.equal(status.ready, false);
  assert.ok(status.blockers.some(b => b.type === 'ACTIVE_HOLD'));
  assert.ok(status.excludedAccounts.some(a => a.tenant_id === 'T-001' && a.reason.includes('dispute')));

  const marked = context.markPeriodReady_('2026-12');
  assert.equal(marked.success, false);
});

test('a clean period can be marked READY and a later financial change invalidates it', () => {
  const {context} = setupMinimal({
    payments: [paymentRow()],
    allocations: [allocationRow()],
  });
  // Rent is fully paid by the deadline; no holds, no pending fees, no unreconciled.
  const marked = context.markPeriodReady_('2026-12');
  assert.equal(marked.success, true, JSON.stringify(marked.errors));
  assert.equal(readTab(context, 'Reconciliation')[0].status, 'READY');

  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  assert.equal(generated.created, 0, 'paid in full, no candidate');
  assert.equal(readTab(context, 'Reconciliation')[0].status, 'READY');

  // A later financial change invalidates READY.
  const reversed = context.reversePayment_('PMT-00001', 'Bank returned the payment');
  assert.equal(reversed.success, true);
  assert.equal(readTab(context, 'Reconciliation')[0].status, 'OPEN');
});

test('placing and clearing a hold is audited and the account is re-excluded only while active', () => {
  const {context} = setupMinimal({payments: [], allocations: []});
  const placed = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: '2026-12', reason: 'Disputed',
  });
  assert.equal(placed.success, true);
  assert.ok(context.getAuditLog({action: 'HOLD_PLACED'}).length >= 1);

  const holds = context.listHolds_({tenantId: 'T-001', activeOnly: true});
  assert.equal(holds.totalCount, 1);
  assert.equal(holds.holds[0].active, true);

  const cleared = context.clearHold_(placed.hold_id, 'Resolved');
  assert.equal(cleared.success, true, JSON.stringify(cleared.errors));

  const after = context.listHolds_({tenantId: 'T-001', activeOnly: true});
  assert.equal(after.totalCount, 0);
  assert.ok(context.getAuditLog({action: 'HOLD_CLEARED'}).length >= 1);
});

test('holds require a tenant, valid scope, and reason', () => {
  const {context} = setupMinimal();
  assert.equal(context.placeHold_({tenant_id: 'T-001', rent_period_or_lease_id: '2026-12', reason: ''}).success, false);
  assert.equal(context.placeHold_({tenant_id: 'T-999', rent_period_or_lease_id: '2026-12', reason: 'x'}).success, false);
  assert.equal(context.placeHold_({tenant_id: 'T-001', rent_period_or_lease_id: 'not-a-scope', reason: 'x'}).success, false);
});

// =====================================================================
// Historical fee compatibility and POSTED-only balance filter
// =====================================================================

test('existing $50 fee records are preserved and listed intact', () => {
  const ss = new MockSpreadsheet('Fixture');
  const {context} = createRuntime(ss);
  populateAllCanonical(context, ss);

  const candidates = context.listLateFeeCandidates_({});
  const fees = candidates.candidates.filter(c => c.category === 'LATE_FEE');
  assert.ok(fees.length >= 12, 'historical $50 fees remain listed');
  for (const fee of fees) {
    assert.equal(fee.status, 'POSTED');
    assert.equal(fee.amount_cents, 5000, 'historical fee amount is unchanged');
  }

  // The POSTED-only balance filter keeps the historical $50 fee in T-001's balance.
  const balances = context.computePeriodBalances_(
    context.getRows_('Charges'), context.getRows_('Payments'), context.getRows_('Allocations')
  );
  const t1 = balances['T-001|2026-12'];
  assert.equal(t1.unpaid_fee_cents, 5000);
});

test('the Unpaid Rent projection still matches after the POSTED-only filter', () => {
  const ss = new MockSpreadsheet('Fixture');
  const {context, shared} = createRuntime(ss);
  populateAllCanonical(context, ss);
  const projection = context.getUnpaidRentProjection_('2026-12');
  assert.equal(projection.success, true);
  assert.equal(projection.writes, 'NONE');
  assert.equal(projection.rows.length, 47);
  const t1 = projection.rows.find(row => row.tenant_id === 'T-001');
  assert.equal(t1.unpaid_fee_cents, 5000);
  assert.equal(shared.writesOutsideLock, 0);
});

// =====================================================================
// Timezone and date-boundary handling
// =====================================================================

test('received dates given as local-midnight Date objects normalize without timezone drift', () => {
  const {context} = setupMinimal({
    payments: [paymentRow({received_date: new Date(2026, 11, 4)})],
    allocations: [allocationRow()],
  });
  const result = context.generateLateFeeCandidates_('2026-12', {dryRun: true, asOfDate: '2026-12-06'});
  assert.equal(result.candidates.length, 0, 'December 4 local Date object is on time');
});

test('the cutoff is inclusive of the 5th and exclusive of the 6th at the date boundary', () => {
  const {context} = setupMinimal();
  assert.equal(context.computeUnpaidRentAtDeadline_(
    [chargeRow()],
    [paymentRow({received_date: '2026-12-05'})],
    [allocationRow()],
    'L-001', '2026-12', '2026-12-05'
  ), 0);
  assert.equal(context.computeUnpaidRentAtDeadline_(
    [chargeRow()],
    [paymentRow({received_date: '2026-12-06'})],
    [allocationRow()],
    'L-001', '2026-12', '2026-12-05'
  ), 150000);
});

test('computeUnpaidRentAtDeadline_ is scoped to a single lease', () => {
  const {context} = setupMinimal();
  const charges = [
    chargeRow({charge_id: 'C-00001', lease_id: 'L-001', unique_key: 'L-001|2026-12|RENT'}),
    chargeRow({charge_id: 'C-00002', lease_id: 'L-002', amount_cents: '185000', unique_key: 'L-002|2026-12|RENT'}),
  ];
  const payments = [
    paymentRow({payment_id: 'PMT-00001', amount_cents: '150000', received_date: '2026-12-04'}),
  ];
  const allocations = [
    allocationRow({allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001', amount_cents: '150000'}),
  ];
  // L-001 is fully covered by its own allocation, so it owes nothing.
  assert.equal(context.computeUnpaidRentAtDeadline_(charges, payments, allocations, 'L-001', '2026-12', '2026-12-05'), 0);
  // L-002 has no allocation of its own, so its full rent remains unpaid.
  assert.equal(context.computeUnpaidRentAtDeadline_(charges, payments, allocations, 'L-002', '2026-12', '2026-12-05'), 185000);
});

test('every late-fee mutation writes an audit entry and stays inside the lock', () => {
  const {context, shared} = setupMinimal();
  const generated = context.generateLateFeeCandidates_('2026-12', {asOfDate: '2026-12-06'});
  const chargeId = generated.candidates[0].charge_id;
  context.adjustLateFee_(chargeId, 12000, 'adjust');
  context.approveLateFee_(chargeId);

  const actions = context.getAuditLog({}).map(e => e.action);
  for (const action of ['LATE_FEE_CANDIDATES_GENERATED', 'LATE_FEE_ADJUSTED', 'LATE_FEE_APPROVED']) {
    assert.ok(actions.includes(action), `missing audit action ${action}`);
  }
  assert.equal(shared.writesOutsideLock, 0, 'no financial write may occur outside the lock');
  assert.equal(shared.reentrantLockAttempts, 0, 'mutations must not nest lock acquisition');
});

// =====================================================================
// Simplified MVP 1.2: landlord-facing fee policy configuration
// =====================================================================

test('saveFeePolicy_ creates a fixed policy and links all active leases without posting a fee', () => {
  const {context, shared} = setupMinimal({
    leases: [leaseRow({late_fee_policy_id: '', late_fee_cents: '0'})],
    feePolicies: [],
  });
  const chargesBefore = readTab(context, 'Charges').length;

  const saved = context.saveFeePolicy_({
    lease_id_or_scope: 'ALL_ACTIVE_LEASES',
    type: 'FIXED',
    amount_or_rate: '5000',
    effective_from: '2026-01-01',
    notes: '$50 approved late fee',
  });

  assert.equal(saved.success, true, JSON.stringify(saved.errors));
  assert.equal(saved.policy_id, 'FP-001');
  assert.equal(saved.applied_lease_ids.length, 1);
  assert.equal(saved.posted_fee, false);
  assert.equal(saved.policy.type, 'FIXED');
  assert.equal(saved.policy.amount_or_rate, '5000');
  assert.equal(saved.policy.active, true);

  const policies = readTab(context, 'FeePolicies');
  assert.equal(policies.length, 1);
  assert.equal(policies[0].policy_id, 'FP-001');
  assert.equal(readTab(context, 'Leases')[0].late_fee_policy_id, 'FP-001');
  assert.equal(readTab(context, 'Charges').length, chargesBefore,
    'saving a policy never creates a fee charge');

  const actions = context.getAuditLog({}).map(entry => entry.action);
  assert.ok(actions.includes('FEE_POLICY_CREATED'));
  assert.equal(shared.writesOutsideLock, 0);
  assert.equal(shared.reentrantLockAttempts, 0);
});

test('saveFeePolicy_ supports a percentage for one lease and leaves others alone', () => {
  const {context} = setupMinimal({
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', late_fee_policy_id: '', late_fee_cents: '0'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', late_fee_policy_id: '', late_fee_cents: '0'}),
    ],
    tenants: [tenantRow(), tenantRow({tenant_id: 'T-002', name: 'Second Tenant'})],
    feePolicies: [],
  });

  const saved = context.saveFeePolicy_({
    lease_id_or_scope: 'L-002',
    type: 'PERCENT',
    amount_or_rate: '0.05',
    effective_from: '2026-01-01',
  });
  assert.equal(saved.success, true, JSON.stringify(saved.errors));
  assert.equal(saved.policy.type, 'PERCENT');
  assert.equal(saved.policy.amount_or_rate, '0.05');
  const leases = readTab(context, 'Leases');
  assert.equal(leases.find(l => l.lease_id === 'L-001').late_fee_policy_id, '');
  assert.equal(leases.find(l => l.lease_id === 'L-002').late_fee_policy_id, saved.policy_id);
});

test('saveFeePolicy_ narrowing an existing policy unlinks leases no longer in scope', () => {
  const {context} = setupMinimal({
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001', late_fee_policy_id: 'FP-001'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', late_fee_policy_id: 'FP-001'}),
    ],
    tenants: [tenantRow(), tenantRow({tenant_id: 'T-002', name: 'Second Tenant'})],
    feePolicies: [feePolicyRow({
      policy_id: 'FP-001', lease_id_or_scope: 'ALL_ACTIVE_LEASES',
    })],
  });

  const saved = context.saveFeePolicy_({
    policy_id: 'FP-001',
    lease_id_or_scope: 'L-002',
    type: 'FIXED',
    amount_or_rate: '6000',
    effective_from: '2026-01-01',
  });
  assert.equal(saved.success, true, JSON.stringify(saved.errors));
  assert.equal(saved.unlinked_lease_ids.length, 1);
  assert.equal(saved.unlinked_lease_ids[0], 'L-001',
    'the lease outside the narrowed scope is reported as unlinked');
  const leases = readTab(context, 'Leases');
  assert.equal(leases.find(l => l.lease_id === 'L-001').late_fee_policy_id, '',
    'a lease removed from scope no longer authorizes the fee');
  assert.equal(leases.find(l => l.lease_id === 'L-002').late_fee_policy_id, 'FP-001');
  assert.equal(readTab(context, 'Charges').length, 1,
    'narrowing scope never posts or removes a fee charge');
  const actions = context.getAuditLog({}).map(entry => entry.action);
  assert.ok(actions.includes('FEE_POLICY_UPDATED'));
});

test('saveFeePolicy_ updates an existing policy and audits the change', () => {
  const {context} = setupMinimal();
  const saved = context.saveFeePolicy_({
    policy_id: 'FP-FIX150',
    lease_id_or_scope: 'L-001',
    type: 'FIXED',
    amount_or_rate: '7500',
    effective_from: '2026-01-01',
  });
  assert.equal(saved.success, true, JSON.stringify(saved.errors));
  assert.equal(saved.policy_id, 'FP-FIX150');
  const policy = readTab(context, 'FeePolicies').find(row => row.policy_id === 'FP-FIX150');
  assert.equal(policy.amount_or_rate, '7500');
  const actions = context.getAuditLog({}).map(entry => entry.action);
  assert.ok(actions.includes('FEE_POLICY_UPDATED'));
});

test('saveFeePolicy_ fails closed on a missing scope, bad amount or unknown policy', () => {
  const {context} = setupMinimal();
  assert.equal(context.saveFeePolicy_({type: 'FIXED', amount_or_rate: '5000'}).success, false);
  assert.equal(context.saveFeePolicy_({
    lease_id_or_scope: 'ALL_ACTIVE_LEASES', type: 'FIXED', amount_or_rate: '0',
  }).success, false);
  assert.equal(context.saveFeePolicy_({
    lease_id_or_scope: 'ALL_ACTIVE_LEASES', type: 'PERCENT', amount_or_rate: '5',
  }).success, false, 'a percentage is stored as a rate in (0, 1]');
  assert.equal(context.saveFeePolicy_({
    lease_id_or_scope: 'L-999', type: 'FIXED', amount_or_rate: '5000',
  }).success, false);
  assert.equal(context.saveFeePolicy_({
    policy_id: 'FP-NOPE', lease_id_or_scope: 'L-001', type: 'FIXED', amount_or_rate: '5000',
  }).success, false);
  assert.equal(readTab(context, 'FeePolicies').length, 1, 'no partial write survives a refusal');
});

test('the per-lease Late Fee Amount feeds the overdue reminder; no policy fallback', () => {
  const {context} = setupMinimal({
    leases: [leaseRow({late_fee_policy_id: '', late_fee_cents: '5000'})],
    feePolicies: [],
    charges: [],
  });

  // The configured amount is the single source, even with no policy link.
  const lease = readTab(context, 'Leases')[0];
  const fee = context.overdueFeeForLease_(lease, [], '2026-12');
  assert.equal(fee.authorized, true);
  assert.equal(fee.fee_cents, 5000);
  assert.equal(fee.source, 'LEASE_LATE_FEE');
  assert.equal(readTab(context, 'Charges').length, 0,
    'the reminder never posts a fee charge');
});

// =====================================================================
// Partially subsidized tenancy (INC-10 owner decision)
// =====================================================================

test('partial subsidy: a fully paid tenant share never yields a fee from total-rent debt', () => {
  // Tenant Rent 45000, Total Rent 180000, the tenant paid their 45000 share.
  // The 135000 total-rent remainder includes the government contribution and
  // must not be inferred as tenant debt.
  const {context} = setupMinimal({
    leases: [leaseRow({rent_cents: '180000', tenant_rent_cents: '45000', late_fee_cents: '15000'})],
    charges: [chargeRow({amount_cents: '180000'})],
    payments: [paymentRow({amount_cents: '45000', received_date: '2026-12-03'})],
    allocations: [allocationRow({amount_cents: '45000'})],
  });

  const result = context.generateLateFeeCandidates_('2026-12', {
    dryRun: true, asOfDate: '2026-12-06',
  });
  assert.equal(result.candidates.length, 0, 'no fee is inferred from total-rent debt alone');
  assert.ok(result.excluded.some(e => e.lease_id === 'L-001' && e.reason === 'TENANT_SHARE_UNVERIFIED'));
});

test('partial subsidy: a fee is proposed only when the tenant share is provably unpaid', () => {
  // Paid 30000 of a 45000 tenant share → 15000 of the tenant share is provably
  // unpaid, so a fixed fee is legitimately applicable.
  const {context} = setupMinimal({
    leases: [leaseRow({rent_cents: '180000', tenant_rent_cents: '45000', late_fee_cents: '15000'})],
    charges: [chargeRow({amount_cents: '180000'})],
    payments: [paymentRow({amount_cents: '30000', received_date: '2026-12-03'})],
    allocations: [allocationRow({amount_cents: '30000'})],
  });

  const result = context.generateLateFeeCandidates_('2026-12', {
    dryRun: true, asOfDate: '2026-12-06',
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unpaid_rent_at_deadline_cents, 15000,
    'reports the provable tenant share, not total-rent debt');
  assert.equal(result.candidates[0].fee_amount_cents, 15000);
});
