import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

/**
 * D6 regression suite: period-scoped dispute holds.
 *
 * The mock below simulates the Google Sheets behaviour that caused D6: when a
 * cell has not been forced to plain text, setValues() parses a date-like
 * string such as "2027-01" or "2027-01-15" into a real Date and getValues()
 * then returns that Date. Only a range formatted '@' keeps text.
 *
 * Every other test double in the repository stores strings verbatim, which is
 * exactly why the original D6 defect escaped the local suite.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const OWNER = 'owner@foundation.test';

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The value Sheets stores for a date-like string in an unformatted cell. */
function sheetsCoerce(value) {
  if (typeof value !== 'string') {return value;}
  const period = PERIOD_PATTERN.exec(value.trim());
  if (period) {
    return new Date(parseInt(period[1], 10), parseInt(period[2], 10) - 1, 1);
  }
  const dateOnly = DATE_ONLY_PATTERN.exec(value.trim());
  if (dateOnly) {
    return new Date(
      parseInt(dateOnly[1], 10), parseInt(dateOnly[2], 10) - 1, parseInt(dateOnly[3], 10)
    );
  }
  return value;
}

class MockSheet {
  constructor(name, shared) {
    this.name = name;
    this.rows = [];
    this.formats = [];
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
    for (let r = 0; r < data.length; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.rows.length <= rowIndex) {this.sheet.rows.push([]);}
      for (let c = 0; c < data[r].length; c++) {
        const colIndex = this.col + c - 1;
        const format = cellFormat_(this.sheet, rowIndex, colIndex);
        this.sheet.rows[rowIndex][colIndex] = format === '@' ? data[r][c] : sheetsCoerce(data[r][c]);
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
  setNumberFormat(format) {
    for (let r = 0; r < this.numRows; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.formats.length <= rowIndex) {this.sheet.formats.push([]);}
      for (let c = 0; c < this.numCols; c++) {
        this.sheet.formats[rowIndex][this.col + c - 1] = format;
      }
    }
  }
}

function cellFormat_(sheet, rowIndex, colIndex) {
  const row = sheet.formats[rowIndex];
  if (!row) {return 'General';}
  return row[colIndex] === undefined ? 'General' : row[colIndex];
}

class MockSpreadsheet {
  constructor(name, shared) {
    this.name = name;
    this.id = 'mock-holds';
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
  'src/services/Reconciliation.gs',
  'src/services/Operations.gs',
  'src/services/Reporting.gs',
];

function createRuntime(ss) {
  const shared = {lockHeld: false};
  ss.shared = shared;
  const properties = {APP_ENV: 'DEV', ADMIN_EMAIL: OWNER};

  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (shared.lockHeld) {return false;}
          shared.lockHeld = true;
          return true;
        },
        releaseLock: () => {shared.lockHeld = false;},
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      create: name => new MockSpreadsheet(name, shared),
      openById: () => ss,
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({...properties}),
        getProperty: key => (properties[key] !== undefined ? properties[key] : null),
      }),
    },
    Session: {
      getActiveUser: () => ({getEmail: () => OWNER}),
      getEffectiveUser: () => ({getEmail: () => OWNER}),
      getScriptTimeZone: () => 'America/New_York',
    },
    Utilities: {sleep: () => {}},
    Logger: {log: () => {}},
    HtmlService: {createTemplateFromFile: () => ({evaluate: () => ({})})},
  };

  const context = vm.createContext(sandbox);
  for (const file of SOURCE_FILES) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, {filename: file});
  }
  return {context, ss, shared};
}

function populateSheet(context, ss, tabName, rows) {
  const cols = context.getAllTabColumns_(tabName);
  const sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  sheet.rows = [cols.slice()];
  if (rows && rows.length > 0) {
    sheet.rows = sheet.rows.concat(rows.map(row => cols.map(col => (row[col] !== undefined ? row[col] : ''))));
  }
  return sheet;
}

function tenantRow(overrides = {}) {
  return {
    tenant_id: 'T-001', name: 'Tenant One', first_name: 'Tenant', last_name: 'One',
    property: 'TEST PROPERTY', property_id: 'PROP-T-01', unit: 'Unit-1',
    email: 'one@rent-fixture.test', phone_e164: '+14785550101',
    city: 'Warner Robins', state: 'GA', zip: '31088', active: 'True',
    email_allowed: 'True', sms_consent: 'True', sms_opt_out: 'False',
    preferred_channel: 'BOTH', updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function leaseRow(overrides = {}) {
  return {
    lease_id: 'L-001', tenant_id: 'T-001', start_date: '2027-01-01', end_date: '2027-12-31',
    rent_cents: '150000', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING',
    superseded_by_lease_id: '', late_fee_policy_id: 'FP-FIX150',
    updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function chargeRow(overrides = {}) {
  return {
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2027-01',
    category: 'RENT', amount_cents: '150000', due_date: '2027-01-01', policy_id: '',
    status: 'POSTED', created_at: '2026-12-01T10:00:00-05:00', created_by: OWNER,
    unique_key: 'L-001|2027-01|RENT', note: '',
    ...overrides,
  };
}

function holdRow(overrides = {}) {
  return {
    hold_id: 'HLD-001', tenant_id: 'T-001', rent_period_or_lease_id: '2027-01',
    reason: 'Disputed charge', active: 'True', created_at: '2027-01-02T10:00:00-05:00',
    cleared_at: '', ...overrides,
  };
}

function setupHolds(options = {}) {
  const ss = new MockSpreadsheet('Holds Test');
  const runtime = createRuntime(ss);
  const {context} = runtime;
  populateSheet(context, ss, 'Tenants', options.tenants || [tenantRow()]);
  populateSheet(context, ss, 'Leases', options.leases || [leaseRow()]);
  populateSheet(context, ss, 'Charges', options.charges || [chargeRow()]);
  populateSheet(context, ss, 'Payments', options.payments || []);
  populateSheet(context, ss, 'Allocations', options.allocations || []);
  populateSheet(context, ss, 'FeePolicies', []);
  populateSheet(context, ss, 'Reconciliation', options.reconciliation || []);
  populateSheet(context, ss, 'Holds', options.holds || []);
  populateSheet(context, ss, 'AuditLog', []);
  return runtime;
}

/** Recursively collect every Date instance in a value. */
function findDates(value, path = '$', found = []) {
  if (value instanceof Date) {
    found.push(path);
    return found;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => findDates(item, `${path}[${index}]`, found));
    return found;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {findDates(value[key], `${path}.${key}`, found);}
  }
  return found;
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }

function assertJsonSafe(value, label) {
  assert.deepEqual(findDates(value), [], `${label} must not contain Date instances`);
  assert.deepEqual(plain(value), JSON.parse(JSON.stringify(value)),
    `${label} must survive a JSON round-trip`);
}

// =====================================================================
// D6 reproduction: the original failure
// =====================================================================

test('D6: a period-scoped hold survives Sheets date coercion and blocks READY', () => {
  const {context} = setupHolds();
  const placed = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: '2027-01', reason: 'Bank dispute',
  });
  assert.equal(placed.success, true, JSON.stringify(placed.errors));

  // Reproduce the storage shape first: the appended scope cell must be kept
  // as text by the Holds schema, not parsed into a Date.
  const sheet = context.getSheetByName_('Holds');
  const scopeIndex = context.getAllTabColumns_('Holds').indexOf('rent_period_or_lease_id');
  const storedScope = sheet.rows[1][scopeIndex];
  assert.equal(typeof storedScope, 'string',
    'the hold scope cell must be stored as text under simulated Sheets coercion');
  assert.equal(storedScope, '2027-01');

  const holds = context.listHolds_({tenantId: 'T-001'});
  assert.equal(holds.holds[0].rent_period_or_lease_id, '2027-01');
  assert.equal(holds.holds[0].scope_kind, 'PERIOD');

  const status = context.getReconciliationStatus_('2027-01');
  assert.equal(status.ready, false);
  assert.ok(status.blockers.some(b => b.type === 'ACTIVE_HOLD'),
    'an active period-scoped hold must raise an ACTIVE_HOLD blocker');
  assert.ok(status.excludedAccounts.some(a => a.tenant_id === 'T-001' && a.hold_id === placed.hold_id),
    'the hold tenant must be excluded from the period');

  const marked = context.markPeriodReady_('2027-01');
  assert.equal(marked.success, false);
  assert.ok(marked.blockers.some(b => b.type === 'ACTIVE_HOLD'));
});

test('D6: listHolds returns only JSON-serializable, canonical values', () => {
  const {context} = setupHolds();
  context.placeHold_({tenant_id: 'T-001', rent_period_or_lease_id: '2027-01', reason: 'Dispute'});
  const result = context.listHolds_({period: '2027-01'});
  assert.equal(result.totalCount, 1);
  assertJsonSafe(result, 'listHolds result');
  assert.equal(result.holds[0].rent_period_or_lease_id, '2027-01');
});

// =====================================================================
// Scope isolation
// =====================================================================

test('a period-scoped hold does not block an unrelated accounting period', () => {
  const {context} = setupHolds();
  context.placeHold_({tenant_id: 'T-001', rent_period_or_lease_id: '2027-01', reason: 'January dispute'});

  const other = context.getReconciliationStatus_('2027-02');
  assert.equal(other.ready, true);
  assert.equal(other.blockers.length, 0);
  assert.equal(other.excludedAccounts.length, 0);
  assert.equal(context.markPeriodReady_('2027-02').success, true);
});

test('a period-scoped hold excludes only its own tenant', () => {
  const {context} = setupHolds({
    tenants: [
      tenantRow({tenant_id: 'T-001', name: 'Tenant One'}),
      tenantRow({tenant_id: 'T-002', name: 'Tenant Two', unit: 'Unit-2', email: 'two@rent-fixture.test'}),
    ],
    leases: [
      leaseRow({lease_id: 'L-001', tenant_id: 'T-001'}),
      leaseRow({lease_id: 'L-002', tenant_id: 'T-002', start_date: '2027-01-01', end_date: '2027-12-31'}),
    ],
  });
  const placed = context.placeHold_({
    tenant_id: 'T-002', rent_period_or_lease_id: '2027-01', reason: 'Only tenant two',
  });
  assert.equal(placed.success, true);

  const status = context.getReconciliationStatus_('2027-01');
  assert.equal(status.excludedAccounts.length, 1);
  assert.equal(status.excludedAccounts[0].tenant_id, 'T-002');
  assert.equal(status.excludedAccounts[0].hold_id, placed.hold_id);
  assert.equal(status.excludedAccounts.some(a => a.tenant_id === 'T-001'), false);
});

test('a lease-scoped hold continues to block only the periods its lease covers', () => {
  const {context} = setupHolds();
  const placed = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: 'L-001', reason: 'Lease dispute',
  });
  assert.equal(placed.success, true);

  const covered = context.getReconciliationStatus_('2027-01');
  assert.equal(covered.ready, false);
  assert.ok(covered.blockers.some(b => b.type === 'ACTIVE_HOLD'));

  // L-001 ends 2027-12-31, so 2028-01 is unrelated.
  const afterLease = context.getReconciliationStatus_('2028-01');
  assert.equal(afterLease.ready, true);
  assert.equal(afterLease.excludedAccounts.length, 0);

  const listed = context.listHolds_({period: '2027-01'});
  assert.equal(listed.holds[0].scope_kind, 'LEASE');
});

test('period-scoped and lease-scoped holds both apply to the same period', () => {
  const {context} = setupHolds();
  const periodHold = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: '2027-01', reason: 'Period dispute',
  });
  const leaseHold = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: 'L-001', reason: 'Lease dispute',
  });
  assert.equal(periodHold.success, true);
  assert.equal(leaseHold.success, true);

  const listed = context.listHolds_({period: '2027-01'});
  assert.equal(listed.totalCount, 2);
  const kinds = listed.holds.map(h => h.scope_kind).sort();
  assert.deepEqual(plain(kinds), ['LEASE', 'PERIOD']);

  // 2027-02 is covered by the lease hold but not by the January hold; a
  // period after the lease ends matches nothing.
  assert.equal(context.listHolds_({period: '2027-02'}).totalCount, 1);
  assert.equal(context.listHolds_({period: '2028-01'}).totalCount, 0);

  const status = context.getReconciliationStatus_('2027-01');
  const blocker = status.blockers.find(b => b.type === 'ACTIVE_HOLD');
  assert.ok(blocker);
  assert.deepEqual(plain(blocker.holdIds).sort(), [periodHold.hold_id, leaseHold.hold_id].sort());
});

// =====================================================================
// Release and readiness
// =====================================================================

test('an inactive period-scoped hold no longer blocks READY', () => {
  const {context} = setupHolds({
    holds: [holdRow({active: 'False', cleared_at: '2027-01-05T10:00:00-05:00'})],
  });
  const status = context.getReconciliationStatus_('2027-01');
  assert.equal(status.ready, true);
  assert.equal(status.blockers.length, 0);
});

test('clearing a period-scoped hold restores eligibility and READY', () => {
  const {context} = setupHolds();
  const placed = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: '2027-01', reason: 'Dispute',
  });
  assert.equal(context.getReconciliationStatus_('2027-01').ready, false);

  const cleared = context.clearHold_(placed.hold_id, 'Dispute resolved');
  assert.equal(cleared.success, true, JSON.stringify(cleared.errors));

  const status = context.getReconciliationStatus_('2027-01');
  assert.equal(status.ready, true);
  assert.equal(status.blockers.length, 0);

  const marked = context.markPeriodReady_('2027-01');
  assert.equal(marked.success, true, JSON.stringify(marked.errors));

  // Audit history is preserved for both transitions.
  assert.ok(context.getAuditLog({action: 'HOLD_PLACED'}).length >= 1);
  assert.ok(context.getAuditLog({action: 'HOLD_CLEARED'}).length >= 1);
});

// =====================================================================
// Legacy / ambiguous stored values
// =====================================================================

test('legacy Date-typed period scopes normalize to YYYY-MM at the storage boundary', () => {
  const {context} = setupHolds({
    holds: [holdRow({rent_period_or_lease_id: new Date(2027, 0, 1)})],
  });
  const holds = context.listHolds_({period: '2027-01'});
  assert.equal(holds.totalCount, 1);
  assert.equal(holds.holds[0].rent_period_or_lease_id, '2027-01');
  assert.equal(holds.warnings.length, 0);

  const status = context.getReconciliationStatus_('2027-01');
  assert.equal(status.ready, false);
  assert.ok(status.blockers.some(b => b.type === 'ACTIVE_HOLD'));
});

test('an ambiguous Date-typed scope is reported, not silently reinterpreted', () => {
  const {context} = setupHolds({
    holds: [holdRow({rent_period_or_lease_id: new Date(2027, 0, 15)})],
  });
  const holds = context.listHolds_({});
  assert.equal(holds.holds[0].rent_period_or_lease_id, '2027-01-15',
    'a non-canonical date must be preserved as text, not guessed into a period');
  assert.equal(holds.holds[0].scope_kind, 'INVALID');
  assert.equal(holds.warnings.length, 1);
  assert.equal(holds.warnings[0].hold_id, 'HLD-001');
  assert.match(holds.warnings[0].detail, /not a YYYY-MM period or a known lease/);

  // It cannot be matched into a period.
  const status = context.getReconciliationStatus_('2027-01');
  assert.equal(status.ready, true);
});

test('holdCoversPeriod_ accepts a raw Date scope defensively', () => {
  const {context} = setupHolds();
  assert.equal(
    context.holdCoversPeriod_({rent_period_or_lease_id: new Date(2027, 0, 1)}, '2027-01', []),
    true
  );
  assert.equal(
    context.holdCoversPeriod_({rent_period_or_lease_id: new Date(2027, 0, 15)}, '2027-01', []),
    false
  );
});

test('placing a hold with a Date scope fails explicitly instead of guessing', () => {
  const {context} = setupHolds();
  const placed = context.placeHold_({
    tenant_id: 'T-001', rent_period_or_lease_id: new Date(2027, 0, 1), reason: 'Bad client',
  });
  assert.equal(placed.success, false);
  assert.match(placed.errors[0], /text|string|YYYY-MM/i);
});

// =====================================================================
// Export serialization
// =====================================================================

test('exportAllData is JSON-serializable and keeps scopes canonical', () => {
  const {context, ss} = setupHolds();
  context.placeHold_({tenant_id: 'T-001', rent_period_or_lease_id: '2027-01', reason: 'Dispute'});
  context.placeHold_({tenant_id: 'T-001', rent_period_or_lease_id: 'L-001', reason: 'Lease'});

  // A stray Date in an untyped column must not poison the whole export.
  populateSheet(context, ss, 'Templates', [{
    template_id: 'TMPL-01', notice_type: 'UPCOMING_RENT', channel: 'EMAIL',
    subject: 'Rent reminder', body: 'Body', version: new Date(2027, 0, 1),
    approved_by: OWNER, active: 'True',
  }]);

  const exported = context.exportAllData();
  assertJsonSafe(exported, 'exportAllData');
  assert.equal(exported.Holds.length, 2);
  assert.deepEqual(
    plain(exported.Holds.map(h => h.rent_period_or_lease_id)).sort(),
    ['2027-01', 'L-001']
  );
  for (const row of exported.Holds) {
    assert.equal(typeof row.active, 'string', 'Holds.active stays the stored True/False text');
  }
});

test('the Holds schema declares identifiers and the scope column as text', () => {
  const {context} = setupHolds();
  const textColumns = context.getTextColumns_('Holds');
  for (const column of ['hold_id', 'tenant_id', 'rent_period_or_lease_id']) {
    assert.ok(textColumns.includes(column), `Holds.${column} must be a plain-text column`);
  }
  // Every text column must exist in the tab definition.
  const columns = context.getAllTabColumns_('Holds');
  for (const column of textColumns) {
    assert.ok(columns.includes(column), `Holds.textColumns references unknown column ${column}`);
  }
});
