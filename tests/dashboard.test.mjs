import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

/**
 * INC-05 dashboard tests.
 *
 * The dashboard is a read-only composition layer. These tests exercise it
 * against a controlled ledger (all three payment states, posted/proposed/waived
 * fees, prior debt, credits, holds, readiness) plus the full synthetic fixture.
 * They also assert that the RPC performs one snapshot read and no writes.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const OWNER = 'owner@foundation.test';
const TODAY = '2026-11-22';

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
    this.sheet.shared.writes++;
    for (let r = 0; r < data.length; r++) {
      const rowIndex = this.row + r - 1;
      while (this.sheet.rows.length <= rowIndex) {this.sheet.rows.push([]);}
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
    this.name = name;
    this.id = 'mock-dashboard';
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
  'src/services/OutstandingRent.gs',
  'src/services/Reconciliation.gs',
  'src/services/Dashboard.gs',
  'src/services/Operations.gs',
  'src/services/Reporting.gs',
  'src/notifications/Calendar.gs',
  'src/notifications/Settings.gs',
  'src/notifications/Templates.gs',
  'src/notifications/Idempotency.gs',
  'src/notifications/Eligibility.gs',
  'src/notifications/Dispatcher.gs',
];

function createRuntime(ss, options = {}) {
  const shared = ss.shared;
  const properties = {
    APP_ENV: 'DEV',
    ADMIN_EMAIL: options.adminEmail || OWNER,
    APP_TIME_ZONE: 'America/New_York',
    ...(options.properties || {}),
  };
  const active = options.active || OWNER;
  const effective = options.effective || OWNER;

  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {},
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
      getActiveUser: () => ({getEmail: () => active}),
      getEffectiveUser: () => ({getEmail: () => effective}),
      getScriptTimeZone: () => 'America/New_York',
    },
    Utilities: {sleep: () => {}},
    Logger: {log: () => {}},
    HtmlService: {
      createTemplateFromFile: () => ({evaluate: () => ({})}),
    },
  };

  const context = vm.createContext(sandbox);
  for (const file of SOURCE_FILES) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, {filename: file});
  }
  return {context, shared, ss};
}

function populateSheet(context, ss, tabName, rows) {
  const columns = context.getAllTabColumns_(tabName);
  const sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  sheet.rows = [columns.slice()];
  for (const row of rows || []) {
    sheet.rows.push(columns.map(column => (row[column] !== undefined ? row[column] : '')));
  }
}

function setupMinimal(overrides = {}) {
  const shared = {writes: 0};
  const ss = new MockSpreadsheet('dashboard-test', shared);
  const {context} = createRuntime(ss, overrides.runtime || {});
  for (const tabName of context.getAllTabNames_()) {
    populateSheet(context, ss, tabName, overrides[tabName] || []);
  }
  return {context, shared, ss};
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }

// ---------------------------------------------------------------------------
// Fixture rows
// ---------------------------------------------------------------------------

function tenantRow(overrides = {}) {
  return {
    tenant_id: 'T-001', name: 'Alpha Tenant', first_name: 'Alpha', last_name: 'Tenant',
    property: 'Test Property', property_id: 'PROP-TT-01', unit: 'Unit-1',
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
    end_date: '2027-01-31', rent_cents: '150000', due_day: '1', status: 'ACTIVE',
    renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: 'FP-FIX50',
    updated_at: '2026-11-19T18:00:00-05:00',
    ...overrides,
  };
}

function chargeRow(overrides = {}) {
  return {
    charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001',
    rent_period: '2026-12', category: 'RENT', amount_cents: '150000',
    due_date: '2026-12-01', policy_id: '', status: 'POSTED',
    created_at: '2026-11-01T10:00:00-05:00', created_by: 'landlord@rent-fixture.test',
    unique_key: 'L-001|2026-12|RENT', note: 'fixture charge',
    ...overrides,
  };
}

function paymentRow(overrides = {}) {
  return {
    payment_id: 'PMT-00001', tenant_id: 'T-001', received_date: '2026-12-03',
    amount_cents: '110000', reference: 'TEST-REF', status: 'RECONCILED',
    reconciled_at: '2026-12-03T12:00:00-05:00', reconciled_by: 'landlord@rent-fixture.test',
    reverses_payment_id: '', created_at: '2026-12-03T11:00:00-05:00', note: '',
    ...overrides,
  };
}

function allocationRow(overrides = {}) {
  return {
    allocation_id: 'AL-00001', payment_id: 'PMT-00001', charge_id: 'C-00001',
    amount_cents: '110000', status: 'ACTIVE', created_at: '2026-12-03T11:00:00-05:00',
    ...overrides,
  };
}

function reconciliationRow(overrides = {}) {
  return {
    rent_period: '2026-12', status: 'OPEN', ledger_revision: '12',
    marked_ready_by: '', marked_ready_at: '', invalidated_at: '', note: '',
    ...overrides,
  };
}

function holdRow(overrides = {}) {
  return {
    hold_id: 'HLD-001', tenant_id: 'T-002', rent_period_or_lease_id: '2026-12',
    reason: 'Dispute over December payment', active: 'True',
    created_at: '2026-11-12T10:00:00-05:00', cleared_at: '',
    ...overrides,
  };
}

function runRow(overrides = {}) {
  return {
    run_id: 'RUN-001', job_name: 'OVERDUE_RENT', scheduled_for: '2026-11-06',
    started_at: '2026-11-06T09:00:00-05:00', ended_at: '2026-11-06T09:04:00-05:00',
    status: 'PARTIAL_TEST', eligible_count: '3', sent_count: '1',
    held_count: '1', failed_count: '1', error_summary: 'Synthetic provider failure',
    ...overrides,
  };
}

/**
 * Controlled December ledger:
 *  - T-001: partial reconciled rent, posted fee with a credit, prior debt.
 *  - T-002: unpaid rent, unreconciled payment, proposed fee, period hold.
 *  - T-003: paid partially, reversed payment, waived fee, credit, lease hold.
 */
function controlledWorkbook() {
  return {
    Tenants: [
      tenantRow(),
      tenantRow({tenant_id: 'T-002', name: 'Beta Tenant', unit: 'Unit-2', active: 'True'}),
      tenantRow({tenant_id: 'T-003', name: 'Gamma Tenant', unit: 'Unit-3', active: 'False'}),
    ],
    Leases: [
      leaseRow(),
      leaseRow({
        lease_id: 'L-002', tenant_id: 'T-002', rent_cents: '120000',
        end_date: '2026-12-20', renewal_status: 'PENDING',
      }),
      leaseRow({
        lease_id: 'L-003', tenant_id: 'T-003', rent_cents: '100000',
        end_date: '2027-06-30', renewal_status: 'RENEWED',
      }),
    ],
    Charges: [
      chargeRow(),
      chargeRow({
        charge_id: 'C-00002', lease_id: 'L-002', tenant_id: 'T-002',
        amount_cents: '120000', unique_key: 'L-002|2026-12|RENT',
      }),
      chargeRow({
        charge_id: 'C-00003', lease_id: 'L-003', tenant_id: 'T-003',
        amount_cents: '100000', unique_key: 'L-003|2026-12|RENT',
      }),
      chargeRow({
        charge_id: 'C-00004', tenant_id: 'T-001', category: 'LATE_FEE',
        amount_cents: '5000', policy_id: 'FP-FIX50', status: 'POSTED',
        unique_key: 'L-001|2026-12|FP-FIX50|LATE_FEE', note: 'approved fee',
      }),
      chargeRow({
        charge_id: 'C-00005', lease_id: 'L-002', tenant_id: 'T-002', category: 'LATE_FEE',
        amount_cents: '7000', policy_id: 'FP-FIX75', status: 'PROPOSED',
        unique_key: 'L-002|2026-12|FP-FIX75|LATE_FEE', note: 'proposed fee',
      }),
      chargeRow({
        charge_id: 'C-00006', lease_id: 'L-003', tenant_id: 'T-003', category: 'LATE_FEE',
        amount_cents: '3000', policy_id: 'FP-FIX50', status: 'WAIVED',
        unique_key: 'L-003|2026-12|FP-FIX50|LATE_FEE', note: 'waived fee',
      }),
      chargeRow({
        charge_id: 'C-00007', tenant_id: 'T-001', rent_period: '2026-11',
        amount_cents: '150000', due_date: '2026-11-01', unique_key: 'L-001|2026-11|RENT',
        note: 'prior-period rent',
      }),
      chargeRow({
        charge_id: 'C-00008', tenant_id: 'T-001', category: 'ADJUSTMENT',
        amount_cents: '-1000', due_date: '', unique_key: 'ADJ-001',
        note: 'fee credit',
      }),
    ],
    Payments: [
      paymentRow(),
      paymentRow({
        payment_id: 'PMT-00002', tenant_id: 'T-002', received_date: '2026-12-04',
        amount_cents: '120000', reference: 'UNRECONCILED-REF', status: 'UNRECONCILED',
        reconciled_at: '', reconciled_by: '',
      }),
      paymentRow({
        payment_id: 'PMT-00003', tenant_id: 'T-003', received_date: '2026-12-05',
        amount_cents: '50000', reference: 'REVERSED-REF', status: 'REVERSED',
        reconciled_at: '', reconciled_by: '',
      }),
      paymentRow({
        payment_id: 'PMT-00004', tenant_id: 'T-003', received_date: '2026-12-06',
        amount_cents: '20000', reference: 'PARTIAL-REF', status: 'RECONCILED',
      }),
      paymentRow({
        payment_id: 'PMT-00005', tenant_id: 'T-003', received_date: '2026-12-07',
        amount_cents: '5000', reference: 'CREDIT-REF', status: 'RECONCILED',
      }),
    ],
    Allocations: [
      allocationRow(),
      allocationRow({
        allocation_id: 'AL-00002', payment_id: 'PMT-00002', charge_id: 'C-00002',
        amount_cents: '120000',
      }),
      allocationRow({
        allocation_id: 'AL-00003', payment_id: 'PMT-00003', charge_id: 'C-00003',
        amount_cents: '50000', status: 'REVERSED',
      }),
      allocationRow({
        allocation_id: 'AL-00004', payment_id: 'PMT-00004', charge_id: 'C-00003',
        amount_cents: '20000',
      }),
    ],
    Reconciliation: [reconciliationRow()],
    Holds: [
      holdRow(),
      holdRow({
        hold_id: 'HLD-002', tenant_id: 'T-003', rent_period_or_lease_id: 'L-003',
        reason: 'Lease dispute',
      }),
    ],
    RunLog: [
      runRow(),
      runRow({
        run_id: 'RUN-002', job_name: 'LEASE_RENEWAL', scheduled_for: '2026-11-20',
        started_at: '2026-11-20T09:00:00-05:00', ended_at: '2026-11-20T09:06:00-05:00',
        status: 'COMPLETED_TEST', eligible_count: '2', sent_count: '2',
        held_count: '0', failed_count: '0', error_summary: '',
      }),
    ],
  };
}

function rowById(rows, field, id) {
  return rows.find(row => row[field] === id);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('dashboard KPIs equal the ledger and keep proposed fees out of owed amounts', () => {
  const {context, shared} = setupMinimal(controlledWorkbook());
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  const outstanding = context.getOutstandingBalances_({period: '2026-12'});

  assert.equal(dashboard.success, true, JSON.stringify(dashboard.errors));
  assert.equal(dashboard.kpis.current_unpaid_rent_cents,
    outstanding.totals.current_rent_unpaid_cents);
  assert.equal(dashboard.kpis.approved_unpaid_fee_cents,
    outstanding.totals.approved_fee_cents);
  assert.equal(dashboard.kpis.prior_balance_cents, outstanding.totals.prior_balance_cents);
  assert.equal(dashboard.kpis.total_due_cents, outstanding.totals.total_due_cents);

  assert.equal(dashboard.kpis.rent_charged_cents, 370000);
  assert.equal(dashboard.kpis.reconciled_payments_applied_cents, 130000,
    'only RECONCILED allocations to the period count');
  assert.equal(dashboard.kpis.current_unpaid_rent_cents, 240000);
  assert.equal(dashboard.kpis.approved_unpaid_fee_cents, 4000,
    'the posted fee is net of its approved credit; proposed/waived fees do not count');
  assert.equal(dashboard.kpis.prior_balance_cents, 150000);
  assert.equal(dashboard.kpis.total_due_cents, 394000);
  assert.equal(dashboard.kpis.unapplied_credit_cents, 5000);
  assert.equal(dashboard.kpis.net_due_after_credit_cents, 389000);
  assert.equal(dashboard.kpis.unreconciled_payment_count, 1);
  assert.equal(dashboard.kpis.unreconciled_payment_cents, 120000);
  assert.equal(dashboard.kpis.proposed_fee_count, 1);
  assert.equal(dashboard.kpis.proposed_fee_cents, 7000);
  assert.equal(dashboard.kpis.posted_fee_count, 1);
  assert.equal(dashboard.kpis.posted_fee_cents, 5000);
  assert.equal(dashboard.kpis.waived_fee_count, 1);
  assert.equal(shared.writes, 0, 'the dashboard must not write to the workbook');
});

test('tenant rows separate current rent, prior debt, credits and unreconciled money', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  const t1 = rowById(dashboard.tenants, 'tenant_id', 'T-001');
  assert.equal(t1.current_rent_charged_cents, 150000);
  assert.equal(t1.rent_reconciled_cents, 110000);
  assert.equal(t1.current_rent_unpaid_cents, 40000);
  assert.equal(t1.approved_fee_cents, 4000);
  assert.equal(t1.prior_balance_cents, 150000);
  assert.equal(t1.total_due_cents, 194000);
  assert.equal(t1.payment_status, 'PARTIAL');
  assert.equal(t1.balance_status, 'OWING');
  assert.equal(t1.has_prior_debt, true);

  const t2 = rowById(dashboard.tenants, 'tenant_id', 'T-002');
  assert.equal(t2.current_rent_unpaid_cents, 120000);
  assert.equal(t2.rent_reconciled_cents, 0,
    'an unreconciled payment never reduces unpaid rent');
  assert.equal(t2.unreconciled_payment_cents, 120000);
  assert.equal(t2.payment_status, 'UNPAID');
  assert.equal(t2.approved_fee_cents, 0, 'the proposed fee is not owed');

  const t3 = rowById(dashboard.tenants, 'tenant_id', 'T-003');
  assert.equal(t3.rent_reconciled_cents, 20000, 'the reversed payment is excluded');
  assert.equal(t3.current_rent_unpaid_cents, 80000);
  assert.equal(t3.approved_fee_cents, 0, 'the waived fee is not owed');
  assert.equal(t3.unapplied_credit_cents, 5000);
  assert.equal(t3.net_due_after_credit_cents, 75000);
  assert.equal(t3.active, false);
});

test('payment history distinguishes reconciled, unreconciled and reversed rows', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  const statuses = plain(dashboard.payments.map(payment => payment.status));
  assert.deepEqual(statuses.sort(), ['RECONCILED', 'RECONCILED', 'REVERSED', 'UNRECONCILED']);
  assert.equal(dashboard.payment_history_total_count, 4);
  assert.ok(rowById(dashboard.payments, 'payment_id', 'PMT-00001').allocated_cents === 110000);
  assert.ok(rowById(dashboard.payments, 'payment_id', 'PMT-00005') === undefined,
    'a payment with no allocation does not touch the period');
});

test('readiness exposes blockers, holds and excluded accounts', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  assert.equal(dashboard.readiness.status, 'OPEN');
  assert.equal(dashboard.readiness.display_status, 'OPEN',
    'an OPEN period remains distinguishable even with blockers');
  assert.equal(dashboard.readiness.review_required, false);
  assert.equal(dashboard.readiness.ready, false);
  assert.equal(dashboard.readiness.revision, 12);
  const blockerTypes = plain(dashboard.readiness.blockers.map(blocker => blocker.type)).sort();
  assert.deepEqual(blockerTypes, ['ACTIVE_HOLD', 'PENDING_FEE_REVIEW', 'UNRECONCILED_PAYMENT']);
  assert.equal(dashboard.readiness.excluded_accounts.length, 2);
  assert.deepEqual(
    plain(dashboard.readiness.blockers.map(blocker => blocker.affected_tenants.map(t => t.tenant_id))),
    [['T-002'], ['T-002', 'T-003'], ['T-002']],
    'each blocker names the tenants whose money it touches'
  );
  assert.equal(dashboard.kpis.active_hold_count, 2);
  assert.equal(dashboard.kpis.readiness_status, 'OPEN');

  const exceptionTypes = dashboard.exceptions.map(item => item.type);
  assert.ok(exceptionTypes.includes('UNRECONCILED_PAYMENT'));
  assert.ok(exceptionTypes.includes('PROPOSED_FEE'));
  assert.ok(exceptionTypes.includes('ACTIVE_HOLD'));
  assert.ok(exceptionTypes.includes('MONTH_NOT_READY'));
  assert.ok(exceptionTypes.includes('LEASE_EXPIRING'));
  assert.equal(dashboard.exceptions.filter(item => item.type === 'ACTIVE_HOLD').length, 2);
  assert.equal(dashboard.exceptions.filter(item => item.type === 'MISSING_RENT_CHARGE').length, 0);
});

test('a stored READY period with no blockers keeps the green READY state', () => {
  const {context, shared} = setupMinimal({
    Tenants: [tenantRow()],
    Leases: [leaseRow()],
    Charges: [chargeRow()],
    Reconciliation: [reconciliationRow({status: 'READY', ledger_revision: '13'})],
  });
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  assert.equal(dashboard.readiness.status, 'READY');
  assert.equal(dashboard.readiness.stored_status, 'READY');
  assert.equal(dashboard.readiness.display_status, 'READY');
  assert.equal(dashboard.readiness.review_required, false);
  assert.equal(dashboard.readiness.ready, true);
  assert.equal(dashboard.readiness.effective_ready, true);
  assert.deepEqual(plain(dashboard.readiness.blockers), []);
  assert.equal(dashboard.kpis.readiness_status, 'READY');
  assert.equal(dashboard.kpis.readiness_review_required, false);
  assert.equal(shared.writes, 0);
});

test('a stored READY period with active blockers displays REVIEW REQUIRED without changing the record', () => {
  const workbook = controlledWorkbook();
  workbook.Reconciliation = [reconciliationRow({status: 'READY', ledger_revision: '12'})];
  const {context, shared, ss} = setupMinimal(workbook);
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  assert.equal(dashboard.readiness.status, 'READY', 'the stored gate is reported as-is');
  assert.equal(dashboard.readiness.stored_status, 'READY');
  assert.equal(dashboard.readiness.display_status, 'REVIEW REQUIRED');
  assert.equal(dashboard.readiness.review_required, true);
  assert.equal(dashboard.readiness.ready, false);
  assert.equal(dashboard.readiness.effective_ready, false);
  assert.equal(dashboard.kpis.readiness_status, 'REVIEW REQUIRED');
  assert.equal(dashboard.kpis.readiness_stored_status, 'READY');
  assert.equal(dashboard.kpis.readiness_review_required, true);

  const blockerTypes = plain(dashboard.readiness.blockers.map(blocker => blocker.type));
  assert.deepEqual(blockerTypes, ['UNRECONCILED_PAYMENT', 'ACTIVE_HOLD', 'PENDING_FEE_REVIEW']);
  assert.deepEqual(
    plain(dashboard.readiness.affected_tenants.map(tenant => tenant.tenant_id)),
    ['T-002', 'T-003'],
    'the readiness panel names every affected tenant once'
  );
  assert.equal(dashboard.readiness.excluded_accounts.length, 2);

  const review = dashboard.exceptions.filter(item => item.type === 'MONTH_REVIEW_REQUIRED');
  assert.equal(review.length, 1);
  assert.equal(review[0].severity, 'HIGH');
  assert.match(review[0].detail, /stored reconciliation status is READY/i);
  assert.equal(dashboard.exceptions.some(item => item.type === 'MONTH_NOT_READY'), false);

  assert.equal(shared.writes, 0, 'the dashboard must not rewrite the stored reconciliation row');
  const sheet = ss.getSheetByName('Reconciliation');
  const statusIndex = sheet.rows[0].indexOf('status');
  assert.equal(sheet.rows[1][statusIndex], 'READY', 'the stored READY row is untouched');
});

test('the November 2026 synthetic HLD-001 state is REVIEW REQUIRED', () => {
  const shared = {writes: 0};
  const ss = new MockSpreadsheet('synthetic-november', shared);
  const {context} = createRuntime(ss);
  for (const tabName of context.getAllTabNames_()) {
    populateSheet(context, ss, tabName, loadSyntheticCsv(tabName));
  }

  const dashboard = context.getDashboard_('2026-11', {today: TODAY});
  assert.equal(dashboard.success, true, JSON.stringify(dashboard.errors));
  assert.equal(dashboard.readiness.status, 'READY', 'the seeded gate row remains READY');
  assert.equal(dashboard.readiness.display_status, 'REVIEW REQUIRED');
  assert.equal(dashboard.readiness.review_required, true);
  assert.equal(dashboard.readiness.ready, false);
  assert.equal(dashboard.kpis.readiness_status, 'REVIEW REQUIRED');

  const holdBlocker = dashboard.readiness.blockers.find(blocker => blocker.type === 'ACTIVE_HOLD');
  assert.ok(holdBlocker, 'HLD-001 must block November readiness');
  assert.deepEqual(plain(holdBlocker.holdIds), ['HLD-001']);
  assert.deepEqual(
    plain(holdBlocker.affected_tenants),
    [{tenant_id: 'T-012', tenant_name: 'Jamie Trial'}]
  );
  assert.ok(dashboard.readiness.excluded_accounts.some(account =>
    account.tenant_id === 'T-012' && account.hold_id === 'HLD-001'));
  assert.equal(dashboard.kpis.active_hold_count, 1);
  assert.ok(dashboard.exceptions.some(item => item.type === 'MONTH_REVIEW_REQUIRED'));
  assert.equal(shared.writes, 0);
});

test('expiring leases use the shared three-calendar-month population', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  assert.equal(dashboard.kpis.expiring_lease_count, 2);
  assert.equal(dashboard.expiring_leases.within_window_count, 2);
  assert.equal(dashboard.primaryMetrics.expiring_leases, 2);

  // The metric card and the Needs attention list must report the same count.
  const leaseExceptions = dashboard.exceptions.filter(item => item.type === 'LEASE_EXPIRING');
  assert.equal(leaseExceptions.length, dashboard.primaryMetrics.expiring_leases,
    'the expiring-lease card and Needs attention must agree');

  assert.equal(dashboard.expiring_leases.leases[0].lease_id, 'L-002');
  assert.equal(dashboard.expiring_leases.leases[0].days_remaining, 28);
  assert.equal(dashboard.expiring_leases.leases[0].renewal_action_needed, true);
  // L-003 is renewed and is never reported as upcoming.
  assert.equal(dashboard.expiring_leases.leases.some(lease => lease.lease_id === 'L-003'), false);

  assert.equal(dashboard.latest_run.run_id, 'RUN-002');
  assert.equal(dashboard.latest_run.status, 'COMPLETED_TEST');
  assert.equal(dashboard.latest_run.scheduler_configured, false);
});

test('the expiration window follows the current business date, not the selected period', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const december = context.getDashboard_('2026-12', {today: TODAY});
  const november = context.getDashboard_('2026-11', {today: TODAY});
  assert.equal(november.primaryMetrics.expiring_leases,
    december.primaryMetrics.expiring_leases,
    'changing the rent-reporting month must not shift the upcoming lease window');
});

test('period selection scopes totals, payments and tenant status', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const november = context.getDashboard_('2026-11', {today: TODAY});
  assert.equal(november.kpis.rent_charged_cents, 150000);
  assert.equal(november.kpis.current_unpaid_rent_cents, 150000);
  assert.equal(november.kpis.prior_balance_cents, 0);
  assert.equal(november.kpis.proposed_fee_count, 0);
  assert.equal(november.payments.length, 0);

  const future = context.getDashboard_('2027-03', {today: TODAY});
  assert.equal(future.kpis.rent_charged_cents, 0);
  assert.equal(future.kpis.current_unpaid_rent_cents, 0);
  assert.equal(future.payments.length, 0);
  assert.equal(future.tenants.length, 3);
  assert.ok(future.tenants.every(row => row.payment_status === 'NO_CHARGE'));
  assert.ok(future.tenants.every(row => row.balance_status === 'OWING'),
    'no current charge does not hide prior debt');
  assert.ok(future.kpis.prior_balance_cents > 0, 'older debt remains visible');

  const invalid = context.getDashboard_('2026-13', {today: TODAY});
  assert.equal(invalid.success, false);
  assert.match(invalid.errors[0], /YYYY-MM/);
});

test('a tenant with no charge and no prior debt is NO_CHARGE, not PAID', () => {
  const {context} = setupMinimal({
    Tenants: [tenantRow()],
    Leases: [],
    Charges: [],
  });
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  assert.equal(dashboard.tenants.length, 1);
  assert.equal(dashboard.tenants[0].payment_status, 'NO_CHARGE');
  assert.equal(dashboard.tenants[0].balance_status, 'NO_CHARGE');
  assert.equal(dashboard.kpis.tenants_paid_in_full_count, 0);
});

test('a current-period opening balance follows the ledger total and raises a warning', () => {
  const workbook = controlledWorkbook();
  workbook.Charges.push(chargeRow({
    charge_id: 'C-00009', tenant_id: 'T-001', category: 'OPENING_BALANCE',
    amount_cents: '2000', due_date: '', unique_key: 'OPENING-2026-12',
    note: 'imported current-period opening balance',
  }));
  const {context} = setupMinimal(workbook);
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  const outstanding = context.getOutstandingBalances_({period: '2026-12'});
  assert.equal(dashboard.kpis.total_due_cents, outstanding.totals.total_due_cents,
    'the dashboard must not invent a total the ledger does not use');
  assert.equal(dashboard.kpis.current_opening_balance_cents, 2000);
  assert.ok(dashboard.data_quality_warnings.some(warning => /opening balance/i.test(warning)));
});

test('starting balances stay separate from current-period rent without changing total due', () => {
  const workbook = controlledWorkbook();
  workbook.Charges.push(chargeRow({
    charge_id: 'C-00010', tenant_id: 'T-001', rent_period: '2026-11',
    category: 'OPENING_BALANCE', amount_cents: '1087000', due_date: '2026-11-01',
    unique_key: 'L-001|2026-11|OPENING_BALANCE|10',
    note: 'imported starting balance',
  }));
  const {context} = setupMinimal(workbook);
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  const outstanding = context.getOutstandingBalances_({period: '2026-12'});

  assert.equal(dashboard.outstanding.starting_balance_cents, 1087000);
  assert.equal(dashboard.outstanding.starting_balance_tenant_count, 1);
  assert.equal(dashboard.outstanding.current_period_cents, 244000);
  assert.equal(dashboard.outstanding.prior_rent_fee_cents, 150000);
  assert.equal(dashboard.outstanding.current_opening_cents, 0);
  assert.equal(dashboard.outstanding.total_due_cents, dashboard.kpis.total_due_cents);
  assert.equal(dashboard.kpis.total_due_cents, outstanding.totals.total_due_cents,
    'the display split never changes the authoritative ledger total');
  assert.equal(
    dashboard.outstanding.starting_balance_cents +
      dashboard.outstanding.current_period_cents +
      dashboard.outstanding.prior_rent_fee_cents,
    dashboard.outstanding.total_known_unpaid_cents
  );
});

test('an imported starting balance remains visible when this period has no charges', () => {
  const {context} = setupMinimal({
    Tenants: [tenantRow()],
    Leases: [leaseRow()],
    Charges: [chargeRow({
      charge_id: 'C-00011', tenant_id: 'T-001', rent_period: '2026-11',
      category: 'OPENING_BALANCE', amount_cents: '1087000', due_date: '2026-11-01',
      unique_key: 'L-001|2026-11|OPENING_BALANCE|11',
      note: 'imported starting balance',
    })],
  });
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  assert.equal(dashboard.kpis.current_unpaid_rent_cents, 0);
  assert.equal(dashboard.outstanding.current_period_cents, 0);
  assert.equal(dashboard.outstanding.starting_balance_cents, 1087000);
  assert.equal(dashboard.outstanding.starting_balance_tenant_count, 1);
  assert.equal(dashboard.outstanding.total_known_unpaid_cents, 1087000);
  assert.equal(dashboard.kpis.total_due_cents, 1087000);
  assert.equal(dashboard.kpis.prior_balance_cents, 1087000);
});

test('the next reminder uses the accepted schedule and recorded evidence', () => {
  const workbook = controlledWorkbook();
  workbook.RunLog = [runRow({
    run_id: 'RUN-20261125-UPCOMING_RENT-DRY', job_name: 'UPCOMING_RENT',
    scheduled_for: '2026-11-25', status: 'DRY_RUN_COMPLETE',
  })];
  const {context} = setupMinimal(workbook);
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});

  assert.equal(dashboard.reminders.next_date, '2026-11-25');
  assert.deepEqual(plain(dashboard.reminders.notice_types), ['UPCOMING_RENT']);
  assert.equal(dashboard.reminders.days_until, 3);
  assert.equal(dashboard.reminders.within_90_days, true);
  assert.equal(dashboard.reminders.evidence_status, 'RECORDED');
  assert.equal(dashboard.reminders.recorded_run_status, 'DRY_RUN_COMPLETE');
  assert.equal(dashboard.reminders.horizon_days, 366);
});

test('the next reminder is not marked as previewed without run evidence', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  assert.equal(dashboard.reminders.next_date, '2026-11-25');
  assert.equal(dashboard.reminders.evidence_status, 'NOT_RECORDED');
  assert.equal(dashboard.reminders.recorded_run_status, '');
});

test('a lease covering the period without a rent charge raises a data exception', () => {
  const workbook = controlledWorkbook();
  workbook.Charges = workbook.Charges.filter(charge => charge.charge_id !== 'C-00002');
  const {context} = setupMinimal(workbook);
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  const missing = dashboard.exceptions.filter(item => item.type === 'MISSING_RENT_CHARGE');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].lease_id, 'L-002');
  assert.equal(missing[0].action_page, 'rent');
});

test('Date-typed lease and run cells are normalized into JSON-safe strings', () => {
  const {context} = setupMinimal(controlledWorkbook());
  const expiring = context.buildDashboardExpiringLeases_(
    [{
      lease_id: 'L-DATE', tenant_id: 'T-001', status: 'ACTIVE',
      end_date: new Date(2026, 11, 20), renewal_status: 'PENDING',
      superseded_by_lease_id: '', rent_cents: '100000',
    }],
    [tenantRow()], TODAY
  );
  assert.equal(expiring.leases[0].end_date, '2026-12-20');
  assert.equal(typeof expiring.leases[0].end_date, 'string');

  const run = context.latestRunOutcome_([{
    run_id: 'RUN-DATE', job_name: 'OVERDUE_RENT',
    scheduled_for: new Date(2026, 11, 6),
    started_at: new Date(2026, 11, 6, 9, 0, 0),
    ended_at: new Date(2026, 11, 6, 9, 5, 0),
    status: 'COMPLETED_TEST', eligible_count: '1', sent_count: '1',
    held_count: '0', failed_count: '0', error_summary: '',
  }]);
  assert.equal(typeof run.scheduled_for, 'string');
  assert.equal(typeof run.started_at, 'string');
  assert.doesNotThrow(() => JSON.stringify(run));
});

test('the full synthetic fixture round-trips and keeps a 50+ tenant dashboard', () => {
  const shared = {writes: 0};
  const ss = new MockSpreadsheet('synthetic-dashboard', shared);
  const {context} = createRuntime(ss);
  for (const tabName of context.getAllTabNames_()) {
    const csv = loadSyntheticCsv(tabName);
    populateSheet(context, ss, tabName, csv);
  }
  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  const outstanding = context.getOutstandingBalances_({period: '2026-12'});
  assert.equal(dashboard.success, true, JSON.stringify(dashboard.errors));
  assert.equal(dashboard.kpis.tenant_count, 50);
  assert.equal(dashboard.primaryMetrics.total_outstanding_rent_cents, 2577725,
    'sum of confirmed rent, excluding late fees');
  assert.equal(dashboard.primaryMetrics.late_tenants, 32);
  assert.equal(dashboard.primaryMetrics.vacant_units, 0);
  assert.equal(dashboard.primaryMetrics.expiring_leases, 6,
    'three-calendar-month window excludes the declined L-004 and adds L-005/L-011');
  assert.equal(dashboard.primaryMetrics.active_properties, 12,
    'every property record is active in the fixture (none deactivated)');
  assert.equal(dashboard.primaryMetrics.active_tenants, 47,
    'active tenants come from the existing Tenants rows');
  assert.ok(dashboard.kpis.rent_charged_cents > 0);
  assert.ok(dashboard.payments.length > 0);
  assert.equal(dashboard.kpis.current_unpaid_rent_cents,
    outstanding.totals.current_rent_unpaid_cents);
  assert.equal(dashboard.kpis.approved_unpaid_fee_cents, outstanding.totals.approved_fee_cents);
  assert.equal(dashboard.kpis.prior_balance_cents, outstanding.totals.prior_balance_cents);
  assert.equal(dashboard.kpis.total_due_cents, outstanding.totals.total_due_cents);
  assert.deepEqual(plain(dashboard.data_quality_warnings), []);
  assert.doesNotThrow(() => JSON.stringify(dashboard));
  assert.deepEqual(plain(dashboard), plain(dashboard));  assert.equal(shared.writes, 0);
});

test('dashboard primary metrics count properties and active tenants from existing rows', () => {
  const {context} = setupMinimal();
  const metrics = context.buildPrimaryMetrics_({
    Tenants: [
      tenantRow(),
      tenantRow({tenant_id: 'T-002', active: 'False'}),
      tenantRow({tenant_id: 'T-003', active: 'true'}),
    ],
    Leases: [],
    Properties: [
      {property_id: 'PROP-AA-01'},
      {property_id: 'PROP-AA-02'},
    ],
    OutstandingRent: [],
  }, '2026-12', TODAY);

  assert.equal(metrics.active_properties, 2);
  assert.equal(metrics.active_tenants, 2, 'True and lowercase true are active');
  assert.equal(metrics.late_tenants, 0);
});

test('the balance freshness message is plain language and names the month', () => {
  const {context} = setupMinimal();
  const runDate = '2026-12-15';
  const status = context.buildOutstandingRentStatus_({
    Tenants: [tenantRow(), tenantRow({tenant_id: 'T-002'})],
    OutstandingRent: [
      {
        outstanding_id: 'OST-00001', tenant_id: 'T-001', rent_period: '2026-12',
        amount_cents: '50000', as_of_date: '2026-11-30',
        updated_at: '2026-11-30T10:00:00-05:00',
      },
      {
        outstanding_id: 'OST-00002', tenant_id: 'T-002', rent_period: '2026-12',
        amount_cents: 'not-a-number', as_of_date: '2026-12-01',
        updated_at: '2026-12-01T10:00:00-05:00',
      },
    ],
  }, '2026-12', runDate);

  assert.equal(status.status, 'NEEDS_UPDATE');
  assert.equal(
    status.message,
    '2 rent balances need updating for December 2026. ' +
      'The known recorded subtotal is not confirmed as current.'
  );
  assert.equal(status.message.includes('stale'), false,
    'the landlord-facing message uses no internal status vocabulary');

  // When every recorded entry is unreadable, the recorded total is unknown.
  const invalidOnly = context.buildOutstandingRentStatus_({
    Tenants: [tenantRow(), tenantRow({tenant_id: 'T-002'})],
    OutstandingRent: [
      {
        outstanding_id: 'OST-00001', tenant_id: 'T-001', rent_period: '2026-12',
        amount_cents: 'not-a-number', as_of_date: '2026-12-01',
        updated_at: '2026-12-01T10:00:00-05:00',
      },
    ],
  }, '2026-12', runDate);
  assert.equal(invalidOnly.status, 'NEEDS_UPDATE');
  assert.equal(invalidOnly.invalid_count, 1);
  assert.equal(
    invalidOnly.message,
    '1 rent balance has an unreadable amount for December 2026. ' +
      'The recorded total is unknown until corrected.'
  );

  const none = context.buildOutstandingRentStatus_({
    Tenants: [tenantRow()], OutstandingRent: [],
  }, '2026-12', runDate);
  assert.equal(none.status, 'NO_BALANCES');
  assert.equal(none.message, 'No rent balances recorded for December 2026 yet.');
});

test('rentPeriodDisplayLabel_ formats a valid period and leaves anything else unchanged', () => {
  const {context} = setupMinimal();
  assert.equal(context.rentPeriodDisplayLabel_('2026-11'), 'November 2026');
  assert.equal(context.rentPeriodDisplayLabel_('2026-01'), 'January 2026');
  assert.equal(context.rentPeriodDisplayLabel_(''), '');
  assert.equal(context.rentPeriodDisplayLabel_('2026-13'), '2026-13');
  assert.equal(context.rentPeriodDisplayLabel_('not-a-period'), 'not-a-period');
});

test('the dashboard reads the workbook once and performs no writes', () => {
  const tenants = [];
  const leases = [];
  const charges = [];
  for (let i = 1; i <= 60; i++) {
    const id = String(i).padStart(3, '0');
    tenants.push(tenantRow({tenant_id: 'T-' + id, name: 'Tenant ' + id}));
    leases.push(leaseRow({
      lease_id: 'L-' + id, tenant_id: 'T-' + id, end_date: '2027-12-31',
    }));
    charges.push(chargeRow({
      charge_id: 'C-' + String(i).padStart(5, '0'),
      lease_id: 'L-' + id, tenant_id: 'T-' + id,
      unique_key: 'L-' + id + '|2026-12|RENT',
    }));
  }
  const {context, shared} = setupMinimal({Tenants: tenants, Leases: leases, Charges: charges});

  let reads = 0;
  const originalSnapshot = context.readLedgerSnapshot_;
  context.readLedgerSnapshot_ = function () {
    reads++;
    return originalSnapshot.apply(null, arguments);
  };

  const dashboard = context.getDashboard_('2026-12', {today: TODAY});
  assert.equal(dashboard.kpis.tenant_count, 60);
  assert.equal(dashboard.kpis.rent_charged_cents, 9000000);
  assert.equal(reads, 1, 'the dashboard must use one snapshot read');
  assert.equal(shared.writes, 0);
});

test('getDashboard is owner-only', () => {
  const shared = {writes: 0};
  const ss = new MockSpreadsheet('intruder', shared);
  const {context} = createRuntime(ss, {
    active: 'intruder@example.test', effective: 'intruder@example.test',
  });
  for (const tabName of context.getAllTabNames_()) {
    populateSheet(context, ss, tabName, []);
  }
  assert.throws(() => context.getDashboard('2026-12'), /Access denied/);
  assert.equal(shared.writes, 0);
});

// ---------------------------------------------------------------------------
// Synthetic CSV loader (independent of the other suites)
// ---------------------------------------------------------------------------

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

function loadSyntheticCsv(tabName) {
  const path = join(root, 'test-data', 'csv', tabName.replace(/ /g, '_') + '.csv');
  const lines = readFileSync(path, 'utf8').split('\n').filter(line => line.trim().length > 0);
  if (lines.length <= 1) {return [];}
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map(line => {
    const values = parseCsvLine(line);
    const row = {};
    for (let c = 0; c < headers.length && c < values.length; c++) {row[headers[c]] = values[c];}
    return row;
  });
}
