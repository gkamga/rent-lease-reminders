import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

// ---- Sheet mock (same as other test files) ----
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

  clearData() { this.rows = []; this.lastRow_ = 1; }

  appendRowValues(values) {
    this.rows.push(values);
    this.lastRow_ = this.rows.length + 1;
    this.lastCol_ = Math.max(this.lastCol_, values.length);
  }

  setValuesAt(row, col, data) {
    for (let r = 0; r < data.length; r++) {
      const rowIndex = row + r - 1;
      while (this.rows.length <= rowIndex) { this.rows.push([]); }
      for (let c = 0; c < data[r].length; c++) {
        this.rows[rowIndex][col + c - 1] = data[r][c];
      }
    }
    this.lastRow_ = Math.max(this.lastRow_, row + data.length - 1);
    this.lastCol_ = Math.max(this.lastCol_, col + (data[0] ? data[0].length : 0) - 1);
  }

  copyTo(targetSs) { targetSs.addSheet(this.name + '_copy', this); }
  deleteSheet() {}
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

  setValues(data) { this.sheet.setValuesAt(this.row, this.col, data); }
  clearContent() {}
  setFontWeight(_w) {}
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

  getSheetByName(name) { return this.sheets[name] || null; }

  insertSheet(name) {
    const sheet = new MockSheet(name);
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }

  addSheet(name, copyFrom) {
    const sheet = new MockSheet(name, copyFrom ? copyFrom.headers.slice() : []);
    if (copyFrom) {
      for (const row of copyFrom.rows) { sheet.rows.push([...row]); }
      sheet.lastRow_ = copyFrom.lastRow_;
      sheet.lastCol_ = copyFrom.lastCol_;
    }
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }

  deleteSheet(sheet) {
    if (sheet && sheet.name) { delete this.sheets[sheet.name]; this.sheetList = this.sheetList.filter(s => s.name !== sheet.name); }
  }

  getSheets() { return this.sheetList; }
}

// ---- CSV loader ----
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
  if (result.length > 0 && result[0].charCodeAt(0) === 0xFEFF) {
    result[0] = result[0].slice(1);
  }
  return result;
}

function loadCsvRows(tabName) {
  const csvDir = join(root, 'test-data', 'csv');
  const csvPath = join(csvDir, tabName.replace(/ /g, '_') + '.csv');
  if (!existsSync(csvPath)) { return []; }
  const text = readFileSync(csvPath, 'utf8');
  const lines = text.split('\n').filter(l => l.trim().length > 0);
  if (lines.length < 2) { return []; }
  const headers = parseLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const obj = {};
    for (let c = 0; c < headers.length && c < values.length; c++) { obj[headers[c]] = values[c]; }
    rows.push(obj);
  }
  return rows;
}

// ---- Runtime factory ----
function createRuntime(ss, options = {}) {
  const lockState = {
    held: false, acquires: 0, reentrantAttempts: 0,
    writesOutsideLock: 0, trackWrites: false,
  };
  const properties = {
    APP_ENV: 'DEV', ADMIN_EMAIL: 'owner@foundation.test',
    ...(options.properties || {}),
  };
  const scriptTimeZone = options.timeZone || 'America/New_York';
  const activeEmail = options.activeEmail || 'owner@foundation.test';
  const effectiveEmail = options.effectiveEmail || 'owner@foundation.test';

  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (lockState.held) {
            lockState.reentrantAttempts++;
            return false;
          }
          lockState.held = true;
          lockState.acquires++;
          return true;
        },
        releaseLock: () => { lockState.held = false; },
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      create: (name) => {
        const s = new MockSpreadsheet(name);
        const sh = new MockSheet('Sheet1');
        s.sheets['Sheet1'] = sh;
        s.sheetList.push(sh);
        return s;
      },
      openById: (id) => {
        const s = new MockSpreadsheet('Backup Mock');
        s.id = id;
        return s;
      },
    },
    DriveApp: {
      getFileById: (id) => ({ getId: () => id, getName: () => 'Mock Backup' }),
      getFolderById: (_id) => ({ addFile: () => {} }),
      getRootFolder: () => ({ removeFile: () => {} }),
    },
    Logger: { log: () => {} },
    Utilities: { sleep: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...properties }),
        getProperty: (key) => properties[key] !== undefined ? properties[key] : null,
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => activeEmail }),
      getEffectiveUser: () => ({ getEmail: () => effectiveEmail }),
      getScriptTimeZone: () => scriptTimeZone,
    },
  };

  const context = vm.createContext(sandbox);
  const files = [
    'src/config/Config.gs',
    'src/security/Auth.gs',
    'src/Code.gs',
    'src/services/Schema.gs',
    'src/services/Storage.gs',
    'src/services/Import.gs',
    'src/services/DateTime.gs',
    'src/services/Validation.gs',
    'src/services/LedgerMath.gs',
    // Tenant rent is read from / written to the applicable lease, whose
    // eligibility is defined in RentLedger.gs.
    'src/services/RentLedger.gs',
    'src/services/TenantLease.gs',
    'src/services/Operations.gs',
    'src/services/Reporting.gs',
  ];
  for (const file of files) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return { context, lockState, mockSpreadsheet: ss };
}

/**
 * Wrap the context's write helpers so a test can prove that row writes and
 * audit appends happen while the script lock is held.
 */
function trackLockWrites(context, lockState) {
  lockState.writesOutsideLock = 0;
  lockState.trackWrites = true;
  const originalSetRows = context.setRows_;
  const originalAppendRows = context.appendRows_;
  context.setRows_ = function (tabName, rows) {
    if (lockState.trackWrites && !lockState.held) { lockState.writesOutsideLock++; }
    return originalSetRows(tabName, rows);
  };
  context.appendRows_ = function (tabName, rows) {
    if (lockState.trackWrites && !lockState.held) { lockState.writesOutsideLock++; }
    return originalAppendRows(tabName, rows);
  };
}

function populateSheet(context, ss, tabName, rows) {
  const cols = context.getAllTabColumns_(tabName);
  if (!cols) { return; }
  const sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  sheet.setValuesAt(1, 1, [cols]);
  if (rows && rows.length > 0) {
    const data = rows.map(r => cols.map(c => r[c] !== undefined ? r[c] : ''));
    sheet.setValuesAt(2, 1, data);
  }
}

// =====================================================================
// INC-02 Validation Tests
// =====================================================================

test('isValidE164_ accepts valid US phone numbers', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidE164_('+14785550101'), true);
  assert.equal(context.isValidE164_('+14785550102'), true);
  assert.equal(context.isValidE164_('+14785550145'), true);
});

test('isValidE164_ rejects invalid formats', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidE164_(''), false);
  assert.equal(context.isValidE164_('555-0101'), false);
  assert.equal(context.isValidE164_('+1'), false); // too short
  assert.equal(context.isValidE164_('notaphone'), false);
  assert.equal(context.isValidE164_(null), false);
});

test('isValidEmail_ accepts valid emails', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidEmail_('tenant@rent-fixture.test'), true);
  assert.equal(context.isValidEmail_('test.user@fixture.test'), true);
});

test('isValidEmail_ rejects invalid emails', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidEmail_(''), false);
  assert.equal(context.isValidEmail_('notanemail'), false);
  assert.equal(context.isValidEmail_('@missing.test'), false);
  assert.equal(context.isValidEmail_(null), false);
});

test('isValidDateRange_ validates date order', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidDateRange_('2026-01-01', '2027-01-01'), true);
  assert.equal(context.isValidDateRange_('2027-01-01', '2026-01-01'), false);
  assert.equal(context.isValidDateRange_('', '2027-01-01'), false);
  assert.equal(context.isValidDateRange_(null, '2027-01-01'), false);
});

test('isValidDate_ validates date format', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidDate_('2026-01-01'), true);
  assert.equal(context.isValidDate_('2026-12-31'), true);
  assert.equal(context.isValidDate_('01-01-2026'), false);
  assert.equal(context.isValidDate_('not-a-date'), false);
});

test('isValidDueDay_ validates 1-31 range', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidDueDay_(1), true);
  assert.equal(context.isValidDueDay_(15), true);
  assert.equal(context.isValidDueDay_(31), true);
  assert.equal(context.isValidDueDay_(0), false);
  assert.equal(context.isValidDueDay_(32), false);
  assert.equal(context.isValidDueDay_(''), false);
});

test('isValidCents_ validates positive integers', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidCents_(150000), true);
  assert.equal(context.isValidCents_(0), true);
  assert.equal(context.isValidCents_(-1), false);
  assert.equal(context.isValidCents_('abc'), false);
  assert.equal(context.isValidCents_(''), false);
});

test('isValidLeaseStatus_ validates status values', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidLeaseStatus_('ACTIVE'), true);
  assert.equal(context.isValidLeaseStatus_('EXPIRED'), true);
  assert.equal(context.isValidLeaseStatus_('FUTURE'), true);
  assert.equal(context.isValidLeaseStatus_('INVALID'), false);
});

test('isValidRenewalStatus_ validates renewal values', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.isValidRenewalStatus_('PENDING'), true);
  assert.equal(context.isValidRenewalStatus_('SIGNED'), true);
  assert.equal(context.isValidRenewalStatus_('RENEWED'), true);
  assert.equal(context.isValidRenewalStatus_('INVALID'), false);
});

test('validateTenantData_ rejects missing required fields', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const result = context.validateTenantData_({}, []);
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0);
  assert.ok(result.errors.some(e => e.indexOf('name') !== -1));
});

test('validateTenantData_ accepts valid data', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const data = {
    tenant_id: 'T-999',
    name: 'Test Tenant',
    property_id: 'PROP-WR-01',
    active: 'True',
    email: 'test@rent-fixture.test',
    phone_e164: '+14785550199',
  };
  const result = context.validateTenantData_(data, []);
  assert.equal(result.valid, true);
});

test('validateTenantData_ rejects invalid phone', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const data = {
    tenant_id: 'T-999',
    name: 'Test Tenant',
    property_id: 'PROP-WR-01',
    active: 'True',
    phone_e164: 'invalid-phone',
  };
  const result = context.validateTenantData_(data, []);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.indexOf('E.164') !== -1));
});

test('validateTenantData_ detects duplicate property/unit', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const existing = [
    { tenant_id: 'T-001', name: 'Existing', property_id: 'P1', unit: 'Apt 1', active: 'True' },
  ];
  const data = {
    tenant_id: 'T-999',
    name: 'New Tenant',
    property_id: 'P1',
    unit: 'Apt 1',
    active: 'True',
  };
  const result = context.validateTenantData_(data, existing);
  assert.equal(result.valid, true); // Still valid, but warning
  assert.ok(result.warnings.length > 0);
});

test('validateLeaseData_ rejects missing required fields', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const result = context.validateLeaseData_({}, [], []);
  assert.equal(result.valid, false);
});

test('validateLeaseData_ accepts valid data', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const tenants = [{ tenant_id: 'T-001', name: 'Test' }];
  const data = {
    tenant_id: 'T-001',
    start_date: '2026-01-01',
    end_date: '2027-01-01',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  };
  const result = context.validateLeaseData_(data, [], tenants);
  assert.equal(result.valid, true);
});

test('validateLeaseData_ rejects inverted dates', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const tenants = [{ tenant_id: 'T-001', name: 'Test' }];
  const data = {
    tenant_id: 'T-001',
    start_date: '2027-01-01',
    end_date: '2026-01-01',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  };
  const result = context.validateLeaseData_(data, [], tenants);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.indexOf('before') !== -1));
});

test('validateLeaseData_ checks tenant reference', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const data = {
    tenant_id: 'T-NONEXISTENT',
    start_date: '2026-01-01',
    end_date: '2027-01-01',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  };
  const result = context.validateLeaseData_(data, [], []);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.indexOf('does not exist') !== -1));
});

test('validateLeaseData_ detects overlapping leases', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const existing = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', status: 'ACTIVE' },
  ];
  const tenants = [{ tenant_id: 'T-001', name: 'Test' }];
  const data = {
    tenant_id: 'T-001',
    start_date: '2026-06-01',
    end_date: '2026-12-01',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  };
  const result = context.validateLeaseData_(data, existing, tenants);
  assert.equal(result.valid, true); // Valid, but warning about overlap
  assert.ok(result.warnings.length > 0);
  assert.ok(result.warnings.some(e => e.indexOf('overlaps') !== -1 || e.indexOf('overlap') !== -1));
});

test('findConflictingLeases_ finds overlaps correctly', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', status: 'ACTIVE' },
    { lease_id: 'L-002', tenant_id: 'T-001', start_date: '2027-02-01', end_date: '2028-01-31', status: 'ACTIVE' },
    { lease_id: 'L-003', tenant_id: 'T-002', start_date: '2026-06-01', end_date: '2027-06-01', status: 'ACTIVE' },
  ];
  // Should find L-001 as conflicting with mid-2026 overlap
  const conflicts = context.findConflictingLeases_(leases, 'T-001', '2026-06-01', '2026-12-01', null);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].lease_id, 'L-001');
});

test('findConflictingLeases_ no overlap for non-overlapping dates', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', status: 'ACTIVE' },
  ];
  const conflicts = context.findConflictingLeases_(leases, 'T-001', '2027-02-01', '2028-01-31', null);
  assert.equal(conflicts.length, 0);
});

test('findConflictingLeases_ excludes own lease on edit', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', status: 'ACTIVE' },
  ];
  const conflicts = context.findConflictingLeases_(leases, 'T-001', '2026-06-01', '2026-12-01', 'L-001');
  assert.equal(conflicts.length, 0);
});

test('findConflictingLeases_ ignores expired leases', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2025-01-01', end_date: '2025-12-31', status: 'EXPIRED' },
  ];
  const conflicts = context.findConflictingLeases_(leases, 'T-001', '2026-01-01', '2027-01-01', null);
  assert.equal(conflicts.length, 0);
});

test('sanitizeHtml_ escapes dangerous characters', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.sanitizeHtml_('<script>alert("xss")</script>'),
    '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(context.sanitizeHtml_(''), '');
  assert.equal(context.sanitizeHtml_(null), '');
  assert.equal(context.sanitizeHtml_('Normal text'), 'Normal text');
});

// =====================================================================
// Tenant CRUD Tests
// =====================================================================

test('listTenants_ returns empty from empty sheet', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const result = context.listTenants_({});
  assert.equal(result.tenants.length, 0);
  assert.equal(result.totalCount, 0);
});

test('listTenants_ returns decorated results from populated sheet', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  // Populate tenant tab
  const tenantRows = [
    {
      tenant_id: 'T-001', name: 'Test Tenant', first_name: 'Test', last_name: 'Tenant',
      property: 'DEMO PROP', property_id: 'PROP-WR-01', unit: 'Unit-001',
      email: 'test@rent-fixture.test', phone_e164: '+14785550101',
      city: 'Warner Robins', state: 'GA', zip: '31088',
      active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
      preferred_channel: 'BOTH', updated_at: '2026-11-19T18:00:00-05:00',
    },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  // Populate properties
  const propRows = [
    { property_id: 'PROP-WR-01', property_label: 'DEMO WR Property 01', address_1: 'Fictional', city: 'Warner Robins', state: 'GA', zip: '31088', time_zone: 'America/New_York', owner_id: 'OWN-001', location_is_fictional: 'True' },
  ];
  populateSheet(context, ss, 'Properties', propRows);

  const result = context.listTenants_({});
  assert.equal(result.totalCount, 1);
  assert.equal(result.tenants[0].name, 'Test Tenant');
  assert.equal(result.tenants[0].property_id, 'PROP-WR-01');
  assert.equal(result.tenants[0].active, true);
  assert.equal(result.tenants[0].leaseCount, 0);
});

test('listTenants_ filters by active status', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Active Tenant', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
    { tenant_id: 'T-002', name: 'Inactive Tenant', property_id: 'P1', active: 'False', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const activeOnly = context.listTenants_({ activeOnly: true });
  assert.equal(activeOnly.totalCount, 1);
  assert.equal(activeOnly.tenants[0].tenant_id, 'T-001');

  const all = context.listTenants_({ activeOnly: false });
  assert.equal(all.totalCount, 2);
});

test('listTenants_ searches by name', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Alice Johnson', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
    { tenant_id: 'T-002', name: 'Bob Smith', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const result = context.listTenants_({ search: 'alice' });
  assert.equal(result.totalCount, 1);
  assert.equal(result.tenants[0].name, 'Alice Johnson');
});

test('getTenant_ returns null for non-existent', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const result = context.getTenant_('T-999');
  assert.equal(result, null);
});

test('getTenant_ returns decorated tenant', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Test Tenant', first_name: 'Test', last_name: 'Tenant',
      property: 'DEMO', property_id: 'PROP-WR-01', unit: 'Unit-001',
      email: 'test@rent-fixture.test', phone_e164: '+14785550101',
      city: 'WR', state: 'GA', zip: '31088',
      active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
      preferred_channel: 'BOTH', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const result = context.getTenant_('T-001');
  assert.ok(result !== null);
  assert.equal(result.name, 'Test Tenant');
  assert.equal(result.active, true);
  assert.ok(Array.isArray(result.leases));
  assert.ok(Array.isArray(result.activeHolds));
});

test('saveTenant_ creates new tenant', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Tenants', []); // Empty with headers

  const data = {
    name: 'New Tenant',
    property_id: 'PROP-WR-01',
    unit: 'Unit-099',
    active: 'True',
    email: 'new@rent-fixture.test',
    email_allowed: 'True',
    sms_consent: 'True',
    sms_opt_out: 'False',
  };

  const result = context.saveTenant_(data);
  assert.equal(result.success, true);
  assert.ok(result.tenant_id !== null);
  assert.equal(result.isNew, true);

  // Verify tenant was saved to sheet
  const saved = context.listTenants_({});
  assert.equal(saved.totalCount, 1);
  assert.equal(saved.tenants[0].name, 'New Tenant');
});

test('saveTenant_ migrates a legacy Tenants header additively before saving', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Tenants', []);
  const sheet = ss.getSheetByName('Tenants');
  const oldCols = context.getAllTabColumns_('Tenants').filter(col => col !== 'occupancy');
  sheet.setValuesAt(1, 1, [oldCols]);

  const result = context.saveTenant_({ name: 'New Tenant', property_id: 'PROP-WR-01', active: 'True' });
  assert.equal(result.success, true, JSON.stringify(result.errors || []));
  const header = context.getRowValues_(sheet, 1);
  assert.ok(header.includes('occupancy'), 'the missing column is added');
  assert.ok(header.includes('reminders_paused'), 'the INC-13 pause columns are added');
  assert.equal(context.getRows_('Tenants').length, 1);
});

test('saveTenant_ updates existing tenant', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Original Name', first_name: 'Original', last_name: 'Name',
      property: 'DEMO', property_id: 'PROP-WR-01', unit: 'Unit-001',
      email: 'old@rent-fixture.test', phone_e164: '',
      city: '', state: '', zip: '',
      active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
      preferred_channel: 'EMAIL', updated_at: 'old' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const data = {
    tenant_id: 'T-001',
    name: 'Updated Name',
    property_id: 'PROP-WR-01',
    unit: 'Unit-001',
    active: 'True',
    email: 'updated@rent-fixture.test',
    email_allowed: 'True',
    sms_consent: 'True',
    sms_opt_out: 'False',
  };

  const result = context.saveTenant_(data);
  assert.equal(result.success, true);
  assert.equal(result.tenant_id, 'T-001');
  assert.equal(result.isNew, false);
});

test('saveTenant_ validates before saving', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const result = context.saveTenant_({ active: 'True' });
  assert.equal(result.success, false);
  assert.ok(result.errors.length > 0);
});

// =====================================================================
// INC-08 Step 2: simplified SMS authorization
// =====================================================================

function smsTenant(overrides) {
  return Object.assign({
    tenant_id: 'T-001', name: 'Tenant One', first_name: 'Tenant', last_name: 'One',
    property_id: 'P1', unit: 'Unit-1', email: 'tenant@rent-fixture.test',
    phone_e164: '+14785550101', city: '', state: '', zip: '',
    active: 'True', email_allowed: 'True', sms_consent: 'False',
    sms_opt_out: 'False', preferred_channel: 'BOTH', updated_at: 'now',
  }, overrides || {});
}

function smsLease(overrides) {
  return Object.assign({
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01',
    end_date: '2027-12-31', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1',
    status: 'ACTIVE', renewal_status: 'PENDING', superseded_by_lease_id: '',
    late_fee_policy_id: '', updated_at: 'now',
  }, overrides || {});
}

function setupSmsContext(tenants, leases) {
  const ss = new MockSpreadsheet('Test');
  const runtime = createRuntime(ss);
  const context = runtime.context;
  populateSheet(context, ss, 'Tenants', tenants || [smsTenant()]);
  populateSheet(context, ss, 'Leases', leases || [smsLease()]);
  populateSheet(context, ss, 'AuditLog', []);
  for (const tab of ['Charges', 'Payments', 'Allocations', 'SendLog', 'RunLog']) {
    populateSheet(context, ss, tab, []);
  }
  return { ss, context, lockState: runtime.lockState };
}

function smsRequest(overrides) {
  return Object.assign({
    tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB', confirmed: true,
  }, overrides || {});
}

test('new tenants start with SMS reminders unauthorized', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Tenants', []);

  const result = context.saveTenant_({
    name: 'New Tenant', property_id: 'PROP-WR-01', active: 'True',
    email: 'new@rent-fixture.test', phone_e164: '+14785550199',
    sms_consent: 'True', sms_opt_out: 'True',
  });
  assert.equal(result.success, true);
  const saved = context.getTenant_(result.tenant_id);
  assert.equal(saved.sms_consent, false);
  assert.equal(saved.sms_opt_out, false);
});

test('an unrelated tenant edit preserves SMS authorization and opt-out', () => {
  const { context } = setupSmsContext([
    smsTenant({ sms_consent: 'True', sms_opt_out: 'True' }),
  ]);

  const result = context.saveTenant_({
    tenant_id: 'T-001', name: 'Renamed Tenant', property_id: 'P1',
    active: 'True', email_allowed: 'True',
    sms_consent: 'False', sms_opt_out: 'False',
  });
  assert.equal(result.success, true);
  const saved = context.getTenant_('T-001');
  assert.equal(saved.name, 'Renamed Tenant');
  assert.equal(saved.sms_consent, true);
  assert.equal(saved.sms_opt_out, true);
  assert.ok(result.warnings.some(w => w.indexOf('managed separately') !== -1));
  assert.ok(result.warnings.some(w => w.indexOf('opt-out is preserved') !== -1));
});

test('a generic tenant save cannot promote a malformed consent value into consent', () => {
  // "TRUE" and " true " are not recognized by the notification engine. Saving
  // an unrelated field must preserve them verbatim rather than canonicalizing
  // them to "True", which would silently grant SMS eligibility.
  const { context } = setupSmsContext([
    smsTenant({ sms_consent: 'TRUE', sms_opt_out: ' true ' }),
  ]);

  const result = context.saveTenant_({
    tenant_id: 'T-001', name: 'Renamed Tenant', property_id: 'P1',
    active: 'True', email_allowed: 'True',
  });
  assert.equal(result.success, true);

  const stored = context.getRows_('Tenants').find(r => r.tenant_id === 'T-001');
  assert.equal(stored.sms_consent, 'TRUE', 'the stored consent value must not be rewritten');
  assert.equal(stored.sms_opt_out, ' true ', 'the stored opt-out value must not be rewritten');
  assert.equal(context.getTenant_('T-001').sms_consent, false,
    'eligibility must remain unchanged after an unrelated save');
});

test('FR-04: a non-canonical stored active/email flag does not cause a false update', () => {
  const stored = smsTenant({
    tenant_id: 'T-001', active: 'TRUE', email_allowed: 'TRUE',
    updated_at: '2026-11-01T00:00:00.000Z',
  });
  const { context } = setupSmsContext([stored]);
  const beforeAudit = context.getRows_('AuditLog').length;

  // The form reads both flags as off (notificationBool_/normalizeActiveFlag_
  // treat 'TRUE' as inactive) and submits canonical 'False'.
  const result = context.saveTenant_(smsTenant({
    tenant_id: 'T-001', active: 'False', email_allowed: 'False',
  }));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, true, 'semantically identical activation is not a change');
  assert.equal(context.getRows_('AuditLog').length, beforeAudit);

  const row = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  assert.equal(row.updated_at, '2026-11-01T00:00:00.000Z');
  assert.equal(row.active, 'TRUE', 'the stored raw value is preserved by the no-op');
});

test('authorizeTenantSms_ refuses missing confirmation, initials, lease and phone', () => {
  const { context } = setupSmsContext([
    smsTenant({ phone_e164: '' }),
  ]);

  const noConfirm = context.authorizeTenantSms_(smsRequest({ confirmed: false }));
  assert.equal(noConfirm.success, false);
  assert.ok(noConfirm.errors.some(e => e.indexOf('confirmation is required') !== -1));

  const noInitials = context.authorizeTenantSms_(smsRequest({ initials: '' }));
  assert.equal(noInitials.success, false);
  assert.ok(noInitials.errors.some(e => e.indexOf('initials from the signed lease') !== -1));

  const noLease = context.authorizeTenantSms_(smsRequest({ lease_id: '' }));
  assert.equal(noLease.success, false);
  assert.ok(noLease.errors.some(e => e.indexOf('signed lease is required') !== -1));

  const noPhone = context.authorizeTenantSms_(smsRequest());
  assert.equal(noPhone.success, false);
  assert.ok(noPhone.errors.some(e => e.indexOf('valid E.164 phone') !== -1));
  assert.equal(context.getTenant_('T-001').sms_consent, false);
});

test('authorizeTenantSms_ records authorization, preserves opt-out and audits', () => {
  const { context } = setupSmsContext([
    smsTenant({ sms_opt_out: 'True' }),
  ]);

  const result = context.authorizeTenantSms_(smsRequest());
  assert.equal(result.success, true);
  assert.equal(result.changed, true);
  assert.equal(result.lease_id, 'L-001');
  assert.ok(result.warnings.some(w => w.indexOf('opted out') !== -1));

  const saved = context.getTenant_('T-001');
  assert.equal(saved.sms_consent, true);
  assert.equal(saved.sms_opt_out, true, 'authorization never clears opt-out');

  const audits = context.getRows_('AuditLog');
  const entry = audits.find(a => a.action === 'TENANT_SMS_AUTHORIZED');
  assert.ok(entry);
  assert.equal(entry.entity_id, 'T-001');
  assert.ok(entry.reason.indexOf('AB') !== -1);
  assert.ok(entry.reason.indexOf('L-001') !== -1);
});

test('authorizeTenantSms_ is a no-op when already authorized', () => {
  const { context } = setupSmsContext([
    smsTenant({ sms_consent: 'True' }),
  ]);
  const before = context.getRows_('AuditLog').length;
  const result = context.authorizeTenantSms_(smsRequest());
  assert.equal(result.success, true);
  assert.equal(result.changed, false);
  assert.equal(result.already_authorized, true);
  assert.equal(context.getRows_('AuditLog').length, before);
});

test('SMS authorization and disable RPCs refuse a non-owner caller', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss, {
    activeEmail: 'intruder@example.test',
    effectiveEmail: 'intruder@example.test',
  });
  assert.throws(() => context.authorizeTenantSms_(smsRequest()), /Access denied/);
  assert.throws(() => context.authorizeTenantsSms_({
    confirmed: true, tenants: [{ tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB' }],
  }), /Access denied/);
  assert.throws(() => context.disableTenantSms_('T-001', 'test'), /Access denied/);
});

test('authorizeTenantSms_ refuses a lease that belongs to another tenant', () => {
  const { context } = setupSmsContext([
    smsTenant(),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', phone_e164: '+14785550102' }),
  ], [
    smsLease({ lease_id: 'L-002', tenant_id: 'T-002' }),
  ]);

  const result = context.authorizeTenantSms_(smsRequest({ lease_id: 'L-002' }));
  assert.equal(result.success, false);
  assert.ok(result.errors.some(e => e.indexOf('does not belong to tenant') !== -1));
  assert.equal(context.getTenant_('T-001').sms_consent, false);
});

test('authorizeTenantSms_ requires a current, non-superseded signed lease', () => {
  const expired = setupSmsContext([smsTenant()], [
    smsLease({ status: 'EXPIRED', end_date: '2026-06-30' }),
  ]).context;
  const expiredResult = expired.authorizeTenantSms_(smsRequest());
  assert.equal(expiredResult.success, false);
  assert.ok(expiredResult.errors.some(e => e.indexOf('not an active or future') !== -1));
  assert.equal(expired.getTenant_('T-001').sms_consent, false);

  const superseded = setupSmsContext([smsTenant()], [
    smsLease({ status: 'ACTIVE', superseded_by_lease_id: 'L-002' }),
  ]).context;
  const supersededResult = superseded.authorizeTenantSms_(smsRequest());
  assert.equal(supersededResult.success, false);
  assert.ok(supersededResult.errors.some(e => e.indexOf('has been superseded') !== -1));
  assert.equal(superseded.getTenant_('T-001').sms_consent, false);

  const future = setupSmsContext([smsTenant()], [
    smsLease({ status: 'FUTURE' }),
  ]).context;
  assert.equal(future.authorizeTenantSms_(smsRequest()).success, true);
});

test('saveTenant_, authorizeTenantSms_ and disableTenantSms_ write only under the lock', () => {
  const { context, lockState } = setupSmsContext([smsTenant()]);
  trackLockWrites(context, lockState);

  const saved = context.saveTenant_({
    tenant_id: 'T-001', name: 'Tenant One Renamed', property_id: 'P1',
    active: 'True', email_allowed: 'True', phone_e164: '+14785550101',
  });
  assert.equal(saved.success, true);
  assert.ok(lockState.acquires >= 1);
  assert.equal(lockState.writesOutsideLock, 0);
  assert.equal(lockState.reentrantAttempts, 0);

  lockState.writesOutsideLock = 0;
  const authorized = context.authorizeTenantSms_(smsRequest());
  assert.equal(authorized.success, true);
  assert.equal(lockState.writesOutsideLock, 0);
  assert.equal(lockState.reentrantAttempts, 0);

  lockState.writesOutsideLock = 0;
  const disabled = context.disableTenantSms_('T-001', 'test');
  assert.equal(disabled.success, true);
  assert.equal(lockState.writesOutsideLock, 0);
  assert.equal(lockState.reentrantAttempts, 0);
});

test('reconcileSmsStop_ requires owner confirmation and a reason', () => {
  const { context } = setupSmsContext([smsTenant({ tenant_id: 'T-001', sms_consent: 'True' })], []);

  const unconfirmed = context.reconcileSmsStop_({
    tenant_id: 'T-001', reason: 'SMS STOP', confirmed: false,
  });
  assert.equal(unconfirmed.success, false);
  assert.equal(context.getTenant_('T-001').sms_opt_out, false);

  const noReason = context.reconcileSmsStop_({ tenant_id: 'T-001', confirmed: true, reason: ' ' });
  assert.equal(noReason.success, false);
  assert.equal(context.getTenant_('T-001').sms_opt_out, false);
});

test('reconcileSmsStop_ records a sticky, audited, redacted opt-out and never clears consent', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', sms_consent: 'True', sms_opt_out: 'False' }),
  ], []);

  const first = context.reconcileSmsStop_({
    tenant_id: 'T-001', reason: 'Tenant texted STOP',
    confirmed: true, provider_reference: '+14785550101',
  });
  assert.equal(first.success, true);
  assert.equal(first.changed, true);

  const tenant = context.getTenant_('T-001');
  assert.equal(tenant.sms_opt_out, true, 'the opt-out is recorded');
  assert.equal(tenant.sms_consent, true, 'consent is never cleared');

  const audit = context.getRows_('AuditLog')
    .find(row => row.action === 'TENANT_SMS_OPT_OUT_OWNER_RECONCILED');
  assert.ok(audit);
  const evidence = `${audit.before_redacted}\n${audit.after_redacted}\n${audit.reason}`;
  assert.equal(evidence.includes('+14785550101'), false, 'the provider reference is masked');
  assert.ok(evidence.includes('***0101'));
  assert.ok(evidence.includes('Tenant texted STOP'));

  const auditCount = context.getRows_('AuditLog').length;
  const again = context.reconcileSmsStop_({
    tenant_id: 'T-001', reason: 'duplicate', confirmed: true,
  });
  assert.equal(again.success, true);
  assert.equal(again.changed, false);
  assert.equal(again.already_opted_out, true);
  assert.equal(context.getRows_('AuditLog').length, auditCount,
    'a no-op reconciliation appends no duplicate evidence');
});

test('reconcileSmsStop_ fails closed on duplicate tenant rows', () => {
  const duplicate = smsTenant({ tenant_id: 'T-001', sms_consent: 'True' });
  const { context } = setupSmsContext([duplicate, Object.assign({}, duplicate)], []);

  const result = context.reconcileSmsStop_({
    tenant_id: 'T-001', reason: 'STOP', confirmed: true,
  });
  assert.equal(result.success, false);
  assert.ok(result.errors.some(error => /appears more than once/.test(error)));
  const rows = context.getRows_('Tenants').filter(row => row.tenant_id === 'T-001');
  assert.ok(rows.every(row => String(row.sms_opt_out) !== 'True'));
});

test('saveTenant_ writes a TENANT_UPDATED audit row', () => {
  const { context } = setupSmsContext([smsTenant()]);
  const result = context.saveTenant_({
    tenant_id: 'T-001', name: 'Tenant One Renamed', property_id: 'P1',
    active: 'True', email_allowed: 'True',
  });
  assert.equal(result.success, true);
  const audit = context.getRows_('AuditLog').find(a => a.action === 'TENANT_UPDATED');
  assert.ok(audit);
  assert.equal(audit.entity_type, 'TENANT');
  assert.equal(audit.entity_id, 'T-001');
});

test('saveTenant_ audit evidence never contains raw tenant PII', () => {
  const { context } = setupSmsContext([smsTenant()]);
  const result = context.saveTenant_({
    tenant_id: 'T-001', name: 'Tenant One Renamed', property_id: 'P1',
    active: 'True', email_allowed: 'True',
  });
  assert.equal(result.success, true);

  const audit = context.getRows_('AuditLog').find(row => row.action === 'TENANT_UPDATED');
  assert.ok(audit);
  const evidence = `${audit.before_redacted}\n${audit.after_redacted}`;
  assert.equal(evidence.includes('tenant@rent-fixture.test'), false, 'raw email must not be logged');
  assert.equal(evidence.includes('+14785550101'), false, 'raw phone must not be logged');
  assert.equal(evidence.includes('Tenant One Renamed'), false, 'raw name must not be logged');
  assert.ok(evidence.includes('te***@rent-fixture.test'), 'masked email is recorded');
  assert.ok(evidence.includes('***0101'), 'masked phone is recorded');
});

test('a new tenant audit row never contains raw tenant PII', () => {
  const { context } = setupSmsContext([], []);
  const result = context.saveTenant_({
    name: 'Brand New Tenant', property_id: 'P1', active: 'True', email_allowed: 'True',
    email: 'new.tenant@rent-fixture.test', phone_e164: '+14785550199',
  });
  assert.equal(result.success, true);

  const audit = context.getRows_('AuditLog').find(row => row.action === 'TENANT_CREATED');
  assert.ok(audit);
  const evidence = `${audit.before_redacted}\n${audit.after_redacted}`;
  assert.equal(evidence.includes('Brand New Tenant'), false, 'raw name must not be logged');
  assert.equal(evidence.includes('new.tenant@rent-fixture.test'), false);
  assert.equal(evidence.includes('+14785550199'), false);
  assert.ok(evidence.includes('***0199'));
});

test('deactivateTenant_ audit evidence never contains raw tenant PII', () => {
  const { context } = setupSmsContext([smsTenant({ tenant_id: 'T-001' })], []);
  assert.equal(context.deactivateTenant_('T-001', 'test').success, true);

  const audit = context.getRows_('AuditLog').find(row => row.action === 'TENANT_DEACTIVATED');
  assert.ok(audit);
  const evidence = `${audit.before_redacted}\n${audit.after_redacted}`;
  assert.equal(evidence.includes('tenant@rent-fixture.test'), false);
  assert.equal(evidence.includes('+14785550101'), false);
  assert.ok(evidence.includes('***0101'));
});

test('SMS authorization and disable never touch SendLog, RunLog or financial tabs', () => {
  const { context } = setupSmsContext([smsTenant()]);
  const tabs = ['Charges', 'Payments', 'Allocations', 'SendLog', 'RunLog'];
  const before = {};
  for (const tab of tabs) { before[tab] = context.getRows_(tab).length; }

  assert.equal(context.authorizeTenantSms_(smsRequest()).success, true);
  assert.equal(context.disableTenantSms_('T-001', 'test').success, true);

  for (const tab of tabs) {
    assert.equal(context.getRows_(tab).length, before[tab], tab + ' must be unchanged');
  }
  assert.equal(context.getRows_('SendLog').length, 0);
});

test('disableTenantSms_ clears authorization but keeps opt-out and audits', () => {
  const { context } = setupSmsContext([
    smsTenant({ sms_consent: 'True', sms_opt_out: 'True' }),
  ]);

  const result = context.disableTenantSms_('T-001', 'Owner request');
  assert.equal(result.success, true);
  assert.equal(result.changed, true);
  const saved = context.getTenant_('T-001');
  assert.equal(saved.sms_consent, false);
  assert.equal(saved.sms_opt_out, true);
  const audits = context.getRows_('AuditLog');
  assert.ok(audits.some(a => a.action === 'TENANT_SMS_AUTHORIZATION_DISABLED'));
});

test('bulk authorization validates every tenant before writing any', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001' }),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', phone_e164: '+14785550102' }),
  ], [
    smsLease({ lease_id: 'L-001', tenant_id: 'T-001' }),
  ]);

  const result = context.authorizeTenantsSms_({
    confirmed: true,
    tenants: [
      { tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB' },
      { tenant_id: 'T-002', lease_id: 'L-999', initials: 'CD' },
    ],
  });
  assert.equal(result.success, false);
  assert.equal(result.changed_count, 0);
  assert.ok(result.errors.some(e => e.indexOf('L-999') !== -1));
  assert.equal(context.getTenant_('T-001').sms_consent, false);
  assert.equal(context.getTenant_('T-002').sms_consent, false);
});

test('bulk authorization authorizes selected tenants and writes per-tenant audit', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001' }),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', phone_e164: '+14785550102' }),
  ], [
    smsLease({ lease_id: 'L-001', tenant_id: 'T-001' }),
    smsLease({ lease_id: 'L-002', tenant_id: 'T-002' }),
  ]);

  const result = context.authorizeTenantsSms_({
    confirmed: true,
    tenants: [
      { tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB' },
      { tenant_id: 'T-002', lease_id: 'L-002', initials: 'CD' },
    ],
  });
  assert.equal(result.success, true);
  assert.equal(result.changed_count, 2);
  assert.equal(context.getTenant_('T-001').sms_consent, true);
  assert.equal(context.getTenant_('T-002').sms_consent, true);

  const audits = context.getRows_('AuditLog');
  const perTenant = audits.filter(a => a.action === 'TENANT_SMS_AUTHORIZED');
  assert.equal(perTenant.length, 2);
  assert.ok(audits.some(a => a.action === 'TENANT_SMS_AUTHORIZED_BULK'));
});

test('bulk authorization preserves opt-out and does not re-audit unchanged tenants', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', sms_opt_out: 'True' }),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', phone_e164: '+14785550102', sms_consent: 'True' }),
  ], [
    smsLease({ lease_id: 'L-001', tenant_id: 'T-001' }),
    smsLease({ lease_id: 'L-002', tenant_id: 'T-002' }),
  ]);

  const request = {
    confirmed: true,
    tenants: [
      { tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB' },
      { tenant_id: 'T-002', lease_id: 'L-002', initials: 'CD' },
    ],
  };

  const first = context.authorizeTenantsSms_(request);
  assert.equal(first.success, true);
  assert.equal(first.changed_count, 1);
  assert.equal(first.unchanged_count, 1);
  assert.equal(context.getTenant_('T-001').sms_consent, true);
  assert.equal(context.getTenant_('T-001').sms_opt_out, true, 'bulk authorization preserves opt-out');
  assert.equal(context.getTenant_('T-002').sms_consent, true);

  const audits = context.getRows_('AuditLog');
  assert.equal(audits.filter(a => a.action === 'TENANT_SMS_AUTHORIZED').length, 1);
  const auditCount = audits.length;

  const second = context.authorizeTenantsSms_(request);
  assert.equal(second.success, true);
  assert.equal(second.changed_count, 0);
  assert.equal(second.unchanged_count, 2);
  assert.equal(context.getRows_('AuditLog').length, auditCount,
    'a no-op bulk retry must not append duplicate audit rows');
});

test('executeImport_ cannot grant SMS consent, but preserves existing consent and opt-out', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', sms_consent: 'True', sms_opt_out: 'False' }),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', sms_consent: 'False', sms_opt_out: 'False' }),
  ], []);

  const result = context.executeImport_({
    Tenants: [
      smsTenant({ tenant_id: 'T-001', sms_consent: 'False', sms_opt_out: 'False' }),
      smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', sms_consent: 'True', sms_opt_out: 'False' }),
      smsTenant({ tenant_id: 'T-003', name: 'Tenant Three', sms_consent: 'True', sms_opt_out: 'True' }),
    ],
  });
  assert.equal(result.errors.length, 0);
  const rows = context.getRows_('Tenants');
  const byId = {};
  for (const row of rows) {byId[row.tenant_id] = row;}
  assert.equal(byId['T-001'].sms_consent, 'True', 'existing authorization is preserved');
  assert.equal(byId['T-002'].sms_consent, 'False', 'imported true cannot grant authorization');
  assert.equal(byId['T-003'].sms_consent, 'False', 'new imported tenant is unauthorized');
  assert.equal(byId['T-003'].sms_opt_out, 'True', 'imported opt-out suppression is preserved');
});

test('executeImport_ retains tenants omitted from the import with their consent', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', sms_consent: 'True', sms_opt_out: 'False' }),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', sms_consent: 'True', sms_opt_out: 'True' }),
  ], []);

  const result = context.executeImport_({
    Tenants: [smsTenant({ tenant_id: 'T-001', sms_consent: 'False' })],
  });
  assert.equal(result.errors.length, 0);

  const byId = {};
  for (const row of context.getRows_('Tenants')) { byId[row.tenant_id] = row; }
  assert.ok(byId['T-002'], 'a tenant omitted from the import must not be deleted');
  assert.equal(byId['T-002'].sms_consent, 'True');
  assert.equal(byId['T-002'].sms_opt_out, 'True', 'sticky opt-out survives an unrelated import');
  assert.equal(byId['T-001'].sms_consent, 'True', 'existing authorization is preserved');
});

test('executeImport_ never promotes a malformed existing consent value', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', sms_consent: 'TRUE' }),
    smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', sms_consent: ' true ' }),
  ], []);

  const result = context.executeImport_({
    Tenants: [
      smsTenant({ tenant_id: 'T-001', sms_consent: 'False' }),
      smsTenant({ tenant_id: 'T-002', name: 'Tenant Two', sms_consent: 'False' }),
    ],
  });
  assert.equal(result.errors.length, 0);

  const byId = {};
  for (const row of context.getRows_('Tenants')) { byId[row.tenant_id] = row; }
  assert.equal(byId['T-001'].sms_consent, 'TRUE', 'a malformed value is preserved verbatim');
  assert.equal(byId['T-002'].sms_consent, ' true ', 'a malformed value is preserved verbatim');
  assert.equal(context.getTenant_('T-001').sms_consent, false,
    'a malformed value is not SMS authorization');
});

test('executeImport_ aborts instead of revoking consent when the tenant read fails', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', sms_consent: 'True' }),
  ], []);

  const originalGetRows = context.getRows_;
  context.getRows_ = (tabName) => {
    if (tabName === 'Tenants') { throw new Error('transient read failure'); }
    return originalGetRows(tabName);
  };
  let result;
  try {
    result = context.executeImport_({
      Tenants: [smsTenant({ tenant_id: 'T-001', sms_consent: 'False' })],
    });
  } finally {
    context.getRows_ = originalGetRows;
  }

  assert.ok(result.errors.length > 0, 'the import reports the failed read');
  assert.equal(context.getRows_('Tenants')[0].sms_consent, 'True',
    'stored authorization is untouched');
});

test('importData refuses to execute when preview validation fails', () => {
  const { context } = setupSmsContext([smsTenant({ tenant_id: 'T-001' })], []);

  const result = context.importData({
    Tenants: [
      smsTenant({ tenant_id: 'T-001', name: 'First' }),
      smsTenant({ tenant_id: 'T-001', name: 'Duplicate' }),
    ],
  }, true);

  assert.equal(result.outcome, 'REJECTED');
  assert.equal(result.imported.length, 0);
  assert.equal(result.safeToProceed, false);
  assert.equal(context.getRows_('Tenants').length, 1, 'a rejected import must not write');
});

test('authorizeTenantSms_ fails closed on duplicate tenant rows', () => {
  const duplicate = smsTenant({ tenant_id: 'T-001', sms_consent: 'False' });
  const { context } = setupSmsContext([duplicate, Object.assign({}, duplicate)], [smsLease()]);

  const result = context.authorizeTenantSms_(smsRequest());
  assert.equal(result.success, false);
  assert.ok(result.errors.some(error => /appears more than once/.test(error)));
  assert.equal(context.getRows_('Tenants').filter(row => row.tenant_id === 'T-001').length, 2,
    'a refused mutation must not rewrite either duplicate');
});

test('bulk authorization and disable fail closed on duplicate tenant rows', () => {
  const duplicate = smsTenant({ tenant_id: 'T-001', sms_consent: 'True' });
  const { context } = setupSmsContext([duplicate, Object.assign({}, duplicate)], [smsLease()]);

  const bulk = context.authorizeTenantsSms_({
    confirmed: true,
    tenants: [{ tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB' }],
  });
  assert.equal(bulk.success, false);
  assert.ok(bulk.errors.some(error => /appears more than once/.test(error)));

  const disabled = context.disableTenantSms_('T-001', 'test');
  assert.equal(disabled.success, false);
  assert.ok(disabled.errors.some(error => /appears more than once/.test(error)));
});

test('saveTenant_ fails closed when the target tenant_id is duplicated', () => {
  const duplicate = smsTenant({ tenant_id: 'T-001' });
  const { context } = setupSmsContext([duplicate, Object.assign({}, duplicate)], []);

  const result = context.saveTenant_({
    tenant_id: 'T-001', name: 'Renamed', property_id: 'P1', active: 'True',
  });
  assert.equal(result.success, false);
  assert.ok(result.errors.some(error => /appears more than once/.test(error)));
});

test('deactivateTenant_ sets active to False', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Active Tenant', property_id: 'P1', active: 'True',
      email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const result = context.deactivateTenant_('T-001', 'Testing deactivation');
  assert.equal(result.success, true);

  const saved = context.listTenants_({});
  assert.equal(saved.tenants[0].active, false);
});

test('deactivateTenant_ throws for invalid ID format', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  assert.throws(() => context.deactivateTenant_('invalid-id', 'test'), /Invalid tenant_id/);
});

test('deactivateTenant_ returns error for non-existent valid format ID', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  // T-999 passes format check but doesn't exist
  const result = context.deactivateTenant_('T-999', 'test');
  assert.equal(result.success, false);
  assert.ok(result.errors.length > 0);
});

test('deactivateTenant_ fails closed on duplicate tenant rows', () => {
  const duplicate = smsTenant({ tenant_id: 'T-001', active: 'True' });
  const { context } = setupSmsContext([duplicate, Object.assign({}, duplicate)], []);

  const result = context.deactivateTenant_('T-001', 'test');
  assert.equal(result.success, false);
  assert.ok(result.errors.some(error => /appears more than once/.test(error)));
  const rows = context.getRows_('Tenants').filter(row => row.tenant_id === 'T-001');
  assert.equal(rows.filter(row => String(row.active) === 'True').length, 2,
    'a refused deactivation must not touch either duplicate');
});

test('deactivateTenant_ reads and writes under one lock', () => {
  const { context, lockState } = setupSmsContext([smsTenant({ tenant_id: 'T-001' })], []);
  trackLockWrites(context, lockState);

  const result = context.deactivateTenant_('T-001', 'test');
  assert.equal(result.success, true);
  assert.equal(lockState.writesOutsideLock, 0);
});

// =====================================================================
// Lease CRUD Tests
// =====================================================================

test('listLeases_ returns empty from empty sheet', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const result = context.listLeases_({});
  assert.equal(result.length, 0);
});

test('listLeases_ returns decorated results', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Test Tenant', property_id: 'P1', active: 'True',
      email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const leaseRows = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01',
      rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING',
      superseded_by_lease_id: '', late_fee_policy_id: '', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Leases', leaseRows);

  const result = context.listLeases_({});
  assert.equal(result.length, 1);
  assert.equal(result[0].tenant_name, 'Test Tenant');
  assert.equal(result[0].rent_dollars, '$1500.00');
  assert.equal(result[0].due_day, 1);
  assert.equal(result[0].status, 'ACTIVE');
});

test('listLeases_ filters by status', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Test', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const leaseRows = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', rent_cents: '1000', tenant_rent_cents: '1000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE', renewal_status: '', superseded_by_lease_id: '', late_fee_policy_id: '', updated_at: 'now' },
    { lease_id: 'L-002', tenant_id: 'T-001', start_date: '2025-01-01', end_date: '2025-12-31', rent_cents: '1000', tenant_rent_cents: '1000', late_fee_cents: '0', due_day: '1', status: 'EXPIRED', renewal_status: '', superseded_by_lease_id: '', late_fee_policy_id: '', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Leases', leaseRows);

  const active = context.listLeases_({ status: 'ACTIVE' });
  assert.equal(active.length, 1);
  assert.equal(active[0].lease_id, 'L-001');

  const expired = context.listLeases_({ status: 'EXPIRED' });
  assert.equal(expired.length, 1);
});

test('getLease_ returns null for non-existent', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const result = context.getLease_('L-999');
  assert.equal(result, null);
});

test('getLease_ returns decorated lease', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Test Tenant', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const leaseRows = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01',
      rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING',
      superseded_by_lease_id: '', late_fee_policy_id: 'FP-FIX50', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Leases', leaseRows);

  const result = context.getLease_('L-001');
  assert.ok(result !== null);
  assert.equal(result.tenant_name, 'Test Tenant');
  assert.equal(result.rent_cents, 150000);
  assert.equal(result.status, 'ACTIVE');
  assert.equal(result.late_fee_policy_id, 'FP-FIX50');
});

test('saveLease_ creates new lease', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Test Tenant', property_id: 'P1', active: 'True',
      email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);
  populateSheet(context, ss, 'Leases', []);

  const data = {
    tenant_id: 'T-001',
    start_date: '2027-01-01',
    end_date: '2027-12-31',
    rent_cents: '200000', tenant_rent_cents: '200000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  };

  const result = context.saveLease_(data);
  assert.equal(result.success, true);
  assert.ok(result.lease_id !== null);
  assert.equal(result.isNew, true);

  const saved = context.listLeases_({});
  assert.equal(saved.length, 1);
  assert.equal(saved[0].rent_dollars, '$2000.00');
});

test('saveLease_ validates before saving', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const result = context.saveLease_({});
  assert.equal(result.success, false);
  assert.ok(result.errors.length > 0);
});

test('saveLease_ detects overlapping dates and still saves', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Test', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const leaseRows = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE', renewal_status: '', superseded_by_lease_id: '', late_fee_policy_id: '', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Leases', leaseRows);

  const data = {
    tenant_id: 'T-001',
    start_date: '2026-06-01',
    end_date: '2026-12-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  };

  const result = context.saveLease_(data);
  assert.equal(result.success, true);
  assert.ok(result.warnings.length > 0);
});

// =====================================================================
// Lease supersession integrity
// =====================================================================

function setupSupersessionContext(leases, tenants) {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Tenants', tenants || [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True' },
    { tenant_id: 'T-002', name: 'Tenant Two', property_id: 'P1', active: 'True' },
  ]);
  populateSheet(context, ss, 'Leases', leases || []);
  return { ss, context };
}

function supersessionLease(id, tenantId, start, end, successor, status) {
  return {
    lease_id: id, tenant_id: tenantId, start_date: start, end_date: end,
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: status || 'ACTIVE',
    renewal_status: '', superseded_by_lease_id: successor || '',
    late_fee_policy_id: '', updated_at: 'now',
  };
}

test('saveLease_ preserves superseded_by_lease_id when an edit omits the field', () => {
  const { context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2026-01-01', '2027-01-31', 'L-002'),
    supersessionLease('L-002', 'T-001', '2027-02-01', '2028-01-31', '', 'FUTURE'),
  ]);

  const result = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001',
    start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE',
  });
  assert.equal(result.success, true);
  assert.equal(context.getLease_('L-001').superseded_by_lease_id, 'L-002');

  // An explicit blank from an old client must not erase the link either.
  const blank = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001',
    start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE',
    superseded_by_lease_id: '',
  });
  assert.equal(blank.success, true);
  assert.equal(context.getLease_('L-001').superseded_by_lease_id, 'L-002');
});

test('saveLease_ clears superseded_by_lease_id only on an explicit clear', () => {
  const { context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2026-01-01', '2027-01-31', 'L-002'),
    supersessionLease('L-002', 'T-001', '2027-02-01', '2028-01-31', '', 'FUTURE'),
  ]);

  const result = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001',
    start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE',
    superseded_by_lease_id: '', clear_superseded: true,
  });
  assert.equal(result.success, true);
  assert.equal(context.getLease_('L-001').superseded_by_lease_id, '');
});

test('saveLease_ refuses self-reference, missing, cross-tenant and gap successors', () => {
  const { context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2026-01-01', '2027-01-31', ''),
    supersessionLease('L-002', 'T-001', '2027-02-01', '2028-01-31', '', 'FUTURE'),
    supersessionLease('L-003', 'T-002', '2027-02-01', '2028-01-31', '', 'FUTURE'),
    supersessionLease('L-004', 'T-001', '2027-03-15', '2028-03-14', '', 'FUTURE'),
  ]);

  const base = {
    lease_id: 'L-001', tenant_id: 'T-001',
    start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE',
  };

  const self = context.saveLease_(Object.assign({}, base, { superseded_by_lease_id: 'L-001' }));
  assert.equal(self.success, false);
  assert.ok(self.errors.some(e => e.indexOf('cannot be superseded by itself') !== -1));

  const missing = context.saveLease_(Object.assign({}, base, { superseded_by_lease_id: 'L-999' }));
  assert.equal(missing.success, false);
  assert.ok(missing.errors.some(e => e.indexOf('does not exist') !== -1));

  const crossTenant = context.saveLease_(Object.assign({}, base, { superseded_by_lease_id: 'L-003' }));
  assert.equal(crossTenant.success, false);
  assert.ok(crossTenant.errors.some(e => e.indexOf('belongs to tenant') !== -1));

  const gap = context.saveLease_(Object.assign({}, base, { superseded_by_lease_id: 'L-004' }));
  assert.equal(gap.success, false);
  assert.ok(gap.errors.some(e => e.indexOf('uncovered gap') !== -1));
});

test('saveLease_ refuses a supersession cycle', () => {
  const { context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2026-01-01', '2028-01-31', 'L-002'),
    supersessionLease('L-002', 'T-001', '2026-01-01', '2028-01-31', ''),
  ]);

  const result = context.saveLease_({
    lease_id: 'L-002', tenant_id: 'T-001',
    start_date: '2026-01-01', end_date: '2028-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE',
    superseded_by_lease_id: 'L-001',
  });
  assert.equal(result.success, false);
  assert.ok(result.errors.some(e => e.indexOf('creates a cycle') !== -1));
});

test('editing a lease refuses to invalidate a link held by another lease', () => {
  const { context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2026-01-01', '2027-01-31', 'L-002'),
    supersessionLease('L-002', 'T-001', '2027-02-01', '2028-01-31', '', 'FUTURE'),
  ]);

  const result = context.saveLease_({
    lease_id: 'L-002', tenant_id: 'T-002',
    start_date: '2027-02-01', end_date: '2028-01-31',
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0', due_day: '1', status: 'FUTURE',
  });
  assert.equal(result.success, false);
  assert.ok(result.errors.some(e => e.indexOf('Affected lease L-001') !== -1));
  // The refused edit did not change the stored tenant.
  assert.equal(context.getLease_('L-002').tenant_id, 'T-001');
});

test('saveLease_ writes a LEASE_UPDATED audit row', () => {
  const { context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2026-01-01', '2027-01-31', ''),
  ]);
  const result = context.saveLease_({
    lease_id: 'L-001', tenant_id: 'T-001',
    start_date: '2026-01-01', end_date: '2027-01-31',
    rent_cents: '160000', tenant_rent_cents: '160000', late_fee_cents: '0', due_day: '1', status: 'ACTIVE',
  });
  assert.equal(result.success, true);
  const audit = context.getRows_('AuditLog').find(a => a.action === 'LEASE_UPDATED');
  assert.ok(audit, 'lease edit must leave an audit row');
  assert.equal(audit.entity_type, 'LEASE');
  assert.equal(audit.entity_id, 'L-001');
  assert.ok(audit.before_redacted.indexOf('150000') !== -1);
  assert.ok(audit.after_redacted.indexOf('160000') !== -1);
});

test('getLeaseSupersessionReport_ reports invalid links and unresolved overlaps without writing', () => {
  const { ss, context } = setupSupersessionContext([
    supersessionLease('L-001', 'T-001', '2025-01-01', '2025-12-31', 'L-999'),
    supersessionLease('L-002', 'T-001', '2026-01-01', '2026-12-31', ''),
    supersessionLease('L-003', 'T-001', '2026-06-01', '2027-05-31', ''),
  ]);
  const before = ss.getSheetByName('Leases').rows.length;

  const report = context.getLeaseSupersessionReport_();
  assert.equal(report.invalid_link_count, 1);
  assert.equal(report.invalid_links[0].lease_id, 'L-001');
  assert.ok(report.invalid_links[0].codes.indexOf('SUCCESSOR_NOT_FOUND') !== -1);
  assert.equal(report.unresolved_overlap_count, 1);
  assert.equal(report.unresolved_overlaps[0].lease_ids.join(','), 'L-002,L-003');
  assert.equal(ss.getSheetByName('Leases').rows.length, before, 'report must not write');
});

test('validateLeaseSupersession_ accepts a contiguous renewal', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    supersessionLease('L-001', 'T-001', '2026-01-01', '2027-01-31', ''),
    supersessionLease('L-002', 'T-001', '2027-02-01', '2028-01-31', '', 'FUTURE'),
  ];
  const result = context.validateLeaseSupersession_(
    'L-001', 'T-001', 'L-002', '2026-01-01', '2027-01-31', leases
  );
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
});

// =====================================================================
// findActiveLease_ Tests
// =====================================================================

test('findActiveLease_ returns most recent active lease', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2025-01-01', end_date: '2025-12-31', status: 'EXPIRED' },
    { lease_id: 'L-002', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', status: 'ACTIVE' },
    { lease_id: 'L-003', tenant_id: 'T-001', start_date: '2027-02-01', end_date: '2028-01-31', status: 'FUTURE' },
  ];
  const result = context.findActiveLease_(leases);
  assert.ok(result !== null);
  assert.equal(result.lease_id, 'L-003'); // Most recent start_date
});

test('findActiveLease_ returns null for no active leases', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2025-01-01', end_date: '2025-12-31', status: 'EXPIRED' },
  ];
  const result = context.findActiveLease_(leases);
  assert.equal(result, null);
});

test('findActiveLease_ returns only lease when one exists', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const leases = [
    { lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-01-01', status: 'ACTIVE' },
  ];
  const result = context.findActiveLease_(leases);
  assert.equal(result.lease_id, 'L-001');
});

// =====================================================================
// generateNextId_ Tests
// =====================================================================

test('generateNextId_ tenant_id generates correct next ID', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const ids = ['T-001', 'T-002', 'T-050'];
  const result = context.generateNextId_('tenant_id', ids);
  assert.equal(result, 'T-051');
});

test('generateNextId_ lease_id generates correct next ID', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const ids = ['L-001', 'L-002', 'L-051'];
  const result = context.generateNextId_('lease_id', ids);
  assert.equal(result, 'L-052');
});

test('generateNextId_ handles empty existing IDs', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const result = context.generateNextId_('tenant_id', []);
  assert.equal(result, 'T-001');
});

test('generateNextId_ audit_id generates correct pattern', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const ids = ['AUD-00001', 'AUD-00002', 'AUD-00199'];
  const result = context.generateNextId_('audit_id', ids);
  assert.equal(result, 'AUD-00200');
});

// =====================================================================
// formatCents_ Tests
// =====================================================================

test('formatCents_ formats correctly', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.formatCents_(150000), '$1500.00');
  assert.equal(context.formatCents_(5000), '$50.00');
  assert.equal(context.formatCents_(99), '$0.99');
  assert.equal(context.formatCents_(0), '$0.00');
  assert.equal(context.formatCents_(null), '$0.00');
});

// =====================================================================
// Synthetic data integration tests
// =====================================================================

test('listTenants with synthetic data returns correct counts', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  // Load all synthetic data
  const tenantRows = loadCsvRows('Tenants');
  const propRows = loadCsvRows('Properties');

  populateSheet(context, ss, 'Tenants', tenantRows);
  populateSheet(context, ss, 'Properties', propRows);

  const result = context.listTenants_({});
  assert.equal(result.totalCount, 50);
  assert.equal(result.allCount, 50);

  // Active only
  const activeOnly = context.listTenants_({ activeOnly: true });
  assert.equal(activeOnly.totalCount, 47);
});

test('listTenants with synthetic data decorates active leases', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = loadCsvRows('Tenants');
  const leaseRows = loadCsvRows('Leases');
  const propRows = loadCsvRows('Properties');

  populateSheet(context, ss, 'Tenants', tenantRows);
  populateSheet(context, ss, 'Leases', leaseRows);
  populateSheet(context, ss, 'Properties', propRows);

  const result = context.listTenants_({});
  // T-001 should have active lease
  const t001 = result.tenants.find(t => t.tenant_id === 'T-001');
  assert.ok(t001, 'T-001 should exist');
  assert.ok(t001.leaseCount > 0, 'T-001 should have at least one lease');
  assert.ok(t001.activeLease !== null, 'T-001 should have an active lease');
});

test('listLeases with synthetic data returns correct count', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const leaseRows = loadCsvRows('Leases');
  const tenantRows = loadCsvRows('Tenants');

  populateSheet(context, ss, 'Leases', leaseRows);
  populateSheet(context, ss, 'Tenants', tenantRows);

  const result = context.listLeases_({});
  assert.equal(result.length, 51);
});

test('listLeases filters by tenant', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const leaseRows = loadCsvRows('Leases');
  const tenantRows = loadCsvRows('Tenants');
  populateSheet(context, ss, 'Leases', leaseRows);
  populateSheet(context, ss, 'Tenants', tenantRows);

  const result = context.listLeases_({ tenantId: 'T-001' });
  assert.equal(result.length, 1);
  assert.equal(result[0].lease_id, 'L-001');
});

test('synthetic tenant detail has correct data', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = loadCsvRows('Tenants');
  const leaseRows = loadCsvRows('Leases');
  const propRows = loadCsvRows('Properties');
  const holdRows = loadCsvRows('Holds');

  populateSheet(context, ss, 'Tenants', tenantRows);
  populateSheet(context, ss, 'Leases', leaseRows);
  populateSheet(context, ss, 'Properties', propRows);
  populateSheet(context, ss, 'Holds', holdRows);

  // Check T-001 detail
  const t1 = context.getTenant_('T-001');
  assert.ok(t1);
  assert.equal(t1.name, 'Jordan Example');
  assert.equal(t1.email, 'tenant001@rent-fixture.test');
  assert.equal(t1.phone_e164, '+14785550101');
  assert.equal(t1.active, true);

  // Check T-048 (inactive)
  const t48 = context.getTenant_('T-048');
  assert.ok(t48);
  assert.equal(t48.active, false);

  // T-006 has signed renewal (L-051)
  const t6 = context.getTenant_('T-006');
  assert.ok(t6.leases.length >= 2);
  assert.ok(t6.activeLease !== null);
});
// =====================================================================
// INC-02 remediation: tenant status filter (All / Active / Inactive)
// =====================================================================

test('listTenants_ supports an explicit inactive-only status', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  const tenantRows = [
    { tenant_id: 'T-001', name: 'Active Tenant', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
    { tenant_id: 'T-002', name: 'Inactive Tenant', property_id: 'P1', active: 'False', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ];
  populateSheet(context, ss, 'Tenants', tenantRows);

  const inactive = context.listTenants_({ activeStatus: 'inactive' });
  assert.equal(inactive.totalCount, 1);
  assert.equal(inactive.tenants[0].tenant_id, 'T-002');
  assert.equal(inactive.activeStatus, 'inactive');
  assert.equal(inactive.hasActiveOnly, false);

  const active = context.listTenants_({ activeStatus: 'active' });
  assert.equal(active.totalCount, 1);
  assert.equal(active.tenants[0].tenant_id, 'T-001');
  assert.equal(active.activeStatus, 'active');
  assert.equal(active.hasActiveOnly, true);

  const all = context.listTenants_({ activeStatus: 'all' });
  assert.equal(all.totalCount, 2);
  assert.equal(all.activeStatus, 'all');
});

test('listTenants_ keeps legacy boolean filters working', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Active Tenant', property_id: 'P1', active: 'True', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
    { tenant_id: 'T-002', name: 'Inactive Tenant', property_id: 'P1', active: 'False', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ]);

  // activeOnly:false historically meant "no filter", not "inactive only".
  assert.equal(context.listTenants_({ activeOnly: false }).totalCount, 2);
  assert.equal(context.listTenants_({ activeOnly: true }).totalCount, 1);
  assert.equal(context.listTenants_({ inactiveOnly: true }).tenants[0].tenant_id, 'T-002');
});

test('listTenants_ returns all three inactive synthetic tenants', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Tenants', loadCsvRows('Tenants'));

  const inactive = context.listTenants_({ activeStatus: 'inactive' });
  assert.equal(inactive.totalCount, 3);
  assert.equal(inactive.allCount, 50);
  for (const tenant of inactive.tenants) {
    assert.equal(tenant.active, false, `${tenant.tenant_id} should be inactive`);
  }
});

// =====================================================================
// INC-02 remediation: audit log timestamp display
// =====================================================================

const AUDIT_SERIAL_NOV_20_NOON_ = (Date.UTC(2026, 10, 20, 12) - Date.UTC(1899, 11, 30)) / 86400000;

function auditRow(auditId, at, extra = {}) {
  return {
    audit_id: auditId,
    at: at,
    actor: 'owner@foundation.test',
    action: 'TENANT_UPDATED',
    entity_type: 'TENANT',
    entity_id: 'T-001',
    reason: 'test',
    before_redacted: '[synthetic]',
    after_redacted: '[synthetic]',
    ...extra,
  };
}

test('formatAuditTimestamp_ converts a Google Sheets date serial', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  // 46346.5 is 2026-11-20 12:00 in the spreadsheet's wall clock.
  assert.equal(context.formatAuditTimestamp_(AUDIT_SERIAL_NOV_20_NOON_), '11/20/2026, 12:00 PM');
  assert.equal(context.formatAuditTimestamp_(String(AUDIT_SERIAL_NOV_20_NOON_)), '11/20/2026, 12:00 PM');
});

test('formatAuditTimestamp_ converts ISO instants in the configured timezone', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'), { timeZone: 'America/New_York' });
  assert.equal(context.formatAuditTimestamp_('2026-11-20T17:00:00Z'), '11/20/2026, 12:00 PM');
  assert.equal(context.formatAuditTimestamp_('2026-11-20T12:00:00-05:00'), '11/20/2026, 12:00 PM');
  assert.equal(context.formatAuditTimestamp_('2026-11-20T17:00:00.000Z'), '11/20/2026, 12:00 PM');
});

test('formatAuditTimestamp_ uses a different timezone without assuming UTC', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'), { timeZone: 'America/Los_Angeles' });
  assert.equal(context.formatAuditTimestamp_('2026-11-20T17:00:00Z'), '11/20/2026, 9:00 AM');
  assert.equal(context.formatAuditTimestamp_('2026-11-20T12:00:00-05:00'), '11/20/2026, 9:00 AM');
});

test('formatAuditTimestamp_ honours APP_TIME_ZONE over the script timezone', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'), {
    timeZone: 'America/New_York',
    properties: { APP_TIME_ZONE: 'Europe/London' },
  });
  // 17:00 UTC is 5:00 PM in London in November (GMT).
  assert.equal(context.formatAuditTimestamp_('2026-11-20T17:00:00Z'), '11/20/2026, 5:00 PM');
});

test('formatAuditTimestamp_ treats a naive ISO timestamp as local wall time', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'), { timeZone: 'America/New_York' });
  assert.equal(context.formatAuditTimestamp_('2026-11-20T12:00:00'), '11/20/2026, 12:00 PM');
  assert.equal(context.formatAuditTimestamp_('2026-11-20'), '11/20/2026, 12:00 AM');
});

test('formatAuditTimestamp_ handles JavaScript Date values', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'), { timeZone: 'America/New_York' });
  assert.equal(
    context.formatAuditTimestamp_(new Date('2026-11-20T17:00:00Z')),
    '11/20/2026, 12:00 PM'
  );
});

test('formatAuditTimestamp_ never double-converts an already formatted value', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'), { timeZone: 'America/New_York' });
  assert.equal(context.formatAuditTimestamp_('11/20/2026, 12:00 PM'), '11/20/2026, 12:00 PM');
  assert.equal(context.formatAuditTimestamp_('11/20/2026'), '11/20/2026');
});

test('formatAuditTimestamp_ returns a placeholder for missing or invalid values', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  for (const value of [null, undefined, '', '   ', 'not-a-date', {}, [], NaN,
    new Date('not-a-date'), '2026-02-31T10:00:00', 0, -1, 1e9]) {
    assert.equal(context.formatAuditTimestamp_(value), '—');
  }
});

test('getAuditLog formats mixed timestamps and leaves stored rows unchanged', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss, { timeZone: 'America/New_York' });

  populateSheet(context, ss, 'AuditLog', [
    auditRow('AUD-00001', AUDIT_SERIAL_NOV_20_NOON_),
    auditRow('AUD-00002', '2026-11-20T17:00:00Z'),
    auditRow('AUD-00003', new Date('2026-11-20T17:00:00Z')),
    auditRow('AUD-00004', '11/20/2026, 12:00 PM'),
    auditRow('AUD-00005', ''),
    auditRow('AUD-00006', 'not-a-date'),
  ]);

  const sheet = ss.getSheetByName('AuditLog');
  const beforeValues = sheet.rows.map(row => row.slice());

  const entries = context.getAuditLog({});
  assert.equal(entries.length, 6);
  assert.equal(entries[0].at, '11/20/2026, 12:00 PM');
  assert.equal(entries[1].at, '11/20/2026, 12:00 PM');
  assert.equal(entries[2].at, '11/20/2026, 12:00 PM');
  assert.equal(entries[3].at, '11/20/2026, 12:00 PM');
  assert.equal(entries[4].at, '—');
  assert.equal(entries[5].at, '—');

  // Other fields and the stored serial/Date values are untouched.
  assert.equal(entries[0].action, 'TENANT_UPDATED');
  assert.equal(entries[1].reason, 'test');
  assert.deepEqual(sheet.rows, beforeValues);
  assert.equal(sheet.rows[1][1], AUDIT_SERIAL_NOV_20_NOON_);
});

test('getAuditLog keeps its limit and action filters after formatting', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'AuditLog', [
    auditRow('AUD-00001', '2026-11-20T17:00:00Z', { action: 'TENANT_CREATED' }),
    auditRow('AUD-00002', '2026-11-21T17:00:00Z', { action: 'TENANT_UPDATED' }),
    auditRow('AUD-00003', '2026-11-22T17:00:00Z', { action: 'TENANT_UPDATED' }),
  ]);

  const limited = context.getAuditLog({ limit: 2 });
  assert.deepEqual([...limited.map(e => e.audit_id)], ['AUD-00002', 'AUD-00003']);

  const filtered = context.getAuditLog({ action: 'TENANT_CREATED' });
  assert.deepEqual([...filtered.map(e => e.audit_id)], ['AUD-00001']);
  assert.equal(filtered[0].at, '11/20/2026, 12:00 PM');
});

// =====================================================================
// INC-02 remediation: B-01 Date-object regression tests
//
// These use native Date objects, which is what Google Sheets returns when a
// date-formatted cell is read. String-only mocks are what let B-01 escape.
// =====================================================================

/** A Sheets date cell reads back as local midnight in the script timezone. */
function sheetDate(year, monthIndex, day) {
  return new Date(year, monthIndex, day);
}

function leaseRowWithDates(leaseId, tenantId, startDate, endDate, extra = {}) {
  return {
    lease_id: leaseId,
    tenant_id: tenantId,
    start_date: startDate,
    end_date: endDate,
    rent_cents: '150000', tenant_rent_cents: '150000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
    renewal_status: '',
    superseded_by_lease_id: '',
    late_fee_policy_id: '',
    updated_at: '2026-11-19T18:00:00-05:00',
    ...extra,
  };
}

/**
 * Simulate Google Sheets parsing date-only strings back into Date cells after
 * a write. This is exactly what happened in the live B-01 failure.
 */
function coerceDateCellsToSheetsDates(ss, tabName, columnNames) {
  const sheet = ss.getSheetByName(tabName);
  if (!sheet) { return; }
  const headers = sheet.rows[0] || [];
  for (let r = 1; r < sheet.rows.length; r++) {
    for (const name of columnNames) {
      const c = headers.indexOf(name);
      if (c === -1) { continue; }
      const value = sheet.rows[r][c];
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) { continue; }
      const [y, m, d] = value.split('-').map(Number);
      sheet.rows[r][c] = sheetDate(y, m - 1, d);
    }
  }
}

test('B-01: listLeases_ reads and sorts Date-typed start_date/end_date cells', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True' },
  ]);
  populateSheet(context, ss, 'Leases', [
    leaseRowWithDates('L-001', 'T-001', sheetDate(2026, 0, 1), sheetDate(2027, 0, 20),
      { updated_at: new Date('2026-11-19T23:00:00Z') }),
    leaseRowWithDates('L-002', 'T-001', sheetDate(2027, 1, 1), sheetDate(2028, 0, 31)),
  ]);

  const leases = context.listLeases_({});
  assert.equal(leases.length, 2);
  // No TypeError, and every date crosses the RPC boundary as a string.
  assert.equal(leases[0].lease_id, 'L-002');
  assert.equal(leases[0].start_date, '2027-02-01');
  assert.equal(leases[0].end_date, '2028-01-31');
  assert.equal(leases[1].start_date, '2026-01-01');
  assert.equal(leases[1].end_date, '2027-01-20');
  assert.equal(leases[1].updated_at, '2026-11-19T23:00:00.000Z');
});

test('B-01: getLease_ returns date-only strings for Date-typed cells', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True' },
  ]);
  populateSheet(context, ss, 'Leases', [
    leaseRowWithDates('L-001', 'T-001', sheetDate(2026, 5, 15), sheetDate(2027, 5, 14)),
  ]);

  const lease = context.getLease_('L-001');
  assert.ok(lease);
  assert.equal(lease.start_date, '2026-06-15');
  assert.equal(lease.end_date, '2027-06-14');
  assert.equal(typeof lease.start_date, 'string');
  assert.equal(typeof lease.end_date, 'string');
});

test('B-01: listTenants_ and getTenant_ accept Date-typed lease cells', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True' },
  ]);
  populateSheet(context, ss, 'Properties', [
    { property_id: 'P1', property_label: 'Property One' },
  ]);
  populateSheet(context, ss, 'Leases', [
    leaseRowWithDates('L-001', 'T-001', sheetDate(2026, 0, 1), sheetDate(2027, 0, 20)),
  ]);

  const listed = context.listTenants_({ activeStatus: 'all' });
  assert.equal(listed.totalCount, 1);
  assert.equal(listed.tenants[0].activeLease.start_date, '2026-01-01');
  assert.equal(listed.tenants[0].activeLease.end_date, '2027-01-20');

  const detail = context.getTenant_('T-001');
  assert.ok(detail);
  assert.equal(detail.activeLease.start_date, '2026-01-01');
  assert.equal(detail.leases[0].start_date, '2026-01-01');
});

test('B-01: saveLease_ then reread survives Sheets coercing dates to Date cells', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True' },
  ]);
  populateSheet(context, ss, 'Leases', []);

  const saved = context.saveLease_({
    tenant_id: 'T-001',
    start_date: '2027-01-01',
    end_date: '2027-12-31',
    rent_cents: '200000', tenant_rent_cents: '200000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  });
  assert.equal(saved.success, true);

  // The write path must have produced text, not Date objects.
  const sheet = ss.getSheetByName('Leases');
  const headers = sheet.rows[0];
  const startCol = headers.indexOf('start_date');
  assert.equal(typeof sheet.rows[1][startCol], 'string');

  // Now simulate the sheet reinterpreting those cells as dates.
  coerceDateCellsToSheetsDates(ss, 'Leases', ['start_date', 'end_date']);

  const reread = context.listLeases_({});
  assert.equal(reread.length, 1);
  assert.equal(reread[0].start_date, '2027-01-01');
  assert.equal(reread[0].end_date, '2027-12-31');
  assert.equal(context.getLease_(saved.lease_id).start_date, '2027-01-01');
});

test('B-01: tenant CRUD still works after lease dates become Date cells', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True',
      email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', updated_at: 'now' },
  ]);
  populateSheet(context, ss, 'Leases', [
    leaseRowWithDates('L-001', 'T-001', sheetDate(2026, 0, 1), sheetDate(2027, 0, 20)),
  ]);

  const result = context.saveTenant_({
    tenant_id: 'T-001',
    name: 'Tenant One Updated',
    property_id: 'P1',
    active: 'True',
    email: 'tenant@rent-fixture.test',
    email_allowed: 'True',
    sms_consent: 'True',
    sms_opt_out: 'False',
  });
  assert.equal(result.success, true);

  const listed = context.listTenants_({ activeStatus: 'all' });
  assert.equal(listed.totalCount, 1);
  assert.equal(listed.tenants[0].name, 'Tenant One Updated');
  // The lease tab still has Date cells; reads must keep working.
  assert.equal(context.listLeases_({}).length, 1);
});

test('B-01: editing a lease with Date inputs writes canonical strings', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Tenants', [
    { tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', active: 'True' },
  ]);
  populateSheet(context, ss, 'Leases', [
    leaseRowWithDates('L-001', 'T-001', sheetDate(2026, 0, 1), sheetDate(2027, 0, 20)),
  ]);

  const result = context.saveLease_({
    lease_id: 'L-001',
    tenant_id: 'T-001',
    start_date: sheetDate(2026, 2, 1),
    end_date: sheetDate(2027, 1, 28),
    rent_cents: '175000', tenant_rent_cents: '175000', late_fee_cents: '0',
    due_day: '1',
    status: 'ACTIVE',
  });
  assert.equal(result.success, true);

  const sheet = ss.getSheetByName('Leases');
  const headers = sheet.rows[0];
  assert.equal(sheet.rows[1][headers.indexOf('start_date')], '2026-03-01');
  assert.equal(sheet.rows[1][headers.indexOf('end_date')], '2027-02-28');
  assert.equal(context.getLease_('L-001').start_date, '2026-03-01');
});

test('B-01: date-only normalization preserves the calendar date for Date, serial, and ISO inputs', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));

  assert.equal(context.normalizeDateOnlyValue_(sheetDate(2027, 0, 1)), '2027-01-01');
  assert.equal(context.normalizeDateOnlyValue_(new Date('2027-01-01T00:00:00Z')), '2027-01-01');
  assert.equal(context.normalizeDateOnlyValue_('2027-01-01'), '2027-01-01');
  assert.equal(context.normalizeDateOnlyValue_('2027-01-01T19:00:00-05:00'), '2027-01-01');
  // The Sheets serial for 2027-01-01 must keep that day, not shift by a zone.
  const serial = (Date.UTC(2027, 0, 1) - Date.UTC(1899, 11, 30)) / 86400000;
  assert.equal(context.normalizeDateOnlyValue_(serial), '2027-01-01');
  assert.equal(context.normalizeDateOnlyValue_(String(serial)), '2027-01-01');
});

test('B-01: lease sort comparator accepts Date values without throwing', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.ok(context.compareDateOnly_(sheetDate(2027, 0, 1), sheetDate(2026, 0, 1)) > 0);
  assert.ok(context.compareDateOnly_(sheetDate(2026, 0, 1), sheetDate(2027, 0, 1)) < 0);
  assert.equal(context.compareDateOnly_('2026-01-01', sheetDate(2026, 0, 1)), 0);
});

// =====================================================================
// INC-09: Property management (FR-01)
// =====================================================================

function propertyRow(overrides) {
  return Object.assign({
    property_id: 'PROP-WR-01', property_label: 'DEMO WR Property 01',
    address_1: 'FICTIONAL PROPERTY WR-01', city: 'Warner Robins', state: 'GA',
    zip: '31088', time_zone: 'America/New_York', owner_id: 'OWN-001',
    location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'old',
  }, overrides || {});
}

test('generateNextPropertyId_ derives a city code and increments', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.generateNextPropertyId_('Macon', 'GA', []), 'PROP-MAC-01');
  assert.equal(context.generateNextPropertyId_('Atlanta', 'GA', ['PROP-ATL-01', 'PROP-ATL-02']),
    'PROP-ATL-03');
  assert.equal(context.generateNextPropertyId_('', '', []), 'PROP-ZZ-01');
});

test('generateNextPropertyId_ scopes uniqueness to the derived code', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  // A Warner Robins property derives a code independent of Atlanta's counter.
  const id = context.generateNextPropertyId_('Warner Robins', 'GA', ['PROP-ATL-01']);
  assert.ok(/^PROP-[A-Z]{2,3}-\d{2}$/.test(id));
  assert.equal(id, 'PROP-WAR-01');
});

test('validatePropertyData_ requires a label and rejects a bad active flag', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.validatePropertyData_({}, []).valid, false);
  const badActive = context.validatePropertyData_({ property_label: 'X', active: 'maybe' }, []);
  assert.equal(badActive.valid, false);
  const good = context.validatePropertyData_({ property_label: 'X', active: true }, []);
  assert.equal(good.valid, true);
});

test('findDuplicateProperties_ detects the same normalized address and unit', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const existing = [propertyRow({ property_id: 'PROP-WR-01', unit: 'Apt 1' })];
  const dup = context.findDuplicateProperties_(existing, {
    address_1: 'fictional property wr-01', city: 'Warner Robins', state: 'GA',
    zip: '31088', unit: 'apt 1',
  }, null);
  assert.equal(dup.length, 1);
  assert.equal(dup[0].property_id, 'PROP-WR-01');
  // A different unit at the same street is not a duplicate.
  assert.equal(context.findDuplicateProperties_(existing, {
    address_1: 'fictional property wr-01', city: 'Warner Robins', state: 'GA',
    zip: '31088', unit: 'apt 2',
  }, null).length, 0);
});

test('saveProperty_ creates a property and audits PROPERTY_CREATED', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', []);
  populateSheet(context, ss, 'AuditLog', []);

  const result = context.saveProperty_({
    property_label: 'Demo Macon', address_1: '10 Peach St', unit: '',
    city: 'Macon', state: 'GA', zip: '31201', active: true,
  });
  assert.equal(result.success, true);
  assert.equal(result.isNew, true);
  assert.equal(result.property_id, 'PROP-MAC-01');

  const saved = context.getProperty_(result.property_id);
  assert.equal(saved.property_label, 'Demo Macon');
  assert.equal(saved.active, true);
  assert.equal(saved.city, 'Macon');

  const audit = context.getRows_('AuditLog').find(a => a.action === 'PROPERTY_CREATED');
  assert.ok(audit, 'property creation must leave an audit row');
  assert.equal(audit.entity_type, 'PROPERTY');
  assert.equal(audit.entity_id, 'PROP-MAC-01');
  assert.ok(audit.after_redacted.includes('Demo Macon'));
});

test('a legacy workbook without AuditLog reads as empty and is initialized by the first mutation', () => {
  const ss = new MockSpreadsheet('Legacy');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', []);
  assert.equal(ss.getSheetByName('AuditLog'), null, 'the fixture starts without AuditLog');

  assert.equal(context.getAuditLog({}).length, 0,
    'a missing optional tab is an empty history, not a read failure');

  const result = context.saveProperty_({
    property_label: 'Legacy Macon', address_1: '10 Peach St', unit: '',
    city: 'Macon', state: 'GA', zip: '31201', active: true,
  });
  assert.equal(result.success, true);

  assert.ok(ss.getSheetByName('AuditLog'), 'the first audited mutation creates the tab');
  const rows = context.getRows_('AuditLog');
  // INC-12 adds durable OPERATION_STARTED / OPERATION_COMMITTED control rows
  // around the business event. The business history itself stays one row.
  assert.ok(rows.some(r => r.action === 'OPERATION_STARTED'));
  assert.ok(rows.some(r => r.action === 'OPERATION_COMMITTED'));
  const business = rows.filter(r => r.entity_type !== 'OPERATION');
  assert.equal(business.length, 1);
  assert.equal(business[0].action, 'PROPERTY_CREATED');
  assert.equal(business[0].entity_id, result.property_id);
  assert.ok(business[0].audit_id);

  const persisted = context.getAuditLog({});
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].action, 'PROPERTY_CREATED');
});

test('saveProperty_ updates a property and audits PROPERTY_UPDATED', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [propertyRow()]);
  populateSheet(context, ss, 'AuditLog', []);

  const result = context.saveProperty_({
    property_id: 'PROP-WR-01', property_label: 'Renamed WR',
    address_1: 'FICTIONAL PROPERTY WR-01', city: 'Warner Robins', state: 'GA',
    zip: '31088', unit: '', active: true,
  });
  assert.equal(result.success, true);
  assert.equal(result.isNew, false);
  assert.equal(context.getProperty_('PROP-WR-01').property_label, 'Renamed WR');

  const audit = context.getRows_('AuditLog').find(a => a.action === 'PROPERTY_UPDATED');
  assert.ok(audit, 'property edit must leave an audit row');
  assert.equal(audit.entity_id, 'PROP-WR-01');
  assert.ok(audit.before_redacted.includes('DEMO WR Property 01'));
  assert.ok(audit.after_redacted.includes('Renamed WR'));
});

test('saveProperty_ unchanged edit writes nothing and preserves updated_at', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [propertyRow({ updated_at: '2026-11-01T00:00:00.000Z' })]);
  populateSheet(context, ss, 'AuditLog', []);
  const beforeAudit = context.getRows_('AuditLog').length;

  const result = context.saveProperty_({
    property_id: 'PROP-WR-01', property_label: 'DEMO WR Property 01',
    address_1: 'FICTIONAL PROPERTY WR-01', city: 'Warner Robins', state: 'GA',
    zip: '31088', unit: '', active: true,
  });
  assert.equal(result.success, true);
  assert.equal(result.unchanged, true);
  assert.equal(context.getRows_('AuditLog').length, beforeAudit);

  const row = context.getRows_('Properties').find(p => p.property_id === 'PROP-WR-01');
  assert.equal(row.updated_at, '2026-11-01T00:00:00.000Z');
});

test('deactivateProperty_ archives and audits', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [propertyRow()]);
  populateSheet(context, ss, 'Tenants', []);
  populateSheet(context, ss, 'AuditLog', []);

  const result = context.deactivateProperty_('PROP-WR-01', 'Sold');
  assert.equal(result.success, true);
  assert.equal(result.changed, true);
  assert.equal(context.getProperty_('PROP-WR-01').active, false);

  const audit = context.getRows_('AuditLog').find(a => a.action === 'PROPERTY_DEACTIVATED');
  assert.ok(audit);
  assert.equal(audit.entity_id, 'PROP-WR-01');
  assert.ok(audit.reason.includes('Sold'));
});

test('deactivateProperty_ refuses while an active tenant references it', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [propertyRow()]);
  populateSheet(context, ss, 'Tenants', [
    smsTenant({ tenant_id: 'T-001', property_id: 'PROP-WR-01', active: 'True' }),
  ]);
  populateSheet(context, ss, 'AuditLog', []);

  const result = context.deactivateProperty_('PROP-WR-01', 'test');
  assert.equal(result.success, false);
  assert.ok((result.errors || []).some(e => /active tenant/.test(e)));
  assert.equal(context.getProperty_('PROP-WR-01').active, true);
  assert.equal(context.getRows_('AuditLog').length, 0,
    'a refused mutation never appears as a successful audit event');
});

test('deactivateProperty_ is idempotent for an already-deactivated property', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [propertyRow({ active: 'False' })]);
  populateSheet(context, ss, 'Tenants', []);
  populateSheet(context, ss, 'AuditLog', []);
  const before = context.getRows_('AuditLog').length;

  const result = context.deactivateProperty_('PROP-WR-01', 'again');
  assert.equal(result.success, true);
  assert.equal(result.changed, false);
  assert.equal(context.getRows_('AuditLog').length, before);
});

test('listProperties_ returns full fields with active and updated_at_display', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [
    propertyRow({ unit: 'Apt 1' }),
    propertyRow({ property_id: 'PROP-WR-02', property_label: 'Inactive', active: 'False' }),
  ]);

  const props = context.listProperties_();
  assert.equal(props.length, 2);
  const active = props.find(p => p.property_id === 'PROP-WR-01');
  assert.equal(active.unit, 'Apt 1');
  assert.equal(active.active, true);
  assert.ok('updated_at_display' in active);
  const inactive = props.find(p => p.property_id === 'PROP-WR-02');
  assert.equal(inactive.active, false);
});

test('migratePropertiesTab_ backfills unit/active/updated_at on a legacy sheet', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const legacyCols = ['property_id', 'property_label', 'address_1', 'city', 'state', 'zip',
    'time_zone', 'owner_id', 'location_is_fictional'];
  const sheet = ss.insertSheet('Properties');
  sheet.setValuesAt(1, 1, [legacyCols]);
  sheet.setValuesAt(2, 1, [[
    'PROP-WR-01', 'Legacy', '1 Main St', 'Warner Robins', 'GA', '31088',
    'America/New_York', 'OWN-001', 'True',
  ]]);

  const result = context.migratePropertiesTab_();
  assert.equal(result.migrated, true);
  assert.deepEqual([...result.addedColumns].sort(), ['active', 'unit', 'updated_at']);

  const headers = ss.getSheetByName('Properties').rows[0];
  assert.ok(headers.indexOf('unit') !== -1);
  assert.ok(headers.indexOf('active') !== -1);
  assert.ok(headers.indexOf('updated_at') !== -1);

  const props = context.listProperties_();
  assert.equal(props.length, 1);
  assert.equal(props[0].active, true, 'legacy property defaults to active');
  assert.equal(props[0].unit, '');
});

test('migratePropertiesTab_ rebuilds a reordered legacy header without misaligning data', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const canonical = ['property_id', 'property_label', 'address_1', 'city', 'state', 'zip',
    'time_zone', 'owner_id', 'location_is_fictional', 'unit', 'active', 'updated_at'];
  // Legacy 9 columns, deliberately out of canonical order.
  const legacyCols = ['property_id', 'city', 'property_label', 'zip', 'state',
    'address_1', 'owner_id', 'time_zone', 'location_is_fictional'];
  const sheet = ss.insertSheet('Properties');
  sheet.setValuesAt(1, 1, [legacyCols]);
  sheet.setValuesAt(2, 1, [['PROP-WR-01', 'Warner Robins', 'Legacy', '31088', 'GA',
    '1 Main St', 'OWN-001', 'America/New_York', 'True']]);

  const result = context.migratePropertiesTab_();
  assert.equal(result.migrated, true);
  assert.deepEqual([...result.addedColumns].sort(), ['active', 'unit', 'updated_at']);

  assert.deepEqual(ss.getSheetByName('Properties').rows[0], canonical);

  const props = context.listProperties_();
  assert.equal(props.length, 1);
  assert.equal(props[0].address_1, '1 Main St');
  assert.equal(props[0].city, 'Warner Robins');
  assert.equal(props[0].property_label, 'Legacy');
  assert.equal(props[0].active, true);
  assert.equal(props[0].unit, '');
});

test('migratePropertiesTab_ rebuilds an out-of-order 12-column header', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const canonical = ['property_id', 'property_label', 'address_1', 'city', 'state', 'zip',
    'time_zone', 'owner_id', 'location_is_fictional', 'unit', 'active', 'updated_at'];
  // All 12 columns present, but in a different order.
  const reordered = ['property_id', 'unit', 'city', 'address_1', 'updated_at', 'property_label',
    'zip', 'active', 'state', 'owner_id', 'time_zone', 'location_is_fictional'];
  const sheet = ss.insertSheet('Properties');
  sheet.setValuesAt(1, 1, [reordered]);
  sheet.setValuesAt(2, 1, [['PROP-WR-01', 'Apt 2', 'Warner Robins', '2 Oak St',
    '2026-11-01T00:00:00.000Z', 'Legacy', '31088', 'True', 'GA', 'OWN-001',
    'America/New_York', 'False']]);

  const result = context.migratePropertiesTab_();
  assert.equal(result.migrated, true);
  assert.equal(result.addedColumns.length, 0);

  assert.deepEqual(ss.getSheetByName('Properties').rows[0], canonical);

  const props = context.listProperties_();
  assert.equal(props.length, 1);
  assert.equal(props[0].address_1, '2 Oak St');
  assert.equal(props[0].city, 'Warner Robins');
  assert.equal(props[0].unit, 'Apt 2');
  assert.equal(props[0].active, true);
});

test('migratePropertiesTab_ is idempotent and preserves records across reruns', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const legacyCols = ['property_id', 'property_label', 'address_1', 'city', 'state', 'zip',
    'time_zone', 'owner_id', 'location_is_fictional'];
  const sheet = ss.insertSheet('Properties');
  sheet.setValuesAt(1, 1, [legacyCols]);
  sheet.setValuesAt(2, 1, [['PROP-WR-01', 'Legacy', '1 Main St', 'Warner Robins', 'GA', '31088',
    'America/New_York', 'OWN-001', 'True']]);

  const first = context.migratePropertiesTab_();
  assert.equal(first.migrated, true);
  const afterFirst = context.getRows_('Properties');

  const second = context.migratePropertiesTab_();
  assert.equal(second.migrated, false, 'a canonical header needs no second migration');
  assert.equal(second.addedColumns.length, 0);

  const afterSecond = context.getRows_('Properties');
  assert.deepEqual(afterSecond, afterFirst, 'records are unchanged by a rerun');
  assert.equal(afterSecond.length, 1);
  assert.equal(afterSecond[0].property_label, 'Legacy');
});

test('migratePropertiesTab_ fails closed on an unknown Properties column', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const headerWithNotes = ['property_id', 'property_label', 'address_1', 'city', 'state', 'zip',
    'time_zone', 'owner_id', 'location_is_fictional', 'notes'];
  const sheet = ss.insertSheet('Properties');
  sheet.setValuesAt(1, 1, [headerWithNotes]);
  sheet.setValuesAt(2, 1, [['PROP-WR-01', 'Legacy', '1 Main St', 'Warner Robins', 'GA', '31088',
    'America/New_York', 'OWN-001', 'True', 'hand-written note']]);
  const headerBefore = sheet.rows[0].slice();
  const dataBefore = sheet.rows[1].slice();

  assert.throws(() => context.migratePropertiesTab_(), /unexpected column/);
  // Fail-closed must happen before any write: header and records are untouched.
  assert.deepEqual(sheet.rows[0], headerBefore);
  assert.deepEqual(sheet.rows[1], dataBefore);
});

test('property service refuses a non-owner caller', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss, {
    activeEmail: 'intruder@example.test',
    effectiveEmail: 'intruder@example.test',
  });
  assert.throws(() => context.saveProperty_({ property_label: 'X' }), /Access denied/);
  assert.throws(() => context.deactivateProperty_('PROP-WR-01', 'test'), /Access denied/);
});

// =====================================================================
// INC-09: FR-04 independent Last Updated
// =====================================================================

test('FR-04: saveTenant_ unchanged edit preserves updated_at and writes no audit', () => {
  const tenant = smsTenant({ tenant_id: 'T-001', updated_at: '2026-11-01T00:00:00.000Z' });
  const { context } = setupSmsContext([tenant]);
  const beforeAudit = context.getRows_('AuditLog').length;

  const result = context.saveTenant_(Object.assign({}, tenant));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, true);
  assert.equal(context.getRows_('AuditLog').length, beforeAudit);

  const row = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  assert.equal(row.updated_at, '2026-11-01T00:00:00.000Z');
});

test('FR-04: saveTenant_ changed edit bumps updated_at and audits', () => {
  const { context } = setupSmsContext([smsTenant({ tenant_id: 'T-001', updated_at: 'old' })]);

  const result = context.saveTenant_(Object.assign({}, smsTenant({
    tenant_id: 'T-001', name: 'Tenant One Renamed', updated_at: 'old',
  })));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, false);
  const row = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  assert.notEqual(row.updated_at, 'old', 'a real change must bump the timestamp');
});

test('FR-04: saveLease_ unchanged edit preserves updated_at and writes no audit', () => {
  const lease = smsLease({ lease_id: 'L-001', updated_at: '2026-11-01T00:00:00.000Z' });
  const { context } = setupSmsContext([smsTenant()], [lease]);
  const beforeAudit = context.getRows_('AuditLog').length;

  const result = context.saveLease_(Object.assign({}, lease));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, true);
  assert.equal(context.getRows_('AuditLog').length, beforeAudit);

  const row = context.getRows_('Leases').find(l => l.lease_id === 'L-001');
  assert.equal(row.updated_at, '2026-11-01T00:00:00.000Z');
});

test('FR-04: saveLease_ changed edit bumps updated_at and audits', () => {
  const { context } = setupSmsContext([smsTenant()], [
    smsLease({ lease_id: 'L-001', updated_at: 'old' }),
  ]);

  const result = context.saveLease_(Object.assign({}, smsLease({
    lease_id: 'L-001', rent_cents: '160000', tenant_rent_cents: '160000', late_fee_cents: '0', updated_at: 'old',
  })));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, false);
  const row = context.getRows_('Leases').find(l => l.lease_id === 'L-001');
  assert.notEqual(row.updated_at, 'old', 'a real change must bump the timestamp');
});

// =====================================================================
// INC-10 FR-03: Tenant Rent / Total Rent through the tenant workflow
// =====================================================================

function tenantSavePayload(overrides) {
  return Object.assign({
    tenant_id: 'T-001', name: 'Tenant One', property_id: 'P1', unit: 'Unit-1',
    email: 'tenant@rent-fixture.test', phone_e164: '+14785550101',
    city: '', state: '', zip: '', active: 'True', email_allowed: 'True',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED',
  }, overrides || {});
}

function wideLease(overrides) {
  return smsLease(Object.assign({
    start_date: '2020-01-01', end_date: '2099-12-31',
  }, overrides || {}));
}

test('the Tenants tab stores no rent columns; the lease is authoritative', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const cols = context.TAB_SCHEMAS_.Tenants.columns;
  assert.equal(cols.includes('rent_cents'), false, 'no Total Rent on the Tenant record');
  assert.equal(cols.includes('tenant_rent_cents'), false, 'no Tenant Rent on the Tenant record');
});

test('saveTenant_ writes rent to the applicable lease and leaves the tenant timestamp alone', () => {
  const { context } = setupSmsContext(
    [smsTenant({ updated_at: 'tenant-old' })],
    [wideLease({ lease_id: 'L-001', updated_at: 'lease-old' })]
  );
  const auditBefore = context.getRows_('AuditLog').length;

  const result = context.saveTenant_(tenantSavePayload({
    rent_cents: '180000', tenant_rent_cents: '45000',
  }));
  assert.equal(result.success, true, (result.errors || []).join('; '));
  assert.equal(result.rent_updated, true);

  const lease = context.getRows_('Leases').find(l => l.lease_id === 'L-001');
  assert.equal(lease.rent_cents, '180000', 'Total Rent is written to the lease');
  assert.equal(lease.tenant_rent_cents, '45000', 'Tenant Rent is written to the lease');
  assert.notEqual(lease.updated_at, 'lease-old', 'rent-only change updates the lease timestamp');

  const tenant = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  assert.equal(tenant.updated_at, 'tenant-old', 'rent-only change does not bump the tenant timestamp');

  const audit = context.getRows_('AuditLog').filter(e => e.entity_type !== 'OPERATION');
  assert.equal(audit.length, auditBefore + 1, 'exactly one modification entry');
  assert.equal(audit[audit.length - 1].action, 'LEASE_UPDATED');
  assert.ok(/Tenant Rent/.test(audit[audit.length - 1].reason), audit[audit.length - 1].reason);
  assert.equal(audit.some(e => e.action === 'TENANT_UPDATED'), false,
    'a rent-only change writes no tenant audit entry');
});

test('saveTenant_ tenant-only change updates the tenant and leaves the lease untouched', () => {
  const { context } = setupSmsContext(
    [smsTenant({ updated_at: 'tenant-old' })],
    [wideLease({ lease_id: 'L-001', updated_at: 'lease-old', rent_cents: '150000' })]
  );

  // The real tenant form submits the prefilled (equal) rent alongside a
  // tenant-only edit; that must not touch the lease or bump its timestamp.
  const result = context.saveTenant_(tenantSavePayload({
    name: 'Tenant One Renamed', rent_cents: '150000', tenant_rent_cents: '150000',
  }));
  assert.equal(result.success, true);
  assert.equal(result.rent_updated, false);

  const tenant = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  assert.equal(tenant.name, 'Tenant One Renamed');
  assert.notEqual(tenant.updated_at, 'tenant-old', 'a tenant change bumps the tenant timestamp');

  const lease = context.getRows_('Leases').find(l => l.lease_id === 'L-001');
  assert.equal(lease.updated_at, 'lease-old', 'a tenant-only change does not touch the lease');
});

test('saveTenant_ applies a multi-record change and audits both records', () => {
  const { context } = setupSmsContext(
    [smsTenant({ updated_at: 'tenant-old' })],
    [wideLease({ lease_id: 'L-001', updated_at: 'lease-old' })]
  );

  const result = context.saveTenant_(tenantSavePayload({
    name: 'Tenant One Renamed', rent_cents: '180000', tenant_rent_cents: '45000',
  }));
  assert.equal(result.success, true);

  const tenant = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  const lease = context.getRows_('Leases').find(l => l.lease_id === 'L-001');
  assert.equal(tenant.name, 'Tenant One Renamed');
  assert.notEqual(tenant.updated_at, 'tenant-old');
  assert.equal(lease.rent_cents, '180000');
  assert.notEqual(lease.updated_at, 'lease-old');

  const actions = context.getRows_('AuditLog').map(e => e.action);
  assert.ok(actions.includes('TENANT_UPDATED'));
  assert.ok(actions.includes('LEASE_UPDATED'));
});

test('saveTenant_ rejects invalid rent before writing any record', () => {
  const cases = [
    { rent_cents: '180000', tenant_rent_cents: '180001' }, // tenant > total
    { rent_cents: '0', tenant_rent_cents: '0' }, // total must be positive
    { rent_cents: '180000', tenant_rent_cents: '-1' }, // negative
    { rent_cents: '180000', tenant_rent_cents: '1.5' }, // fractional
  ];
  for (const rent of cases) {
    const { context } = setupSmsContext(
      [smsTenant({ updated_at: 'tenant-old' })],
      [wideLease({ lease_id: 'L-001', updated_at: 'lease-old', rent_cents: '150000', tenant_rent_cents: '150000' })]
    );
    const auditBefore = context.getRows_('AuditLog').length;

    const result = context.saveTenant_(tenantSavePayload({
      // A valid tenant rename must not be persisted when the rent is invalid.
      name: 'Should Not Persist', rent_cents: rent.rent_cents,
      tenant_rent_cents: rent.tenant_rent_cents,
    }));
    assert.equal(result.success, false, JSON.stringify(rent));
    assert.ok(result.errors.length > 0);

    const tenant = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
    assert.equal(tenant.name, 'Tenant One', 'the tenant change is not partially persisted');
    assert.equal(tenant.updated_at, 'tenant-old');
    const lease = context.getRows_('Leases').find(l => l.lease_id === 'L-001');
    assert.equal(lease.rent_cents, '150000', 'the lease is not partially written');
    assert.equal(lease.tenant_rent_cents, '150000');
    assert.equal(lease.updated_at, 'lease-old');
    assert.equal(context.getRows_('AuditLog').length, auditBefore, 'no audit entry for a refused save');
  }
});

test('saveTenant_ refuses rent entry when the tenant has no applicable lease', () => {
  const { context } = setupSmsContext(
    [smsTenant()],
    [smsLease({ lease_id: 'L-001', start_date: '2020-01-01', end_date: '2021-12-31', updated_at: 'lease-old' })]
  );
  const auditBefore = context.getRows_('AuditLog').length;

  const result = context.saveTenant_(tenantSavePayload({
    rent_cents: '180000', tenant_rent_cents: '45000',
  }));
  assert.equal(result.success, false);
  assert.match(result.errors.join(' '), /no applicable lease/i);
  assert.equal(context.getRows_('Leases')[0].updated_at, 'lease-old');
  assert.equal(context.getRows_('AuditLog').length, auditBefore);
});

test('saveTenant_ refuses rent entry when multiple applicable leases are ambiguous', () => {
  const { context } = setupSmsContext(
    [smsTenant()],
    [
      wideLease({ lease_id: 'L-001', updated_at: 'lease-old' }),
      wideLease({ lease_id: 'L-002', updated_at: 'lease-old' }),
    ]
  );
  const auditBefore = context.getRows_('AuditLog').length;

  const result = context.saveTenant_(tenantSavePayload({
    rent_cents: '180000', tenant_rent_cents: '45000',
  }));
  assert.equal(result.success, false);
  assert.match(result.errors.join(' '), /more than one applicable lease/i);
  assert.equal(context.getRows_('Leases').every(l => l.updated_at === 'lease-old'), true);
  assert.equal(context.getRows_('AuditLog').length, auditBefore);
});

test('saveTenant_ unchanged save with equal rent writes nothing', () => {
  const { context } = setupSmsContext(
    [smsTenant({ updated_at: 'tenant-old' })],
    [wideLease({ lease_id: 'L-001', updated_at: 'lease-old', rent_cents: '180000', tenant_rent_cents: '45000' })]
  );
  const auditBefore = context.getRows_('AuditLog').length;

  const result = context.saveTenant_(tenantSavePayload({
    rent_cents: '180000', tenant_rent_cents: '45000',
  }));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, true);
  assert.equal(result.rent_updated, false);
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').updated_at, 'tenant-old');
  assert.equal(context.getRows_('Leases').find(l => l.lease_id === 'L-001').updated_at, 'lease-old');
  assert.equal(context.getRows_('AuditLog').length, auditBefore);
});

test('getTenant_ exposes applicable rent for the form and flags ambiguity', () => {
  const { context } = setupSmsContext(
    [smsTenant()],
    [wideLease({ lease_id: 'L-001', rent_cents: '180000', tenant_rent_cents: '45000' })]
  );
  const tenant = context.getTenant_('T-001');
  assert.equal(tenant.applicable_lease_id, 'L-001');
  assert.equal(tenant.applicable_lease_ambiguous, false);
  assert.equal(tenant.rent_cents, 180000);
  assert.equal(tenant.tenant_rent_cents, 45000);
  assert.equal(tenant.rent_dollars, '$1800.00');
  assert.equal(tenant.tenant_rent_dollars, '$450.00');
});

// =====================================================================
// INC-09 final remediation: property ID range, activation normalization,
// deactivated-property assignment guard, and name-component preservation
// =====================================================================

test('generateNextPropertyId_ refuses when the two-digit range is exhausted', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const ids = [];
  for (let n = 1; n <= 99; n++) { ids.push('PROP-ATL-' + String(n).padStart(2, '0')); }
  assert.equal(context.generateNextPropertyId_('Atlanta', 'GA', ids.slice(0, 98)), 'PROP-ATL-99');
  assert.throws(
    () => context.generateNextPropertyId_('Atlanta', 'GA', ids),
    /PROP-ATL-01 through -99/
  );
});

test('saveProperty_ rejects creation with a clear error when IDs are exhausted', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const rows = [];
  for (let n = 1; n <= 99; n++) {
    rows.push(propertyRow({
      property_id: 'PROP-MAC-' + String(n).padStart(2, '0'),
      city: 'Macon', address_1: 'Fictional Macon ' + n,
    }));
  }
  populateSheet(context, ss, 'Properties', rows);
  populateSheet(context, ss, 'AuditLog', []);

  const result = context.saveProperty_({
    property_label: 'One Too Many', address_1: '100 Overflow St',
    city: 'Macon', state: 'GA', zip: '31201', active: true,
  });
  assert.equal(result.success, false);
  assert.ok((result.errors || []).some(e => /PROP-MAC-01 through -99/.test(e)));
  assert.equal(context.getRows_('Properties').length, 99, 'no invalid ID is persisted');
  assert.equal(context.getRows_('AuditLog').length, 0, 'a rejected creation writes no audit row');
});

test('propertyIsActive_ normalizes recognized false forms and defaults legacy rows active', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  assert.equal(context.propertyIsActive_({ active: 'True' }), true);
  assert.equal(context.propertyIsActive_({ active: 'true' }), true);
  assert.equal(context.propertyIsActive_({ active: true }), true);
  assert.equal(context.propertyIsActive_({ active: 'False' }), false);
  assert.equal(context.propertyIsActive_({ active: 'false' }), false);
  assert.equal(context.propertyIsActive_({ active: 'FALSE' }), false);
  assert.equal(context.propertyIsActive_({ active: false }), false);
  assert.equal(context.propertyIsActive_({ active: '' }), true, 'legacy empty cell defaults active');
  assert.equal(context.propertyIsActive_({}), true, 'missing column defaults active');
});

test('getTenant_ and listTenants_ agree on tenant activation normalization', () => {
  const { context } = setupSmsContext([
    smsTenant({ tenant_id: 'T-001', active: 'true' }),
    smsTenant({ tenant_id: 'T-002', active: 'TRUE' }),
  ]);

  // 'true' is in the notification engine truth set; 'TRUE' is not (fail-closed).
  assert.equal(context.getTenant_('T-001').active, true);
  assert.equal(context.getTenant_('T-002').active, false);

  const activeIds = context.listTenants_({ activeStatus: 'active' })
    .tenants.map(t => t.tenant_id);
  assert.ok(activeIds.includes('T-001'));
  assert.equal(activeIds.includes('T-002'), false,
    'list and detail must agree that "TRUE" is not active');
});

test('deactivateProperty_ blocks for a tenant whose active flag is a lowercase true', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [propertyRow()]);
  populateSheet(context, ss, 'Tenants', [
    smsTenant({ tenant_id: 'T-001', property_id: 'PROP-WR-01', active: 'true' }),
  ]);
  populateSheet(context, ss, 'AuditLog', []);

  const result = context.deactivateProperty_('PROP-WR-01', 'test');
  assert.equal(result.success, false);
  assert.ok((result.errors || []).some(e => /active tenant/.test(e)));
  assert.equal(context.getProperty_('PROP-WR-01').active, true);
  assert.equal(context.getRows_('AuditLog').length, 0,
    'a refused mutation never appears as a successful audit event');
});

function setupTenantPropertyContext(propertyActive) {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Properties', [
    propertyRow({ property_id: 'PROP-WR-01', active: propertyActive }),
    propertyRow({ property_id: 'PROP-WR-02', property_label: 'Other', address_1: '2 Other St', active: 'True' }),
  ]);
  populateSheet(context, ss, 'Tenants', [
    smsTenant({ tenant_id: 'T-001', property_id: 'PROP-WR-01' }),
  ]);
  populateSheet(context, ss, 'AuditLog', []);
  return { ss, context };
}

test('saveTenant_ refuses a new tenant on a deactivated property', () => {
  const { context } = setupTenantPropertyContext('False');
  const result = context.saveTenant_({
    name: 'New Person', property_id: 'PROP-WR-01', active: 'True',
  });
  assert.equal(result.success, false);
  assert.ok((result.errors || []).some(e => /deactivated/.test(e)));
});

test('saveTenant_ refuses reassigning an existing tenant to a deactivated property', () => {
  const { context } = setupTenantPropertyContext('False');
  const result = context.saveTenant_(smsTenant({
    tenant_id: 'T-001', property_id: 'PROP-WR-01',
  }));
  // T-001 already sits on the deactivated property, so this is not a reassignment.
  assert.equal(result.success, true);

  // Moving T-001 off PROP-WR-02 (active) onto the deactivated one must fail.
  const existing = context.saveTenant_(smsTenant({
    tenant_id: 'T-001', property_id: 'PROP-WR-02',
  }));
  assert.equal(existing.success, true);
  const blocked = context.saveTenant_(smsTenant({
    tenant_id: 'T-001', property_id: 'PROP-WR-01',
  }));
  assert.equal(blocked.success, false);
  assert.ok((blocked.errors || []).some(e => /deactivated/.test(e)));
});

test('saveTenant_ allows editing an existing tenant still on a deactivated property', () => {
  const { context } = setupTenantPropertyContext('False');
  const result = context.saveTenant_(smsTenant({
    tenant_id: 'T-001', property_id: 'PROP-WR-01', email: 'changed@rent-fixture.test',
  }));
  assert.equal(result.success, true);
  assert.equal(context.getTenant_('T-001').email, 'changed@rent-fixture.test');
});

test('FR-04: unchanged name preserves stored first/last name components', () => {
  const tenant = smsTenant({
    tenant_id: 'T-001', name: 'Mary Ann Smith',
    first_name: 'Mary Ann', last_name: 'Smith', updated_at: '2026-11-01T00:00:00.000Z',
  });
  const { context } = setupSmsContext([tenant]);
  const beforeAudit = context.getRows_('AuditLog').length;

  // The form re-splits the unchanged full name into "Mary" / "Ann Smith".
  const result = context.saveTenant_(Object.assign({}, tenant, {
    first_name: 'Mary', last_name: 'Ann Smith',
  }));
  assert.equal(result.success, true);
  assert.equal(result.unchanged, true);
  assert.equal(context.getRows_('AuditLog').length, beforeAudit);

  const row = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  assert.equal(row.first_name, 'Mary Ann');
  assert.equal(row.last_name, 'Smith');
  assert.equal(row.updated_at, '2026-11-01T00:00:00.000Z');
});

test('FR-04: changing the full name updates derived components', () => {
  const tenant = smsTenant({
    tenant_id: 'T-001', name: 'Mary Ann Smith',
    first_name: 'Mary Ann', last_name: 'Smith', updated_at: 'old',
  });
  const { context } = setupSmsContext([tenant]);

  const result = context.saveTenant_({
    tenant_id: 'T-001', name: 'Mary Ann Jones', property_id: 'P1', active: 'True',
    first_name: 'Mary Ann', last_name: 'Jones',
  });
  assert.equal(result.success, true);
  assert.equal(result.unchanged, false);
  assert.equal(context.getTenant_('T-001').last_name, 'Jones');
});
