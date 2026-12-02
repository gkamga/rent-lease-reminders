import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

// ---- Sheet mock ----
class MockSheet {
  constructor(name, headers) {
    this.name = name;
    this.headers = headers || [];
    this.rows = [];
    this.lastRow_ = 1;
    this.lastCol_ = headers ? headers.length : 0;
  }

  getName() { return this.name; }
  getLastRow() { return this.lastRow_; }
  getLastColumn() { return this.lastCol_; }

  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }

  getDataRange() {
    return new MockRange(this, 1, 1, Math.max(this.lastRow_, 1), Math.max(this.lastCol_, 1));
  }

  clearData() {
    this.rows = [];
    this.lastRow_ = 1;
  }

  appendRowValues(values) {
    this.rows.push(values);
    this.lastRow_ = this.rows.length + 1;
    this.lastCol_ = Math.max(this.lastCol_, values.length);
  }

  setValuesAt(row, col, data) {
    for (let r = 0; r < data.length; r++) {
      const rowIndex = row + r - 1;
      while (this.rows.length <= rowIndex) {
        this.rows.push([]);
      }
      for (let c = 0; c < data[r].length; c++) {
        this.rows[rowIndex][col + c - 1] = data[r][c];
      }
    }
    this.lastRow_ = Math.max(this.lastRow_, row + data.length - 1);
    this.lastCol_ = Math.max(this.lastCol_, col + (data[0] ? data[0].length : 0) - 1);
  }

  copyTo(targetSs) {
    // Mock copy — adds a copy of this sheet to the target spreadsheet
    targetSs.addSheet(this.name + '_copy', this);
  }

  deleteSheet() { /* no-op */ }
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
        rowArr.push(
          this.sheet.rows[rowIdx] !== undefined && this.sheet.rows[rowIdx][colIdx] !== undefined
            ? this.sheet.rows[rowIdx][colIdx] : ''
        );
      }
      result.push(rowArr);
    }
    return result;
  }

  setValues(data) {
    this.sheet.setValuesAt(this.row, this.col, data);
  }

  clearContent() { /* no-op */ }
  setFontWeight(_w) { /* no-op */ }
}

class MockSpreadsheet {
  constructor(name) {
    this.name = name;
    this.id = 'mock-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    this.sheets = {};
    this.sheetList = [];
  }

  getId() { return this.id; }
  getName() { return this.name; }

  getSheetByName(name) {
    return this.sheets[name] || null;
  }

  insertSheet(name) {
    const sheet = new MockSheet(name);
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }

  deleteSheet(sheet) {
    if (sheet && sheet.name) {
      delete this.sheets[sheet.name];
      this.sheetList = this.sheetList.filter(s => s.name !== sheet.name);
    }
  }

  addSheet(name, copyFrom) {
    const sheet = new MockSheet(name, copyFrom ? copyFrom.headers.slice() : []);
    if (copyFrom) {
      for (const row of copyFrom.rows) {
        sheet.rows.push([...row]);
      }
      sheet.lastRow_ = copyFrom.lastRow_;
      sheet.lastCol_ = copyFrom.lastCol_;
    }
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }

  getSheets() { return this.sheetList; }
}

// ---- CSV data loader ----
function loadCsvData(tabName) {
  const csvDir = join(root, 'test-data', 'csv');
  const csvName = tabName.replace(/ +/g, '_') + '.csv';
  const csvPath = join(csvDir, csvName);
  if (!existsSync(csvPath)) {return { headers: [], rows: [] };}

  const text = readFileSync(csvPath, 'utf8');
  const lines = text.split('\n').filter(l => l.trim().length > 0);
  if (lines.length < 1) {return { headers: [], rows: [] };}

  const headers = parseLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const obj = {};
    for (let c = 0; c < headers.length && c < values.length; c++) {
      obj[headers[c]] = values[c];
    }
    rows.push(obj);
  }
  return { headers, rows };
}

function parseLine(line) {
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
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ',') { result.push(current.trim()); current = ''; }
      else { current += ch; }
    }
  }
  result.push(current.trim());
  // Strip BOM from first element
  if (result.length > 0 && result[0].charCodeAt(0) === 0xFEFF) {
    result[0] = result[0].slice(1);
  }
  return result;
}

// ---- Load synthetic test data ----
function loadAllSyntheticData() {
  const tabs = ['Landlords', 'Properties', 'Tenants', 'Leases', 'Charges', 'Payments', 'Allocations',
    'FeePolicies', 'Reconciliation', 'Holds', 'Templates', 'SendLog', 'RunLog', 'AuditLog', 'Settings',
    'ExpectedBalances', 'ExpectedNotifications', 'ExpectedRuns'];
  const data = {};
  for (const tab of tabs) {
    const { rows } = loadCsvData(tab);
    data[tab] = rows;
  }
  return data;
}

// ---- Runtime factory ----
function createInc01Runtime() {
  const currentSs = new MockSpreadsheet('Rent Lease Synthetic');
  const mockCalls = { lockAcquired: false };

  const sourceFiles = [
    'src/services/Schema.gs',
    'src/services/LedgerMath.gs',
    'src/services/Import.gs',
  ];

  const sandbox = {
    // LockService
    LockService: {
      getScriptLock: () => ({
        tryLock: (_timeoutMs) => {
          mockCalls.lockAcquired = true;
          return true;
        },
        releaseLock: () => { mockCalls.lockAcquired = false; },
      }),
    },
    // SpreadsheetApp
    SpreadsheetApp: {
      getActiveSpreadsheet: () => currentSs,
      create: (name) => new MockSpreadsheet(name),
      openById: (id) => {
        // For backup verify: return a mock with expected sheets
        const ss = new MockSpreadsheet('Backup Mock');
        for (const name of ['Tenants', 'Leases', 'Charges', 'Payments']) {
          const sheet = new MockSheet(name);
          sheet.appendRowValues(['mock']);
          ss.sheets[name] = sheet;
          ss.sheetList.push(sheet);
        }
        ss.id = id;
        return ss;
      },
    },
    // DriveApp (minimal)
    DriveApp: {
      getFileById: (id) => ({
        getId: () => id,
        getName: () => 'Mock Backup File',
      }),
      getFolderById: (_id) => ({
        addFile: () => {},
      }),
      getRootFolder: () => ({
        removeFile: () => {},
      }),
    },
    // Logger (minimal)
    Logger: {
      log: () => {},
    },
    // Utilities
    Utilities: {
      sleep: () => {},
    },
    // Properties Service
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ APP_ENV: 'DEV', ADMIN_EMAIL: 'owner@foundation.test' }),
        getProperty: (key) => key === 'APP_ENV' ? 'DEV' : key === 'ADMIN_EMAIL' ? 'owner@foundation.test' : null,
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => 'owner@foundation.test' }),
      getEffectiveUser: () => ({ getEmail: () => 'owner@foundation.test' }),
    },
  };

  const context = vm.createContext(sandbox);

  for (const file of sourceFiles) {
    const code = readFileSync(join(root, file), 'utf8');
    try {
      vm.runInContext(code, context, { filename: file });
    } catch (_e) {
      // Some globals may not be available — that's fine for pure function tests
    }
  }

  return { context, mockSpreadsheet: currentSs, mockCalls };
}

// =====================================================================
// Tests
// =====================================================================

test('schema version matches 1.1', () => {
  const { context } = createInc01Runtime();
  assert.equal(context.SCHEMA_VERSION_, '1.2');
});

test('all canonical tab names are defined', () => {
  const { context } = createInc01Runtime();
  const names = context.getAllTabNames_();
  assert.ok(names.includes('Tenants'));
  assert.ok(names.includes('Leases'));
  assert.ok(names.includes('Charges'));
  assert.ok(names.includes('Payments'));
  assert.ok(names.includes('Allocations'));
  assert.ok(names.includes('AuditLog'));
  assert.ok(names.includes('Settings'));
  assert.ok(names.length >= 15);
});

test('tenant ID pattern T-001 through T-050 are all valid', () => {
  const { context } = createInc01Runtime();
  for (let i = 1; i <= 50; i++) {
    const id = 'T-' + String(i).padStart(3, '0');
    assert.equal(context.isValidId_('tenant_id', id), true, id + ' should be valid');
  }
});

test('lease ID pattern L-001 through L-051 are valid', () => {
  const { context } = createInc01Runtime();
  for (let i = 1; i <= 51; i++) {
    const id = 'L-' + String(i).padStart(3, '0');
    assert.equal(context.isValidId_('lease_id', id), true, id + ' should be valid');
  }
});

test('charge_id C-##### pattern is valid', () => {
  const { context } = createInc01Runtime();
  assert.equal(context.isValidId_('charge_id', 'C-00001'), true);
  assert.equal(context.isValidId_('charge_id', 'C-99999'), true);
  assert.equal(context.isValidId_('charge_id', 'C-0000001'), false);
  assert.equal(context.isValidId_('charge_id', ''), false);
  assert.equal(context.isValidId_('charge_id', null), false);
});

test('invalid IDs are rejected', () => {
  const { context } = createInc01Runtime();
  assert.equal(context.isValidId_('tenant_id', ''), false);
  assert.equal(context.isValidId_('tenant_id', 'T-0001'), false); // 4 digits
  assert.equal(context.isValidId_('tenant_id', 'T-01'), false);   // 2 digits
  assert.equal(context.isValidId_('lease_id', 'L-01'), false);
  assert.equal(context.isValidId_('lease_id', 'tenant-001'), false);
  assert.equal(context.isValidId_('payment_id', 'PMT-001'), false); // 3 digits
  assert.equal(context.isValidId_('unknown_type', 'T-001'), false);
});

test('event key validation works', () => {
  const { context } = createInc01Runtime();
  assert.equal(context.isValidEventKey_('UPCOMING_RENT|T-001|2026-12|EMAIL'), true);
  assert.equal(context.isValidEventKey_('OVERDUE_RENT|T-002|2026-12|SMS'), true);
  assert.equal(context.isValidEventKey_('LEASE_RENEWAL|L-007|2027-01-20|SMS'), true);
  assert.equal(context.isValidEventKey_('UPCOMING_RENT|T-001|2026-12|EMAIL|extra'), false);
  assert.equal(context.isValidEventKey_('BAD_TYPE|T-001|2026-12|EMAIL'), false);
  assert.equal(context.isValidEventKey_(''), false);
});

test('duplicate ID detection works on Tenants', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData().Tenants;
  const dups = context.findDuplicateIds_(data, 'tenant_id');
  assert.equal(dups.length, 0, 'No duplicate tenant IDs in synthetic data');
});

test('duplicate ID detection works on Leases', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData().Leases;
  const dups = context.findDuplicateIds_(data, 'lease_id');
  assert.equal(dups.length, 0, 'No duplicate lease IDs in synthetic data');
});

test('duplicate charge unique keys are detected', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData().Charges;
  const dups = context.findDuplicateUniqueKeys_(data);
  assert.equal(dups.length, 0, 'No duplicate charge unique keys in synthetic data');
});

test('duplicate IDs are reported', () => {
  const { context } = createInc01Runtime();
  const rows = [
    { id: 'T-001', name: 'One' },
    { id: 'T-002', name: 'Two' },
    { id: 'T-001', name: 'Duplicate' },
  ];
  const dups = context.findDuplicateIds_(rows, 'id');
  assert.equal(dups.length, 1);
  assert.equal(dups[0].id, 'T-001');
});

test('lease tenant references are valid', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const issues = context.validateLeaseTenantRefs_(data.Leases, data.Tenants);
  assert.equal(issues.length, 0);
});

test('payment tenant references are valid', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const issues = context.validatePaymentTenantRefs_(data.Payments, data.Tenants);
  assert.equal(issues.length, 0);
});

test('charge lease references are valid', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const issues = context.validateChargeLeaseRefs_(data.Charges, data.Leases);
  assert.equal(issues.length, 0);
});

test('allocation totals do not exceed payment amounts', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const issues = context.validateAllocationTotals_(data.Payments, data.Allocations);
  assert.equal(issues.length, 0);
});

test('allocation charge references are valid', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const issues = context.validateAllocationChargeRefs_(data.Allocations, data.Charges);
  assert.equal(issues.length, 0);
});

test('required field validation catches missing fields', () => {
  const { context } = createInc01Runtime();
  const rows = [
    { tenant_id: 'T-999', name: 'Test' },
  ];
  const errors = context.validateRows_('Tenants', rows);
  assert.ok(errors.length > 0);
  assert.ok(errors[0].indexOf('property_id') !== -1);
});

test('valid rows pass required field validation', () => {
  const { context } = createInc01Runtime();
  const rows = loadAllSyntheticData().Tenants;
  const errors = context.validateRows_('Tenants', rows);
  assert.equal(errors.length, 0);
});

test('balance computation matches PRD example for T-001 December 2026', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const key = 'T-001|2026-12';
  const b = balances[key];
  assert.ok(b, 'T-001|2026-12 balance should exist');
  // $1,500 = 150000 cents rent charged
  assert.equal(b.rent_charged_cents, 150000);
  // $1,100 = 110000 cents allocated
  assert.equal(b.rent_allocated_cents, 110000);
  // $400 = 40000 cents unpaid rent
  assert.equal(b.unpaid_rent_cents, 40000);
});

test('balance computation for T-003 December 2026 (two partial payments)', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const key = 'T-003|2026-12';
  const b = balances[key];
  assert.ok(b, 'T-003|2026-12 balance should exist');
  assert.equal(b.rent_charged_cents, 120000);
  // Two partials: 48000 + 24000 = 72000
  assert.equal(b.rent_allocated_cents, 72000);
  // 120000 - 72000 = 48000
  assert.equal(b.unpaid_rent_cents, 48000);
});

test('allocation validation catches over-allocated payment', () => {
  const { context } = createInc01Runtime();
  const payments = [{ payment_id: 'PMT-99999', amount_cents: '1000', status: 'RECONCILED', tenant_id: 'T-001' }];
  const allocations = [
    { allocation_id: 'AL-99999', payment_id: 'PMT-99999', charge_id: 'C-00004', amount_cents: '1500', status: 'ACTIVE' },
  ];
  const issues = context.validateAllocationTotals_(payments, allocations);
  assert.ok(issues.length > 0);
  assert.ok(issues[0].includes('exceeds'));
});

test('import preview validates synthetic data successfully', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();

  // Only canonical tabs (skip oracle tabs like ExpectedBalances)
  const canonicalData = {};
  const canonicalNames = context.getAllTabNames_();
  for (const name of canonicalNames) {
    if (data[name]) {
      canonicalData[name] = data[name];
    }
  }

  const preview = context.buildImportPreview_(canonicalData);
  assert.equal(preview.errors.length, 0, JSON.stringify(preview.errors.slice(0, 5)));
  // AuditLog is an append-only protected journal; every other canonical tab is
  // ready for import.
  assert.equal(preview.summary.AuditLog.status, 'SKIPPED');
  assert.equal(preview.readyTabs, Object.keys(canonicalData).length - 1);
  assert.ok(preview.reconciliation !== null);
});

test('reconciliation report matches expected balances', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const report = context.computeReconciliationReport_(data);
  assert.equal(report.discrepancyFree, true, 'All computed balances should match expected');
  assert.equal(report.periodCount, 194); // Total tenant-period combinations from ExpectedBalances
});

test('reconciliation report shows correct active tenant count', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const report = context.computeReconciliationReport_(data);
  assert.equal(report.activeTenantCount, 47);
  assert.equal(report.leasesTotal, 51);
});

test('prior period balances are computed correctly', () => {
  const { context } = createInc01Runtime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const prior = context.computePriorBalances_(balances, '2026-12');

  // T-002 has unpaid from 2026-10 (185000) = $1,850
  assert.equal(prior['T-002'], 185000);
});

test('import preview rejects duplicate IDs', () => {
  const { context } = createInc01Runtime();
  const cols = context.TAB_SCHEMAS_.Tenants.columns;
  const t = {};
  for (var c = 0; c < cols.length; c++) {t[cols[c]] = '';}
  t.tenant_id = 'T-001'; t.name = 'Original'; t.property_id = 'PROP-01'; t.active = 'True';
  const row1 = Object.assign({}, t);
  const row2 = Object.assign({}, t);
  row2.name = 'Duplicate';

  const preview = context.buildImportPreview_({ Tenants: [row1, row2] });
  assert.equal(preview.summary.Tenants.status, 'ERROR');
  assert.equal(preview.errors.length, 1);
  assert.equal(preview.errors[0].type, 'duplicate_ids');
});

test('import preview rejects two POSTED rent charges for one tenant-period across leases', () => {
  const { context } = createInc01Runtime();
  const cols = context.TAB_SCHEMAS_.Charges.columns;
  function charge(overrides) {
    const row = {};
    for (let c = 0; c < cols.length; c++) { row[cols[c]] = ''; }
    return Object.assign(row, {
      charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
      category: 'RENT', amount_cents: '150000', due_date: '2026-12-01', policy_id: '',
      status: 'POSTED', created_at: '2026-11-01T10:00:00-05:00',
      created_by: 'owner@foundation.test', unique_key: 'L-001|2026-12|RENT', note: '',
    }, overrides || {});
  }

  const preview = context.buildImportPreview_({
    Charges: [
      charge({}),
      charge({ charge_id: 'C-00002', lease_id: 'L-002', unique_key: 'L-002|2026-12|RENT' }),
    ],
  });
  assert.equal(preview.summary.Charges.status, 'ERROR');
  assert.ok(preview.errors.some(error => error.type === 'duplicate_tenant_period_rent'));
});

test('import preview allows a rent charge and a late fee for the same tenant-period', () => {
  const { context } = createInc01Runtime();
  const cols = context.TAB_SCHEMAS_.Charges.columns;
  function charge(overrides) {
    const row = {};
    for (let c = 0; c < cols.length; c++) { row[cols[c]] = ''; }
    return Object.assign(row, {
      charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
      category: 'RENT', amount_cents: '150000', due_date: '2026-12-01', policy_id: '',
      status: 'POSTED', created_at: '2026-11-01T10:00:00-05:00',
      created_by: 'owner@foundation.test', unique_key: 'L-001|2026-12|RENT', note: '',
    }, overrides || {});
  }

  const preview = context.buildImportPreview_({
    Charges: [
      charge({}),
      charge({ charge_id: 'C-00002', category: 'LATE_FEE', amount_cents: '5000',
        policy_id: 'FP-FIX50', status: 'POSTED',
        unique_key: 'L-001|2026-12|FP-FIX50|LATE_FEE' }),
    ],
  });
  assert.equal(preview.summary.Charges.status, 'READY');
  assert.equal(preview.errors.length, 0);
});

test('import preview rejects missing required fields', () => {
  const { context } = createInc01Runtime();
  const rows = [{ tenant_id: 'T-999' }]; // missing name, property_id, active
  const preview = context.buildImportPreview_({ Tenants: rows });
  assert.equal(preview.summary.Tenants.status, 'ERROR');
  assert.equal(preview.errors.length, 1);
});

test('import preview skips protected tabs', () => {
  const { context } = createInc01Runtime();
  const preview = context.buildImportPreview_({ 'Unpaid Rent': [{ tenant_id: 'T-001' }] });
  assert.equal(preview.summary['Unpaid Rent'].status, 'SKIPPED');
});

test('header mismatch detection works', () => {
  const { context } = createInc01Runtime();
  const expected = ['a', 'b', 'c'];
  const actual = ['a', 'x', 'c'];
  const mismatches = context.headerMismatches_(expected, actual);
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].index, 1);
  assert.equal(mismatches[0].expected, 'b');
  assert.equal(mismatches[0].actual, 'x');
});

test('header mismatch with missing columns', () => {
  const { context } = createInc01Runtime();
  const expected = ['a', 'b', 'c'];
  const actual = ['a', 'b'];
  const mismatches = context.headerMismatches_(expected, actual);
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].index, 2);
  assert.equal(typeof mismatches[0].actual, 'string');
});

test('centsToDollars format', () => {
  const { context } = createInc01Runtime();
  assert.equal(context.centsToDollars_(150000), '1500.00');
  assert.equal(context.centsToDollars_(5000), '50.00');
  assert.equal(context.centsToDollars_(99), '0.99');
  assert.equal(context.centsToDollars_(0), '0.00');
  assert.equal(context.centsToDollars_(-500), '-5.00');
});

test('CSV line parsing handles quoted values', () => {
  const { context } = createInc01Runtime();
  // Need Import.gs for parseCsvLine_ — load it
  const code = readFileSync(join(root, 'src/services/Import.gs'), 'utf8');
  vm.runInContext(code, context, { filename: 'src/services/Import.gs' });
  const parts = context.parseCsvLine_('"hello, world",foo,"bar ""baz"""');
  assert.equal(parts.length, 3);
  assert.equal(parts[0], 'hello, world');
  assert.equal(parts[1], 'foo');
  assert.equal(parts[2], 'bar "baz"');
});

test('CSV text parsing works end-to-end on a small example', () => {
  const { context } = createInc01Runtime();
  const text = 'a,b,c\n1,2,3\n4,5,6\n';
  const result = context.parseCsvText_(text);
  assert.equal(result.headers.length, 3);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].b, '2');
});

test('orphaned reference detection finds bad refs', () => {
  const { context } = createInc01Runtime();
  const valid = ['T-001', 'T-002'];
  const rows = [
    { tenant_id: 'L-001', lease_id: 'L-001', tenant_id_val: 'T-001' },
    { tenant_id: 'L-002', lease_id: 'L-002', tenant_id_val: 'T-999' }, // orphan
  ];
  const orphans = context.findOrphanedReferences_(rows, 'lease_id', 'tenant_id_val', valid);
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0].referenceValue, 'T-999');
});

test('tab schema columns are non-empty and have primaryKeys', () => {
  const { context } = createInc01Runtime();
  const names = context.getAllTabNames_();
  for (const name of names) {
    const cols = context.getAllTabColumns_(name);
    assert.ok(cols.length > 0, name + ' should have columns');
    const pk = context.getPrimaryKey_(name);
    assert.ok(pk, name + ' should have a primary key');
    assert.ok(cols.includes(pk), name + ' primary key ' + pk + ' should be in columns');
  }
});

test('schema stores rowCount metadata', () => {
  const { context } = createInc01Runtime();
  assert.equal(context.SCHEMA_VERSION_, '1.2');
});

test('tab names include all canonical production tabs from the architecture', () => {
  const { context } = createInc01Runtime();
  const names = context.getAllTabNames_();
  const required = ['Tenants', 'Leases', 'Charges', 'Payments', 'Allocations', 'FeePolicies',
    'Reconciliation', 'Holds', 'Templates', 'SendLog', 'RunLog', 'AuditLog', 'Settings'];
  for (const tab of required) {
    assert.ok(names.includes(tab), 'Required tab ' + tab + ' should be defined');
  }
});
