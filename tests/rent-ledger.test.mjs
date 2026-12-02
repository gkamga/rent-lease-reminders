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
// Mock Google Sheets with lock instrumentation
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
    for (const row of this.rows) {
      last = Math.max(last, (row || []).length);
    }
    return last;
  }
  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }
  getDataRange() {
    return new MockRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
  }
  deleteSheet() {}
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
  deleteSheet(sheet) {
    if (!sheet) {return;}
    delete this.sheets[sheet.name];
    this.sheetList = this.sheetList.filter(item => item.name !== sheet.name);
  }
  getSheets() { return this.sheetList; }
  getSpreadsheetTimeZone() { return 'America/New_York'; }
}

// =====================================================================
// CSV loading
// =====================================================================

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') { current += '"'; i++; }
        else { inQuotes = false; }
      } else { current += ch; }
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

  const properties = {
    APP_ENV: 'DEV',
    ADMIN_EMAIL: OWNER,
    ...(options.properties || {}),
  };

  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (shared.lockHeld) {
            shared.reentrantLockAttempts++;
            return false;
          }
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
  const unpaid = loadCsv('Unpaid Rent');
  populateSheet(context, ss, 'Unpaid Rent', unpaid.rows, unpaid.headers);
}

// ---- Minimal workbook fixtures ----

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
  return {
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2027-12-31', rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: '',
    updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function chargeRow(overrides = {}) {
  return {
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
    category: 'RENT', amount_cents: '150000', due_date: '2026-12-01', policy_id: '',
    status: 'POSTED', created_at: '2026-11-01T10:00:00-05:00',
    created_by: 'landlord@rent-fixture.test', unique_key: 'L-001|2026-12|RENT',
    note: 'fixture charge',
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
  const ss = new MockSpreadsheet('Ledger Test');
  const runtime = createRuntime(ss, options);
  const {context} = runtime;
  populateSheet(context, ss, 'Tenants', options.tenants || [tenantRow()]);
  populateSheet(context, ss, 'Leases', options.leases || [leaseRow()]);
  populateSheet(context, ss, 'Charges', options.charges || [chargeRow()]);
  populateSheet(context, ss, 'Payments', options.payments || []);
  populateSheet(context, ss, 'Allocations', options.allocations || []);
  populateSheet(context, ss, 'Reconciliation', options.reconciliation || [reconRow()]);
  populateSheet(context, ss, 'AuditLog', options.audits || []);
  if (options.properties) {
    populateSheet(context, ss, 'Properties', options.properties);
  }
  runtime.shared.writesOutsideLock = 0;
  return runtime;
}

function readTab(context, tabName) {
  return context.getRows_(tabName);
}

function paymentInput(overrides = {}) {
  return {
    tenant_id: 'T-001',
    amount_cents: 40000,
    received_date: '2026-12-04',
    reference: 'TEST-REF-1',
    allocations: [{charge_id: 'C-00001', amount_cents: 40000}],
    ...overrides,
  };
}

function recordAndReconcile(context, payload) {
  const recorded = context.recordPayment_(payload);
  assert.equal(recorded.success, true, JSON.stringify(recorded.errors));
  const reconciled = context.reconcilePayment_(recorded.payment_id);
  assert.equal(reconciled.success, true, JSON.stringify(reconciled.errors));
  return recorded;
}

// =====================================================================
// Period and date arithmetic
// =====================================================================

test('rent period helpers clamp due dates and advance calendar months', () => {
  const {context} = setupMinimal();
  assert.equal(context.isValidRentPeriod_('2026-12'), true);
  assert.equal(context.isValidRentPeriod_('2026-13'), false);
  assert.equal(context.isValidRentPeriod_('12-2026'), false);
  assert.equal(context.nextRentPeriod_('2026-12'), '2027-01');
  assert.equal(context.addMonthsToPeriod_('2027-01', -2), '2026-11');
  assert.equal(context.dueDateForPeriod_('2027-02', 31), '2027-02-28');
  assert.equal(context.dueDateForPeriod_('2028-02', 31), '2028-02-29');
  assert.equal(context.dueDateForPeriod_('2026-12', 1), '2026-12-01');
  assert.equal(context.rentPeriodFromDate_('2026-12-06'), '2026-12');
});

test('lease coverage uses calendar periods, not fixed day counts', () => {
  const {context} = setupMinimal();
  const lease = leaseRow({start_date: '2026-01-31', end_date: '2026-12-01'});
  assert.equal(context.leaseCoversRentPeriod_(lease, '2026-01'), true);
  assert.equal(context.leaseCoversRentPeriod_(lease, '2026-12'), true);
  assert.equal(context.leaseCoversRentPeriod_(lease, '2027-01'), false);
});

// =====================================================================
// Charge generation
// =====================================================================

test('generateRentCharges creates one charge per eligible lease and is idempotent', () => {
  const tenants = [tenantRow(), tenantRow({tenant_id: 'T-002', name: 'Second Tenant'})];
  const leases = [
    leaseRow(),
    leaseRow({lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '120000', due_day: '31'}),
    leaseRow({lease_id: 'L-003', tenant_id: 'T-002', start_date: '2025-01-01', end_date: '2025-12-31', status: 'EXPIRED'}),
  ];
  const {context, ss} = setupMinimal({tenants, leases, charges: []});

  const first = context.generateRentCharges_('2027-02');
  assert.equal(first.success, true);
  assert.equal(first.created, 2, 'only ACTIVE leases covering the period are billed');
  assert.equal(first.skipped, 0);

  const charges = readTab(context, 'Charges');
  assert.equal(charges.length, 2);
  const second = charges.find(c => c.lease_id === 'L-002');
  assert.equal(second.due_date, '2027-02-28', 'due day 31 clamps to month end');
  assert.equal(second.amount_cents, '120000');
  assert.equal(second.unique_key, 'L-002|2027-02|RENT');

  const repeat = context.generateRentCharges_('2027-02');
  assert.equal(repeat.success, true);
  assert.equal(repeat.created, 0, 're-running must not duplicate rent charges');
  assert.equal(repeat.skipped, 2);
  assert.equal(readTab(context, 'Charges').length, 2);
  assert.equal(readTab(context, 'Charges')[0].charge_id !== readTab(context, 'Charges')[1].charge_id, true);
  assert.equal(ss.shared.writesOutsideLock, 0);
});

test('generateRentCharges refuses duplicate charges for unresolved overlapping active leases', () => {
  const tenants = [tenantRow()];
  const leases = [
    leaseRow({lease_id: 'L-001', start_date: '2026-01-01', end_date: '2026-12-31'}),
    leaseRow({lease_id: 'L-002', start_date: '2026-06-01', end_date: '2027-12-31'}),
  ];
  const {context, ss} = setupMinimal({tenants, leases, charges: []});

  const blocked = context.generateRentCharges_('2026-12');
  assert.equal(blocked.success, true);
  assert.equal(blocked.created, 0, 'no charge may be generated while the overlap is unresolved');
  assert.equal(blocked.skipped, 2);
  assert.equal(blocked.conflicts.length, 1);
  assert.equal(blocked.conflicts[0].tenant_id, 'T-001');
  assert.equal(blocked.conflicts[0].lease_ids.join(','), 'L-001,L-002');
  assert.equal(readTab(context, 'Charges').length, 0);
  assert.equal(ss.shared.writesOutsideLock, 0);
  assert.equal(readTab(context, 'AuditLog').length, 0,
    'a refused generation must not write false RENT_CHARGES_GENERATED evidence');
  assert.equal(readTab(context, 'Reconciliation').find(r => r.rent_period === '2026-12').status, 'READY',
    'a refused generation must not invalidate readiness');

  // Recording a valid supersession resolves the conflict: only the successor
  // is billed, so the tenant never receives two rent charges for one period.
  const linked = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2026-12-31', rent_cents: '150000', tenant_rent_cents: '150000',
    due_day: '1', status: 'ACTIVE', late_fee_cents: '0',
    superseded_by_lease_id: 'L-002',
  });
  assert.equal(linked.success, true);

  const generated = context.generateRentCharges_('2026-12');
  assert.equal(generated.success, true);
  assert.equal(generated.created, 1);
  assert.equal(generated.conflicts.length, 0);
  const charges = readTab(context, 'Charges');
  assert.equal(charges.length, 1);
  assert.equal(charges[0].lease_id, 'L-002');
});

test('a successor covering an already-billed month does not duplicate the tenant-period charge', () => {
  const tenants = [tenantRow()];
  const leases = [
    leaseRow({lease_id: 'L-001', start_date: '2026-06-01', end_date: '2026-06-15'}),
  ];
  const {context} = setupMinimal({tenants, leases, charges: []});

  const first = context.generateRentCharges_('2026-06');
  assert.equal(first.created, 1);
  const original = readTab(context, 'Charges')[0];
  assert.equal(original.lease_id, 'L-001');
  assert.equal(original.amount_cents, '150000');
  assert.equal(
    context.computePeriodBalances_(readTab(context, 'Charges'), [], [])['T-001|2026-06']
      .unpaid_rent_cents,
    150000
  );

  // A signed successor starts the day after the predecessor ends and covers
  // the rest of June. The month is already billed under L-001.
  const created = context.saveLease_({
    tenant_id: 'T-001', start_date: '2026-06-16', end_date: '2027-05-31',
    rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    late_fee_cents: '0',
  });
  assert.equal(created.success, true);
  const linked = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001',
    start_date: '2026-06-01', end_date: '2026-06-15',
    rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    late_fee_cents: '0',
    superseded_by_lease_id: created.lease_id,
  });
  assert.equal(linked.success, true);

  const auditBefore = readTab(context, 'AuditLog').length;
  const reconBefore = readTab(context, 'Reconciliation')
    .find(r => r.rent_period === '2026-06').status;
  const second = context.generateRentCharges_('2026-06');

  assert.equal(second.success, true);
  assert.equal(second.created, 0, 'the tenant-period already has a POSTED rent charge');
  assert.equal(second.charges.length, 0);
  assert.ok(second.skippedDetails.some(
    s => s.reason === 'TENANT_PERIOD_ALREADY_BILLED' && s.existing_charge_id === original.charge_id
  ));

  const charges = readTab(context, 'Charges');
  assert.equal(charges.length, 1, 'no second POSTED rent charge may be appended');
  assert.equal(charges[0].charge_id, original.charge_id);
  assert.equal(charges[0].lease_id, 'L-001');
  assert.equal(
    context.computePeriodBalances_(charges, [], [])['T-001|2026-06'].unpaid_rent_cents,
    150000,
    'the tenant-period balance must not be inflated'
  );
  assert.equal(readTab(context, 'AuditLog').length, auditBefore,
    'a skipped generation must not append false RENT_CHARGES_GENERATED evidence');
  assert.equal(readTab(context, 'Reconciliation')
    .find(r => r.rent_period === '2026-06').status, reconBefore,
    'a skipped generation must not invalidate readiness');
});

test('F2: an EXPIRED successor does not suppress billing for the predecessor', () => {
  const tenants = [tenantRow()];
  const leases = [
    leaseRow({ lease_id: 'L-001', start_date: '2026-01-01', end_date: '2026-12-31',
      superseded_by_lease_id: 'L-002' }),
    leaseRow({ lease_id: 'L-002', start_date: '2026-12-01', end_date: '2026-12-31',
      status: 'EXPIRED', superseded_by_lease_id: '' }),
  ];
  const { context } = setupMinimal({ tenants, leases, charges: [] });

  const generated = context.generateRentCharges_('2026-12');
  assert.equal(generated.success, true);
  assert.equal(generated.created, 1,
    'a non-billable successor must not leave the period unbilled');
  const charges = readTab(context, 'Charges');
  assert.equal(charges.length, 1);
  assert.equal(charges[0].lease_id, 'L-001');
});

test('F2: a predecessor is never billed twice when the expired successor already holds the charge', () => {
  const tenants = [tenantRow()];
  const leases = [
    leaseRow({ lease_id: 'L-001', start_date: '2026-01-01', end_date: '2026-12-31',
      superseded_by_lease_id: 'L-002' }),
    leaseRow({ lease_id: 'L-002', start_date: '2026-12-01', end_date: '2026-12-31',
      status: 'EXPIRED', superseded_by_lease_id: '' }),
  ];
  const charges = [
    chargeRow({ lease_id: 'L-002', unique_key: 'L-002|2026-12|RENT' }),
  ];
  const { context } = setupMinimal({ tenants, leases, charges });

  const generated = context.generateRentCharges_('2026-12');
  assert.equal(generated.success, true);
  assert.equal(generated.created, 0, 'the tenant-period is already billed');
  assert.ok(generated.skippedDetails.some(
    skipped => skipped.reason === 'TENANT_PERIOD_ALREADY_BILLED'
  ));
  assert.equal(readTab(context, 'Charges').length, 1);
});

test('a billable successor still displaces its predecessor', () => {
  const tenants = [tenantRow()];
  const leases = [
    leaseRow({ lease_id: 'L-001', start_date: '2026-01-01', end_date: '2026-12-31',
      superseded_by_lease_id: 'L-002' }),
    leaseRow({ lease_id: 'L-002', start_date: '2026-12-01', end_date: '2027-12-31',
      status: 'ACTIVE', superseded_by_lease_id: '' }),
  ];
  const { context } = setupMinimal({ tenants, leases, charges: [] });

  const generated = context.generateRentCharges_('2026-12');
  assert.equal(generated.created, 1);
  assert.equal(readTab(context, 'Charges')[0].lease_id, 'L-002');
});

test('generated charges preserve historical rent when the lease amount changes', () => {
  const {context} = setupMinimal({charges: []});
  const january = context.generateRentCharges_('2027-01');
  assert.equal(january.created, 1);

  const result = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2027-12-31', rent_cents: '175000', tenant_rent_cents: '175000',
    due_day: '1', status: 'ACTIVE', late_fee_cents: '0',
  });
  assert.equal(result.success, true);

  const januaryAgain = context.generateRentCharges_('2027-01');
  assert.equal(januaryAgain.created, 0, 'existing January charge is not rewritten');
  const february = context.generateRentCharges_('2027-02');
  assert.equal(february.created, 1);

  const charges = readTab(context, 'Charges');
  assert.equal(charges.find(c => c.rent_period === '2027-01').amount_cents, '150000');
  assert.equal(charges.find(c => c.rent_period === '2027-02').amount_cents, '175000');
});

test('generateNextMonthCharges uses the property-local next period', () => {
  const {context} = setupMinimal({charges: []});
  const result = context.generateNextMonthCharges_('2026-11-25');
  assert.equal(result.success, true);
  assert.equal(result.asOfDate, '2026-11-25');
  assert.equal(result.currentPeriod, '2026-11');
  assert.equal(result.nextPeriod, '2026-12');
  assert.equal(result.created, 1);
  assert.equal(readTab(context, 'Charges')[0].rent_period, '2026-12');
});

// =====================================================================
// Payments, allocations and reconciliation
// =====================================================================

test('$1,500 rent / $1,100 paid / $400 outstanding and the approved fee', () => {
  const {context} = setupMinimal({
    charges: [
      chargeRow({charge_id: 'C-00001', amount_cents: '150000'}),
      chargeRow({
        charge_id: 'C-00002', category: 'LATE_FEE', amount_cents: '5000',
        due_date: '2026-12-06', policy_id: 'FP-FIX50',
        unique_key: 'L-001|2026-12|FP-FIX50|LATE_FEE', note: 'approved fee',
      }),
    ],
  });

  const recorded = context.recordPayment_(paymentInput({
    amount_cents: 110000,
    allocations: [{charge_id: 'C-00001', amount_cents: 110000}],
  }));
  assert.equal(recorded.success, true, JSON.stringify(recorded.errors));
  assert.equal(recorded.status, 'UNRECONCILED');
  assert.equal(recorded.unapplied_cents, 0);

  let outstanding = context.getOutstandingBalances_({period: '2026-12'});
  let t1 = outstanding.balances.find(row => row.tenant_id === 'T-001');
  assert.equal(t1.current_rent_unpaid_cents, 150000, 'unreconciled money does not reduce unpaid rent');
  assert.equal(t1.unreconciled_payment_cents, 110000);

  assert.equal(context.reconcilePayment_(recorded.payment_id).success, true);

  outstanding = context.getOutstandingBalances_({period: '2026-12'});
  t1 = outstanding.balances.find(row => row.tenant_id === 'T-001');
  assert.equal(t1.current_rent_unpaid_cents, 40000);
  assert.equal(t1.approved_fee_cents, 5000);
  assert.equal(t1.total_due_cents, 45000);

  const projection = context.getUnpaidRentProjection_('2026-12');
  const row = projection.rows.find(item => item.tenant_id === 'T-001');
  assert.equal(row.unpaid_rent_cents, 40000);
  assert.equal(row.unpaid_fee_cents, 5000);
  assert.equal(row.total_due_cents, 45000);
});

test('multiple partial payments produce the expected remaining rent', () => {
  const {context} = setupMinimal();
  recordAndReconcile(context, paymentInput({
    amount_cents: 60000,
    reference: 'TEST-REF-PART-1',
    allocations: [{charge_id: 'C-00001', amount_cents: 60000}],
  }));
  recordAndReconcile(context, paymentInput({
    amount_cents: 50000,
    reference: 'TEST-REF-PART-2',
    allocations: [{charge_id: 'C-00001', amount_cents: 50000}],
  }));

  const outstanding = context.getOutstandingBalances_({period: '2026-12'});
  const t1 = outstanding.balances.find(row => row.tenant_id === 'T-001');
  assert.equal(t1.current_rent_unpaid_cents, 40000);
  assert.equal(readTab(context, 'Payments').length, 2, 'both payment IDs are preserved');
  assert.equal(readTab(context, 'Allocations').length, 2);
});

test('a single payment can be allocated across multiple charges', () => {
  const charges = [
    chargeRow({charge_id: 'C-00001', rent_period: '2026-11', due_date: '2026-11-01', unique_key: 'L-001|2026-11|RENT', amount_cents: '150000'}),
    chargeRow({charge_id: 'C-00002', rent_period: '2026-12', due_date: '2026-12-01', unique_key: 'L-001|2026-12|RENT', amount_cents: '150000'}),
  ];
  const {context} = setupMinimal({charges});

  const recorded = context.recordPayment_(paymentInput({
    amount_cents: 200000,
    reference: 'TEST-REF-MULTI',
    allocations: [
      {charge_id: 'C-00001', amount_cents: 120000},
      {charge_id: 'C-00002', amount_cents: 80000},
    ],
  }));
  assert.equal(recorded.success, true, JSON.stringify(recorded.errors));
  assert.equal(context.reconcilePayment_(recorded.payment_id).success, true);

  const chargesAfter = readTab(context, 'Charges');
  const yearEnd = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(yearEnd.current_rent_unpaid_cents, 70000);
  assert.equal(yearEnd.prior_balance_cents, 30000);
  assert.equal(chargesAfter.length, 2);
  assert.deepEqual(Array.from(recorded.periods), ['2026-11', '2026-12']);
});

test('over-allocation is rejected at payment and charge level', () => {
  const {context} = setupMinimal();

  const overPayment = context.recordPayment_(paymentInput({
    amount_cents: 10000,
    allocations: [{charge_id: 'C-00001', amount_cents: 20000}],
  }));
  assert.equal(overPayment.success, false);
  assert.ok(overPayment.errors.some(error => error.includes('exceeds payment amount')));

  const overCharge = context.recordPayment_(paymentInput({
    amount_cents: 200000,
    allocations: [{charge_id: 'C-00001', amount_cents: 200000}],
  }));
  assert.equal(overCharge.success, false);
  assert.ok(overCharge.errors.some(error => error.includes('remaining')));

  assert.equal(readTab(context, 'Payments').length, 0);
  assert.equal(readTab(context, 'Allocations').length, 0);
});

test('invalid, non-posted and cross-tenant charges cannot receive money', () => {
  const {context} = setupMinimal({
    tenants: [tenantRow(), tenantRow({tenant_id: 'T-002', name: 'Other Tenant'})],
    leases: [leaseRow(), leaseRow({lease_id: 'L-002', tenant_id: 'T-002'})],
    charges: [
      chargeRow(),
      chargeRow({charge_id: 'C-00002', tenant_id: 'T-002', lease_id: 'L-002', unique_key: 'L-002|2026-12|RENT'}),
      chargeRow({charge_id: 'C-00003', status: 'VOID', unique_key: 'L-001|2026-12|VOID'}),
      chargeRow({charge_id: 'C-00004', category: 'ADJUSTMENT', amount_cents: '-5000', unique_key: 'L-001|2026-12|ADJ'}),
    ],
  });

  const cases = [
    {charge_id: 'C-99999', amount_cents: 10000},
    {charge_id: 'C-00002', amount_cents: 10000},
    {charge_id: 'C-00003', amount_cents: 10000},
    {charge_id: 'C-00004', amount_cents: 10000},
  ];
  for (const allocation of cases) {
    const result = context.recordPayment_(paymentInput({
      amount_cents: 10000,
      allocations: [allocation],
    }));
    assert.equal(result.success, false, `allocation to ${allocation.charge_id} must fail`);
  }
  assert.equal(readTab(context, 'Payments').length, 0);
});

test('payment entry validates amount, date, reference and allocations', () => {
  const {context} = setupMinimal();
  const invalidPayloads = [
    paymentInput({amount_cents: 0}),
    paymentInput({amount_cents: -100}),
    paymentInput({amount_cents: '12.50'}),
    paymentInput({received_date: 'not-a-date'}),
    paymentInput({reference: ''}),
    paymentInput({allocations: []}),
    paymentInput({tenant_id: 'T-999'}),
  ];
  for (const payload of invalidPayloads) {
    const result = context.recordPayment_(payload);
    assert.equal(result.success, false, JSON.stringify(payload));
    assert.ok(result.errors.length > 0);
  }
  assert.equal(readTab(context, 'Payments').length, 0);
});

test('reconcilePayment is idempotent and never reconciles a reversed payment', () => {
  const {context} = setupMinimal();
  const recorded = context.recordPayment_(paymentInput());
  assert.equal(recorded.success, true);

  const first = context.reconcilePayment_(recorded.payment_id);
  assert.equal(first.success, true);
  assert.equal(first.alreadyReconciled, false);

  const second = context.reconcilePayment_(recorded.payment_id);
  assert.equal(second.success, true);
  assert.equal(second.alreadyReconciled, true);
  assert.equal(readTab(context, 'Payments').length, 1);

  assert.equal(context.reversePayment_(recorded.payment_id, 'wrong reference').success, true);
  const afterReverse = context.reconcilePayment_(recorded.payment_id);
  assert.equal(afterReverse.success, false);
});

// =====================================================================
// Corrections
// =====================================================================

test('reversal restores balances and preserves the original payment row', () => {
  const {context} = setupMinimal();
  const recorded = recordAndReconcile(context, paymentInput());

  let t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.current_rent_unpaid_cents, 110000);

  const reversed = context.reversePayment_(recorded.payment_id, 'Bank returned the payment');
  assert.equal(reversed.success, true, JSON.stringify(reversed.errors));
  assert.equal(reversed.status, 'REVERSED');

  const payments = readTab(context, 'Payments');
  assert.equal(payments.length, 1, 'the original payment row is retained');
  assert.equal(payments[0].status, 'REVERSED');
  assert.ok(payments[0].note.includes('Bank returned the payment'));
  const allocations = readTab(context, 'Allocations');
  assert.equal(allocations.length, 1);
  assert.equal(allocations[0].status, 'REVERSED');

  t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.current_rent_unpaid_cents, 150000);
  assert.ok(context.getAuditLog({action: 'PAYMENT_REVERSED'}).length >= 1);
});

test('replacement reverses the old payment and records a linked replacement', () => {
  const {context} = setupMinimal();
  const original = recordAndReconcile(context, paymentInput({
    amount_cents: 40000,
    reference: 'TEST-REF-WRONG',
  }));

  const replaced = context.replacePayment_(original.payment_id, paymentInput({
    amount_cents: 50000,
    reference: 'TEST-REF-CORRECT',
    received_date: '2026-12-05',
  }), 'Correcting the amount');
  assert.equal(replaced.success, true, JSON.stringify(replaced.errors));
  assert.equal(replaced.old_payment_id, original.payment_id);
  assert.notEqual(replaced.payment_id, original.payment_id);
  assert.equal(replaced.status, 'UNRECONCILED');

  const payments = readTab(context, 'Payments');
  assert.equal(payments.length, 2);
  assert.equal(payments.find(p => p.payment_id === original.payment_id).status, 'REVERSED');
  const replacement = payments.find(p => p.payment_id === replaced.payment_id);
  assert.equal(replacement.reverses_payment_id, original.payment_id);
  assert.equal(replacement.status, 'UNRECONCILED');
  assert.equal(replacement.amount_cents, '50000');

  const allocations = readTab(context, 'Allocations');
  assert.equal(allocations.filter(a => a.payment_id === original.payment_id)[0].status, 'REVERSED');
  assert.equal(allocations.filter(a => a.payment_id === replaced.payment_id)[0].status, 'ACTIVE');

  assert.ok(context.getAuditLog({action: 'PAYMENT_REPLACED'}).length >= 1);
});

test('reverse and replace require a non-empty reason', () => {
  const {context} = setupMinimal();
  const recorded = context.recordPayment_(paymentInput());
  assert.equal(context.reversePayment_(recorded.payment_id, '   ').success, false);
  assert.equal(context.replacePayment_(recorded.payment_id, paymentInput(), '').success, false);
  assert.equal(readTab(context, 'Payments')[0].status, 'UNRECONCILED');
});

// =====================================================================
// Credits, historical debt and readiness
// =====================================================================

test('unapplied credits are reported separately and only after reconciliation', () => {
  const {context} = setupMinimal();
  const recorded = context.recordPayment_(paymentInput({
    amount_cents: 60000,
    reference: 'TEST-REF-CREDIT',
    allocations: [{charge_id: 'C-00001', amount_cents: 50000}],
  }));
  assert.equal(recorded.success, true);
  assert.equal(recorded.unapplied_cents, 10000);

  let t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.unapplied_credit_cents, 0, 'unreconciled excess is not credit');
  assert.equal(t1.unreconciled_unapplied_cents, 10000);

  assert.equal(context.reconcilePayment_(recorded.payment_id).success, true);
  t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.unapplied_credit_cents, 10000);
  assert.equal(t1.current_rent_unpaid_cents, 100000);
  assert.equal(t1.total_due_cents, 100000, 'credit is displayed, not silently netted');
});

test('historical debt stays separate from current-month rent', () => {
  const charges = [
    chargeRow({charge_id: 'C-00001', rent_period: '2026-10', due_date: '2026-10-01', unique_key: 'L-001|2026-10|RENT', amount_cents: '150000'}),
    chargeRow({charge_id: 'C-00002', rent_period: '2026-12', due_date: '2026-12-01', unique_key: 'L-001|2026-12|RENT', amount_cents: '150000'}),
  ];
  const {context} = setupMinimal({charges});
  recordAndReconcile(context, paymentInput({
    amount_cents: 150000,
    reference: 'TEST-REF-DEC',
    allocations: [{charge_id: 'C-00002', amount_cents: 150000}],
  }));

  const t1 = context.getOutstandingBalances_({period: '2026-12'}).balances
    .find(row => row.tenant_id === 'T-001');
  assert.equal(t1.current_rent_unpaid_cents, 0, 'current month is paid');
  assert.equal(t1.approved_fee_cents, 0);
  assert.equal(t1.prior_balance_cents, 150000, 'older debt is not merged into current rent');
  assert.equal(t1.total_due_cents, 150000);
});

test('financial changes invalidate a READY reconciliation period', () => {
  const {context} = setupMinimal();
  let recon = readTab(context, 'Reconciliation')[0];
  assert.equal(recon.status, 'READY');
  assert.equal(recon.ledger_revision, '5');

  const recorded = context.recordPayment_(paymentInput());
  assert.equal(recorded.success, true);

  recon = readTab(context, 'Reconciliation')[0];
  assert.equal(recon.status, 'OPEN');
  assert.ok(parseInt(recon.ledger_revision, 10) > 5);
  assert.ok(recon.invalidated_at);
  assert.ok(context.getAuditLog({action: 'RECONCILIATION_INVALIDATED'}).length >= 1);

  assert.equal(context.reconcilePayment_(recorded.payment_id).success, true);
  assert.ok(parseInt(readTab(context, 'Reconciliation')[0].ledger_revision, 10) >
    parseInt(recon.ledger_revision, 10));
});

test('generating a period with no new charges does not invalidate readiness', () => {
  const {context} = setupMinimal();
  const result = context.generateRentCharges_('2026-12');
  assert.equal(result.success, true);
  assert.equal(result.created, 0);
  assert.equal(readTab(context, 'Reconciliation')[0].status, 'READY');
});

// =====================================================================
// Concurrency, locking and date safety
// =====================================================================

test('concurrent payment entry is serialized and cannot double-allocate a charge', () => {
  const {context, shared} = setupMinimal();
  // Give the charge a small remaining balance: 150000 - 110000 = 40000.
  recordAndReconcile(context, paymentInput({
    amount_cents: 110000,
    reference: 'TEST-REF-BASE',
    allocations: [{charge_id: 'C-00001', amount_cents: 110000}],
  }));

  shared.writesOutsideLock = 0;
  const first = context.recordPayment_(paymentInput({
    amount_cents: 40000,
    reference: 'TEST-REF-RACE-A',
  }));
  assert.equal(first.success, true);

  const second = context.recordPayment_(paymentInput({
    amount_cents: 40000,
    reference: 'TEST-REF-RACE-B',
  }));
  assert.equal(second.success, false, 'the second concurrent allocation must be rejected');
  assert.ok(second.errors.some(error => error.includes('remaining')));

  assert.equal(readTab(context, 'Payments').length, 2, 'only the base and first payment exist');
  assert.ok(shared.lockAcquires >= 2, 'mutations acquire the script lock');
  assert.equal(shared.writesOutsideLock, 0, 'no financial write may occur outside the lock');
  assert.equal(shared.reentrantLockAttempts, 0, 'mutations must not nest lock acquisition');
});

test('mutations keep dates timezone-safe strings', () => {
  const {context, ss} = setupMinimal({charges: []});
  const generated = context.generateRentCharges_('2027-02');
  assert.equal(generated.created, 1);
  const charge = readTab(context, 'Charges')[0];
  assert.equal(charge.due_date, '2027-02-01');

  const recorded = context.recordPayment_(paymentInput({
    amount_cents: 5000,
    received_date: new Date(2026, 11, 4), // local midnight Date object
    reference: 'TEST-REF-DATE',
    allocations: [{charge_id: charge.charge_id, amount_cents: 5000}],
  }));
  assert.equal(recorded.success, true, JSON.stringify(recorded.errors));
  assert.equal(recorded.received_date, '2026-12-04');

  const paymentSheet = ss.getSheetByName('Payments');
  const headers = paymentSheet.rows[0];
  const stored = paymentSheet.rows[1][headers.indexOf('received_date')];
  assert.equal(stored, '2026-12-04');
  assert.equal(typeof stored, 'string');

  const listed = context.listPayments_({tenantId: 'T-001'});
  assert.equal(listed.payments[0].received_date, '2026-12-04');
  assert.equal(typeof listed.payments[0].created_at, 'string');
});

// =====================================================================
// Fixture compatibility and read-only projection
// =====================================================================

test('fixture balances still match all 194 expected tenant-period balances', () => {
  const ss = new MockSpreadsheet('Fixture');
  const {context} = createRuntime(ss);
  populateAllCanonical(context, ss);
  const expected = loadCsv('ExpectedBalances').rows;

  const balances = context.computePeriodBalances_(
    context.getRows_('Charges'), context.getRows_('Payments'), context.getRows_('Allocations')
  );
  assert.equal(expected.length, 194);
  let matched = 0;
  for (const row of expected) {
    const key = row.tenant_id + '|' + row.rent_period;
    const computed = balances[key];
    assert.ok(computed, `missing balance ${key}`);
    assert.equal(computed.unpaid_rent_cents, parseInt(row.unpaid_rent_cents, 10), `${key} rent`);
    assert.equal(computed.unpaid_fee_cents, parseInt(row.unpaid_fee_cents, 10), `${key} fee`);
    matched++;
  }
  assert.equal(matched, 194);
});

test('Unpaid Rent projection matches the read-only tab and writes nothing', () => {
  const ss = new MockSpreadsheet('Fixture');
  const {context, shared} = createRuntime(ss);
  populateAllCanonical(context, ss);
  const before = ss.getSheetByName('Unpaid Rent').rows.map(row => row.slice());

  const projection = context.getUnpaidRentProjection_('2026-12');
  assert.equal(projection.success, true);
  assert.equal(projection.writes, 'NONE');
  assert.equal(projection.rows.length, 47);

  const t1 = projection.rows.find(row => row.tenant_id === 'T-001');
  assert.equal(t1.unpaid_rent_cents, 40000);
  assert.equal(t1.unpaid_fee_cents, 5000);
  assert.equal(t1.prior_balance_cents, 0);
  assert.equal(t1.total_due_cents, 45000);

  const discrepancy = context.detectUnpaidRentDiscrepancies_('2026-12');
  assert.equal(discrepancy.success, true);
  assert.equal(discrepancy.tabPresent, true);
  assert.equal(discrepancy.discrepancyFree, true, JSON.stringify(discrepancy.mismatches.slice(0, 5)));
  assert.equal(discrepancy.rowsCompared, 47);
  assert.equal(discrepancy.writes, 'NONE');

  // The protected tab is untouched byte-for-byte.
  assert.deepEqual(ss.getSheetByName('Unpaid Rent').rows, before);
  assert.equal(shared.writesOutsideLock, 0);
});

test('the discrepancy detector reports injected Unpaid Rent drift without writing', () => {
  const ss = new MockSpreadsheet('Fixture');
  const {context} = createRuntime(ss);
  populateAllCanonical(context, ss);
  const sheet = ss.getSheetByName('Unpaid Rent');
  const headers = sheet.rows[0];
  const rentCol = headers.indexOf('unpaid_rent_cents');
  const t1Index = sheet.rows.findIndex((row, index) => index > 0 && row[headers.indexOf('tenant_id')] === 'T-001');
  sheet.rows[t1Index][rentCol] = '39999';
  const before = sheet.rows.map(row => row.slice());

  const discrepancy = context.detectUnpaidRentDiscrepancies_('2026-12');
  assert.equal(discrepancy.discrepancyFree, false);
  assert.ok(discrepancy.mismatches.some(item =>
    item.tenant_id === 'T-001' && item.field === 'unpaid_rent_cents' &&
    item.expected === 40000 && item.actual === 39999
  ));
  assert.deepEqual(sheet.rows, before, 'detection is read-only');
});

// =====================================================================
// Read models and audit
// =====================================================================

test('listCharges and listPayments expose allocation detail and remaining balances', () => {
  const {context} = setupMinimal();
  const recorded = recordAndReconcile(context, paymentInput({
    amount_cents: 60000,
    reference: 'TEST-REF-LIST',
    allocations: [{charge_id: 'C-00001', amount_cents: 50000}],
  }));

  const charges = context.listCharges_({tenantId: 'T-001', period: '2026-12'});
  assert.equal(charges.totalCount, 1);
  assert.equal(charges.charges[0].allocated_cents, 50000);
  assert.equal(charges.charges[0].unpaid_cents, 100000);
  assert.equal(charges.charges[0].remaining_cents, 100000);

  const payments = context.listPayments_({tenantId: 'T-001', period: '2026-12'});
  assert.equal(payments.totalCount, 1);
  assert.equal(payments.payments[0].payment_id, recorded.payment_id);
  assert.equal(payments.payments[0].allocated_cents, 50000);
  assert.equal(payments.payments[0].unapplied_cents, 10000);
  assert.deepEqual(Array.from(payments.payments[0].periods), ['2026-12']);
  assert.equal(payments.payments[0].allocations[0].rent_period, '2026-12');
});

test('getTenantAccount separates rent, fees, prior debt and credit', () => {
  const charges = [
    chargeRow({charge_id: 'C-00001', rent_period: '2026-10', due_date: '2026-10-01', unique_key: 'L-001|2026-10|RENT', amount_cents: '150000'}),
    chargeRow({charge_id: 'C-00002', rent_period: '2026-12', due_date: '2026-12-01', unique_key: 'L-001|2026-12|RENT', amount_cents: '150000'}),
    chargeRow({charge_id: 'C-00003', category: 'LATE_FEE', amount_cents: '5000', due_date: '2026-12-06', policy_id: 'FP-FIX50', unique_key: 'L-001|2026-12|FP-FIX50|LATE_FEE'}),
  ];
  const {context} = setupMinimal({charges});
  recordAndReconcile(context, paymentInput({
    amount_cents: 160000,
    reference: 'TEST-REF-ACCOUNT',
    allocations: [
      {charge_id: 'C-00002', amount_cents: 150000},
      {charge_id: 'C-00003', amount_cents: 5000},
    ],
  }));
  context.recordPayment_(paymentInput({
    amount_cents: 1000,
    reference: 'TEST-REF-CREDIT-2',
    allocations: [{charge_id: 'C-00001', amount_cents: 1000}],
  }));

  const account = context.getTenantAccount_('T-001', '2026-12');
  assert.equal(account.success, true);
  assert.equal(account.current_rent_unpaid_cents, 0);
  assert.equal(account.approved_fee_cents, 0);
  assert.equal(account.prior_balance_cents, 150000);
  assert.equal(account.unreconciled_payment_cents, 1000);
  assert.equal(account.total_due_cents, 150000);
  assert.equal(account.charges.length, 3);
  assert.equal(account.payments.length, 2);
});

test('outstanding totals equal the sum of balance rows in integer cents', () => {
  const {context} = setupMinimal();
  const result = context.getOutstandingBalances_({period: '2026-12'});
  let rent = 0;
  let fees = 0;
  let prior = 0;
  let due = 0;
  for (const row of result.balances) {
    rent += row.current_rent_unpaid_cents;
    fees += row.approved_fee_cents;
    prior += row.prior_balance_cents;
    due += row.total_due_cents;
  }
  assert.equal(result.totals.current_rent_unpaid_cents, rent);
  assert.equal(result.totals.approved_fee_cents, fees);
  assert.equal(result.totals.prior_balance_cents, prior);
  assert.equal(result.totals.total_due_cents, due);
  assert.equal(rent, 150000);
  assert.equal(due, 150000);
  assert.equal(Number.isInteger(due), true);
});

test('every financial mutation writes an audit entry', () => {
  const {context} = setupMinimal({charges: []});
  context.generateRentCharges_('2026-12');
  const recorded = context.recordPayment_(paymentInput());
  context.reconcilePayment_(recorded.payment_id);
  context.reversePayment_(recorded.payment_id, 'audit test');

  const actions = context.getAuditLog({}).map(entry => entry.action);
  for (const action of [
    'RENT_CHARGES_GENERATED', 'PAYMENT_RECORDED', 'PAYMENT_RECONCILED',
    'PAYMENT_REVERSED', 'RECONCILIATION_INVALIDATED',
  ]) {
    assert.ok(actions.includes(action), `missing audit action ${action}`);
  }
});

test('financial mutations do not rewrite unrelated payment, allocation or audit rows', () => {
  const {context, ss} = setupMinimal({
    tenants: [tenantRow(), tenantRow({tenant_id: 'T-002', name: 'Other Tenant'})],
    leases: [leaseRow(), leaseRow({lease_id: 'L-002', tenant_id: 'T-002'})],
    charges: [
      chargeRow(),
      chargeRow({charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002', unique_key: 'L-002|2026-12|RENT'}),
    ],
    payments: [{
      payment_id: 'PMT-00001', tenant_id: 'T-002', received_date: '2026-12-02',
      amount_cents: '5000', reference: 'BASELINE-PAYMENT', status: 'RECONCILED',
      reconciled_at: '2026-12-02T17:00:00-05:00', reconciled_by: OWNER,
      reverses_payment_id: '', created_at: '2026-12-02T12:00:00-05:00', note: 'untouched',
    }],
    allocations: [{
      allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00002',
      amount_cents: '5000', status: 'ACTIVE', created_at: '2026-12-02T12:00:00-05:00',
    }],
    reconciliation: [
      reconRow({rent_period: '2026-11', ledger_revision: '9', note: 'November untouched'}),
      reconRow({rent_period: '2026-12', ledger_revision: '5'}),
    ],
    audits: [{
      audit_id: 'AUD-00001', at: '2026-11-20T12:00:00-05:00', actor: OWNER,
      action: 'BASELINE', entity_type: 'TEST', entity_id: 'X', reason: 'untouched',
      before_redacted: '', after_redacted: '',
    }],
  });

  const sheetRow = (tab, idField, id) => {
    const sheet = ss.getSheetByName(tab);
    const headers = sheet.rows[0];
    const index = headers.indexOf(idField);
    return sheet.rows.find((row, rowIndex) => rowIndex > 0 && row[index] === id).slice();
  };

  const paymentBefore = sheetRow('Payments', 'payment_id', 'PMT-00001');
  const allocationBefore = sheetRow('Allocations', 'allocation_id', 'AL-00001');
  const auditBefore = sheetRow('AuditLog', 'audit_id', 'AUD-00001');
  const novemberBefore = sheetRow('Reconciliation', 'rent_period', '2026-11');

  const recorded = context.recordPayment_(paymentInput());
  assert.equal(recorded.success, true);
  assert.equal(context.reconcilePayment_(recorded.payment_id).success, true);

  assert.deepEqual(sheetRow('Payments', 'payment_id', 'PMT-00001'), paymentBefore);
  assert.deepEqual(sheetRow('Allocations', 'allocation_id', 'AL-00001'), allocationBefore);
  assert.deepEqual(sheetRow('AuditLog', 'audit_id', 'AUD-00001'), auditBefore);
  assert.deepEqual(sheetRow('Reconciliation', 'rent_period', '2026-11'), novemberBefore);
  assert.equal(readTab(context, 'Payments').length, 2);
  assert.ok(readTab(context, 'AuditLog').length > 1);
});
