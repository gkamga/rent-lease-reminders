import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { root, sourceFiles } from './helpers/apps-script.mjs';

// =====================================================================
// Fake Apps Script runtime with deterministic write-failure injection
// =====================================================================

class MockSheet {
  constructor(name) {
    this.name = name;
    this.rows = [];
    this.lastRow_ = 1;
    this.lastCol_ = 0;
    this.writeCount = 0;
    this.bulkReads = 0;
    this.failAt = 0;
  }
  getName() { return this.name; }
  getLastRow() { return this.lastRow_; }
  getLastColumn() { return this.lastCol_; }
  getSpreadsheetTimeZone() { return 'America/New_York'; }
  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }
  getDataRange() { return new MockRange(this, 1, 1, Math.max(this.lastRow_, 1), Math.max(this.lastCol_, 1)); }
  clearContent() { this.rows = []; this.lastRow_ = 1; this.lastCol_ = 0; }
  appendRowValues(values) { this.setValuesAt(this.lastRow_ + 1, 1, [values]); }
  shouldFailWrite_() {
    if (Array.isArray(this.failAt)) {
      return this.failAt.indexOf(this.writeCount) !== -1;
    }
    if (this.failAt && this.writeCount === this.failAt) {
      this.failAt = 0;
      return true;
    }
    return false;
  }
  setValuesAt(row, col, data) {
    this.writeCount++;
    if (this.shouldFailWrite_()) {
      throw new Error('INJECTED_WRITE_FAILURE:' + this.name);
    }
    for (let r = 0; r < data.length; r++) {
      const rowIndex = row + r - 1;
      while (this.rows.length <= rowIndex) { this.rows.push([]); }
      for (let c = 0; c < (data[r] || []).length; c++) {
        this.rows[rowIndex][col + c - 1] = data[r][c];
      }
      this.lastRow_ = Math.max(this.lastRow_, rowIndex + 1);
      this.lastCol_ = Math.max(this.lastCol_, col + (data[r] ? data[r].length : 0) - 1);
    }
  }
  clearRangeValues(row, col, numRows, numCols) {
    this.writeCount++;
    if (this.shouldFailWrite_()) {
      throw new Error('INJECTED_WRITE_FAILURE:' + this.name);
    }
    for (let r = 0; r < numRows; r++) {
      const rowIndex = row + r - 1;
      if (!this.rows[rowIndex]) { continue; }
      for (let c = 0; c < numCols; c++) { this.rows[rowIndex][col + c - 1] = ''; }
    }
  }
  copyTo() {}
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
    if (this.numRows > 1) { this.sheet.bulkReads++; }
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowIndex = this.row + r - 1;
      const source = this.sheet.rows[rowIndex] || [];
      const line = [];
      for (let c = 0; c < this.numCols; c++) {
        const value = source[this.col + c - 1];
        line.push(value === undefined ? '' : value);
      }
      out.push(line);
    }
    return out;
  }
  setValues(data) { this.sheet.setValuesAt(this.row, this.col, data); }
  clearContent() { this.sheet.clearRangeValues(this.row, this.col, this.numRows, this.numCols); }
  setFontWeight() {}
  setNumberFormat() {}
}

class MockSpreadsheet {
  constructor(name) {
    this.name = name;
    this.id = 'mock-' + Math.random().toString(36).slice(2);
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
  getSheets() { return this.sheetList; }
  deleteSheet(sheet) {
    if (sheet && sheet.name) {
      delete this.sheets[sheet.name];
      this.sheetList = this.sheetList.filter(s => s.name !== sheet.name);
    }
  }
}

function createRuntime(ss, options = {}) {
  const lockState = { held: false };
  const properties = {
    APP_ENV: 'DEV',
    ADMIN_EMAIL: 'owner@foundation.test',
    APP_TIME_ZONE: 'America/New_York',
    ...(options.properties || {}),
  };
  const sandbox = {
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (lockState.held) { return false; }
          lockState.held = true;
          return true;
        },
        releaseLock: () => { lockState.held = false; },
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: () => ss,
      create: () => ss,
    },
    DriveApp: {
      getFileById: (id) => ({ getId: () => id, getName: () => 'Mock' }),
      getFolderById: () => ({ addFile: () => {} }),
      getRootFolder: () => ({ removeFile: () => {} }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...properties }),
        getProperty: (key) => (properties[key] !== undefined ? properties[key] : null),
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => 'owner@foundation.test' }),
      getEffectiveUser: () => ({ getEmail: () => 'owner@foundation.test' }),
      getScriptTimeZone: () => 'America/New_York',
    },
    MailApp: { sendEmail: () => {} },
    GmailApp: {},
    UrlFetchApp: { fetch: () => ({}) },
    ScriptApp: { getProjectTriggers: () => [] },
    Utilities: { sleep: () => {}, formatDate: () => '', computeDigest: () => [] },
    Logger: { log: () => {} },
    HtmlService: {},
  };
  const context = vm.createContext(sandbox);
  for (const path of sourceFiles) {
    vm.runInContext(readFileSync(`${root}${path}`, 'utf8'), context, { filename: path });
  }
  return { context, lock: lockState, ss };
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }

function populateSheet(context, ss, tabName, rows) {
  const cols = context.getAllTabColumns_(tabName);
  if (!cols) { throw new Error('Unknown tab ' + tabName); }
  const sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  sheet.setValuesAt(1, 1, [cols]);
  if (rows && rows.length) {
    sheet.setValuesAt(2, 1, rows.map(r => cols.map(c => (r[c] !== undefined ? r[c] : ''))));
  }
  sheet.writeCount = 0;
  sheet.failAt = 0;
}

function failWrite(ss, tab, ordinal) {
  const sheet = ss.getSheetByName(tab);
  if (!sheet) { throw new Error('No sheet ' + tab); }
  sheet.writeCount = 0;
  sheet.failAt = ordinal;
}

const PROPERTY = {
  property_id: 'PROP-WR-01', property_label: 'Demo WR-01', address_1: '1 Fictional Way',
  city: 'Warner Robins', state: 'GA', zip: '31088', time_zone: 'America/New_York',
  owner_id: 'OWN-001', location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'now',
};

const TENANT = {
  tenant_id: 'T-001', name: 'Tenant One', first_name: 'Tenant', last_name: 'One',
  property: 'Demo', property_id: 'PROP-WR-01', unit: 'Unit-1',
  email: 'tenant.one@rent-fixture.test', phone_e164: '+14785550101', city: '', state: '', zip: '',
  active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
  preferred_channel: 'BOTH', occupancy: 'OCCUPIED', updated_at: 'tenant-old',
};

const LEASE = {
  lease_id: 'L-001', tenant_id: 'T-001', start_date: '2026-01-01', end_date: '2027-12-31',
  rent_cents: '150000', tenant_rent_cents: '150000', due_day: '1', status: 'ACTIVE',
  renewal_status: 'PENDING', superseded_by_lease_id: '', late_fee_policy_id: '',
  late_fee_cents: '0', updated_at: 'lease-old',
};

function savePayload(overrides) {
  return Object.assign({
    tenant_id: 'T-001', name: 'Tenant One', property_id: 'PROP-WR-01', unit: 'Unit-2',
    email: 'tenant.one@rent-fixture.test', phone_e164: '+14785550101',
    city: '', state: '', zip: '', active: 'True', email_allowed: 'True',
    preferred_channel: 'BOTH', occupancy: 'OCCUPIED',
    rent_cents: '180000', tenant_rent_cents: '45000',
  }, overrides || {});
}

function setup() {
  const ss = new MockSpreadsheet('INC-12');
  const rt = createRuntime(ss);
  populateSheet(rt.context, ss, 'Properties', [PROPERTY]);
  populateSheet(rt.context, ss, 'Tenants', [TENANT]);
  populateSheet(rt.context, ss, 'Leases', [LEASE]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  return rt;
}

function businessAudit(context) {
  return context.getRows_('AuditLog').filter(r => r.entity_type !== 'OPERATION');
}

function controlAudit(context) {
  return context.getRows_('AuditLog').filter(r => r.entity_type === 'OPERATION');
}

// =====================================================================
// Ledger rendering and filtering
// =====================================================================

test('Ledger renders plain-language money changes and hides control rows', () => {
  const before = JSON.stringify({ lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '150000', tenant_rent_cents: '45000', late_fee_cents: '0', start_date: '2026-01-01', end_date: '2027-12-31', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING', superseded_by_lease_id: '' });
  const after = JSON.stringify({ lease_id: 'L-001', tenant_id: 'T-001', rent_cents: '180000', tenant_rent_cents: '50000', late_fee_cents: '0', start_date: '2026-01-01', end_date: '2027-12-31', due_day: '1', status: 'ACTIVE', renewal_status: 'PENDING', superseded_by_lease_id: '' });
  const data = {
    AuditLog: [
      { audit_id: 'AUD-00001', at: '2026-12-01T09:00:00-05:00', actor: 'owner@foundation.test', action: 'OPERATION_STARTED', entity_type: 'OPERATION', entity_id: 'OP-00001', reason: '', before_redacted: '', after_redacted: '' },
      { audit_id: 'AUD-00002', at: '2026-12-01T09:00:01-05:00', actor: 'owner@foundation.test', action: 'LEASE_UPDATED', entity_type: 'LEASE', entity_id: 'L-001', reason: 'Lease updated for tenant T-001 [op OP-00001]', before_redacted: before, after_redacted: after },
      { audit_id: 'AUD-00003', at: '2026-12-01T09:00:02-05:00', actor: 'owner@foundation.test', action: 'OPERATION_COMMITTED', entity_type: 'OPERATION', entity_id: 'OP-00001', reason: '', before_redacted: '', after_redacted: '' },
    ],
    Tenants: [TENANT],
    Properties: [PROPERTY],
    Leases: [LEASE],
  };
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const entries = plain(context.buildLedgerEntries_(data, {}));
  assert.equal(entries.length, 1, 'control rows are excluded from the business Ledger');
  const entry = entries[0];
  assert.equal(entry.operation_label, 'Lease updated');
  assert.equal(entry.tenant_id, 'T-001');
  assert.equal(entry.tenant_name, 'Tenant One');
  assert.equal(entry.operation_id, 'OP-00001');
  assert.equal(entry.description,
    'Total Rent changed from $1500.00 to $1800.00; Tenant Rent changed from $450.00 to $500.00.');
  assert.ok(!/tenant_rent_cents|rent_cents/.test(entry.description), 'no internal field names');
  assert.equal(entry.previous.some(v => v.label === 'Total Rent' && v.value === '$1500.00'), true);
  assert.equal(entry.next.some(v => v.label === 'Total Rent' && v.value === '$1800.00'), true);
});

test('Ledger preserves historical tenant name but never invents a property for lease events', () => {
  const data = {
    AuditLog: [
      { audit_id: 'AUD-00001', at: '2026-11-01T09:00:00-05:00', actor: 'owner@foundation.test', action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-001', reason: 'Tenant updated', before_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', unit: 'Unit-1', active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False', email_masked: 'te***@rent-fixture.test', phone_masked: '***0101' }), after_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', unit: 'Unit-2', active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False', email_masked: 'te***@rent-fixture.test', phone_masked: '***0101' }) },
      { audit_id: 'AUD-00002', at: '2026-11-02T09:00:00-05:00', actor: 'owner@foundation.test', action: 'LEASE_UPDATED', entity_type: 'LEASE', entity_id: 'L-001', reason: 'Lease updated', before_redacted: JSON.stringify({ tenant_id: 'T-001', rent_cents: '100000' }), after_redacted: JSON.stringify({ tenant_id: 'T-001', rent_cents: '120000' }) },
    ],
    Tenants: [{ ...TENANT, active: 'False', name: 'Former Tenant' }],
    Properties: [{ ...PROPERTY, active: 'False' }],
    Leases: [LEASE],
  };
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const entries = plain(context.buildLedgerEntries_(data, {}));
  const tenantEvent = entries.find(e => e.action === 'TENANT_UPDATED');
  assert.equal(tenantEvent.tenant_name, 'Former Tenant', 'an inactive tenant is still identifiable');
  assert.equal(tenantEvent.property_label, 'Demo WR-01', 'the snapshot property is used');
  const leaseEvent = entries.find(e => e.action === 'LEASE_UPDATED');
  assert.equal(leaseEvent.property_label, '', 'lease audit does not record a property');
  assert.equal(leaseEvent.tenant_id, 'T-001');
});

test('Ledger filters by date, category, tenant, property, actor and search; sorts and paginates', () => {
  const entries = [];
  for (let i = 1; i <= 12; i++) {
    entries.push({
      audit_id: 'AUD-' + String(i).padStart(5, '0'),
      at: '2026-12-' + String(i).padStart(2, '0') + 'T09:00:00-05:00',
      actor: i % 2 === 0 ? 'helper@foundation.test' : 'owner@foundation.test',
      action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-001',
      reason: 'Unit changed ' + i,
      before_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', unit: 'U' + i }),
      after_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', unit: 'U' + (i + 1) }),
    });
  }
  entries.push({
    audit_id: 'AUD-00099', at: '2026-12-20T09:00:00-05:00', actor: 'owner@foundation.test',
    action: 'PROPERTY_UPDATED', entity_type: 'PROPERTY', entity_id: 'PROP-WR-01',
    reason: 'Property updated', before_redacted: JSON.stringify({ property_label: 'Old' }),
    after_redacted: JSON.stringify({ property_label: 'New' }),
  });
  const data = { AuditLog: entries, Tenants: [TENANT], Properties: [PROPERTY], Leases: [] };
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));

  const all = plain(context.buildLedgerEntries_(data, {}));
  assert.equal(all.length, 13);
  assert.equal(all[0].action, 'PROPERTY_UPDATED', 'newest first');
  const bounds = plain(context.reportPageBounds_({ pageSize: 5, page: 1 }, all.length));
  assert.equal(bounds.pageCount, 3);
  assert.equal(all.slice(bounds.start, bounds.end).length, 5);
  const bounds2 = plain(context.reportPageBounds_({ pageSize: 5, page: 2 }, all.length));
  assert.equal(all.slice(bounds2.start, bounds2.end).length, 5);

  const tenantOnly = plain(context.buildLedgerEntries_(data, { category: 'TENANT' }));
  assert.equal(tenantOnly.length, 12);
  const propertyOnly = plain(context.buildLedgerEntries_(data, { propertyId: 'PROP-WR-01' }));
  assert.equal(propertyOnly.length, 13);
  const actorFiltered = plain(context.buildLedgerEntries_(data, { actor: 'helper' }));
  assert.equal(actorFiltered.length, 6);
  const searched = plain(context.buildLedgerEntries_(data, { search: 'unit changed 7' }));
  assert.equal(searched.length, 1);
  const dated = plain(context.buildLedgerEntries_(data, { from: '2026-12-10', to: '2026-12-12' }));
  assert.equal(dated.length, 3);
  const oldest = plain(context.buildLedgerEntries_(data, { sort: 'oldest' }));
  assert.equal(oldest[0].audit_id, 'AUD-00001');
});

test('Ledger handles unparseable history without showing raw JSON', () => {
  const data = {
    AuditLog: [{ audit_id: 'AUD-00001', at: '2026-09-08T17:00:00-05:00', actor: 'landlord@rent-fixture.test', action: 'PAYMENT_RECONCILED', entity_type: 'PAYMENT', entity_id: 'PMT-00001', reason: 'Historical test payment', before_redacted: '[synthetic]', after_redacted: '[synthetic]' }],
    Tenants: [], Properties: [], Leases: [],
  };
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const entries = plain(context.buildLedgerEntries_(data, {}));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].description, 'Historical test payment');
  assert.equal(entries[0].operation_label, 'Payment reconciled');
  assert.equal(entries[0].operation_id, '');
});

test('Ledger CSV escapes formulas, quotes, commas and line breaks', () => {
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const exportResult = context.getLedgerCsv_({});
  assert.ok(exportResult.csv.includes('Property basis'));
  assert.ok(exportResult.csv.includes('Tenant name basis'));
  const csv = context.reportBuildCsv_(
    ['A', 'B'],
    [['=SUM(1,1)', 'a,b'], ['say "hi"', 'line\nbreak'], ['@cmd', '-5']]
  );
  assert.ok(csv.includes("'=SUM(1,1)"), 'formula is neutralized');
  assert.ok(csv.includes('"a,b"'), 'comma is quoted');
  assert.ok(csv.includes('"say ""hi"""'), 'quotes are doubled');
  assert.ok(csv.includes("'@cmd"));
  assert.ok(csv.includes("'-5"), 'negative value is neutralized');
  assert.ok(csv.includes('"line\nbreak"'), 'line break is quoted');
});

test('Ledger export returns every matching row, not just one page', () => {
  const ss = new MockSpreadsheet('Ledger');
  const rt = createRuntime(ss);
  const rows = [];
  for (let i = 1; i <= 60; i++) {
    rows.push({
      audit_id: 'AUD-' + String(i).padStart(5, '0'), at: '2026-12-01T09:00:00-05:00',
      actor: 'owner@foundation.test', action: 'TENANT_UPDATED', entity_type: 'TENANT',
      entity_id: 'T-001', reason: 'Tenant updated ' + i,
      before_redacted: JSON.stringify({ tenant_id: 'T-001' }),
      after_redacted: JSON.stringify({ tenant_id: 'T-001', unit: 'U' + i }),
    });
  }
  populateSheet(rt.context, ss, 'AuditLog', rows);
  populateSheet(rt.context, ss, 'Tenants', [TENANT]);
  populateSheet(rt.context, ss, 'Properties', [PROPERTY]);
  populateSheet(rt.context, ss, 'Leases', []);
  const exported = rt.context.getLedgerCsv_({ pageSize: 10 });
  assert.equal(exported.success, true);
  assert.equal(exported.row_count, 60, 'export ignores page size');
  assert.equal(exported.truncated, false);
});

test('the empty Ledger is a success with zero matches', () => {
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const result = context.getLedgerEntries_({});
  assert.equal(result.success, true);
  assert.equal(result.total_matches, 0);
  assert.equal(result.entries.length, 0);
});

// =====================================================================
// Notifications reporting
// =====================================================================

const SEND_BASE = {
  event_key: 'UPCOMING_RENT|T-001|2026-11|EMAIL', run_id: 'RUN-20261026-UPCOMING_RENT-LIVE',
  notice_type: 'UPCOMING_RENT', tenant_id: 'T-001', lease_id: 'L-001', rent_period: '2026-11',
  channel: 'EMAIL', recipient_masked: 'te***@rent-fixture.test', amount_snapshot_cents: '45000',
  template_version: '1.0', status: 'ACCEPTED', provider_id: '', error_code: '',
  attempted_at: '2026-10-26T09:12:00-04:00', updated_at: '2026-10-26T09:12:00-04:00',
};

function notificationData(sendRows, runRows) {
  return {
    SendLog: sendRows || [],
    RunLog: runRows || [],
    Tenants: [TENANT],
    Properties: [PROPERTY],
  };
}

test('email ACCEPTED is Submitted, never Delivered', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([SEND_BASE]), { mode: 'ALL' }));
  const record = report.records[0];
  assert.equal(record.status_label, 'Submitted to email service');
  assert.equal(record.delivered, false);
  assert.equal(record.submitted, true);
});

test('SMS provider acceptance is not delivery; only DELIVERED is delivered', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const accepted = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, channel: 'SMS', event_key: 'UPCOMING_RENT|T-001|2026-11|SMS', run_id: 'RUN-20261026-UPCOMING_RENT-' + 'SMSLIVE' },
  ]), { mode: 'ALL' })).records[0];
  assert.equal(accepted.status_label, 'Submitted to provider');
  assert.equal(accepted.delivered, false);
  const delivered = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, channel: 'SMS', status: 'DELIVERED', event_key: 'OVERDUE_RENT|T-001|2026-11|SMS' },
  ]), { mode: 'ALL' })).records[0];
  assert.equal(delivered.status_label, 'Delivered');
  assert.equal(delivered.delivered, true);
});

test('historical amounts are preserved, unavailable and not-applicable are explicit', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const rows = [
    { ...SEND_BASE, event_key: 'UPCOMING_RENT|T-001|2026-11|EMAIL', amount_snapshot_cents: '45000' },
    { ...SEND_BASE, event_key: 'OVERDUE_RENT|T-001|2026-11|EMAIL', notice_type: 'OVERDUE_RENT', amount_snapshot_cents: '' },
    { ...SEND_BASE, event_key: 'LEASE_RENEWAL|L-001|2027-01-20|SMS', notice_type: 'LEASE_RENEWAL', channel: 'SMS', rent_period: '2027-01-20', amount_snapshot_cents: '' },
  ];
  const byKey = {};
  for (const r of plain(context.buildNotificationReport_(notificationData(rows), { mode: 'ALL' })).records) {
    byKey[r.event_key] = r;
  }
  assert.equal(byKey['UPCOMING_RENT|T-001|2026-11|EMAIL'].amount_label, '$450.00');
  assert.equal(byKey['OVERDUE_RENT|T-001|2026-11|EMAIL'].amount_label, 'Unavailable');
  assert.equal(byKey['LEASE_RENEWAL|L-001|2027-01-20|SMS'].amount_label, 'Not applicable');
});

test('execution mode is derived from the run id; unknown stays unknown', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const rows = [
    { ...SEND_BASE, event_key: 'A|T-001|2026-11|EMAIL', run_id: 'RUN-20261026-UPCOMING_RENT-LIVE' },
    { ...SEND_BASE, event_key: 'B|T-001|2026-11|EMAIL', run_id: 'RUN-20261026-UPCOMING_RENT-TEST' },
    { ...SEND_BASE, event_key: 'C|T-001|2026-11|EMAIL', run_id: 'RUN-HIST-01' },
  ];
  const modes = plain(context.buildNotificationReport_(notificationData(rows), { mode: 'ALL' }))
    .records.map(r => r.mode).sort();
  assert.deepEqual(modes, ['LIVE', 'TEST', 'UNKNOWN']);
});

test('default reporting scope is LIVE and an empty live history reports zero', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, run_id: 'RUN-HIST-01' },
  ]), {}));
  assert.equal(report.summary.mode_scope, 'LIVE');
  assert.equal(report.records.length, 0, 'unknown-mode history is not live');
  assert.equal(report.summary.submitted_count, 0);
});

test('two channels for one tenant count as two submissions and one tenant', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, event_key: 'UPCOMING_RENT|T-001|2026-11|EMAIL' },
    { ...SEND_BASE, event_key: 'UPCOMING_RENT|T-001|2026-11|SMS', channel: 'SMS', run_id: 'RUN-20261026-UPCOMING_RENT-' + 'SMSLIVE' },
  ]), { mode: 'ALL' }));
  assert.equal(report.summary.submitted_count, 2);
  assert.equal(report.summary.unique_tenants, 1);
  assert.equal(report.summary.email_submitted, 1);
  assert.equal(report.summary.sms_submitted, 1);
});

test('failed and unknown outcomes never count as submitted', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, event_key: 'A', status: 'FAILED' },
    { ...SEND_BASE, event_key: 'B', status: 'UNKNOWN_REVIEW' },
  ]), { mode: 'ALL' }));
  assert.equal(report.summary.submitted_count, 0);
  assert.equal(report.summary.failed_attempts, 1);
  assert.equal(report.summary.unknown_outcomes, 1);
});

test('summary spans all matching rows, not only the visible page', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const rows = [];
  for (let i = 1; i <= 45; i++) {
    rows.push({ ...SEND_BASE, event_key: 'UPCOMING_RENT|T-' + String(i).padStart(3, '0') + '|2026-11|EMAIL', tenant_id: 'T-' + String(i).padStart(3, '0') });
  }
  const built = plain(context.buildNotificationReport_(notificationData(rows), { mode: 'ALL', pageSize: 10 }));
  assert.equal(built.records.length, 45);
  assert.equal(built.summary.submitted_count, 45,
    'summary counts every matching row, not only a visible page');
});

test('notification CSV neutralizes formulas and excludes message bodies', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const csv = context.getNotificationCsv_({ mode: 'ALL' });
  assert.equal(csv.success, true);
  assert.ok(/Date & Time/.test(csv.csv));
  assert.ok(/Submission,Delivery outcome/.test(csv.csv));
  assert.equal(/message body|subject/i.test(csv.csv), false);
});

test('runs are reported separately from sent messages', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([], [
    { run_id: 'RUN-20261026-TEST', job_name: 'UPCOMING_RENT', scheduled_for: '2026-10-26', started_at: '2026-10-26T09:00:00-04:00', ended_at: '2026-10-26T09:03:00-04:00', status: 'COMPLETED_TEST', eligible_count: '47', sent_count: '2', held_count: '0', failed_count: '0', error_summary: '' },
  ]), {}));
  assert.equal(report.records.length, 0, 'a run is not a sent message');
  assert.equal(report.runs.length, 1);
  assert.equal(report.runs[0].mode, 'TEST');
  assert.equal(report.summary.submitted_count, 0);
});

// =====================================================================
// Durable operation tracking and failure injection
// =====================================================================

test('validation failure writes nothing and records no operation', () => {
  const { ss, context } = setup();
  const result = context.saveTenant_(savePayload({ email: 'not-an-email' }));
  assert.equal(result.success, false);
  assert.equal(controlAudit(context).length, 0);
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-1');
  assert.equal(ss.getSheetByName('Leases').failAt, 0);
});

test('durable tracking failure aborts before any business write', () => {
  const { ss, context } = setup();
  failWrite(ss, 'AuditLog', 1);
  const result = context.saveTenant_(savePayload());
  assert.equal(result.success, false);
  assert.ok(/operation evidence could not be recorded/i.test(result.errors.join(' ')), result.errors.join(' '));
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-1',
    'tenant write did not happen');
});

test('first business-write failure leaves no business change and a recoverable marker', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Tenants', 1);
  const result = context.saveTenant_(savePayload());
  assert.equal(result.success, false);
  assert.equal(result.recovery_required, true);
  assert.equal(result.partial, false, 'nothing was written');
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-1');
  const started = controlAudit(context).filter(r => r.action === 'OPERATION_STARTED');
  assert.equal(started.length, 1);
});

test('second business-write failure is partial, detected and recoverable', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Leases', 1);
  const result = context.saveTenant_(savePayload());
  assert.equal(result.success, false);
  assert.equal(result.recovery_required, true);
  assert.equal(result.partial, true, 'the Tenants row was already persisted');
  // Tenant write happened.
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-2');
  // Lease write did not.
  assert.equal(context.getRows_('Leases').find(l => l.lease_id === 'L-001').rent_cents, '150000');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  assert.equal(recovery.operations[0].status, 'PARTIAL');
  const refused = context.reconcileOperation_(recovery.operations[0].operation_id, {});
  assert.equal(refused.success, false, 'partial state is never auto-resolved');
  const acknowledged = context.reconcileOperation_(recovery.operations[0].operation_id,
    { acknowledge: true, reason: 'Reviewed partial save' });
  assert.equal(acknowledged.success, true);
});

test('audit commit failure keeps the business change identifiable and recoverable', () => {
  const { ss, context } = setup();
  failWrite(ss, 'AuditLog', 2); // 1 = STARTED, 2 = commit batch
  const result = context.saveTenant_(savePayload());
  assert.equal(result.success, false);
  assert.equal(result.partial, true);
  // Both business writes completed.
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-2');
  assert.equal(context.getRows_('Leases').find(l => l.lease_id === 'L-001').rent_cents, '180000');
  // No business audit row was written.
  assert.equal(businessAudit(context).length, 0);

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  const op = recovery.operations[0];
  assert.equal(op.status, 'COMPLETE_AUDIT_PENDING');

  const reconciled = context.reconcileOperation_(op.operation_id, {});
  assert.equal(reconciled.success, true);
  assert.equal(reconciled.outcome, 'AUDIT_COMPLETED');
  const audits = businessAudit(context).map(a => a.action).sort().join(',');
  assert.equal(audits, 'LEASE_UPDATED,TENANT_UPDATED');
  // Recovery preserves the original operation time and actor, not the recovery time.
  const startedRow = context.getRows_('AuditLog').find(r => r.action === 'OPERATION_STARTED');
  const intent = JSON.parse(startedRow.after_redacted);
  const recoveredTenantAudit = context.getRows_('AuditLog').find(r => r.action === 'TENANT_UPDATED');
  assert.equal(recoveredTenantAudit.at, intent.at);
  assert.equal(recoveredTenantAudit.actor, intent.actor);
  assert.equal(context.getOperationRecoveryReport_().unresolved_count, 0);

  // Idempotent: a second reconcile is a no-op, never a duplicate audit.
  const again = context.reconcileOperation_(op.operation_id, {});
  assert.equal(again.already_resolved, true);
  assert.equal(businessAudit(context).length, 2);
});

test('retry after an interrupted operation never duplicates the business change', () => {
  const { ss, context } = setup();
  failWrite(ss, 'AuditLog', 2);
  assert.equal(context.saveTenant_(savePayload()).success, false);
  const tenantsAfterFailure = context.getRows_('Tenants').filter(t => t.tenant_id === 'T-001').length;
  const leasesAfterFailure = context.getRows_('Leases').filter(l => l.lease_id === 'L-001').length;

  const retry = context.saveTenant_(savePayload());
  assert.equal(retry.success, true);
  assert.equal(retry.unchanged, true, 'the retry is a no-op after the business write landed');
  assert.equal(context.getRows_('Tenants').filter(t => t.tenant_id === 'T-001').length, tenantsAfterFailure);
  assert.equal(context.getRows_('Leases').filter(l => l.lease_id === 'L-001').length, leasesAfterFailure);

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.operations[0].status, 'COMPLETE_AUDIT_PENDING');
  context.reconcileOperation_(recovery.operations[0].operation_id, {});
  assert.equal(businessAudit(context).filter(a => a.action === 'TENANT_UPDATED').length, 1,
    'recovery never duplicates the tenant audit');
  assert.equal(businessAudit(context).filter(a => a.action === 'LEASE_UPDATED').length, 1,
    'recovery never duplicates the lease audit');
});

test('retry after a successful operation writes no duplicate audit entry', () => {
  const { context } = setup();
  assert.equal(context.saveTenant_(savePayload()).success, true);
  const auditAfterFirst = businessAudit(context).length;
  const second = context.saveTenant_(savePayload());
  assert.equal(second.success, true);
  assert.equal(second.unchanged, true);
  assert.equal(businessAudit(context).length, auditAfterFirst);
});

test('recovery refuses to overwrite a later change and never fabricates audit', () => {
  const { ss, context } = setup();
  failWrite(ss, 'AuditLog', 2);
  assert.equal(context.saveTenant_(savePayload()).success, false);
  const opId = context.getOperationRecoveryReport_().operations[0].operation_id;

  // A later legitimate change alters the same tenant row.
  const rows = context.getRows_('Tenants');
  const tenant = rows.find(t => t.tenant_id === 'T-001');
  tenant.unit = 'Unit-9';
  context.setRows_('Tenants', rows);

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.operations[0].status, 'CONFLICT');
  const refused = context.reconcileOperation_(opId, {});
  assert.equal(refused.success, false);
  assert.equal(businessAudit(context).length, 0, 'no audit is fabricated for a conflicted operation');
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-9',
    'the later change is preserved');
  const acknowledged = context.reconcileOperation_(opId, { acknowledge: true, reason: 'Later edit verified' });
  assert.equal(acknowledged.success, true);
});

test('nested lock acquisition is rejected, not deadlocked', () => {
  const { context } = setup();
  assert.throws(() => context.withLock_(() => context.withLock_(() => true)),
    /Could not acquire script lock/);
});

test('independent timestamps survive a partial cross-tab failure and its retry', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Leases', 1);
  assert.equal(context.saveTenant_(savePayload()).success, false);
  const afterFailure = context.getRows_('Tenants').find(t => t.tenant_id === 'T-001');
  const tenantStamp = afterFailure.updated_at;
  assert.notEqual(tenantStamp, 'tenant-old', 'the tenant write bumped its own timestamp');
  assert.equal(context.getRows_('Leases').find(l => l.lease_id === 'L-001').updated_at, 'lease-old',
    'the lease timestamp was not bumped');

  assert.equal(context.saveTenant_(savePayload()).success, true);
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').updated_at, tenantStamp,
    'the retry does not rewrite the unchanged tenant');
  assert.notEqual(context.getRows_('Leases').find(l => l.lease_id === 'L-001').updated_at, 'lease-old');
});

// =====================================================================
// Import batch operation integrity (focused acceptance correction)
// =====================================================================

const IMPORT_PROPERTY = {
  property_id: 'PROP-WR-02', property_label: 'Imported Property', address_1: '2 Synthetic Way',
  city: 'Warner Robins', state: 'GA', zip: '31088', time_zone: 'America/New_York',
  owner_id: 'OWN-001', location_is_fictional: 'True', unit: '', active: 'True', updated_at: 'now',
};

const IMPORT_TENANT = {
  tenant_id: 'T-900', name: 'Imported Tenant', first_name: 'Imported', last_name: 'Tenant',
  property: 'Imported Property', property_id: 'PROP-WR-02', unit: 'Unit-1',
  email: 'imported.tenant@rent-fixture.test', phone_e164: '+14785550199', city: '', state: '', zip: '',
  active: 'True', email_allowed: 'True', sms_consent: 'False', sms_opt_out: 'False',
  preferred_channel: 'BOTH', occupancy: 'OCCUPIED', updated_at: 'now',
};

function importSetup() {
  const ss = new MockSpreadsheet('INC-12-import');
  const rt = createRuntime(ss);
  populateSheet(rt.context, ss, 'Properties', [PROPERTY]);
  populateSheet(rt.context, ss, 'Tenants', [TENANT]);
  populateSheet(rt.context, ss, 'Leases', [LEASE]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  return { ss, context: rt.context };
}

test('import writes durable intent before business tabs and records a truthful partial result', () => {
  const { ss, context } = importSetup();
  failWrite(ss, 'Tenants', 1); // the second tab fails

  const result = context.executeImport_({
    Properties: [IMPORT_PROPERTY],
    Tenants: [IMPORT_TENANT],
  });

  assert.equal(result.partial, true);
  assert.equal(result.recovery_required, true);
  assert.deepEqual(Array.from(result.imported), ['Properties']);
  assert.equal(context.getRows_('Properties').some(p => p.property_id === 'PROP-WR-02'), true,
    'the completed tab is persisted');
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').name, 'Tenant One',
    'the failed tab is unchanged');

  const controls = controlAudit(context);
  assert.equal(controls.filter(r => r.action === 'OPERATION_STARTED').length, 1,
    'a STARTED marker exists before any business write');
  assert.equal(controls.filter(r => r.action === 'OPERATION_COMMITTED').length, 0);
  const business = businessAudit(context);
  assert.equal(business.filter(r => r.action === 'IMPORT_PARTIAL').length, 1);
  assert.equal(business.filter(r => r.action === 'IMPORT_APPLIED').length, 0,
    'an incomplete import is never recorded as fully applied');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  assert.equal(recovery.operations[0].status, 'PARTIAL');
  const opId = recovery.operations[0].operation_id;
  assert.equal(context.reconcileOperation_(opId, {}).success, false,
    'a partial import needs explicit review');
  assert.equal(context.reconcileOperation_(opId, {
    acknowledge: true, reason: 'Verified the applied tab',
  }).success, true);
  assert.equal(context.getOperationRecoveryReport_().unresolved_count, 0);
});

test('import records no business change when its first write fails', () => {
  const { ss, context } = importSetup();
  failWrite(ss, 'Properties', 1);

  const result = context.executeImport_({ Properties: [IMPORT_PROPERTY] });
  assert.equal(result.partial, false);
  assert.equal(result.recovery_required, true);
  assert.deepEqual(Array.from(result.imported), []);
  assert.equal(context.getRows_('Properties').some(p => p.property_id === 'PROP-WR-02'), false);
  assert.equal(context.getRows_('Properties').length, 1,
    'a failed replacement does not clear the existing rows first');
  assert.equal(context.getRows_('Properties')[0].property_id, PROPERTY.property_id);
  const business = businessAudit(context);
  assert.equal(business.filter(r => r.action === 'IMPORT_FAILED').length, 1);
  assert.equal(business.filter(r => r.action === 'IMPORT_APPLIED').length, 0);

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.operations[0].status, 'FAILED_NOT_APPLIED');
  const closed = context.reconcileOperation_(recovery.operations[0].operation_id, {});
  assert.equal(closed.success, true);
  assert.equal(closed.outcome, 'MARKED_NOT_APPLIED');
  assert.equal(businessAudit(context).filter(
    r => r.action === 'IMPORT_APPLIED' || r.action === 'PROPERTY_CREATED'
  ).length, 0, 'no business success audit is fabricated for a no-op failure');
});

test('a replacement keeps the new content when removing surplus rows fails', () => {
  const { ss, context } = importSetup();
  const second = { ...PROPERTY, property_id: 'PROP-WR-03', property_label: 'Third Property' };
  const third = { ...PROPERTY, property_id: 'PROP-WR-04', property_label: 'Fourth Property' };
  populateSheet(context, ss, 'Properties', [PROPERTY, second, third]);
  failWrite(ss, 'Properties', 2); // 1 = write the new rows, 2 = remove the surplus rows

  const result = context.executeImport_({ Properties: [IMPORT_PROPERTY] });
  assert.equal(result.partial, true);
  const rows = context.getRows_('Properties');
  assert.ok(rows.some(p => p.property_id === 'PROP-WR-02'),
    'the replacement is written before any destructive step');
  assert.ok(rows.some(p => p.property_id === second.property_id),
    'a failed surplus-row removal leaves the old surplus rows rather than erasing the tab');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.operations[0].status, 'CONFLICT',
    'an incompletely replaced tab is a conflict, not a clean success');
  assert.equal(context.reconcileOperation_(recovery.operations[0].operation_id, {}).success, false);
});

test('an import whose business writes completed but audit append failed is recoverable', () => {
  const { ss, context } = importSetup();
  failWrite(ss, 'AuditLog', 2); // 1 = STARTED, 2 = commit batch

  // Keep the tenant's property reference valid so the recovery checks can
  // establish cross-record consistency; the point of this case is the failed
  // audit commit, not an unrelated orphan.
  const result = context.executeImport_({ Properties: [PROPERTY, IMPORT_PROPERTY] });
  assert.equal(result.partial, true);
  assert.equal(result.recovery_required, true);
  assert.equal(context.getRows_('Properties').some(p => p.property_id === 'PROP-WR-01'), true);
  assert.equal(context.getRows_('Properties').some(p => p.property_id === 'PROP-WR-02'), true);
  assert.equal(businessAudit(context).filter(r => r.action === 'IMPORT_APPLIED').length, 0);

  const recovery = context.getOperationRecoveryReport_();
  const op = recovery.operations[0];
  assert.equal(op.status, 'COMPLETE_AUDIT_PENDING');
  const reconciled = context.reconcileOperation_(op.operation_id, {});
  assert.equal(reconciled.success, true);
  assert.equal(reconciled.outcome, 'AUDIT_COMPLETED');
  assert.equal(businessAudit(context).filter(r => r.action === 'IMPORT_APPLIED').length, 1);
  assert.equal(context.getOperationRecoveryReport_().unresolved_count, 0);
  assert.equal(context.reconcileOperation_(op.operation_id, {}).already_resolved, true);
  assert.equal(businessAudit(context).filter(r => r.action === 'IMPORT_APPLIED').length, 1,
    'a duplicate recovery request never adds a second success audit');
});

test('recovery does not depend on the failure marker being appended', () => {
  const { ss, context } = importSetup();
  failWrite(ss, 'Tenants', 1);
  failWrite(ss, 'AuditLog', [2, 3]); // STARTED succeeds; PARTIAL and FAILED markers fail

  const result = context.executeImport_({
    Properties: [IMPORT_PROPERTY],
    Tenants: [IMPORT_TENANT],
  });
  assert.equal(result.partial, true);

  const controls = controlAudit(context);
  assert.equal(controls.filter(r => r.action === 'OPERATION_STARTED').length, 1);
  assert.equal(controls.filter(r => r.action === 'OPERATION_FAILED').length, 0,
    'the process died before the failure marker could be recorded');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  assert.equal(recovery.operations[0].status, 'PARTIAL',
    'the persisted rows remain sufficient to identify the unresolved operation');
});

test('a converged retry resolves the new import without fabricating the old one', () => {
  const { ss, context } = importSetup();
  failWrite(ss, 'Tenants', 1);
  assert.equal(context.executeImport_({
    Properties: [IMPORT_PROPERTY],
    Tenants: [IMPORT_TENANT],
  }).partial, true);
  const oldOp = context.getOperationRecoveryReport_().operations[0].operation_id;

  const retry = context.executeImport_({
    Properties: [IMPORT_PROPERTY],
    Tenants: [IMPORT_TENANT],
  });
  assert.equal(retry.partial, false);
  assert.deepEqual(Array.from(retry.imported), ['Properties', 'Tenants']);
  assert.equal(businessAudit(context).filter(r => r.action === 'IMPORT_APPLIED').length, 1,
    'the retry records one successful import');
  assert.equal(context.getRows_('Properties').filter(p => p.property_id === 'PROP-WR-02').length, 1,
    'the replacement is idempotent');
  assert.equal(context.getRows_('Tenants').filter(t => t.tenant_id === 'T-900').length, 1);

  const oldRecovery = context.getOperationRecoveryReport_();
  assert.equal(oldRecovery.unresolved_count, 1);
  assert.equal(oldRecovery.operations[0].operation_id, oldOp);
  assert.equal(context.reconcileOperation_(oldOp, {}).success, false,
    'a later retry does not fabricate the failed operation audit');
  assert.equal(context.reconcileOperation_(oldOp, {
    acknowledge: true, reason: 'Retry completed the import',
  }).success, true);
});

test('late-fee approval is idempotent and audited once', () => {
  const ss = new MockSpreadsheet('INC-12-fee');
  const rt = createRuntime(ss);
  populateSheet(rt.context, ss, 'Properties', [PROPERTY]);
  populateSheet(rt.context, ss, 'Tenants', [TENANT]);
  populateSheet(rt.context, ss, 'Leases', [{ ...LEASE, late_fee_cents: '5000' }]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  // Build a PROPOSED late fee directly through the schema columns.
  const charge = {
    charge_id: 'C-00500', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
    category: 'LATE_FEE', amount_cents: '5000', due_date: '2026-12-06', policy_id: '',
    status: 'PROPOSED', created_at: '2026-12-06T07:00:00-05:00', created_by: 'owner@foundation.test',
    unique_key: 'L-001|2026-12||LATE_FEE', note: 'Proposed late fee: 45000 cents rent unpaid as of 2026-12-05',
  };
  populateSheet(rt.context, ss, 'Charges', [charge]);
  const context = rt.context;
  const first = context.approveLateFee_('C-00500');
  assert.equal(first.success, true, JSON.stringify(first.errors || []));
  const auditAfterFirst = businessAudit(context).filter(a => a.action === 'LATE_FEE_APPROVED').length;
  assert.equal(auditAfterFirst, 1);
  const second = context.approveLateFee_('C-00500');
  assert.equal(second.success, true);
  assert.equal(second.alreadyApproved, true);
  assert.equal(businessAudit(context).filter(a => a.action === 'LATE_FEE_APPROVED').length, 1,
    'a repeat approval never posts or audits a second time');
});

// =====================================================================
// Late-fee candidate explanation (INC-12 Part D)
// =====================================================================

function feeScenario() {
  return {
    Tenants: [TENANT],
    Leases: [{ ...LEASE, rent_cents: '180000', tenant_rent_cents: '45000', late_fee_cents: '5000' }],
    Charges: [
      { charge_id: 'C-00001', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'RENT', amount_cents: '180000', due_date: '2026-12-01', policy_id: '', status: 'POSTED', created_at: '2026-12-01T00:00:00-05:00', created_by: 'owner@foundation.test', unique_key: 'L-001|2026-12|RENT', note: '' },
      { charge_id: 'C-00900', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12', category: 'LATE_FEE', amount_cents: '5000', due_date: '2026-12-06', policy_id: '', status: 'PROPOSED', created_at: '2026-12-06T07:00:00-05:00', created_by: 'owner@foundation.test', unique_key: 'L-001|2026-12||LATE_FEE', note: 'Proposed late fee: 25000 cents rent unpaid as of 2026-12-05' },
    ],
    Payments: [
      { payment_id: 'PMT-00050', tenant_id: 'T-001', received_date: '2026-12-03', amount_cents: '20000', reference: '', status: 'RECONCILED', reconciled_at: '2026-12-03T00:00:00-05:00', reconciled_by: 'owner@foundation.test', reverses_payment_id: '', created_at: '2026-12-03T00:00:00-05:00', note: '' },
    ],
    Allocations: [
      { allocation_id: 'AL-00050', payment_id: 'PMT-00050', charge_id: 'C-00001', amount_cents: '20000', status: 'ACTIVE', created_at: '2026-12-03T00:00:00-05:00' },
    ],
  };
}

test('a partially subsidized fee shows the provable tenant share, not the contractual total', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const result = plain(context.buildLateFeeCandidates_(feeScenario(), {}));
  const fee = result.candidates[0];
  assert.equal(fee.unpaid_rent_at_deadline_cents, 25000,
    'the recorded tenant-share basis is used ($45,000 share - $20,000 paid)');
  assert.equal(fee.total_contractual_unpaid_cents, 160000,
    '$1,600 contractual unpaid is reported separately');
  assert.equal(fee.unpaid_basis, 'TENANT_SHARE');
  assert.equal(fee.basis_source, 'RECORDED');
  assert.equal(fee.subsidy_applies, true);
  assert.notEqual(fee.unpaid_rent_at_deadline_cents, fee.total_contractual_unpaid_cents,
    'a government share is never presented as the tenant obligation');
});

test('a legacy subsidized fee without recorded evidence is derived or marked unavailable', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const derived = feeScenario();
  derived.Charges[1].note = 'Approved historical fee';
  const derivedFee = plain(context.buildLateFeeCandidates_(derived, {})).candidates[0];
  assert.equal(derivedFee.basis_source, 'DERIVED');
  assert.equal(derivedFee.unpaid_rent_at_deadline_cents, 25000);

  const unknown = feeScenario();
  unknown.Charges[1].note = 'Approved historical fee';
  unknown.Leases[0].tenant_rent_cents = '';
  const unknownFee = plain(context.buildLateFeeCandidates_(unknown, {})).candidates[0];
  assert.equal(unknownFee.basis_source, 'UNAVAILABLE');
  assert.equal(unknownFee.unpaid_rent_at_deadline_cents, null,
    'an unprovable tenant share is not fabricated as zero');
  assert.equal(unknownFee.total_contractual_unpaid_cents, 160000);
});

test('a conventional fee keeps the total unpaid rent basis unchanged', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const data = feeScenario();
  data.Leases[0].tenant_rent_cents = '180000';
  data.Charges[1].note = 'Approved historical fee';
  const fee = plain(context.buildLateFeeCandidates_(data, {})).candidates[0];
  assert.equal(fee.unpaid_rent_at_deadline_cents, 160000);
  assert.equal(fee.total_contractual_unpaid_cents, 160000);
  assert.equal(fee.unpaid_basis, 'TOTAL_RENT');
  assert.equal(fee.subsidy_applies, false);
});

test('a fully subsidized fee reports zero tenant obligation, never the government share', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const data = feeScenario();
  data.Leases[0].tenant_rent_cents = '0';
  data.Charges[1].note = 'Approved historical fee';
  const fee = plain(context.buildLateFeeCandidates_(data, {})).candidates[0];
  assert.equal(fee.unpaid_rent_at_deadline_cents, 0);
  assert.equal(fee.total_contractual_unpaid_cents, 160000);
  assert.equal(fee.unpaid_basis, 'TENANT_SHARE');
});

// =====================================================================
// UI wiring and recovery surface
// =====================================================================

test('the Ledger and Notifications tabs are dedicated top-level read-only views', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  const nav = html.slice(html.indexOf('<nav aria-label="Primary">'), html.indexOf('</nav>'));
  assert.ok(nav.includes('data-page="ledger"'));
  assert.ok(nav.includes('data-page="notification-history"'));
  assert.ok(html.includes('id="page-ledger"'));
  assert.ok(html.includes('id="page-notification-history"'));
  for (const rpc of ['getLedgerEntries', 'getNotificationReport', 'exportLedgerCsv',
    'exportNotificationCsv', 'getOperationRecoveryReport', 'reconcileOperation']) {
    assert.ok(html.includes("'" + rpc + "'"), 'UI calls ' + rpc);
  }
  const notifPage = html.slice(html.indexOf('id="page-notification-history"'),
    html.indexOf('</main>'));
  assert.equal(/send now|resend|retry failed/i.test(notifPage), false,
    'the reporting page has no delivery action');
  assert.ok(html.includes('data-ledger-index='));
  assert.ok(html.includes('data-notification-index='));
  assert.ok(html.includes('data-recovery-id='));
  assert.ok(/escapeHtml\(e\.description/.test(html), 'ledger details are escaped');
});

test('a clean workbook has no unresolved operations', () => {
  const { context } = setup();
  const report = context.getOperationRecoveryReport_();
  assert.equal(report.success, true);
  assert.equal(report.unresolved_count, 0);
});

test('reconcileOperation_ rejects a malformed operation id', () => {
  const { context } = setup();
  const result = context.reconcileOperation_('NOPE', {});
  assert.equal(result.success, false);
});

test('confirmed submission and latest delivery outcome are counted separately', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const smsSid = 'SM' + 'a'.repeat(32);
  const rows = [
    // MailApp returned successfully: submission confirmed, delivery not established.
    { ...SEND_BASE, event_key: 'EMAIL_ACCEPTED', channel: 'EMAIL', status: 'ACCEPTED' },
    // SMS provider accepted the message.
    { ...SEND_BASE, event_key: 'SMS_ACCEPTED', channel: 'SMS', status: 'ACCEPTED', provider_id: smsSid },
    // Genuine delivery receipt.
    { ...SEND_BASE, event_key: 'SMS_DELIVERED', channel: 'SMS', status: 'DELIVERED', provider_id: smsSid },
    // Confirmed provider acceptance, then the provider reported non-delivery.
    { ...SEND_BASE, event_key: 'SMS_UNDELIVERED', channel: 'SMS', status: 'UNDELIVERED', provider_id: smsSid },
    // Immediate rejection with no acceptance.
    { ...SEND_BASE, event_key: 'EMAIL_FAILED', channel: 'EMAIL', status: 'FAILED' },
    // Ambiguous provider outcome.
    { ...SEND_BASE, event_key: 'EMAIL_UNKNOWN', channel: 'EMAIL', status: 'UNKNOWN_REVIEW' },
  ];
  const report = plain(context.buildNotificationReport_(notificationData(rows), { mode: 'ALL' }));
  const byKey = {};
  for (const record of report.records) { byKey[record.event_key] = record; }

  assert.equal(byKey.EMAIL_ACCEPTED.submitted, true);
  assert.equal(byKey.EMAIL_ACCEPTED.delivery_status, 'NOT_ESTABLISHED');
  assert.equal(byKey.SMS_ACCEPTED.submitted, true);
  assert.equal(byKey.SMS_DELIVERED.submitted, true);
  assert.equal(byKey.SMS_DELIVERED.delivered, true);
  assert.equal(byKey.SMS_DELIVERED.delivery_status, 'DELIVERED');
  assert.equal(byKey.SMS_UNDELIVERED.submitted, true,
    'an accepted submission is not erased by a later undelivered status');
  assert.equal(byKey.SMS_UNDELIVERED.delivered, false);
  assert.equal(byKey.SMS_UNDELIVERED.undelivered, true);
  assert.equal(byKey.SMS_UNDELIVERED.delivery_status, 'UNDELIVERED');
  assert.equal(byKey.SMS_UNDELIVERED.submission_label, 'Confirmed');
  assert.equal(byKey.SMS_UNDELIVERED.delivery_label, 'Undelivered');
  assert.equal(byKey.EMAIL_ACCEPTED.submission_label, 'Confirmed');
  assert.equal(byKey.EMAIL_ACCEPTED.delivery_label, 'Not established');
  assert.equal(byKey.EMAIL_FAILED.submission_label, 'Not accepted');
  assert.equal(byKey.EMAIL_FAILED.submitted, false);
  assert.equal(byKey.EMAIL_FAILED.failed, true);
  assert.equal(byKey.EMAIL_UNKNOWN.submitted, false);
  assert.equal(byKey.EMAIL_UNKNOWN.unknown, true);

  assert.equal(report.summary.submitted_count, 4, 'accepted, delivered and undelivered are confirmed submissions');
  assert.equal(report.summary.delivered_count, 1);
  assert.equal(report.summary.undelivered_count, 1);
  assert.equal(report.summary.awaiting_delivery_count, 2);
  assert.equal(report.summary.failed_attempts, 1, 'only the immediate rejection is a failed attempt');
  assert.equal(report.summary.unknown_outcomes, 1);
  assert.equal(report.summary.unique_tenants, 1);
});

test('an undelivered status without acceptance evidence is not counted', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, channel: 'SMS', status: 'UNDELIVERED', provider_id: '' },
  ]), { mode: 'ALL' }));
  assert.equal(report.records[0].status_label, 'Undelivered — submission not established');
  assert.equal(report.records[0].submitted, false);
  assert.equal(report.records[0].unknown, true);
  assert.equal(report.summary.submitted_count, 0);
  assert.equal(report.summary.unknown_outcomes, 1);
});

// =====================================================================
// Reviewer follow-ups: explanation clamping and recovery truthfulness
// =====================================================================

test('a recorded basis above the tenant share is never shown as the tenant obligation', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const data = feeScenario();
  data.Charges[1].note = 'Proposed late fee: 160000 cents rent unpaid as of 2026-12-05';
  const fee = plain(context.buildLateFeeCandidates_(data, {})).candidates[0];
  assert.equal(fee.unpaid_rent_at_deadline_cents, null,
    'the government-inclusive remainder is not a verified tenant amount');
  assert.equal(fee.basis_source, 'UNSUPPORTED');
  assert.equal(fee.recorded_unpaid_rent_cents, 160000);
  assert.equal(fee.total_contractual_unpaid_cents, 160000);
});

test('a fully subsidized lease with a positive recorded basis is unsupported, not a debt', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const data = feeScenario();
  data.Leases[0].tenant_rent_cents = '0';
  data.Charges[1].note = 'Proposed late fee: 160000 cents rent unpaid as of 2026-12-05';
  const fee = plain(context.buildLateFeeCandidates_(data, {})).candidates[0];
  assert.equal(fee.unpaid_rent_at_deadline_cents, null);
  assert.equal(fee.basis_source, 'UNSUPPORTED');
  assert.equal(fee.total_contractual_unpaid_cents, 160000);
});

test('an unparseable Total Rent uses the tenant-share basis, not the contractual total', () => {
  const { context } = createRuntime(new MockSpreadsheet('Fee'));
  const data = feeScenario();
  data.Leases[0].rent_cents = '';
  data.Charges[1].note = 'Proposed late fee: 25000 cents rent unpaid as of 2026-12-05';
  const fee = plain(context.buildLateFeeCandidates_(data, {})).candidates[0];
  assert.equal(fee.unpaid_basis, 'TENANT_SHARE');
  assert.equal(fee.unpaid_rent_at_deadline_cents, 25000);
  assert.equal(fee.recorded_unpaid_rent_cents, 25000);
});

function outstandingSetup() {
  const ss = new MockSpreadsheet('OST');
  const rt = createRuntime(ss);
  populateSheet(rt.context, ss, 'Properties', [PROPERTY]);
  populateSheet(rt.context, ss, 'Tenants', [TENANT]);
  populateSheet(rt.context, ss, 'Leases', [LEASE]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  return { ss, context: rt.context };
}

function outstandingPayload(amount) {
  return { tenant_id: 'T-001', rent_period: '2026-12', amount_cents: String(amount), as_of_date: '2026-12-02' };
}

test('an identical outstanding-rent re-save writes nothing and audits nothing', () => {
  const { context } = outstandingSetup();
  assert.equal(context.saveOutstandingRent_(outstandingPayload(50000)).success, true);
  const before = businessAudit(context).filter(a => a.action === 'OUTSTANDING_RENT_SAVED').length;
  const second = context.saveOutstandingRent_(outstandingPayload(50000));
  assert.equal(second.success, true);
  assert.equal(second.unchanged, true);
  assert.equal(businessAudit(context).filter(a => a.action === 'OUTSTANDING_RENT_SAVED').length, before);
});

test('a failed write followed by a successful retry is not given a fabricated recovery audit', () => {
  const { ss, context } = outstandingSetup();
  assert.equal(context.saveOutstandingRent_(outstandingPayload(50000)).success, true);

  failWrite(ss, 'OutstandingRent', 1);
  const failed = context.saveOutstandingRent_(outstandingPayload(60000));
  assert.equal(failed.success, false);
  assert.equal(failed.partial, false, 'the write did not happen');

  assert.equal(context.saveOutstandingRent_(outstandingPayload(60000)).success, true);
  const auditCount = businessAudit(context).filter(a => a.action === 'OUTSTANDING_RENT_SAVED').length;
  assert.equal(auditCount, 2, 'one audit for the first save and one for the retry');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  assert.equal(recovery.operations[0].status, 'FAILED_NOT_APPLIED');
  const reconciled = context.reconcileOperation_(recovery.operations[0].operation_id, {});
  assert.equal(reconciled.outcome, 'MARKED_NOT_APPLIED');
  assert.equal(businessAudit(context).filter(a => a.action === 'OUTSTANDING_RENT_SAVED').length, 2,
    'recovery never fabricates a second modification row');
});

test('the Notifications summary subtitle reflects the selected mode scope', () => {
  const html = readFileSync(`${root}src/ui/Index.html`, 'utf8');
  assert.ok(html.includes("summary.mode_scope === 'LIVE'"));
  assert.ok(html.includes('Confirmed submissions in scope'));
});

test('an unknown channel is labeled Unknown and is not counted as email', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, channel: '' },
  ]), { mode: 'ALL' }));
  assert.equal(report.records[0].channel, 'Unknown');
  assert.equal(report.summary.email_submitted, 0);
  assert.equal(report.summary.sms_submitted, 0);
  assert.equal(report.summary.submitted_count, 1);
});

// =====================================================================
// Representative synthetic history scale (10,000 records)
// =====================================================================

test('10,000-record history stays bounded, filtered and internally consistent', (t) => {
  const ss = new MockSpreadsheet('INC-12-scale');
  const rt = createRuntime(ss);
  const context = rt.context;
  const recordCount = 10000;
  const tenantCount = 50;
  const propertyCount = 10;
  const tenantId = i => 'T-' + String((i % tenantCount) + 1).padStart(3, '0');
  const propertyId = i => 'PROP-WR-' + String((i % propertyCount) + 1).padStart(2, '0');

  const tenants = [];
  for (let i = 0; i < tenantCount; i++) {
    tenants.push({ ...TENANT, tenant_id: tenantId(i), name: 'Tenant ' + (i + 1), property_id: propertyId(i) });
  }
  const properties = [];
  for (let i = 0; i < propertyCount; i++) {
    properties.push({ ...PROPERTY, property_id: propertyId(i), property_label: 'Property ' + (i + 1) });
  }

  const actions = ['TENANT_UPDATED', 'LEASE_UPDATED', 'PROPERTY_UPDATED', 'PAYMENT_RECONCILED', 'OUTSTANDING_RENT_SAVED'];
  const statuses = ['ACCEPTED', 'DELIVERED', 'UNDELIVERED', 'FAILED', 'UNKNOWN_REVIEW', 'RESERVED'];
  const types = ['UPCOMING_RENT', 'OVERDUE_RENT', 'LEASE_RENEWAL'];
  const modes = ['-LIVE', '-TEST', '-DRY', '-UNKNOWN'];
  const smsSid = 'SM' + 'b'.repeat(32);
  const audits = [];
  const sends = [];
  let expectedTenantOne = 0;

  for (let i = 0; i < recordCount; i++) {
    const tid = tenantId(i);
    const pid = propertyId(i);
    const action = actions[i % actions.length];
    const month = String((i % 12) + 1).padStart(2, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    const at = '2026-' + month + '-' + day + 'T09:00:00-05:00';
    let entityType = 'TENANT';
    let entityId = tid;
    let before = '';
    let after = '';
    if (action === 'TENANT_UPDATED') {
      before = JSON.stringify({ tenant_id: tid, property_id: pid, unit: 'U1' });
      after = JSON.stringify({ tenant_id: tid, property_id: pid, unit: 'U2' });
    } else if (action === 'LEASE_UPDATED') {
      entityType = 'LEASE';
      entityId = 'L-' + String((i % 500) + 1).padStart(3, '0');
      before = JSON.stringify({ tenant_id: tid, rent_cents: '100000', tenant_rent_cents: '50000' });
      after = JSON.stringify({ tenant_id: tid, rent_cents: '110000', tenant_rent_cents: '55000' });
    } else if (action === 'PROPERTY_UPDATED') {
      entityType = 'PROPERTY';
      entityId = pid;
      before = JSON.stringify({ property_id: pid, property_label: 'Old ' + pid });
      after = JSON.stringify({ property_id: pid, property_label: 'Property ' + pid });
    } else if (action === 'PAYMENT_RECONCILED') {
      entityType = 'PAYMENT';
      entityId = 'PMT-' + String((i % 900) + 1).padStart(5, '0');
      before = JSON.stringify({ tenant_id: tid, amount_cents: '1000', status: 'UNRECONCILED' });
      after = JSON.stringify({ tenant_id: tid, amount_cents: '1000', status: 'RECONCILED' });
    } else {
      entityType = 'OUTSTANDING_RENT';
      entityId = 'OST-' + String((i % 900) + 1).padStart(5, '0');
      // Some historical rows have no parseable snapshot.
      if (i % 7 === 0) { after = '[legacy]'; } else {
        after = JSON.stringify({ tenant_id: tid, amount_cents: '2500', as_of_date: '2026-' + month + '-05', rent_period: '2026-' + month });
      }
    }
    if (tid === 'T-001' && action !== 'PROPERTY_UPDATED' &&
        !(action === 'OUTSTANDING_RENT_SAVED' && i % 7 === 0)) { expectedTenantOne++; }
    audits.push({
      audit_id: 'AUD-' + String(i + 1).padStart(5, '0'), at,
      actor: i % 2 === 0 ? 'owner@foundation.test' : 'helper@foundation.test',
      action, entity_type: entityType, entity_id: entityId,
      reason: action.replace(/_/g, ' ').toLowerCase() + ' ' + i,
      before_redacted: before, after_redacted: after,
    });

    const status = statuses[i % statuses.length];
    const channel = i % 2 === 0 ? 'EMAIL' : 'SMS';
    const mode = modes[i % modes.length];
    const runId = 'RUN-2026' + month + day + '-UPCOMING_RENT' + mode;
    const noticeType = types[i % types.length];
    const providerId = (status === 'DELIVERED' || (status === 'UNDELIVERED' && channel === 'SMS'))
      ? smsSid : '';
    sends.push({
      event_key: noticeType + '|' + tid + '|2026-' + month + '|' + channel,
      run_id: runId, notice_type: noticeType, tenant_id: tid,
      lease_id: 'L-' + String((i % 500) + 1).padStart(3, '0'),
      rent_period: noticeType === 'LEASE_RENEWAL' ? '2026-' + month + '-20' : '2026-' + month,
      channel,
      recipient_masked: channel === 'SMS' ? '***0101' : 'te***@rent-fixture.test',
      amount_snapshot_cents: noticeType === 'LEASE_RENEWAL' ? '' : (i % 11 === 0 ? '' : String(45000 + i)),
      template_version: '1.0', status, provider_id: providerId,
      error_code: '', attempted_at: at, updated_at: at,
    });
  }

  // Independent expected summary: collapse duplicate event keys by evidence
  // strength exactly once, then count confirmed submissions.
  const evidenceRank = row => {
    if (row.status === 'DELIVERED') { return 6; }
    if (row.status === 'UNDELIVERED' && row.provider_id !== '') { return 5; }
    if (row.status === 'ACCEPTED') { return 4; }
    if (row.status === 'FAILED') { return 3; }
    if (row.status === 'UNKNOWN_REVIEW') { return 2; }
    if (row.status === 'RESERVED' || row.status === 'SUBMITTING') { return 1; }
    return 0;
  };
  const confirmed = row => row.status === 'ACCEPTED' || row.status === 'DELIVERED' ||
    (row.status === 'UNDELIVERED' && row.provider_id !== '');
  const keptByKey = new Map();
  for (const row of sends) {
    const current = keptByKey.get(row.event_key);
    if (!current || evidenceRank(row) >= evidenceRank(current)) { keptByKey.set(row.event_key, row); }
  }
  let expectedSubmitted = 0;
  let expectedLiveSubmitted = 0;
  let expectedDelivered = 0;
  let expectedUndelivered = 0;
  const expectedTenants = new Set();
  for (const row of keptByKey.values()) {
    if (!confirmed(row)) { continue; }
    expectedSubmitted++;
    if (/-LIVE$/.test(row.run_id)) { expectedLiveSubmitted++; }
    if (row.status === 'DELIVERED') { expectedDelivered++; }
    if (row.status === 'UNDELIVERED') { expectedUndelivered++; }
    expectedTenants.add(row.tenant_id);
  }

  const runs = [];
  for (let i = 0; i < 30; i++) {
    runs.push({
      run_id: 'RUN-2026' + String((i % 12) + 1).padStart(2, '0') + '01-UPCOMING_RENT-LIVE',
      job_name: types[i % types.length], scheduled_for: '2026-' + String((i % 12) + 1).padStart(2, '0') + '-01',
      started_at: '2026-' + String((i % 12) + 1).padStart(2, '0') + '-01T09:00:00-05:00',
      ended_at: '2026-' + String((i % 12) + 1).padStart(2, '0') + '-01T09:01:00-05:00',
      status: 'COMPLETED_LIVE', eligible_count: '10', sent_count: '8', held_count: '1',
      failed_count: '1', error_summary: '',
    });
  }

  populateSheet(context, ss, 'Tenants', tenants);
  populateSheet(context, ss, 'Properties', properties);
  populateSheet(context, ss, 'AuditLog', audits);
  populateSheet(context, ss, 'SendLog', sends);
  populateSheet(context, ss, 'RunLog', runs);

  const resetReads = () => { ss.getSheets().forEach(sheet => { sheet.bulkReads = 0; }); };
  const bulkReads = () => ss.getSheets().reduce((total, sheet) => total + sheet.bulkReads, 0);

  resetReads();
  const ledgerStart = Date.now();
  const ledgerPage = plain(context.getLedgerEntries_({ pageSize: 200, page: 1 }));
  const ledgerMs = Date.now() - ledgerStart;
  assert.equal(ledgerPage.total_matches, recordCount);
  assert.equal(ledgerPage.entries.length, 200, 'the browser receives one bounded page');
  assert.equal(ledgerPage.page_count, 50);
  assert.ok(ledgerPage.entries[0].at_epoch >= ledgerPage.entries[1].at_epoch, 'newest first');
  assert.ok(bulkReads() <= 6, 'one bulk read per referenced tab, not per row');

  const ledgerFiltered = plain(context.getLedgerEntries_({ tenantId: 'T-001', pageSize: 200 }));
  assert.equal(ledgerFiltered.total_matches, expectedTenantOne);
  assert.equal(plain(context.getLedgerEntries_({ tenantId: 'T-999' })).total_matches, 0);
  const ledgerCsv = context.getLedgerCsv_({ tenantId: 'T-001' });
  assert.equal(ledgerCsv.row_count, expectedTenantOne);
  assert.equal(ledgerCsv.truncated, false);

  resetReads();
  const notifStart = Date.now();
  const notifPage = plain(context.getNotificationReport_({ mode: 'ALL', pageSize: 200, page: 1 }));
  const notifMs = Date.now() - notifStart;
  assert.equal(notifPage.total_matches, recordCount);
  assert.equal(notifPage.records.length, 200, 'the browser receives one bounded page');
  assert.equal(notifPage.page_count, 50);
  assert.equal(notifPage.summary.total_records, recordCount);
  assert.equal(notifPage.summary.submitted_count, expectedSubmitted,
    'the summary spans every matching record, not only the visible page');
  assert.equal(notifPage.summary.unique_tenants, expectedTenants.size);
  assert.equal(notifPage.summary.delivered_count, expectedDelivered);
  assert.equal(notifPage.summary.undelivered_count, expectedUndelivered);
  assert.ok(bulkReads() <= 8, 'one bulk read per referenced tab, not per row');

  const live = plain(context.getNotificationReport_({ mode: 'LIVE', pageSize: 200, page: 1 }));
  assert.equal(live.summary.submitted_count, expectedLiveSubmitted);
  assert.equal(plain(context.getNotificationReport_({ search: 'no-such-tenant' })).total_matches, 0);
  const notifCsv = context.getNotificationCsv_({ mode: 'ALL', type: 'UPCOMING_RENT' });
  assert.ok(notifCsv.row_count > 0);
  assert.equal(notifCsv.truncated, false);

  t.diagnostic('10k ledger page: ' + ledgerMs + ' ms; 10k notification page: ' + notifMs + ' ms (local Node, synthetic)');
  assert.ok(ledgerMs < 20000, 'local ledger build stays within a generous bound');
  assert.ok(notifMs < 20000, 'local notification build stays within a generous bound');
});

// =====================================================================
// Historical reporting identity and privacy basis
// =====================================================================

test('Ledger labels a property snapshot as recorded and a current lookup as current', () => {
  const data = {
    AuditLog: [
      { audit_id: 'AUD-00001', at: '2026-11-01T09:00:00-05:00', actor: 'owner@foundation.test', action: 'PROPERTY_UPDATED', entity_type: 'PROPERTY', entity_id: 'PROP-WR-01', reason: 'Property renamed', before_redacted: JSON.stringify({ property_id: 'PROP-WR-01', property_label: 'Old Name' }), after_redacted: JSON.stringify({ property_id: 'PROP-WR-01', property_label: 'New Name' }) },
      { audit_id: 'AUD-00002', at: '2026-11-02T09:00:00-05:00', actor: 'owner@foundation.test', action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-001', reason: 'Tenant moved', before_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', unit: 'U1' }), after_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-02', unit: 'U1' }) },
    ],
    Tenants: [{ ...TENANT, name: 'Renamed Tenant', property_id: 'PROP-WR-02' }],
    Properties: [
      { ...PROPERTY, property_id: 'PROP-WR-01', property_label: 'Renamed Later' },
      { ...PROPERTY, property_id: 'PROP-WR-02', property_label: 'Current Property' },
    ],
    Leases: [],
  };
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const entries = plain(context.buildLedgerEntries_(data, {}));
  const propertyEvent = entries.find(e => e.action === 'PROPERTY_UPDATED');
  assert.equal(propertyEvent.property_label, 'New Name', 'the recorded snapshot label is used');
  assert.equal(propertyEvent.property_basis, 'RECORDED');
  const tenantEvent = entries.find(e => e.action === 'TENANT_UPDATED');
  assert.equal(tenantEvent.tenant_name, 'Renamed Tenant');
  assert.equal(tenantEvent.tenant_name_basis, 'CURRENT');
  assert.equal(tenantEvent.property_label, 'Current Property');
  assert.equal(tenantEvent.property_basis, 'CURRENT', 'a current assignment is labeled current');
  assert.ok(tenantEvent.previous.some(v => v.label === 'Property' && v.value === 'PROP-WR-01'),
    'the previous assignment remains the historical snapshot value');
  assert.ok(tenantEvent.next.some(v => v.label === 'Property' && v.value === 'PROP-WR-02'));
});

test('Notifications label current tenant/property lookups and keep the recorded recipient', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, tenant_id: 'T-001', recipient_masked: 'ol***@rent-fixture.test' },
  ]), { mode: 'ALL' }));
  const record = report.records[0];
  assert.equal(record.tenant_name_basis, 'CURRENT');
  assert.equal(record.property_basis, 'CURRENT');
  assert.equal(record.recipient_masked, 'ol***@rent-fixture.test',
    'the masked recipient is the value recorded at submission');
  assert.equal(report.basis.recipient, 'RECORDED_AT_SUBMISSION');
  assert.equal(report.basis.property, 'CURRENT');

  const missingTenant = plain(context.buildNotificationReport_({
    SendLog: [{ ...SEND_BASE, tenant_id: 'T-999' }],
    RunLog: [], Tenants: [TENANT], Properties: [PROPERTY],
  }, { mode: 'ALL' })).records[0];
  assert.equal(missingTenant.tenant_name, 'T-999');
  assert.equal(missingTenant.tenant_name_basis, 'ID_ONLY');
  assert.equal(missingTenant.property_basis, 'UNAVAILABLE');
  assert.equal(missingTenant.property_label, '', 'a missing historical property is not fabricated');
});

// =====================================================================
// Abrupt interruption and acknowledgement semantics (focused verification)
// =====================================================================

test('an abrupt interruption with no failure marker remains recoverable from STARTED', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Leases', 1);      // the second business write fails
  failWrite(ss, 'AuditLog', [2, 3]); // the failure marker cannot be appended

  const result = context.saveTenant_(savePayload());
  assert.equal(result.success, false);
  assert.equal(result.partial, true);
  const controls = controlAudit(context);
  assert.equal(controls.filter(r => r.action === 'OPERATION_STARTED').length, 1);
  assert.equal(controls.filter(r => r.action === 'OPERATION_FAILED').length, 0,
    'recovery does not depend on a catch block successfully recording a failure');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  assert.equal(recovery.operations[0].status, 'PARTIAL',
    'the persisted rows identify the unresolved operation');
});

test('acknowledging a partial operation never claims reconciliation or changes data', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Leases', 1);
  assert.equal(context.saveTenant_(savePayload()).partial, true);
  const op = context.getOperationRecoveryReport_().operations[0];
  const businessBefore = businessAudit(context).length;

  const acknowledged = context.reconcileOperation_(op.operation_id, {
    acknowledge: true, reason: 'Owner reviewed the partial save',
  });
  assert.equal(acknowledged.success, true);
  assert.equal(acknowledged.outcome, 'ACKNOWLEDGED_PARTIAL');
  assert.notEqual(acknowledged.outcome, 'AUDIT_COMPLETED',
    'acknowledgement is not successful reconciliation');
  assert.equal(businessAudit(context).length, businessBefore,
    'no business audit or financial correction is fabricated');
  assert.equal(context.getRows_('Tenants').find(t => t.tenant_id === 'T-001').unit, 'Unit-2');
  assert.equal(context.getRows_('Leases').find(l => l.lease_id === 'L-001').rent_cents, '150000');
  assert.equal(context.getOperationRecoveryReport_().unresolved_count, 0);
  assert.equal(context.getRows_('AuditLog').filter(r => r.action === 'OPERATION_RECOVERED').length, 1);
});

test('inactive tenants and deactivated properties remain historically accessible', () => {
  const data = {
    AuditLog: [
      { audit_id: 'AUD-00001', at: '2026-09-01T09:00:00-05:00', actor: 'owner@foundation.test', action: 'TENANT_DEACTIVATED', entity_type: 'TENANT', entity_id: 'T-001', reason: 'Tenant deactivated', before_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', active: 'True' }), after_redacted: JSON.stringify({ tenant_id: 'T-001', property_id: 'PROP-WR-01', active: 'False' }) },
    ],
    Tenants: [{ ...TENANT, active: 'False', name: 'Inactive Tenant' }],
    Properties: [{ ...PROPERTY, active: 'False', property_label: 'Deactivated Property' }],
    Leases: [],
  };
  const { context } = createRuntime(new MockSpreadsheet('Ledger'));
  const entry = plain(context.buildLedgerEntries_(data, {})).find(e => e.action === 'TENANT_DEACTIVATED');
  assert.equal(entry.tenant_name, 'Inactive Tenant');
  assert.equal(entry.tenant_name_basis, 'CURRENT');
  assert.equal(entry.property_label, 'Deactivated Property',
    'an inactive record is still identified by its stable snapshot id');

  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, tenant_id: 'T-001' },
  ]), { mode: 'ALL' }));
  assert.equal(report.records[0].tenant_name, 'Tenant One');
  assert.equal(report.summary.submitted_count, 1);
});

test('the owner-facing import result carries the operation id and recovery flag', () => {
  const { ss, context } = importSetup();
  failWrite(ss, 'Properties', 1);
  const result = plain(context.importData({ Properties: [IMPORT_PROPERTY] }, true));
  assert.equal(result.outcome, 'PARTIAL');
  assert.equal(result.recovery_required, true);
  assert.match(result.operation_id, /^OP-\d{5}$/);
  assert.equal(result.imported.length, 0);
  assert.ok(result.errors.join(' ').includes('Failed to import Properties'));
});

test('an import cannot replace the append-only audit history', () => {
  const { ss, context } = importSetup();
  const historical = {
    audit_id: 'AUD-00001', at: '2026-11-01T09:00:00-05:00', actor: 'owner@foundation.test',
    action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-001',
    reason: 'Historical entry', before_redacted: '', after_redacted: '',
  };
  populateSheet(context, ss, 'AuditLog', [historical]);

  const result = context.executeImport_({
    AuditLog: [{
      audit_id: 'AUD-99999', at: '2026-12-01T09:00:00-05:00', actor: 'owner@foundation.test',
      action: 'TENANT_UPDATED', entity_type: 'TENANT', entity_id: 'T-999',
      reason: 'Imported entry', before_redacted: '', after_redacted: '',
    }],
    Properties: [IMPORT_PROPERTY],
  });

  assert.equal(result.partial, false);
  assert.deepEqual(Array.from(result.imported), ['Properties']);
  const auditRows = context.getRows_('AuditLog');
  assert.ok(auditRows.some(r => r.audit_id === 'AUD-00001'),
    'existing audit history is preserved');
  assert.equal(auditRows.some(r => r.audit_id === 'AUD-99999'), false,
    'the protected AuditLog tab is not replaced by the import');
  assert.ok(auditRows.some(r => r.action === 'OPERATION_STARTED'));
  assert.ok(auditRows.some(r => r.action === 'OPERATION_COMMITTED'));
  assert.ok(auditRows.some(r => r.action === 'IMPORT_APPLIED'));

  const preview = plain(context.buildImportPreview_({ AuditLog: [{}] }));
  assert.equal(preview.summary.AuditLog.status, 'SKIPPED');
  assert.ok(/audit history/i.test(preview.summary.AuditLog.reason));
});

test('a silent interruption followed by a retry never fabricates a duplicate audit', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Leases', 1); // Tenants lands, Leases does not
  assert.equal(context.saveTenant_(savePayload()).partial, true);

  // Simulate the process dying before OPERATION_FAILED could be recorded: the
  // STARTED row is the only evidence that survives.
  const auditWithoutFailure = context.getRows_('AuditLog')
    .filter(row => row.action !== 'OPERATION_FAILED');
  context.setRows_('AuditLog', auditWithoutFailure);
  assert.equal(context.getOperationRecoveryReport_().operations[0].status, 'PARTIAL');

  // A separate retry completes the lease write and records its own audit.
  const retry = context.saveTenant_(savePayload());
  assert.equal(retry.success, true);
  assert.equal(retry.rent_updated, true);

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.operations.length, 1);
  const oldOp = recovery.operations[0];
  assert.equal(oldOp.status, 'COMPLETE_AUDIT_PENDING');

  const reconciled = context.reconcileOperation_(oldOp.operation_id, {});
  assert.equal(reconciled.success, true);
  assert.equal(reconciled.audits_added, 1, 'only the missing tenant audit is added');
  const business = businessAudit(context);
  assert.equal(business.filter(a => a.action === 'LEASE_UPDATED').length, 1,
    'the retry lease audit is not duplicated for the dead operation');
  assert.equal(business.filter(a => a.action === 'TENANT_UPDATED').length, 1,
    'the missing tenant audit is completed once');
  assert.equal(context.getOperationRecoveryReport_().unresolved_count, 0);
});

test('a late-fee write refuses to commit when the charge row cannot be updated', () => {
  const ss = new MockSpreadsheet('INC-12-fee-miss');
  const rt = createRuntime(ss);
  populateSheet(rt.context, ss, 'Properties', [PROPERTY]);
  populateSheet(rt.context, ss, 'Tenants', [TENANT]);
  populateSheet(rt.context, ss, 'Leases', [{ ...LEASE, late_fee_cents: '5000' }]);
  populateSheet(rt.context, ss, 'AuditLog', []);
  populateSheet(rt.context, ss, 'Charges', [{
    charge_id: 'C-00500', lease_id: 'L-001', tenant_id: 'T-001', rent_period: '2026-12',
    category: 'LATE_FEE', amount_cents: '5000', due_date: '2026-12-06', policy_id: '',
    status: 'PROPOSED', created_at: '2026-12-06T07:00:00-05:00', created_by: 'owner@foundation.test',
    unique_key: 'L-001|2026-12||LATE_FEE', note: 'Proposed late fee',
  }]);
  const context = rt.context;
  const originalUpdate = context.updateRowByKey_;
  context.updateRowByKey_ = () => false;
  let result;
  try {
    result = context.approveLateFee_('C-00500');
  } finally {
    context.updateRowByKey_ = originalUpdate;
  }
  assert.equal(result.success, false);
  assert.equal(context.getRows_('Charges')[0].status, 'PROPOSED');
  assert.equal(businessAudit(context).filter(a => a.action === 'LATE_FEE_APPROVED').length, 0,
    'no success audit is written when the row update did not happen');
  assert.equal(context.getOperationRecoveryReport_().unresolved_count, 1);
});

test('an interrupted SMS consent write is never recovered as a saved authorization', () => {
  const { ss, context } = setup();
  failWrite(ss, 'Tenants', 1); // the consent row update fails

  const result = context.authorizeTenantSms_({
    tenant_id: 'T-001', lease_id: 'L-001', initials: 'AB', confirmed: true,
  });
  assert.equal(result.success, false);
  assert.equal(context.getRows_('Tenants')[0].sms_consent, 'False',
    'the authorization did not persist');

  const recovery = context.getOperationRecoveryReport_();
  assert.equal(recovery.unresolved_count, 1);
  assert.equal(recovery.operations[0].status, 'FAILED_NOT_APPLIED',
    'consent is part of the record-scoped digest, so the intended state is not PRESENT');
  const closed = context.reconcileOperation_(recovery.operations[0].operation_id, {});
  assert.equal(closed.success, true);
  assert.equal(closed.outcome, 'MARKED_NOT_APPLIED');
  assert.equal(businessAudit(context).filter(a => a.action === 'TENANT_SMS_AUTHORIZED').length, 0,
    'no false consent audit is fabricated');
});
