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
  setValuesAt(row, col, data) {
    this.writeCount++;
    if (this.failAt && this.writeCount === this.failAt) {
      this.failAt = 0;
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
    if (this.failAt && this.writeCount === this.failAt) {
      this.failAt = 0;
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

test('an undelivered message is failed, never counted as a submission', () => {
  const { context } = createRuntime(new MockSpreadsheet('N'));
  const report = plain(context.buildNotificationReport_(notificationData([
    { ...SEND_BASE, channel: 'SMS', status: 'UNDELIVERED' },
  ]), { mode: 'ALL' }));
  assert.equal(report.records[0].status_label, 'Undelivered');
  assert.equal(report.records[0].submitted, false);
  assert.equal(report.records[0].failed, true);
  assert.equal(report.summary.submitted_count, 0);
  assert.equal(report.summary.failed_attempts, 1);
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
