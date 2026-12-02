import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

// ---- Load existing tests' helpers ----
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

function loadAllSyntheticData() {
  const tabs = ['Landlords', 'Properties', 'Tenants', 'Leases', 'Charges', 'Payments', 'Allocations',
    'FeePolicies', 'Reconciliation', 'Holds', 'Templates', 'SendLog', 'RunLog', 'AuditLog', 'Settings',
    'ExpectedBalances', 'ExpectedNotifications', 'ExpectedRuns'];
  const data = {};
  for (const tab of tabs) {
    const r = loadCsvRows(tab);
    if (r.length > 0) {data[tab] = r;}
  }
  return data;
}

// ---- Runtime ----
function createRuntime() {
  const currentSs = {
    id: 'mock-' + Date.now(),
    getName: () => 'Test',
    getSheets: () => [],
    getSheetByName: () => null,
    insertSheet: () => ({}),
  };

  const sandbox = {
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => currentSs,
      create: () => ({ getId: () => 'new-mock', getSheetByName: () => null, insertSheet: () => ({}) }),
    },
    DriveApp: {
      getFileById: () => ({}),
      getFolderById: () => ({ addFile: () => {} }),
      getRootFolder: () => ({ removeFile: () => {} }),
    },
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({ getProperties: () => ({ APP_ENV: 'DEV' }) }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => 'owner@foundation.test' }),
      getEffectiveUser: () => ({ getEmail: () => 'owner@foundation.test' }),
    },
  };

  const context = vm.createContext(sandbox);
  const files = ['src/services/Schema.gs', 'src/services/LedgerMath.gs', 'src/services/Import.gs'];
  for (const file of files) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return { context };
}

// =====================================================================
// Import & Reconciliation Tests
// =====================================================================

test('computePeriodBalances matches ExpectedBalances for all tenant-periods', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const expected = data.ExpectedBalances || [];

  let mismatches = 0;
  for (const exp of expected) {
    const key = exp.tenant_id + '|' + exp.rent_period;
    const b = balances[key];
    if (!b) {
      mismatches++;
      continue;
    }
    const expUnpaidRent = parseInt(exp.unpaid_rent_cents, 10) || 0;
    const expUnpaidFee = parseInt(exp.unpaid_fee_cents, 10) || 0;
    if (b.unpaid_rent_cents !== expUnpaidRent || b.unpaid_fee_cents !== expUnpaidFee) {
      mismatches++;
    }
  }

  assert.equal(mismatches, 0, 'All ' + expected.length + ' expected balances should match');
});

test('full reconciliation report on synthetic data is discrepancy-free', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const report = context.computeReconciliationReport_(data);
  assert.equal(report.discrepancyFree, true);
  assert.ok(report.matchedBalances > 0);
  assert.equal(report.activeTenantCount, 47);
  assert.equal(report.leasesTotal, 51);
  assert.equal(report.chargesTotal, 210);
  assert.ok(report.paymentsTotal >= 100);
});

test('buildImportPreview passes on complete canonical synthetic data', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const canonicalNames = context.getAllTabNames_();
  const input = {};
  for (const name of canonicalNames) {
    if (data[name]) {input[name] = data[name];}
  }

  const preview = context.buildImportPreview_(input);
  assert.equal(preview.errors.length, 0, JSON.stringify(preview.errors));
  assert.equal(preview.warnings.length, 0, JSON.stringify(preview.warnings));
  // AuditLog is now an append-only protected journal; every other canonical
  // tab is ready. Import must never erase the evidence it relies on.
  assert.equal(preview.summary.AuditLog.status, 'SKIPPED');
  assert.ok(/audit history/i.test(preview.summary.AuditLog.reason));
  assert.equal(preview.readyTabs, Object.keys(input).length - 1);
  assert.ok(preview.reconciliation.discrepancyFree);
});

test('import preview detects orphan lease references', () => {
  const { context } = createRuntime();
  const cols = context.TAB_SCHEMAS_;

  // Build properly structured tenant rows
  const tRow = {};
  for (const c of cols.Tenants.columns) {tRow[c] = '';}
  tRow.tenant_id = 'T-001'; tRow.name = 'Only Tenant'; tRow.property_id = 'P1'; tRow.active = 'True';
  tRow.email_allowed = 'True'; tRow.sms_consent = 'True'; tRow.sms_opt_out = 'False';

  const lRow1 = {};
  for (const c of cols.Leases.columns) {lRow1[c] = '';}
  lRow1.lease_id = 'L-001'; lRow1.tenant_id = 'T-001'; lRow1.start_date = '2026-01-01';
  lRow1.end_date = '2027-01-01'; lRow1.rent_cents = '100000'; lRow1.due_day = '1'; lRow1.status = 'ACTIVE';

  const lRow2 = {};
  for (const c of cols.Leases.columns) {lRow2[c] = '';}
  lRow2.lease_id = 'L-002'; lRow2.tenant_id = 'T-999'; lRow2.start_date = '2026-01-01';
  lRow2.end_date = '2027-01-01'; lRow2.rent_cents = '100000'; lRow2.due_day = '1'; lRow2.status = 'ACTIVE';

  const input = {
    Tenants: [tRow],
    Leases: [lRow1, lRow2],
  };
  const preview = context.buildImportPreview_(input);
  assert.equal(preview.summary.Tenants.status, 'READY');
  assert.equal(preview.summary.Leases.status, 'READY');
  assert.ok(preview.warnings.length > 0, 'Should have warnings about orphan refs');
  const hasOrphan = preview.warnings.some(function (w) { return w.tab === 'Leases' && w.type === 'orphan_ref'; });
  assert.equal(hasOrphan, true);
});

test('import preview detects allocation totals exceeding payment', () => {
  const { context } = createRuntime();
  const cols = context.TAB_SCHEMAS_;

  const pRow = {}; for (const c of cols.Payments.columns) {pRow[c] = '';}
  pRow.payment_id = 'PMT-00001'; pRow.tenant_id = 'T-001'; pRow.received_date = '2026-12-01';
  pRow.amount_cents = '1000'; pRow.status = 'RECONCILED'; pRow.created_at = '2026-12-01';

  const aRow = {}; for (const c of cols.Allocations.columns) {aRow[c] = '';}
  aRow.allocation_id = 'AL-00001'; aRow.payment_id = 'PMT-00001'; aRow.charge_id = 'C-00001';
  aRow.amount_cents = '1500'; aRow.status = 'ACTIVE'; aRow.created_at = '2026-12-01';

  const cRow = {}; for (const c of cols.Charges.columns) {cRow[c] = '';}
  cRow.charge_id = 'C-00001'; cRow.lease_id = 'L-001'; cRow.tenant_id = 'T-001';
  cRow.rent_period = '2026-12'; cRow.category = 'RENT'; cRow.amount_cents = '1500';
  cRow.status = 'POSTED'; cRow.created_at = '2026-12-01'; cRow.created_by = 'system';

  const tRow = {}; for (const c of cols.Tenants.columns) {tRow[c] = '';}
  tRow.tenant_id = 'T-001'; tRow.name = 'Test'; tRow.property_id = 'P1'; tRow.active = 'True';
  tRow.email_allowed = 'True'; tRow.sms_consent = 'True'; tRow.sms_opt_out = 'False';

  const lRow = {}; for (const c of cols.Leases.columns) {lRow[c] = '';}
  lRow.lease_id = 'L-001'; lRow.tenant_id = 'T-001'; lRow.start_date = '2026-01-01';
  lRow.end_date = '2027-01-01'; lRow.rent_cents = '150000'; lRow.due_day = '1'; lRow.status = 'ACTIVE';

  const input = {
    Payments: [pRow], Allocations: [aRow], Charges: [cRow],
    Tenants: [tRow], Leases: [lRow],
  };
  const preview = context.buildImportPreview_(input);
  const hasAllocError = preview.errors.some(function (e) { return e.tab === 'Allocations' && e.type === 'allocation_exceeds_payment'; });
  assert.equal(hasAllocError, true, 'Should detect allocation exceeding payment');
});

test('prior balance computation for T-002 includes October 2026 unpaid', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const prior = context.computePriorBalances_(balances, '2026-12');
  // T-002 didn't pay October (185000 unpaid) and hasn't paid December yet
  // But prior balances only aggregate periods *before* the current period
  assert.equal(prior['T-002'], 185000);
});

test('allocation totals do not exceed payments in real data', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const issues = context.validateAllocationTotals_(data.Payments, data.Allocations);
  assert.equal(issues.length, 0, 'No allocation should exceed payment amount');
});

test('charge lease refs match in real data', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const issues = context.validateChargeLeaseRefs_(data.Charges, data.Leases);
  assert.equal(issues.length, 0, 'All charge-lease refs should be valid');
});

test('payment tenant refs match in real data', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const issues = context.validatePaymentTenantRefs_(data.Payments, data.Tenants);
  assert.equal(issues.length, 0, 'All payment-tenant refs should be valid');
});

test('lease tenant refs match in real data', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const issues = context.validateLeaseTenantRefs_(data.Leases, data.Tenants);
  assert.equal(issues.length, 0, 'All lease-tenant refs should be valid');
});

test('T-001 December 2026 has correct balance snapshot', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const key = 'T-001|2026-12';
  const b = balances[key];

  assert.ok(b, 'Balance should exist for T-001|2026-12');
  assert.equal(b.unpaid_rent_cents, 40000); // $400
  assert.equal(b.unpaid_fee_cents, 5000);   // $50 fee
  assert.equal(b.total_current_cents, 45000); // $450 total

  // Check against ExpectedBalances
  const expected = data.ExpectedBalances.find(e => e.tenant_id === 'T-001' && e.rent_period === '2026-12');
  assert.ok(expected, 'Expected balance for T-001|2026-12 should exist');
  assert.equal(b.unpaid_rent_cents, parseInt(expected.unpaid_rent_cents, 10));
  assert.equal(b.unpaid_fee_cents, parseInt(expected.unpaid_fee_cents, 10));
  assert.equal(b.total_current_cents, b.unpaid_rent_cents + b.unpaid_fee_cents);
});

test('T-010 December fully paid — no unpaid rent', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const balances = context.computePeriodBalances_(data.Charges, data.Payments, data.Allocations);
  const key = 'T-010|2026-12';
  const b = balances[key];
  assert.ok(b, 'T-010|2026-12 should exist');
  // Expected: rent 150000, paid 150000 → 0 unpaid rent
  assert.equal(b.unpaid_rent_cents, 0);
  // Fee might still exist
});

test('expected notification counts match schema types', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const expectedNotifs = data.ExpectedNotifications || [];
  assert.ok(expectedNotifs.length > 0);

  // All event keys should be valid
  for (const n of expectedNotifs) {
    const key = n.event_key;
    if (key && key !== '') {
      assert.equal(context.isValidEventKey_(key), true, 'Invalid event key: ' + key);
    }
  }
});

test('full synthetic import preview reports reconciliation for all periods', () => {
  const { context } = createRuntime();
  const data = loadAllSyntheticData();
  const canonicalNames = context.getAllTabNames_();
  const input = {};
  for (const name of canonicalNames) {
    if (data[name]) {input[name] = data[name];}
  }
  // Include ExpectedBalances for reconciliation comparison
  input.ExpectedBalances = data.ExpectedBalances || [];

  const preview = context.buildImportPreview_(input);
  assert.ok(preview.reconciliation);
  assert.equal(preview.reconciliation.matchedBalances, 194);
  assert.equal(preview.reconciliation.periodCount, 194);
  assert.equal(preview.reconciliation.balanceDiscrepancies, 0);
});

test('allocation charge refs validation catches bad refs', () => {
  const { context } = createRuntime();
  const allocations = [
    { allocation_id: 'AL-001', payment_id: 'PMT-001', charge_id: 'C-OKAY', amount_cents: '1000', status: 'ACTIVE', created_at: 'now' },
    { allocation_id: 'AL-002', payment_id: 'PMT-002', charge_id: 'C-MISSING', amount_cents: '2000', status: 'ACTIVE', created_at: 'now' },
  ];
  const charges = [
    { charge_id: 'C-OKAY', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '100000', status: 'POSTED', created_at: 'now', created_by: 'system', unique_key: '', note: '' },
  ];
  const issues = context.validateAllocationChargeRefs_(allocations, charges);
  assert.equal(issues.length, 1);
  assert.ok(issues[0].includes('C-MISSING'));
});
