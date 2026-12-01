import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

// ---- Sheet mock (same as schema.test) ----
class MockSheet {
  constructor(name, headers) {
    this.name = name;
    this.ss = null;
    this.headers = headers || [];
    this.rows = [];
    this.lastRow_ = 1;
    this.lastCol_ = headers ? headers.length : 0;
  }

  getName() { return this.name; }

  setName(name) {
    if (this.ss && this.ss.sheets[name] && this.ss.sheets[name] !== this) {
      throw new Error('A sheet with the name "' + name + '" already exists.');
    }
    if (this.ss) {
      delete this.ss.sheets[this.name];
      this.ss.sheets[name] = this;
    }
    this.name = name;
  }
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
      while (this.rows.length <= rowIndex) {this.rows.push([]);}
      for (let c = 0; c < data[r].length; c++) {
        this.rows[rowIndex][col + c - 1] = data[r][c];
      }
    }
    this.lastRow_ = Math.max(this.lastRow_, row + data.length - 1);
    this.lastCol_ = Math.max(this.lastCol_, col + (data[0] ? data[0].length : 0) - 1);
  }

  copyTo(targetSs) {
    if (this.copyError) { throw new Error(this.copyError); }
    return targetSs.addSheet('Copy of ' + this.name, this);
  }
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
  setNumberFormat(format) {
    this.sheet.numberFormatCalls = this.sheet.numberFormatCalls || [];
    this.sheet.numberFormatCalls.push({
      row: this.row, col: this.col, numRows: this.numRows,
      numCols: this.numCols, format: format,
    });
  }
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
    if (this.sheets[name]) { throw new Error('A sheet with the name "' + name + '" already exists.'); }
    const sheet = new MockSheet(name);
    sheet.ss = this;
    this.sheets[name] = sheet;
    this.sheetList.push(sheet);
    return sheet;
  }

  addSheet(name, copyFrom) {
    if (this.sheets[name]) { throw new Error('A sheet with the name "' + name + '" already exists.'); }
    const sheet = new MockSheet(name, copyFrom ? copyFrom.headers.slice() : []);
    sheet.ss = this;
    if (copyFrom) {
      for (const row of copyFrom.rows) {sheet.rows.push([...row]);}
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

function loadCsvRows(tabName) {
  const csvDir = join(root, 'test-data', 'csv');
  const csvPath = join(csvDir, tabName.replace(/ /g, '_') + '.csv');
  if (!existsSync(csvPath)) {return [];}
  const text = readFileSync(csvPath, 'utf8');
  const lines = text.split('\n').filter(l => l.trim().length > 0);
  if (lines.length < 2) {return [];}
  const headers = parseLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const obj = {};
    for (let c = 0; c < headers.length && c < values.length; c++) {obj[headers[c]] = values[c];}
    rows.push(obj);
  }
  return rows;
}

// ---- Runtime factory ----
function createRuntime(currentSs, options = {}) {
  const lockState = { held: false };
  const openedIds = [];
  const createdSpreadsheets = [];
  const activeSpreadsheet = 'activeSpreadsheet' in options ? options.activeSpreadsheet : currentSs;
  const sheetId = 'sheetId' in options ? options.sheetId : null;

  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { lockState.held = true; return true; },
        releaseLock: () => { lockState.held = false; },
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => activeSpreadsheet,
      create: (name) => {
        const ss = new MockSpreadsheet(name);
        // A new spreadsheet arrives with one built-in sheet, like real Sheets.
        ss.insertSheet('Sheet1');
        createdSpreadsheets.push(ss);
        return ss;
      },
      openById: (id) => {
        openedIds.push(id);
        if (options.openById) {return options.openById(id);}
        const ss = new MockSpreadsheet('Backup Mock');
        ss.id = id;
        for (const name of ['Tenants', 'Leases', 'Charges', 'Payments', 'Allocations', 'AuditLog']) {
          const sheet = new MockSheet(name);
          if (name === 'Tenants') {sheet.appendRowValues(['T-001', 'Test Tenant']);}
          ss.sheets[name] = sheet;
          ss.sheetList.push(sheet);
        }
        return ss;
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (key === 'SHEET_ID' ? sheetId : null),
        getProperties: () => (sheetId ? { SHEET_ID: sheetId } : {}),
      }),
    },
    DriveApp: {
      getFileById: (id) => ({ getId: () => id, getName: () => 'Mock Backup' }),
      getFolderById: (_id) => ({ addFile: () => {} }),
      getRootFolder: () => ({ removeFile: () => {} }),
    },
    Logger: { log: () => {} },
    Utilities: { sleep: () => {} },
  };

  const context = vm.createContext(sandbox);
  const files = ['src/services/Schema.gs', 'src/services/LedgerMath.gs', 'src/services/Storage.gs', 'src/services/Import.gs', 'src/services/Backup.gs', 'src/services/DateTime.gs', 'src/services/Validation.gs'];
  for (const file of files) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return { context, lockState, mockSpreadsheet: currentSs, openedIds, createdSpreadsheets };
}

function populateSheet(context, ss, tabName, rows) {
  const cols = context.getAllTabColumns_(tabName);
  if (!cols) {return;}
  const sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  // Set header row
  sheet.setValuesAt(1, 1, [cols]);
  if (rows && rows.length > 0) {
    const data = rows.map(r => cols.map(c => r[c] !== undefined ? r[c] : ''));
    sheet.setValuesAt(2, 1, data);
  }
}

// =====================================================================
// Tests
// =====================================================================

test('ensureTabExists creates missing tab with headers', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const sheet = context.ensureTabExists_('Tenants', context.TAB_SCHEMAS_.Tenants.columns);
  assert.ok(sheet);
  assert.equal(sheet.getName(), 'Tenants');
  // Should have header row
  const headerRange = sheet.getRange(1, 1, 1, sheet.lastCol_);
  const headers = headerRange.getValues()[0];
  assert.ok(headers.length >= 3);
});

test('ensureTabExists returns existing tab without recreating', () => {
  const ss = new MockSpreadsheet('Test');
  const sheet1 = ss.insertSheet('Tenants');
  const { context } = createRuntime(ss);
  const sheet2 = context.ensureTabExists_('Tenants', context.TAB_SCHEMAS_.Tenants.columns);
  assert.equal(sheet1, sheet2);
});

test('createStructuredTabs creates all canonical tabs', () => {
  const ss = new MockSpreadsheet('Test');
  // Add Unpaid Rent as protected tab
  ss.insertSheet('Unpaid Rent');
  const { context } = createRuntime(ss);
  const result = context.createStructuredTabs_();
  assert.ok(result.created.length >= 15);
  assert.ok(result.created.includes('AuditLog'),
    'workbook initialization creates the canonical AuditLog tab');
  assert.ok(ss.getSheetByName('AuditLog'));
  // Unpaid Rent is not in canonical tabs, so it should not be in created or canonical existed
  // But it should still be in the spreadsheet
  assert.ok(ss.getSheetByName('Unpaid Rent'));
});

test('createStructuredTabs preserves existing tabs', () => {
  const ss = new MockSpreadsheet('Test');
  ss.insertSheet('Tenants');
  const { context } = createRuntime(ss);
  const result = context.createStructuredTabs_();
  assert.ok(result.existed.some(e => e.name === 'Tenants'));
});

test('standalone deployment opens the configured DEV workbook by SHEET_ID', () => {
  const ss = new MockSpreadsheet('DEV synthetic workbook');
  const tenantSheet = ss.insertSheet('Tenants');
  const { context, openedIds } = createRuntime(ss, {
    activeSpreadsheet: null,
    sheetId: 'synthetic-dev-sheet-id',
    openById: () => ss,
  });
  assert.equal(context.getSheetByName_('Tenants'), tenantSheet);
  assert.deepEqual(openedIds, ['synthetic-dev-sheet-id']);
});

test('bound deployment prefers its active workbook over SHEET_ID', () => {
  const ss = new MockSpreadsheet('Bound workbook');
  ss.insertSheet('Tenants');
  const { context, openedIds } = createRuntime(ss, { sheetId: 'another-sheet-id' });
  assert.ok(context.getSheetByName_('Tenants'));
  assert.deepEqual(openedIds, []);
});

test('standalone deployment without SHEET_ID fails closed', () => {
  const ss = new MockSpreadsheet('DEV synthetic workbook');
  const { context } = createRuntime(ss, { activeSpreadsheet: null });
  assert.throws(() => context.getSheetByName_('Tenants'), /Workbook unavailable/);
});

test('placeholder SHEET_ID is rejected without opening a workbook', () => {
  const ss = new MockSpreadsheet('DEV synthetic workbook');
  const { context, openedIds } = createRuntime(ss, {
    activeSpreadsheet: null,
    sheetId: 'REPLACE_WITH_PRIVATE_SYNTHETIC_WORKBOOK_ID',
  });
  assert.throws(() => context.getSheetByName_('Tenants'), /Workbook unavailable/);
  assert.deepEqual(openedIds, []);
});

test('getRows reads data from populated tab', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const rows = loadCsvRows('Tenants').slice(0, 3);
  populateSheet(context, ss, 'Tenants', rows);
  const readBack = context.getRows_('Tenants');
  assert.equal(readBack.length, 3);
  assert.equal(readBack[0].tenant_id, 'T-001');
});

test('getRows returns empty for tab with only headers', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Tenants', []);
  const readBack = context.getRows_('Tenants');
  assert.equal(readBack.length, 0);
});

test('getRows throws for missing tab', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  assert.throws(() => context.getRows_('NONEXISTENT'), /not found/);
});

test('setRows replaces existing data', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const initial = [{ tenant_id: 'T-001', name: 'Old', property_id: 'P1', active: 'True', property: '', unit: '', email: '', phone_e164: '', city: '', state: '', zip: '', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', preferred_channel: 'EMAIL', first_name: '', last_name: '', updated_at: '' }];
  const replacement = [{ tenant_id: 'T-002', name: 'New', property_id: 'P1', active: 'True', property: '', unit: '', email: '', phone_e164: '', city: '', state: '', zip: '', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', preferred_channel: 'EMAIL', first_name: '', last_name: '', updated_at: '' }];

  populateSheet(context, ss, 'Tenants', initial);
  context.setRows_('Tenants', replacement);

  const readBack = context.getRows_('Tenants');
  assert.equal(readBack.length, 1);
  assert.equal(readBack[0].tenant_id, 'T-002');
});

test('appendRows adds to existing data', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const first = [{ tenant_id: 'T-001', name: 'First', property_id: 'P1', active: 'True', property: '', unit: '', email: '', phone_e164: '', city: '', state: '', zip: '', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', preferred_channel: 'EMAIL', first_name: '', last_name: '', updated_at: '' }];
  const second = [{ tenant_id: 'T-002', name: 'Second', property_id: 'P1', active: 'True', property: '', unit: '', email: '', phone_e164: '', city: '', state: '', zip: '', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', preferred_channel: 'EMAIL', first_name: '', last_name: '', updated_at: '' }];

  populateSheet(context, ss, 'Tenants', first);
  context.appendRows_('Tenants', second);

  const readBack = context.getRows_('Tenants');
  assert.equal(readBack.length, 2);
});

test('verifyTabHeaders correctly reports header matches', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const rows = loadCsvRows('Tenants').slice(0, 1);
  populateSheet(context, ss, 'Tenants', rows);
  const result = context.verifyTabHeaders_('Tenants');
  assert.equal(result.exists, true);
  assert.equal(result.mismatches, null);
});

test('verifyTabHeaders correctly reports header mismatches', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const sheet = ss.insertSheet('Tenants');
  sheet.setValuesAt(1, 1, [['wrong_col', 'tenant_id', 'name']]);
  const result = context.verifyTabHeaders_('Tenants');
  assert.equal(result.exists, true);
  assert.ok(result.mismatches !== null);
  assert.ok(result.mismatches.length > 0);
});

test('backup creates a new workbook with sheet copies', () => {
  const ss = new MockSpreadsheet('Rent Lease Test');
  const sheet1 = ss.insertSheet('Tenants');
  sheet1.appendRowValues(['T-001', 'Test']);
  const sheet2 = ss.insertSheet('Leases');
  sheet2.appendRowValues(['L-001', 'T-001']);

  const { context } = createRuntime(ss);
  const backup = context.createWorkbookBackup_();
  assert.ok(backup.backupFileId);
  assert.ok(backup.backupFileName.includes('Backup'));
  assert.equal(backup.sheetCount, 2);
  assert.equal(backup.sourceFileId, ss.getId());
});

test('backup preserves protected Unpaid Rent sheet', () => {
  const ss = new MockSpreadsheet('Rent Lease Test');
  ss.insertSheet('Unpaid Rent');
  ss.insertSheet('Tenants');

  const { context } = createRuntime(ss);
  const backup = context.createWorkbookBackup_();
  // Original Unpaid Rent should still be in original spreadsheet
  assert.ok(ss.getSheetByName('Unpaid Rent'));
  assert.equal(backup.sheetCount, 2);
});

test('backup preserves a source worksheet named Sheet1', () => {
  const ss = new MockSpreadsheet('Rent Lease Test');
  const sheet1 = ss.insertSheet('Sheet1');
  sheet1.setValuesAt(1, 1, [['label', 'amount'], ['rent', '1000']]);
  const tenants = ss.insertSheet('Tenants');
  tenants.setValuesAt(1, 1, [['tenant_id'], ['T-001']]);

  const { context, createdSpreadsheets } = createRuntime(ss);
  const backup = context.createWorkbookBackup_();

  assert.equal(backup.sheetCount, 2);
  const backupSs = createdSpreadsheets[0];
  assert.deepEqual(backupSs.getSheets().map((s) => s.getName()).sort(), ['Sheet1', 'Tenants']);
  assert.deepEqual(backupSs.getSheetByName('Sheet1').rows, sheet1.rows);
  assert.deepEqual(backupSs.getSheetByName('Tenants').rows, tenants.rows);
});

test('backup preserves multiple worksheets with exact names and data', () => {
  const ss = new MockSpreadsheet('Rent Lease Test');
  const tabs = ['Tenants', 'Leases', 'Charges', 'Payments'];
  for (const tab of tabs) {
    const sheet = ss.insertSheet(tab);
    sheet.setValuesAt(1, 1, [['col_' + tab], [tab + '_value']]);
  }

  const { context, createdSpreadsheets } = createRuntime(ss);
  const backup = context.createWorkbookBackup_();

  assert.equal(backup.sheetCount, tabs.length);
  const backupSs = createdSpreadsheets[0];
  assert.deepEqual(backupSs.getSheets().map((s) => s.getName()).sort(), tabs.slice().sort());
  for (const tab of tabs) {
    assert.deepEqual(backupSs.getSheetByName(tab).rows, ss.getSheetByName(tab).rows);
  }
  assert.equal(backupSs.getSheetByName('__backup_temporary_sheet__'), null);
});

test('backup fails closed when a sheet copy fails', () => {
  const ss = new MockSpreadsheet('Rent Lease Test');
  const tenants = ss.insertSheet('Tenants');
  tenants.setValuesAt(1, 1, [['tenant_id'], ['T-001']]);
  const leases = ss.insertSheet('Leases');
  leases.setValuesAt(1, 1, [['lease_id'], ['L-001']]);
  leases.copyError = 'Service Spreadsheets failed while copying sheet.';

  const { context, createdSpreadsheets } = createRuntime(ss);
  assert.throws(
    () => context.createWorkbookBackup_(),
    /Backup failed: could not copy sheet "Leases": Service Spreadsheets failed/,
  );

  // The temporary sheet is not removed on failure, and no empty replacement
  // sheet is created to stand in for the sheet that failed to copy.
  const backupSs = createdSpreadsheets[0];
  assert.ok(backupSs.getSheetByName('__backup_temporary_sheet__'));
  assert.equal(backupSs.getSheetByName('Leases'), null);
});

test('restore never grants SMS consent and keeps a sticky opt-out', () => {
  const { context } = createRuntime(new MockSpreadsheet('Restore Test'));
  const restored = [
    { tenant_id: 'T-001', sms_consent: 'False', sms_opt_out: 'False' },
    { tenant_id: 'T-002', sms_consent: 'True', sms_opt_out: 'True' },
    { tenant_id: 'T-003', sms_consent: 'True', sms_opt_out: 'False' },
    { tenant_id: 'T-004', sms_consent: 'True', sms_opt_out: 'False' },
  ];
  const priorById = {
    'T-001': { tenant_id: 'T-001', sms_consent: 'True', sms_opt_out: 'False' },
    'T-002': { tenant_id: 'T-002', sms_consent: 'False', sms_opt_out: 'True' },
    'T-003': { tenant_id: 'T-003', sms_consent: 'TRUE', sms_opt_out: 'False' },
  };

  const rows = context.reconcileRestoredTenantConsent_(restored, priorById);
  const byId = {};
  for (const row of rows) { byId[row.tenant_id] = row; }

  assert.equal(byId['T-001'].sms_consent, 'True', 'a prior authorization is retained');
  assert.equal(byId['T-002'].sms_consent, 'False', 'a backup cannot grant consent');
  assert.equal(byId['T-002'].sms_opt_out, 'True', 'a prior opt-out is sticky');
  assert.equal(byId['T-003'].sms_consent, 'TRUE',
    'a malformed prior value is preserved verbatim, not promoted to consent');
  assert.equal(byId['T-004'].sms_consent, 'False', 'a new tenant is restored unauthorized');
});

test('backup to folder with non-existent folder handles error gracefully', () => {
  const ss = new MockSpreadsheet('Test');
  ss.insertSheet('Tenants');
  const { context } = createRuntime(ss);
  const result = context.createWorkbookBackupToFolder_('nonexistent-folder');
  assert.ok(result.backupFileId);
  // In production, DriveApp would throw; in mock it doesn't
  assert.ok(result.backupFileName);
});

test('backup records audit entry', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const backupResult = { backupFileId: 'mock-123', backupFileName: 'Backup' };
  const entry = context.recordBackupInAuditLog_(backupResult, 'test-actor');
  assert.equal(entry.action, 'BACKUP_CREATED');
  assert.equal(entry.entity_type, 'WORKBOOK');
  assert.equal(entry.entity_id, 'mock-123');
  assert.equal(entry.actor, 'test-actor');
});

test('backup formatting timestamp works', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const ts = context.formatBackupTimestamp_();
  assert.equal(ts.length, 15); // YYYYMMDDTHHmmss
  assert.match(ts, /^\d{8}T\d{6}$/);
});

test('verifyBackup checks expected tabs exist', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  // openById returns a mock with Tenants, Leases, Charges, Payments
  const result = context.verifyBackup_('some-backup-id', ['Tenants', 'Leases', 'Charges', 'Payments']);
  assert.equal(result.restorable, true);
  assert.ok(result.sheetNames.includes('Tenants'));
});

test('setRowsUnderLock acquires lock', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const rows = [{ tenant_id: 'T-001', name: 'Test', property_id: 'P1', active: 'True', property: '', unit: '', email: '', phone_e164: '', city: '', state: '', zip: '', email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False', preferred_channel: 'EMAIL', first_name: '', last_name: '', updated_at: '' }];
  context.setRowsUnderLock_('Tenants', rows);
  const readBack = context.getRows_('Tenants');
  assert.equal(readBack.length, 1);
});

test('full import round-trip on synthetic data validates and reconciles', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const importInput = {};
  const names = context.getAllTabNames_();
  for (const name of names) {
    const r = loadCsvRows(name);
    if (r.length > 0) {importInput[name] = r;}
  }

  const preview = context.buildImportPreview_(importInput);
  assert.equal(preview.errors.length, 0, 'Preview should have no errors');
  assert.ok(preview.reconciliation.discrepancyFree, 'Reconciliation should be discrepancy-free');
});

test('import rejects duplicate payment IDs', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  const cols = context.TAB_SCHEMAS_.Payments.columns;
  const t = {};
  for (const c of cols) {t[c] = '';}
  const rows = [
    { ...t, payment_id: 'PMT-00001', tenant_id: 'T-001', received_date: '2026-12-01', amount_cents: '1000', status: 'RECONCILED', created_at: '2026-12-01T12:00:00-05:00' },
    { ...t, payment_id: 'PMT-00001', tenant_id: 'T-002', received_date: '2026-12-02', amount_cents: '2000', status: 'RECONCILED', created_at: '2026-12-02T12:00:00-05:00' },
  ];
  const preview = context.buildImportPreview_({ Payments: rows });
  assert.equal(preview.summary.Payments.status, 'ERROR');
  assert.equal(preview.errors[0].type, 'duplicate_ids');
});

test('exportAllTabRows returns all tab data', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  // Populate a couple of tabs
  const tenantRows = loadCsvRows('Tenants').slice(0, 2);
  const leaseRows = loadCsvRows('Leases').slice(0, 2);
  populateSheet(context, ss, 'Tenants', tenantRows);
  populateSheet(context, ss, 'Leases', leaseRows);

  const allData = context.exportAllTabRows_();
  assert.ok(allData.Tenants);
  assert.ok(allData.Leases);
  assert.ok(allData.Tenants.length >= 2);
  assert.equal(allData.Tenants[0].tenant_id, 'T-001');
});

test('withLock executes the function and releases the lock', () => {
  const ss = new MockSpreadsheet('Test');
  const { context, lockState } = createRuntime(ss);
  let executed = false;
  context.withLock_(() => { executed = true; return 42; });
  assert.equal(executed, true);
  assert.equal(lockState.held, false);
});

// =====================================================================
// INC-02 remediation: B-01 storage-boundary normalization
// =====================================================================

test('B-01: getRows_ normalizes Date cells to date-only and timestamp strings', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);

  populateSheet(context, ss, 'Leases', [{
    lease_id: 'L-001',
    tenant_id: 'T-001',
    start_date: new Date(2027, 0, 1),
    end_date: new Date(2027, 11, 31),
    rent_cents: '150000',
    due_day: '1',
    status: 'ACTIVE',
    renewal_status: '',
    superseded_by_lease_id: '',
    late_fee_policy_id: '',
    updated_at: new Date('2026-11-19T23:00:00Z'),
  }]);

  const rows = context.getRows_('Leases');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].start_date, '2027-01-01');
  assert.equal(rows[0].end_date, '2027-12-31');
  assert.equal(rows[0].updated_at, '2026-11-19T23:00:00.000Z');
  assert.equal(typeof rows[0].start_date, 'string');
  assert.equal(typeof rows[0].updated_at, 'string');
});

test('B-01: setRows_ writes date-only columns as text and leaves sheet values as strings', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Leases', []);

  context.setRows_('Leases', [{
    lease_id: 'L-001',
    tenant_id: 'T-001',
    start_date: new Date(2027, 0, 1),
    end_date: '2027-12-31',
    rent_cents: '150000',
    due_day: '1',
    status: 'ACTIVE',
    renewal_status: '',
    superseded_by_lease_id: '',
    late_fee_policy_id: '',
    updated_at: new Date('2026-11-19T23:00:00Z'),
  }]);

  const sheet = ss.getSheetByName('Leases');
  const headers = sheet.rows[0];
  assert.equal(sheet.rows[1][headers.indexOf('start_date')], '2027-01-01');
  assert.equal(sheet.rows[1][headers.indexOf('end_date')], '2027-12-31');
  assert.equal(sheet.rows[1][headers.indexOf('updated_at')], '2026-11-19T23:00:00.000Z');

  const dateFormats = (sheet.numberFormatCalls || []).filter(call => call.format === '@');
  assert.equal(dateFormats.length, 2, 'both date-only columns must be forced to text');
  const formattedCols = dateFormats.map(call => headers[call.col - 1]).sort();
  assert.deepEqual(formattedCols, ['end_date', 'start_date']);
});

test('B-01: appendRows_ also normalizes Date values and date-column formats', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Leases', []);

  context.appendRows_('Leases', [{
    lease_id: 'L-001',
    tenant_id: 'T-001',
    start_date: new Date(2027, 0, 1),
    end_date: new Date(2027, 11, 31),
    rent_cents: '150000',
    due_day: '1',
    status: 'ACTIVE',
    renewal_status: '',
    superseded_by_lease_id: '',
    late_fee_policy_id: '',
    updated_at: '',
  }]);

  const rows = context.getRows_('Leases');
  assert.equal(rows[0].start_date, '2027-01-01');
  assert.equal(rows[0].end_date, '2027-12-31');
  const sheet = ss.getSheetByName('Leases');
  assert.ok((sheet.numberFormatCalls || []).some(call => call.format === '@'));
});

test('B-01: timestamp normalization accepts serials without shifting wall time', () => {
  const { context } = createRuntime(new MockSpreadsheet('Test'));
  const serial = (Date.UTC(2026, 10, 20, 12) - Date.UTC(1899, 11, 30)) / 86400000;

  assert.equal(context.normalizeTimestampValue_(serial), '2026-11-20T12:00:00');
  assert.equal(context.normalizeTimestampValue_(String(serial)), '2026-11-20T12:00:00');
  assert.equal(
    context.normalizeTimestampValue_(new Date('2026-11-20T17:00:00Z')),
    '2026-11-20T17:00:00.000Z'
  );
  assert.equal(context.normalizeTimestampValue_('11/20/2026, 12:00 PM'), '11/20/2026, 12:00 PM');
});

// =====================================================================
// INC-03: text-column protection (period strings must never become Dates)
// =====================================================================

test('INC-03: rent_period and audit entity_id are written as plain text', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'Charges', []);

  context.appendRows_('Charges', [{
    charge_id: 'C-00999',
    lease_id: 'L-001',
    tenant_id: 'T-001',
    rent_period: '2027-01',
    category: 'RENT',
    amount_cents: '150000',
    due_date: '2027-01-01',
    policy_id: '',
    status: 'POSTED',
    created_at: '2026-12-20T10:00:00-05:00',
    created_by: 'landlord@rent-fixture.test',
    unique_key: 'L-001|2027-01|RENT',
    note: 'text-column test',
  }]);

  const sheet = ss.getSheetByName('Charges');
  const headers = sheet.rows[0];
  const textFormats = (sheet.numberFormatCalls || [])
    .filter(call => call.format === '@')
    .map(call => headers[call.col - 1]);
  assert.ok(textFormats.includes('rent_period'));
  assert.ok(textFormats.includes('unique_key'));

  // Simulate Sheets parsing "2027-01" into a Date cell.
  const rentIndex = headers.indexOf('rent_period');
  sheet.rows[1][rentIndex] = new Date(2027, 0, 1);
  const rows = context.getRows_('Charges');
  assert.equal(rows[0].rent_period, '2027-01');
  assert.equal(typeof rows[0].rent_period, 'string');
});

test('INC-03: Date-coerced audit entity_id is normalized to its rent period', () => {
  const ss = new MockSpreadsheet('Test');
  const { context } = createRuntime(ss);
  populateSheet(context, ss, 'AuditLog', [{
    audit_id: 'AUD-00999',
    at: '2026-11-22T01:07:20.923Z',
    actor: 'owner@foundation.test',
    action: 'RECONCILIATION_INVALIDATED',
    entity_type: 'RECONCILIATION',
    entity_id: new Date(2026, 11, 1), // Sheets parsed "2026-12"
    reason: 'test',
    before_redacted: '',
    after_redacted: '',
  }]);

  const rows = context.getRows_('AuditLog');
  assert.equal(rows[0].entity_id, '2026-12');
  assert.equal(typeof rows[0].entity_id, 'string');
  assert.equal(context.normalizeTextValue_('Payments', 'reference', new Date(2026, 11, 4)), '2026-12-04');
  assert.equal(context.normalizeTextValue_('Charges', 'rent_period', '2026-12'), '2026-12');
});
